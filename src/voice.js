// Converts a voice message from Ogg/Opus (WhatsApp, Telegram) to AAC in an .m4a file, which Signal on iPhone can play.
// Uses the audio codecs that the browser itself has (WebCodecs), so nothing is downloaded and no codec is added to the program.
// Where the browser has no AAC encoder (for example Firefox) the conversion is not possible and the message stays as it is.
import { parseOggOpus, opusPacketSamples } from './ogg.js';
import { muxM4a, extractAsc } from './m4a.js';
import { openExport } from './zipfs.js';
import { isLeftOut } from './content.js';
import { WaveformMeter, withWaveform } from './waveform.js';

const RATE = 48000;
const now = () => globalThis.performance?.now?.() ?? Date.now();

/** What the conversions since the last reset cost (the debug report shows it; nothing here is a name or a content). */
export const voiceStats = { n: 0, audioSeconds: 0, decodeMs: 0, encodeMs: 0, inBytes: 0, outBytes: 0, slowestMs: 0 };
const resetStats = () => Object.assign(voiceStats, { n: 0, audioSeconds: 0, decodeMs: 0, encodeMs: 0, inBytes: 0, outBytes: 0, slowestMs: 0 });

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

/**
 * Converts the voice messages of one export before the messages are built (the conversion is asynchronous, building is not).
 * @param {(bytes: Uint8Array) => Promise<Buffer|null>} convert
 * @returns {Promise<{done: Map<string, Buffer>, failed: number}>} converted files by their name in the export
 */
export async function convertVoices(exportDir, messages, convert, { content = null, log = null, detail = false, concurrency = 3 } = {}) {
  const fsx = openExport(exportDir), done = new Map();
  let failed = 0, seen = 0, finished = 0;
  resetStats();
  const t0 = now();
  // The messages to convert, each file once. The files are read when it is their turn, not all at once.
  const todo = [], queued = new Set();
  for (const m of messages) {
    if (m.kind !== 'attachment' || !m.file || queued.has(m.file) || !(m.voice ?? /-AUDIO-/.test(m.file))) continue;
    if (content && isLeftOut(content, m)) continue;
    const file = fsx.resolve(m.file);
    if (!file || (fsx.sizeOf?.(file) ?? 0) > 16 * 1048576) continue;
    queued.add(m.file); todo.push({ name: m.file, file });
  }
  const retry = [];
  // Several messages are converted at the same time: the codecs of the browser work outside this thread, and one message after the other
  // leaves them idle between the messages. A message that fails while others run is tried once more, alone, before it counts as failed.
  const one = async (it, alone) => {
    const plain = fsx.read(it.file);
    if (!(plain[0] === 0x4f && plain[1] === 0x67 && plain[2] === 0x67 && plain[3] === 0x53)) return; // not Ogg
    if (!it.counted) { it.counted = true; seen++; }
    const t1 = now();
    const m4a = await convert(plain).catch(() => null);
    voiceStats.slowestMs = Math.max(voiceStats.slowestMs, now() - t1);
    if (m4a) { voiceStats.inBytes += plain.length; voiceStats.outBytes += m4a.length; voiceStats.n++; done.set(it.name, m4a); }
    else if (alone) failed++;
    else { retry.push(it); return; }
    if (++finished % 25 === 0) log?.(`voice: ${finished} voice messages looked at, ${done.size} converted`);
  };
  let next = 0;
  const lane = async () => { while (next < todo.length) await one(todo[next++], concurrency <= 1); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, lane));
  for (const it of retry) await one(it, true);
  if (seen) log?.(`voice: ${seen} voice messages looked at, ${done.size} converted, ${failed} could not be converted`);
  if (seen && detail) {
    const ms = now() - t0, v = voiceStats;
    log?.(`debug: voice messages: ${Math.round(ms)} ms for ${v.n}, ${Math.min(concurrency, todo.length)} at a time, ${retry.length} tried again alone (mean ${Math.round(ms / Math.max(1, seen))} ms, slowest ${Math.round(v.slowestMs)} ms); ${v.audioSeconds.toFixed(0)} s of audio, ${(v.audioSeconds * 1000 / Math.max(1, ms)).toFixed(1)}x real time; decoding ${Math.round(v.decodeMs)} ms, encoding after it ${Math.round(v.encodeMs)} ms (summed over the messages); ${(v.inBytes / 1024).toFixed(0)} KB in, ${(v.outBytes / 1024).toFixed(0)} KB out`);
  }
  return { done, failed };
}
