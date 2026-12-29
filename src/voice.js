// Converts a voice message from Ogg/Opus (WhatsApp, Telegram) to AAC in an .m4a file, which Signal on iPhone can play.
// Uses the audio codecs that the browser itself has (WebCodecs), so nothing is downloaded and no codec is added to the program.
// Where the browser has no AAC encoder (for example Firefox) the conversion is not possible and the message stays as it is.
import { openExport } from './zipfs.js';
import { isLeftOut } from './content.js';
import { voiceStats, now, resetStats } from './voice-codec.js';

export { voiceStats, webCodecsVoiceSupported, opusToM4a } from './voice-codec.js';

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
