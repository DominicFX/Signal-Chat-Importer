// Packs raw AAC frames into an .m4a file (MP4 container, the way Signal stores voice notes). Pure JavaScript, no dependencies.
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u32(8 + body.length), Buffer.from(type, 'latin1'), body]); };
const full = (type, flags, ...parts) => box(type, u32(flags), ...parts); // version 0 + flags
const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/** The two-byte AudioSpecificConfig of AAC-LC. */
export function audioSpecificConfig(sampleRate, channels) {
  const i = RATES.indexOf(sampleRate);
  if (i < 0) throw new Error(`unsupported AAC sample rate ${sampleRate}`);
  const v = (2 << 11) | (i << 7) | (channels << 3);
  return Buffer.from([v >> 8, v & 255]);
}

/**
 * The AudioSpecificConfig out of what an encoder hands over as its "description". Chrome gives the two bytes themselves; Safari gives the whole
 * ES_Descriptor of an `esds` box (a real report: 39 bytes starting with 0x03), which wrapped as if it were the two bytes made files that no player opens.
 */
export function extractAsc(description) {
  const d = Buffer.from(description);
  if (!d.length || d[0] !== 0x03) return d.length ? d : null; // not an ES_Descriptor: the bytes are the AudioSpecificConfig
  const readSize = (p) => { let n = 0, i = 0; for (; i < 4; i++) { const b = d[p + i]; n = (n << 7) | (b & 0x7f); if (!(b & 0x80)) { i++; break; } } return [n, p + i]; };
  const walk = (p, end) => {
    while (p < end) {
      const tag = d[p]; const [size, body] = readSize(p + 1), stop = Math.min(body + size, end);
      if (tag === 0x05) return d.subarray(body, stop);
      let inner = null;
      if (tag === 0x03) { const flags = d[body + 2]; let q = body + 3; if (flags & 0x80) q += 2; if (flags & 0x40) q += 1 + d[q]; if (flags & 0x20) q += 2; inner = walk(q, stop); }
      else if (tag === 0x04) inner = walk(body + 13, stop);
      if (inner) return inner;
      p = stop;
    }
    return null;
  };
  return walk(0, d.length);
}

const desc = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag, body.length]), body]); }; // all bodies here are shorter than 128 bytes

/**
 * @param {Uint8Array[]} frames raw AAC frames (1024 samples each)
 * @param {{sampleRate: number, channels: number, asc?: Uint8Array|null, bitrate?: number}} o
 */
export function muxM4a(frames, { sampleRate, channels, asc = null, bitrate = 48000 }) {
  const config = asc?.length ? Buffer.from(asc) : audioSpecificConfig(sampleRate, channels);
  const n = frames.length, totalBytes = frames.reduce((a, f) => a + f.length, 0);
  const mediaDuration = n * 1024, movieDuration = Math.round(mediaDuration * 1000 / sampleRate);
  const ftyp = box('ftyp', Buffer.from('M4A ', 'latin1'), u32(0), Buffer.from('M4A mp42isom', 'latin1'));
  const esds = full('esds', 0, desc(0x03, u16(1), Buffer.from([0]),
    desc(0x04, Buffer.from([0x40, 0x15]), Buffer.from([0, 0, 0]), u32(bitrate), u32(bitrate), desc(0x05, config)),
    desc(0x06, Buffer.from([2]))));
  const mp4a = box('mp4a', Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(channels), u16(16), u16(0), u16(0), u32(sampleRate * 65536), esds);
  const stsd = full('stsd', 0, u32(1), mp4a);
  const stts = full('stts', 0, u32(1), u32(n), u32(1024));
  const stsc = full('stsc', 0, u32(1), u32(1), u32(n), u32(1));
  const stsz = full('stsz', 0, u32(0), u32(n), ...frames.map((f) => u32(f.length)));
  const stcoAt = (offset) => full('stco', 0, u32(1), u32(offset));
  const moovFor = (offset) => {
    const stbl = box('stbl', stsd, stts, stsc, stsz, stcoAt(offset));
    const dinf = box('dinf', full('dref', 0, u32(1), full('url ', 1)));
    const minf = box('minf', full('smhd', 0, u16(0), u16(0)), dinf, stbl);
    const mdia = box('mdia', full('mdhd', 0, u32(0), u32(0), u32(sampleRate), u32(mediaDuration), u16(0x55c4), u16(0)),
      full('hdlr', 0, u32(0), Buffer.from('soun', 'latin1'), Buffer.alloc(12), Buffer.from('SoundHandler\0', 'latin1')), minf);
    const matrix = Buffer.concat([u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)]);
    const tkhd = full('tkhd', 3, u32(0), u32(0), u32(1), u32(0), u32(movieDuration), Buffer.alloc(8), u16(0), u16(0), u16(0x100), u16(0), matrix, u32(0), u32(0));
    const trak = box('trak', tkhd, mdia);
    const mvhd = full('mvhd', 0, u32(0), u32(0), u32(1000), u32(movieDuration), u32(0x10000), u16(0x100), Buffer.alloc(10), matrix, Buffer.alloc(24), u32(2));
    return box('moov', mvhd, trak);
  };
  const dataOffset = ftyp.length + moovFor(0).length + 8; // the sample data starts right after the header of the mdat box
  const mdat = Buffer.concat([u32(8 + totalBytes), Buffer.from('mdat', 'latin1'), ...frames.map((f) => Buffer.from(f.buffer, f.byteOffset, f.length))]);
  return Buffer.concat([ftyp, moovFor(dataOffset), mdat]);
}
