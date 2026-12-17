import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseOggOpus, opusPacketSamples } from '../src/ogg.js';
import { muxM4a, audioSpecificConfig } from '../src/m4a.js';
import { mkTmp } from './helpers/tmp.js';

// A short tone is made with ffmpeg (a tool of the test machine only); the tests skip where there is none.
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0 ? 'ffmpeg' : null;
const run = (args) => spawnSync(ffmpeg, ['-y', '-loglevel', 'error', ...args], { encoding: 'buffer' });

test('Ogg/Opus: the packets of a voice message are read, and their lengths add up to the duration', { skip: !ffmpeg }, () => {
  const dir = mkTmp('ogg-'), f = path.join(dir, 'a.opus');
  assert.equal(run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.5', '-ac', '1', '-c:a', 'libopus', '-b:a', '24k', f]).status, 0);
  const ogg = parseOggOpus(fs.readFileSync(f));
  assert.equal(ogg.channels, 1);
  assert.ok(ogg.packets.length > 100);
  const samples = ogg.packets.reduce((n, p) => n + opusPacketSamples(p), 0);
  assert.ok(Math.abs(samples / 48000 - 2.5) < 0.1, `duration ${samples / 48000}`);
  assert.equal(parseOggOpus(Buffer.from('not an ogg file at all, just text')), null);
});

test('m4a: raw AAC frames in an .m4a that ffmpeg can read', { skip: !ffmpeg }, () => {
  const dir = mkTmp('m4a-'), adts = path.join(dir, 'a.aac'), out = path.join(dir, 'out.m4a'), back = path.join(dir, 'back.wav');
  assert.equal(run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-ac', '1', '-ar', '48000', '-c:a', 'aac', '-b:a', '48k', '-f', 'adts', adts]).status, 0);
  const buf = fs.readFileSync(adts), frames = [];
  for (let p = 0; p + 7 <= buf.length;) { // ADTS: 13 bits of frame length, 7 bytes of header (no CRC)
    const len = ((buf[p + 3] & 3) << 11) | (buf[p + 4] << 3) | (buf[p + 5] >> 5);
    frames.push(buf.subarray(p + 7, p + len)); p += len;
  }
  assert.ok(frames.length > 80);
  fs.writeFileSync(out, muxM4a(frames, { sampleRate: 48000, channels: 1 }));
  assert.equal(run(['-i', out, back]).status, 0, 'ffmpeg decodes the file');
  const probe = spawnSync(ffmpeg, ['-i', out, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  assert.match(probe, /Audio: aac.*48000 Hz, mono/);
  const secs = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe), dur = Number(secs[1]) * 3600 + Number(secs[2]) * 60 + Number(secs[3]);
  assert.ok(Math.abs(dur - frames.length * 1024 / 48000) < 0.05, `duration ${dur}`);
  assert.deepEqual([...audioSpecificConfig(48000, 1)], [0x11, 0x88]);
});

test('opusToM4a: the packets go to the decoder, what it decodes goes to the encoder, the AAC frames end up in an .m4a (stand-ins for the browser codecs)', { skip: !ffmpeg }, async () => {
  const { opusToM4a } = await import('../src/voice.js');
  const dir = mkTmp('o2m-'), f = path.join(dir, 'a.opus');
  assert.equal(run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ac', '1', '-c:a', 'libopus', '-b:a', '24k', f]).status, 0);
  const seen = { chunks: 0, description: null, encoded: 0, encoderConfig: null };
  class EncodedAudioChunk { constructor(o) { Object.assign(this, o); this.byteLength = o.data.length; } copyTo(b) { b.set(this.data); } }
  class AudioDecoder {
    constructor(o) { this.o = o; }
    configure(c) { seen.description = c.description; }
    decode(chunk) { seen.chunks++; this.o.output({ numberOfFrames: 960, close() {}, chunk, copyTo(a, opt) { seen.copyOpts = opt; a.fill(0.5); } }); }
    async flush() {} close() {}
  }
  class AudioEncoder {
    constructor(o) { this.o = o; this.n = 0; }
    configure(c) { seen.encoderConfig = c; }
    encode(data) { seen.encoded++; if (++this.n % 2 === 0) this.o.output(new EncodedAudioChunk({ data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) }), this.n === 2 ? { decoderConfig: { description: new Uint8Array([0x11, 0x88]) } } : {}); }
    async flush() {} close() {}
  }
  const out = await opusToM4a(fs.readFileSync(f), { AudioDecoder, AudioEncoder, EncodedAudioChunk });
  assert.ok(seen.chunks > 40 && seen.encoded === seen.chunks);
  assert.equal(String.fromCharCode(...seen.description.subarray(0, 8)), 'OpusHead');
  assert.deepEqual({ ...seen.encoderConfig }, { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 48000 });
  assert.deepEqual({ ...seen.copyOpts }, { planeIndex: 0, format: 'f32-planar' });
  assert.ok(out.waveform.length >= 90 && out.waveform.length <= 100 && [...out.waveform].every((b) => b === 229), `curve ${out.waveform?.length} ${out.waveform?.[0]}`); // 0.5 = -6.02 dB, 90 % of the scale (229.4)
  assert.equal(out.subarray(4, 8).toString(), 'ftyp');
  assert.ok(out.includes(Buffer.from('mdat')) && out.includes(Buffer.from('esds')));
  assert.equal(await opusToM4a(Buffer.from('plain text'), { AudioDecoder, AudioEncoder, EncodedAudioChunk }), null, 'not an Ogg file');
});

test('the AudioSpecificConfig is found in what Chrome and Safari hand over as the description', async () => {
  const { extractAsc } = await import('../src/m4a.js');
  assert.equal(Buffer.from(extractAsc(Uint8Array.from([0x11, 0x88]))).toString('hex'), '1188', 'Chrome: the two bytes themselves');
  // Safari (real report): a whole ES_Descriptor; wrapped as if it were the two bytes it made files that no player opens
  const safari = Buffer.from('03808080220000000480808014401400180000000000000000000580808002118806808080' + '0102', 'hex');
  assert.equal(Buffer.from(extractAsc(safari)).toString('hex'), '1188');
  assert.equal(extractAsc(new Uint8Array(0)), null);
});
