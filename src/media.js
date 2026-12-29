// Attachments for Signal's local backup format.
//
// Layout (decrypted and cross-checked against a real test backup):
//  - Each attachment is stored as a file  files/<2 hex>/<name>.
//  - Content: IV(16) || AES-256-CBC(plaintext + zeros up to the size class) || HMAC-SHA256(32)
//    with a 64-byte "localKey" (first 32 bytes AES, last 32 bytes HMAC).
//  - name = hex(sha256(sha256(Klartext) || localKey))
//  - The message's FilePointer (field 13 "locatorInfo") holds key, size, hash and localKey.
//  - The `files` file in the snapshot lists all names (each entry: 0x42 0x0a 0x40 + 64 hex chars).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openExport } from './zipfs.js';
import { createRequire } from 'node:module';
import { enc, cat } from './protobuf.js';
import { oggOpusSeconds } from './ogg.js';
import { waveformFromPcm16, withWaveform } from './waveform.js';
import { contactBody, isVcardFile } from './bodies.js';
import { parseVcard } from './vcard.js';
import { textBody } from './format.js';
import { jpegThumb, jpegThumbFromStart, mp4Info, moovScanner, moovByRanges } from './twins.js';

const now = () => globalThis.performance?.now?.() ?? Date.now();
const HEAD_BYTES = 48 * 1024; // enough for the size of a JPEG: it is stated before the first scan, after the EXIF and colour profile segments

const sha256 = (...b) => { const h = crypto.createHash('sha256'); for (const x of b) h.update(x); return h.digest(); }; // no joined copy of a big file

/** Size classes for padding: 1.05^n, at least 541 bytes. */
export function paddedSize(n) {
  if (n <= 541) return 541;
  return Math.floor(Math.pow(1.05, Math.ceil(Math.log(n) / Math.log(1.05))));
}

export function encryptBlob(plain) {
  const localKey = crypto.randomBytes(64);
  const plainHash = sha256(plain);
  const padded = Buffer.alloc(paddedSize(plain.length));
  plain.copy(padded);
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-cbc', localKey.subarray(0, 32), iv);
  const first = c.update(padded), last = c.final();
  // IV || ciphertext || MAC, put together once (a big file is not copied again and again)
  const blob = Buffer.allocUnsafe(16 + first.length + last.length + 32);
  iv.copy(blob, 0); first.copy(blob, 16); last.copy(blob, 16 + first.length);
  const bodyEnd = 16 + first.length + last.length;
  crypto.createHmac('sha256', localKey.subarray(32)).update(blob.subarray(0, bodyEnd)).digest().copy(blob, bodyEnd);
  const name = sha256(plainHash, localKey).toString('hex');
  return { name, blob, localKey, plainHash };
}

/** Files from this size on are encrypted and checked in pieces (see beginEncrypt), when the browser version can write them out piece by piece. */
export const STREAM_FROM = 16 * 1048576;
const PIECE = 4 * 1048576;

/**
 * The same result as encryptBlob(), made in pieces: the plain file is pushed in as it is read, the encrypted bytes go to `sink.write()` at once,
 * so neither the plain nor the encrypted file is ever in memory as a whole (a 330 MB video took about 1.4 GB the other way and ended the page).
 * @param {number} size  size of the plain file (needed in advance: the zero padding depends on it)
 * @param {{write(bytes: Uint8Array): void, finish(): any, abort?(): void}} sink
 */
export function beginEncrypt(size, sink) {
  const localKey = crypto.randomBytes(64), iv = crypto.randomBytes(16);
  const hash = crypto.createHash('sha256');
  const c = crypto.createCipheriv('aes-256-cbc', localKey.subarray(0, 32), iv);
  const mac = crypto.createHmac('sha256', localKey.subarray(32));
  let seen = 0;
  const out = (bytes) => { if (bytes.length) { mac.update(bytes); sink.write(bytes); } };
  out(iv);
  return {
    push(data) { seen += data.length; if (seen > size) throw new Error('The file is bigger than its size says'); hash.update(data); out(c.update(data)); },
    finish() {
      if (seen !== size) throw new Error('The file is smaller than its size says');
      for (let left = paddedSize(size) - size; left > 0;) { const n = Math.min(left, PIECE); out(c.update(Buffer.alloc(n))); left -= n; } // zero padding up to the size class
      out(c.final());
      sink.write(mac.digest());
      const plainHash = hash.digest();
      return { name: sha256(plainHash, localKey).toString('hex'), localKey, plainHash, handle: sink.finish() };
    },
  };
}

/** Checks an encrypted attachment in pieces (HMAC, then decrypt and hash); `read(off, len)` returns bytes of the encrypted file. Throws on a mismatch. */
export function checkBlobStreamed(read, total, localKey, size, plainHash) {
  const mac = crypto.createHmac('sha256', localKey.subarray(32));
  for (let off = 0; off < total - 32; off += PIECE) mac.update(read(off, Math.min(PIECE, total - 32 - off)));
  if (!crypto.timingSafeEqual(mac.digest(), read(total - 32, 32))) throw new Error('Attachment: HMAC mismatch');
  const d = crypto.createDecipheriv('aes-256-cbc', localKey.subarray(0, 32), read(0, 16));
  const hash = crypto.createHash('sha256');
  let got = 0;
  const take = (bytes) => { const n = Math.min(bytes.length, size - got); if (n > 0) { hash.update(bytes.subarray(0, n)); got += n; } };
  for (let off = 16; off < total - 32; off += PIECE) take(d.update(read(off, Math.min(PIECE, total - 32 - off))));
  d.final();
  if (got !== size || !hash.digest().equals(plainHash)) throw new Error('wrong hash');
}

export function decryptBlob(blob, localKey, size) {
  const mac = crypto.createHmac('sha256', localKey.subarray(32)).update(blob.subarray(0, blob.length - 32)).digest();
  if (!crypto.timingSafeEqual(mac, blob.subarray(blob.length - 32))) throw new Error('Attachment: HMAC mismatch');
  const d = crypto.createDecipheriv('aes-256-cbc', localKey.subarray(0, 32), blob.subarray(0, 16));
  const padded = Buffer.concat([d.update(blob.subarray(16, blob.length - 32)), d.final()]);
  return padded.subarray(0, size);
}

export const indexEntry = (name) => Buffer.concat([Buffer.from([0x42, 0x0a, 0x40]), Buffer.from(name, 'ascii')]);

/** Determine file type and (for images) size from the header bytes, not from the extension. */
export function sniff(fileName, buf) {
  const ext = path.extname(fileName).toLowerCase();
  const ascii = (a, b) => buf.subarray(a, b).toString('latin1');
  if (buf[0] === 0xff && buf[1] === 0xd8) return { type: 'image/jpeg', ...jpegSize(buf) };
  if (ascii(1, 4) === 'PNG') return { type: 'image/png', w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (ascii(0, 3) === 'GIF') return { type: 'image/gif', w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { type: 'image/webp', ...webpSize(buf) };
  if (ascii(0, 4) === 'OggS') return { type: 'audio/ogg' };
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (brand === 'qt  ') return { type: 'video/quicktime' };
    if (ext === '.m4a' || brand === 'M4A ') return { type: 'audio/mp4' };
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1') return { type: 'image/heic' };
    return { type: 'video/mp4' };
  }
  if (ascii(0, 4) === 'PK\x03\x04') return { type: ext === '.docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/zip' };
  if (ascii(0, 4) === '%PDF') return { type: 'application/pdf' };
  const byExt = { '.txt': 'text/plain', '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.opus': 'audio/ogg', '.vcf': 'text/x-vcard' };
  return { type: byExt[ext] ?? 'application/octet-stream' };
}

function jpegSize(b) {
  for (let p = 2; p + 9 < b.length;) {
    if (b[p] !== 0xff) { p++; continue; }
    const m = b[p + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(p + 5), w: b.readUInt16BE(p + 7) };
    p += 2 + b.readUInt16BE(p + 2);
  }
  return {};
}

function webpSize(b) {
  const fmt = b.toString('latin1', 12, 16);
  if (fmt === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (fmt === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (fmt === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
  return {};
}

/** Find ffmpeg: environment variable, bundled ffmpeg-static, otherwise PATH. */
let ffmpegCache, ffmpegTool = null;
/** An ffmpeg that the user had the app download (see voice-tool.js); looked for again after an installation. */
export function setFfmpegTool(file) { ffmpegTool = file; ffmpegCache = undefined; }
export function findFfmpeg() {
  if (ffmpegCache !== undefined) return ffmpegCache;
  const candidates = [process.env.FFMPEG_PATH, ffmpegTool];
  try { candidates.push(createRequire(import.meta.url)('ffmpeg-static')); } catch { /* optional */ }
  candidates.push('ffmpeg');
  const env = { PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }; // no recovery key in the child's environment
  ffmpegCache = candidates.filter(Boolean).find((c) => spawnSync(c, ['-version'], { stdio: 'ignore', env }).status === 0) ?? null;
  return ffmpegCache;
}

/**
 * Voice notes from other apps are usually Ogg/Opus. Signal uses AAC in .m4a (that is how it stores its own
 * voice notes); Ogg/Opus cannot be played on iOS. Returns null if it fails.
 */
export function transcodeToM4a(plain, { scratchDir = null } = {}) {
  const ff = findFfmpeg();
  if (!ff) return null;
  // ffmpeg needs real files. This is the one place where a chat attachment touches the disk, so: a RAM-backed folder
  // if there is one (or the folder the user chose), owner-only access, overwritten before it is removed, and
  // ffmpeg gets neither the recovery key nor any other environment variable.
  const dir = fs.mkdtempSync(path.join(workDir(scratchDir), 'sci-audio-'));
  const files = [path.join(dir, 'in'), path.join(dir, 'out.m4a')];
  try {
    fs.writeFileSync(files[0], plain, { mode: 0o600 });
    const env = { PATH: process.env.PATH ?? '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
    const r = spawnSync(ff, ['-y', '-loglevel', 'error', '-i', files[0], '-vn', '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-f', 'ipod', files[1]], { env, stdio: ['ignore', 'ignore', 'ignore'] });
    if (r.status !== 0) return null;
    // Second run: the same audio as plain 16-bit samples for the loudness curve (a failure here only costs the curve)
    const pcm = spawnSync(ff, ['-v', 'error', '-i', files[0], '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-'], { env, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 200 * 1048576 });
    return withWaveform(fs.readFileSync(files[1]), pcm.status === 0 && pcm.stdout?.length ? waveformFromPcm16(pcm.stdout, 1) : null);
  } finally { for (const f of files) shred(f); fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * Folder for short-lived plain working files: the one the user chose, else a RAM-backed folder where the system has one
 * (Linux /dev/shm), else the system temp folder (the caller should then tell the user, see `workDirKind`).
 */
export function workDir(chosen = null) {
  if (chosen) { fs.mkdirSync(chosen, { recursive: true, mode: 0o700 }); return chosen; }
  try { fs.accessSync('/dev/shm', fs.constants.W_OK); return '/dev/shm'; } catch { /* no RAM disk */ }
  return os.tmpdir();
}
export const workDirKind = (chosen = null) => (chosen ? 'chosen' : workDir() === '/dev/shm' ? 'ram' : 'system');

/** Best effort: overwrite a file with zeros before it is deleted. (On SSDs and journaling file systems this does not guarantee anything.) */
function shred(file) {
  try {
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r+');
    try { const zero = Buffer.alloc(Math.min(size, 1 << 20)); for (let off = 0; off < size; off += zero.length) fs.writeSync(fd, zero, 0, Math.min(zero.length, size - off), off); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } catch { /* already gone */ }
}

/**
 * Turns exported attachments into backup message bodies and collects the blobs.
 * @param {object|string} exportDir the chat export (ZIP or folder, see zipfs.js); attachments are read from it in place
 * @param {{stickers?: string, convertVoice?: boolean, scratchDir?: string|null, stash?: ((bytes: Buffer) => object|null)|null}} opts
 *        `stash` may take the encrypted bytes of an attachment and return a stand-in that writeFileSync accepts (or null to keep the bytes)
 */
/** Contact cards of a .vcf file, or null if it is not one / cannot be read. */
function readCards(fsx, name) {
  const real = fsx.resolve(name);
  if (!real || !isVcardFile(name)) return null;
  const cards = parseVcard(fsx.readText(real));
  return cards.length ? cards : null;
}

/**
 * What a picture or video file looks like, for finding the two versions of one HD picture (see twins.js): a grey thumbnail of a JPEG,
 * or the length and shape of an MP4/MOV. null for everything else (and when the file cannot be read: that is never an error).
 * A big video is read piece by piece to find its moov box; nothing is kept in memory.
 */
function probeFile(fsx, name, st) {
  const isImage = /\.jpe?g$/i.test(name), isVideo = /\.(mp4|mov|m4v)$/i.test(name);
  if (!isImage && !isVideo) return null;
  const file = fsx.resolve(name), bytes = file ? fsx.sizeOf?.(file) ?? 0 : 0;
  if (!bytes) return null;
  // Nothing is read here: the kind and the size are known from the name and the file system. `info()` (shape, length) and `thumb()`
  // read the file only when a pair has passed the cheap checks, once each, and keep only the small result, never the picture.
  let seen = null, made = null;
  if (isImage) {
    if (bytes >= STREAM_FROM) return null;
    // A stored file is read by range: the size of a picture is in its first kilobytes, and the first scan of a progressive JPEG (all the
    // thumbnail needs) is a small part of the file. Where that is not enough, or the file is compressed, the whole file is read as before.
    const info = () => (seen ??= Promise.resolve().then(() => {
      const t0 = now(); st.images++;
      try {
        const head = bytes > HEAD_BYTES ? fsx.readRange?.(file, 0, HEAD_BYTES) : null;
        let i = head ? sniff(name, head) : null;
        if (i && i.type === 'image/jpeg' && i.w && i.h) st.imageRanged++;
        else { i = sniff(name, fsx.read(file)); st.imageFull++; }
        return i.type === 'image/jpeg' && i.w && i.h ? { w: i.w, h: i.h } : null;
      } catch { return null; } finally { st.imageMs += now() - t0; }
    }));
    const thumb = () => (made ??= Promise.resolve().then(() => {
      const t0 = now(); st.thumbs++;
      try {
        const part = Math.min(bytes, Math.max(128 * 1024, Math.ceil(bytes * 0.15)));
        const head = part < bytes ? fsx.readRange?.(file, 0, part) : null;
        const fast = head ? jpegThumbFromStart(head) : null;
        if (fast) { st.thumbPrefix++; return fast.grey; }
        st.thumbFull++;
        return jpegThumb(fsx.read(file))?.grey ?? null;
      } catch { return null; } finally { st.thumbMs += now() - t0; }
    }));
    return { type: 'image', bytes, info, thumb };
  }
  const info = () => (seen ??= Promise.resolve().then(() => {
    const t0 = now(); st.videos++;
    try {
      // 1. A stored file is read by range: only the headers of its boxes, the media data in between is jumped over.
      if (typeof fsx.readRange === 'function') {
        const moov = moovByRanges(bytes, (o, l) => fsx.readRange(file, o, l));
        if (moov !== undefined) { st.ranged++; return moov ? mp4Info(moov) : null; }
      }
      // 2. Otherwise it is read piece by piece, and no further than the moov box.
      const scan = moovScanner(), STOP = { stop: true };
      st.streamed++;
      try {
        if (bytes < STREAM_FROM || typeof fsx.stream !== 'function') { const all = fsx.read(file); st.streamBytes += all.length; scan.feed(all); }
        else fsx.stream(file, (piece) => { st.streamBytes += piece.length; scan.feed(piece); if (scan.done()) throw STOP; });
      } catch (e) { if (e !== STOP) throw e; }
      const moov = scan.result();
      return moov ? mp4Info(moov) : null;
    } catch { return null; } finally { st.videoMs += now() - t0; }
  }));
  return { type: 'video', bytes, info, thumb: async () => null };
}

/** probe(m) for an attachment message, remembered per file. `probe.stats` counts what the probes cost (the debug report shows it). */
function prober(fsx) {
  const seen = new Map(), st = { images: 0, imageMs: 0, imageRanged: 0, imageFull: 0, thumbs: 0, thumbMs: 0, thumbPrefix: 0, thumbFull: 0, videos: 0, videoMs: 0, ranged: 0, streamed: 0, streamBytes: 0 };
  const probe = (m) => {
    if (!m?.file) return null;
    if (!seen.has(m.file)) { let r = null; try { r = probeFile(fsx, m.file, st); } catch { r = null; } seen.set(m.file, r); }
    return seen.get(m.file);
  };
  probe.stats = st;
  return probe;
}

/** Name and size of an attachment's file in the export (nothing is read): lets an update tell whether the file in the backup is the same. */
function fileInfoOf(fsx, m) {
  const file = fsx.resolve?.(m.file);
  return file ? { name: m.file, size: fsx.sizeOf?.(file) ?? 0 } : null;
}

export function createAttachmentFactory(exportDir, { voiceCache = null, stickers = 'sticker', convertVoice = true, scratchDir = null, stash = null, stashStream = null, streamFrom = STREAM_FROM, log = null } = {}) {
  const fsx = openExport(exportDir);
  // Progress for the debug report: counts and sizes only (never a name). If the browser ends the page for lack of memory, the last line
  // says how far it got and how big the file was that it was reading.
  const seen = { n: 0, bytes: 0, max: 0, loggedAt: 0 };
  const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
  const say = (text) => { try { log?.(text); } catch { /* logging never breaks an import */ } };
  const blobs = []; // { name, blob }
  const warnings = [];
  // Stickers from other apps belong to no Signal sticker pack; they get their own pseudo pack.
  const pack = { id: crypto.randomBytes(16), key: crypto.randomBytes(32) };
  let stickerNo = 0, warnedVoice = false;
  // card = which card of a multi-card .vcf to build: Signal restores only one card per message, so each card
  // becomes a message of its own (see buildFrames).
  const body = (m, card = 0) => {
    const file = fsx.resolve(m.file);
    if (!file) { warnings.push(`Attachment missing from export: ${m.file}`); return null; }
    const size = fsx.sizeOf?.(file) ?? 0;
    if (size === 0 && fsx.sizeOf) { warnings.push(`Attachment is empty (0 bytes), left out: ${m.file}`); return null; } // an empty file would be a broken picture in Signal
    if (size >= 16 * 1048576) say(`media: about to read file no. ${seen.n + 1}, ${mb(size)} (${seen.n} done, ${mb(seen.bytes)} so far${stashStream && size >= streamFrom ? ', in pieces' : ''})`);
    const tFile = size >= 16 * 1048576 ? now() : 0;
    // A big file is encrypted piece by piece and written out at once (browser version): it is never in memory as a whole.
    const sink = size >= streamFrom && stashStream && typeof fsx.stream === 'function' && !isVcardFile(m.file) ? stashStream() : null;
    let plain = null, fileName = m.file, info, voice, name, localKey, plainHash, length, seconds = null, bars = null, pushMs = 0;
    const timing = { readMs: 0, crcMs: 0, inflateMs: 0 };
    if (sink) {
      const e = beginEncrypt(size, sink), head = []; let headLen = 0;
      try {
        fsx.stream(file, (piece) => { if (headLen < 262144) { const part = piece.subarray(0, 262144 - headLen); head.push(Buffer.from(part)); headLen += part.length; } const t = now(); e.push(piece); pushMs += now() - t; }, undefined, timing);
      } catch (err) { try { sink.abort?.(); } catch { /* the original error is the one to show */ } throw err; }
      const r = e.finish();
      ({ name, localKey, plainHash } = r); length = size;
      blobs.push({ name, blob: r.handle });
      info = sniff(fileName, Buffer.concat(head)); // the type and the size of a picture come from the first bytes
      voice = (m.voice ?? /-AUDIO-/.test(m.file)) && info.type.startsWith('audio/');
      if (voice && info.type === 'audio/ogg' && !warnedVoice) { warnedVoice = true; warnings.push('Voice messages are not converted to AAC - they stay Ogg/Opus and may not play on iOS.'); }
    } else {
      plain = fsx.read(file);
      if (isVcardFile(m.file)) { // a shared contact becomes a Signal contact card
        const cards = readCards(fsx, m.file);
        if (cards) return contactBody([cards[card]]);
        warnings.push(`Contact file could not be read, imported as a normal file: ${m.file}`);
      }
      info = sniff(fileName, plain);
      voice = (m.voice ?? /-AUDIO-/.test(m.file)) && info.type.startsWith('audio/');
      if (voice && info.type === 'audio/ogg') seconds = oggOpusSeconds(plain); // Signal shows the length of a voice message from this, before it is played
      if (voice && info.type === 'audio/ogg' && voiceCache?.has(m.file)) { // converted beforehand (browser version)
        plain = voiceCache.get(m.file); bars = plain.waveform ?? null; fileName = fileName.replace(/\.[^.]+$/, '') + '.m4a'; info = { type: 'audio/aac' };
      } else if (voice && convertVoice && info.type === 'audio/ogg' && !voiceCache) {
        const m4a = transcodeToM4a(plain, { scratchDir });
        if (m4a) { plain = m4a; bars = m4a.waveform ?? null; fileName = fileName.replace(/\.[^.]+$/, '') + '.m4a'; info = { type: 'audio/aac' }; }
        else if (!warnedVoice) { warnedVoice = true; warnings.push('Voice messages could not be converted to AAC (ffmpeg missing) - they stay Ogg/Opus and may not play on iOS.'); }
      } else if (voice && info.type === 'audio/ogg' && !voiceCache && !convertVoice && !warnedVoice) {
        warnedVoice = true; warnings.push('Voice messages are not converted to AAC - they stay Ogg/Opus and may not play on iOS.');
      }
      const made = encryptBlob(plain);
      ({ name, localKey, plainHash } = made); length = plain.length;
      blobs.push({ name, blob: stash?.(made.blob) ?? made.blob }); // the browser version moves the bytes out of memory at once (see web/shims/fs.js)
    }
    seen.n++; seen.bytes += length; seen.max = Math.max(seen.max, length);
    if (tFile) say(`media: file no. ${seen.n}, ${mb(length)}, took ${Math.round(now() - tFile)} ms (${(length / 1048576 / Math.max(0.001, (now() - tFile) / 1000)).toFixed(0)} MB/s${sink ? `; reading ${Math.round(timing.readMs)} ms, ZIP checksum ${Math.round(timing.crcMs)} ms${timing.inflateMs ? `, unpacking ${Math.round(timing.inflateMs)} ms` : ''}, encrypting and writing ${Math.round(pushMs)} ms` : ''})`);
    if (seen.n % 25 === 0 || seen.bytes - seen.loggedAt >= 50 * 1048576) { seen.loggedAt = seen.bytes; say(`media: ${seen.n} files done, ${mb(seen.bytes)} read, largest ${mb(seen.max)}`); }
    // An animation (a GIF sent as a looping video) is flagged so that Signal plays it in a loop without sound, like its own GIFs
    const gif = !voice && (m.gif ?? /-GIF-/.test(m.file)) && info.type.startsWith('video/');
    const locator = cat(
      enc.bytes(1, crypto.randomBytes(64)),
      enc.uint(3, length, true),
      enc.bytes(9, localKey),
      enc.bytes(10, plainHash),
    );
    const pointer = cat(
      enc.str(4, info.type),
      enc.str(7, fileName),
      enc.uint(8, info.w), enc.uint(9, info.h),
      enc.msg(13, [locator]),
      voice ? enc.bytes(14, bars) : null, // the loudness curve: up to 100 bytes, 0 = silence, 255 = loudest
      voice ? enc.float32(15, seconds) : null, // the length in seconds (a 32-bit float)
    );
    const isSticker = stickers === 'sticker' && (m.sticker ?? /-STICKER-/.test(m.file)) && /^image\/(webp|png)$/.test(info.type);
    if (isSticker) {
      // Same layout as a real sticker message in the test backup: packId, packKey, image data
      return enc.msg(13, [enc.msg(1, [enc.bytes(1, pack.id), enc.bytes(2, pack.key), enc.uint(3, stickerNo++), enc.msg(5, [pointer])])]);
    }
    const attachment = cat(
      enc.msg(1, [pointer]),
      voice ? enc.uint(2, 1) : gif ? enc.uint(2, 3) : null, // 1 = Sprachnachricht, 3 = GIF (plays in a loop)
      enc.bool(3, true),
      enc.bytes(4, crypto.randomBytes(16)),
    );
    return enc.msg(11, [m.text ? textBody(m.rich ?? m.text) : null, enc.msg(3, [attachment])]);
  };
  // Lets the importer know in advance (for the duplicate check) whether a file will become a contact card.
  body.kindOf = (m) => readCards(fsx, m.file) ? 'contact' : null;
  body.cardCount = (m) => readCards(fsx, m.file)?.length ?? 0;
  body.fileInfo = (m) => fileInfoOf(fsx, m);
  body.probe = prober(fsx);
  return { body, blobs, warnings };
}

/** Stand-in for a preview run: reports whether an attachment would be imported, but encrypts and writes nothing. */
export function createDryRunFactory(exportDir) {
  const fsx = openExport(exportDir);
  // A valid (empty) media message, so later jobs of the same preview can still read the frames they follow. It carries the caption like the
  // real message does: a later export without media matches its caption lines against it (the preview once showed 59 captions as new that
  // the import then rightly skipped).
  const contact = contactBody([{ given: 'x', family: '', phones: [], emails: [], organization: '' }]);
  const body = (m) => {
    if (!fsx.has(m.file) || (fsx.sizeOf && fsx.sizeOf(fsx.resolve(m.file)) === 0)) return null; // missing or empty: the import leaves it out too
    return readCards(fsx, m.file) ? contact : enc.msg(11, [m.text ? textBody(m.rich ?? m.text) : null, enc.msg(3, [enc.msg(1, [])])]);
  };
  body.kindOf = (m) => (readCards(fsx, m.file) ? 'contact' : null);
  body.cardCount = (m) => readCards(fsx, m.file)?.length ?? 0;
  body.fileInfo = (m) => fileInfoOf(fsx, m);
  body.probe = prober(fsx);
  return { body, blobs: [], warnings: [] };
}
