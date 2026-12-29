// The conversion itself: Ogg/Opus to AAC in .m4a with the codecs of a browser (WebCodecs). No Node modules, so that the desktop
// app can run it inside a hidden window as well (electron/codec-entry.js). Which messages are converted is decided in voice.js.
import { parseOggOpus, opusPacketSamples } from './ogg.js';
import { muxM4a, extractAsc } from './m4a.js';
import { WaveformMeter, withWaveform } from './waveform.js';

const RATE = 48000;
export const now = () => globalThis.performance?.now?.() ?? Date.now();

/** What the conversions since the last reset cost (the debug report shows it; nothing here is a name or a content). */
export const voiceStats = { n: 0, audioSeconds: 0, decodeMs: 0, encodeMs: 0, inBytes: 0, outBytes: 0, slowestMs: 0 };
export const resetStats = () => Object.assign(voiceStats, { n: 0, audioSeconds: 0, decodeMs: 0, encodeMs: 0, inBytes: 0, outBytes: 0, slowestMs: 0 });

/** Can this browser decode Opus and encode AAC? */
export async function webCodecsVoiceSupported(g = globalThis) {
  if (typeof g.AudioDecoder === 'undefined' || typeof g.AudioEncoder === 'undefined') return false;
  try {
    const e = await g.AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 1, bitrate: 48000 });
    const d = await g.AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1 });
    return !!(e?.supported && d?.supported);
  } catch { return false; }
}

/** @returns {Promise<Buffer|null>} the .m4a file, or null if the bytes are not Ogg/Opus or cannot be converted */
export async function opusToM4a(bytes, g = globalThis) {
  const ogg = parseOggOpus(bytes);
  if (!ogg || !ogg.packets.length || ogg.channels < 1 || ogg.channels > 2) return null;
  const ch = ogg.channels, frames = [];
  let asc = null, failure = null;
  const meter = new WaveformMeter();
  const encoder = new g.AudioEncoder({
    output: (chunk, meta) => {
      const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); frames.push(b);
      const d = meta?.decoderConfig?.description;
      if (!asc && d) asc = extractAsc(new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d)); // Chrome: the two bytes; Safari: a whole ES_Descriptor
    },
    error: (e) => { failure = e; },
  });
  const decoder = new g.AudioDecoder({
    output: (data) => { try { measure(data, meter, ch); encoder.encode(data); } finally { data.close(); } },
    error: (e) => { failure = e; },
  });
  try {
    encoder.configure({ codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: ch, bitrate: 48000 });
    decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: ch, description: ogg.head });
    let t = 0;
    const t0 = now();
    for (const p of ogg.packets) {
      const samples = opusPacketSamples(p);
      decoder.decode(new g.EncodedAudioChunk({ type: 'key', timestamp: Math.round(t * 1e6 / RATE), duration: Math.round(samples * 1e6 / RATE), data: p }));
      t += samples;
    }
    await decoder.flush();
    const t1 = now();
    await encoder.flush();
    voiceStats.decodeMs += t1 - t0; voiceStats.encodeMs += now() - t1; voiceStats.audioSeconds += t / RATE;
  } catch (e) { failure = failure ?? e; } finally {
    try { decoder.close(); } catch { /* already closed */ }
    try { encoder.close(); } catch { /* already closed */ }
  }
  if (failure || !frames.length) return null;
  return withWaveform(muxM4a(frames, { sampleRate: RATE, channels: ch, asc, bitrate: 48000 }), meter.bars());
}

/** Feeds the loudness meter with a piece of decoded audio. A failure here only costs the curve, never the conversion. */
function measure(data, meter, channels) {
  try {
    const planes = [];
    for (let c = 0; c < channels; c++) { const a = new Float32Array(data.numberOfFrames); data.copyTo(a, { planeIndex: c, format: 'f32-planar' }); planes.push(a); }
    meter.add(planes);
  } catch { /* no curve for this message */ }
}
