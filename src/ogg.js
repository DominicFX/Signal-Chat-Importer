// Reads an Ogg file that holds Opus (the format of WhatsApp voice messages) into its Opus packets. Pure JavaScript, no dependencies.
// Ogg: pages "OggS", each with a table of segment sizes; a packet is a run of segments that ends with a segment shorter than 255 bytes.

/** @param {Uint8Array} buf @returns {{head: Uint8Array, channels: number, preSkip: number, packets: Uint8Array[]}|null} null if this is not Ogg/Opus */
export function parseOggOpus(buf) {
  const packets = [];
  let pos = 0, cur = [], serial = null;
  while (pos + 27 <= buf.length) {
    if (buf[pos] !== 0x4f || buf[pos + 1] !== 0x67 || buf[pos + 2] !== 0x67 || buf[pos + 3] !== 0x53) break; // "OggS"
    const nseg = buf[pos + 26];
    if (pos + 27 + nseg > buf.length) break;
    const sn = (buf[pos + 14] | (buf[pos + 15] << 8) | (buf[pos + 16] << 16) | (buf[pos + 17] << 24)) >>> 0;
    let off = pos + 27 + nseg;
    for (let i = 0; i < nseg; i++) {
      const len = buf[pos + 27 + i];
      if (off + len > buf.length) return finish(packets);
      if (serial === null) serial = sn;
      if (sn === serial) { cur.push(buf.subarray(off, off + len)); if (len < 255) { packets.push(cur.length === 1 ? cur[0] : concat(cur)); cur = []; } }
      off += len;
    }
    pos = off;
  }
  return finish(packets);
}

function finish(packets) {
  const head = packets[0];
  if (!head || head.length < 19 || String.fromCharCode(...head.subarray(0, 8)) !== 'OpusHead') return null;
  return { head, channels: head[9], preSkip: head[10] | (head[11] << 8), packets: packets.slice(2) }; // packet 1 is OpusTags (the comment header)
}

function concat(list) { const c = new Uint8Array(list.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of list) { c.set(x, o); o += x.length; } return c; }

/** Duration of one Opus packet in samples at 48 kHz, from its first byte (RFC 6716, section 3.1). */
export function opusPacketSamples(p) {
  if (!p.length) return 0;
  const toc = p[0], cfg = toc >> 3, c = toc & 3;
  const size = cfg >= 16 ? [120, 240, 480, 960][cfg & 3] : cfg >= 12 ? [480, 960][cfg & 1] : [480, 960, 1920, 2880][cfg & 3];
  const frames = c === 0 ? 1 : c === 3 ? (p[1] ?? 0) & 63 : 2;
  return size * frames;
}

/** Length of an Ogg/Opus file in seconds (all packets minus the start the decoder skips), or null if it is not Ogg/Opus. */
export function oggOpusSeconds(buf) {
  const o = parseOggOpus(buf);
  if (!o) return null;
  const samples = o.packets.reduce((n, p) => n + opusPacketSamples(p), 0) - o.preSkip;
  return samples > 0 ? samples / 48000 : null;
}
