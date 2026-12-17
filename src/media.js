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
import { contactBody, isVcardFile } from './bodies.js';
import { parseVcard } from './vcard.js';
import { textBody } from './format.js';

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
let ffmpegCache;
export function findFfmpeg() {
  if (ffmpegCache !== undefined) return ffmpegCache;
  const candidates = [process.env.FFMPEG_PATH];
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
    return r.status === 0 ? fs.readFileSync(files[1]) : null;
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

export function createAttachmentFactory(exportDir, { stickers = 'sticker', convertVoice = true, scratchDir = null, stash = null } = {}) {
  const fsx = openExport(exportDir);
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
    let plain = fsx.read(file);
    if (isVcardFile(m.file)) { // a shared contact becomes a Signal contact card
      const cards = readCards(fsx, m.file);
      if (cards) return contactBody([cards[card]]);
      warnings.push(`Contact file could not be read, imported as a normal file: ${m.file}`);
    }
    let fileName = m.file;
    let info = sniff(fileName, plain);
    const voice = (m.voice ?? /-AUDIO-/.test(m.file)) && info.type.startsWith('audio/');
    if (voice && convertVoice && info.type === 'audio/ogg') {
      const m4a = transcodeToM4a(plain, { scratchDir });
      if (m4a) { plain = m4a; fileName = fileName.replace(/\.[^.]+$/, '') + '.m4a'; info = { type: 'audio/aac' }; }
      else if (!warnedVoice) { warnedVoice = true; warnings.push('Voice messages could not be converted to AAC (ffmpeg missing) - they stay Ogg/Opus and may not play on iOS.'); }
    } else if (voice && !convertVoice && info.type === 'audio/ogg' && !warnedVoice) {
      warnedVoice = true; warnings.push('Voice messages are not converted to AAC - they stay Ogg/Opus and may not play on iOS.');
    }
    const { name, blob, localKey, plainHash } = encryptBlob(plain);
    blobs.push({ name, blob: stash?.(blob) ?? blob }); // the browser version moves the bytes out of memory at once (see web/shims/fs.js)
    const locator = cat(
      enc.bytes(1, crypto.randomBytes(64)),
      enc.uint(3, plain.length, true),
      enc.bytes(9, localKey),
      enc.bytes(10, plainHash),
    );
    const pointer = cat(
      enc.str(4, info.type),
      enc.str(7, fileName),
      enc.uint(8, info.w), enc.uint(9, info.h),
      enc.msg(13, [locator]),
    );
    const isSticker = stickers === 'sticker' && (m.sticker ?? /-STICKER-/.test(m.file)) && /^image\/(webp|png)$/.test(info.type);
    if (isSticker) {
      // Same layout as a real sticker message in the test backup: packId, packKey, image data
      return enc.msg(13, [enc.msg(1, [enc.bytes(1, pack.id), enc.bytes(2, pack.key), enc.uint(3, stickerNo++), enc.msg(5, [pointer])])]);
    }
    const attachment = cat(
      enc.msg(1, [pointer]),
      voice ? enc.uint(2, 1) : null, // 1 = Sprachnachricht
      enc.bool(3, true),
      enc.bytes(4, crypto.randomBytes(16)),
    );
    return enc.msg(11, [m.text ? textBody(m.rich ?? m.text) : null, enc.msg(3, [attachment])]);
  };
  // Lets the importer know in advance (for the duplicate check) whether a file will become a contact card.
  body.kindOf = (m) => readCards(fsx, m.file) ? 'contact' : null;
  body.cardCount = (m) => readCards(fsx, m.file)?.length ?? 0;
  return { body, blobs, warnings };
}

/** Stand-in for a preview run: reports whether an attachment would be imported, but encrypts and writes nothing. */
export function createDryRunFactory(exportDir) {
  const fsx = openExport(exportDir);
  // A valid (empty) media message, so later jobs of the same preview can still read the frames they follow.
  const placeholder = enc.msg(11, [enc.msg(3, [enc.msg(1, [])])]);
  const contact = contactBody([{ given: 'x', family: '', phones: [], emails: [], organization: '' }]);
  const body = (m) => {
    if (!fsx.has(m.file)) return null;
    return readCards(fsx, m.file) ? contact : placeholder;
  };
  body.kindOf = (m) => (readCards(fsx, m.file) ? 'contact' : null);
  body.cardCount = (m) => readCards(fsx, m.file)?.length ?? 0;
  return { body, blobs: [], warnings: [] };
}
