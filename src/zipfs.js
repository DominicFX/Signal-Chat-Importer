// Reads chat exports without extracting anything to disk.
//
// A chat export is a ZIP or a folder. Both are opened as an "export file system" with the same few methods, so the
// rest of the program never needs a plain copy of the chat or its media on disk:
//   names()            all file names (forward slashes, relative to the root)
//   resolve(name)      the real name of a file, or null (also finds a name written with different Unicode
//                      normalization; refuses names that point outside the export)
//   has(name), read(name) -> Buffer, readText(name) -> string
//   subdirs(), sub(dir)  top-level folders / a view rooted in one of them
//   close()
//
// The ZIP reader is synchronous and small on purpose (stored and deflate entries, ZIP64, AES encrypted entries), and it distrusts the file:
// every offset and size is checked, an entry can never expand beyond the size it declares, the CRC is verified,
// and absolute or "../" names are never offered.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import buffer from 'node:buffer';
import crypto from 'node:crypto';
import { UserError } from './errors.js';

/**
 * ZIP file names have no reliable encoding. Chat exports from iPhones store UTF-8 names without setting the UTF-8
 * flag, and reading those as the old DOS code page garbles every non-ASCII name (the chat then points to files
 * that "do not exist"). So: flag set -> UTF-8; otherwise UTF-8 if the bytes are valid UTF-8; otherwise Latin-1.
 */
export function decodeZipName(raw, flags = 0) {
  if (flags & 0x800) return raw.toString('utf8');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return raw.toString('latin1'); }
}

export const ZIP_LIMITS = {
  maxEntries: 200_000,
  maxEntryBytes: Math.min(buffer.constants.MAX_LENGTH, 2 * 1024 ** 3),
  bombRatio: 1000,           // an entry above `bombMinBytes` that expands by more than this is refused
  bombMinBytes: 64 * 1024 ** 2,
};

class FdSource {
  constructor(fd, size) { this.fd = fd; this.size = size; }
  read(off, len) {
    if (off < 0 || len < 0 || off + len > this.size) throw new Error('ZIP file is truncated or damaged');
    const b = Buffer.allocUnsafe(len);
    for (let got = 0; got < len;) {
      const n = fs.readSync(this.fd, b, got, len - got, off + got);
      if (!n) throw new Error('ZIP file is truncated or damaged');
      got += n;
    }
    return b;
  }
  close() { if (this.fd !== null) { fs.closeSync(this.fd); this.fd = null; } }
}

class BufferSource {
  constructor(buf) { this.buf = buf; this.size = buf.length; }
  read(off, len) {
    if (off < 0 || len < 0 || off + len > this.size) throw new Error('ZIP file is truncated or damaged');
    return this.buf.subarray(off, off + len);
  }
  close() { this.buf = null; }
}

/** A password-protected ZIP entry in the WinZip AES format ("method 99"), which Threema uses for its chat export. */
const AES_METHOD = 99;
const AES_STRENGTH = { 1: { key: 16, salt: 8 }, 2: { key: 24, salt: 12 }, 3: { key: 32, salt: 16 } };

function aesKeys(password, salt, strength) {
  const n = AES_STRENGTH[strength].key;
  const k = crypto.pbkdf2Sync(password, salt, 1000, 2 * n + 2, 'sha1');
  return { enc: k.subarray(0, n), mac: k.subarray(n, 2 * n), verify: k.subarray(2 * n) };
}

/** AES in counter mode with the counter of this format (little endian, starting at 1), which is not the one of 'aes-256-ctr'. */
function aesCtr(key, data) {
  const ecb = crypto.createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
  ecb.setAutoPadding(false);
  const out = Buffer.from(data), piece = 1 << 20;
  const counters = Buffer.alloc(piece);
  for (let off = 0, block = 1; off < out.length; off += piece) {
    const len = Math.min(piece, out.length - off), blocks = Math.ceil(len / 16);
    for (let i = 0; i < blocks; i++, block++) counters.writeUInt32LE(block, i * 16);
    const stream = ecb.update(counters.subarray(0, blocks * 16));
    for (let i = 0; i < len; i++) out[off + i] ^= stream[i];
  }
  return out;
}

const num = (big) => {
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP file is damaged (size too large)');
  return Number(big);
};

/** A ZIP name is only usable if it stays inside the export: no absolute paths, no drive letters, no "..". */
export function safeEntryName(raw) {
  if (raw.includes('\0')) return null;
  const n = raw.replace(/\\/g, '/');
  if (n.startsWith('/') || /^[A-Za-z]:/.test(n)) return null;
  const parts = n.split('/').filter((p) => p !== '' && p !== '.');
  if (!parts.length || parts.includes('..')) return null;
  return parts.join('/');
}

function readCentralDirectory(src) {
  const tailLen = Math.min(src.size, 22 + 0xffff);
  const tail = src.read(src.size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a ZIP file (end of central directory not found)');
  let count = tail.readUInt16LE(eocd + 10), cdSize = tail.readUInt32LE(eocd + 12), cdOff = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) { // ZIP64
    const locAt = src.size - tailLen + eocd - 20;
    const loc = locAt >= 0 ? src.read(locAt, 20) : null;
    if (!loc || loc.readUInt32LE(0) !== 0x07064b50) throw new Error('ZIP64 end of central directory not found');
    const z = src.read(num(loc.readBigUInt64LE(8)), 56);
    if (z.readUInt32LE(0) !== 0x06064b50) throw new Error('ZIP64 end of central directory is damaged');
    count = num(z.readBigUInt64LE(32)); cdSize = num(z.readBigUInt64LE(40)); cdOff = num(z.readBigUInt64LE(48));
  }
  if (count > ZIP_LIMITS.maxEntries) throw new Error(`ZIP file has too many entries (${count})`);
  if (cdOff + cdSize > src.size) throw new Error('ZIP file is truncated or damaged');
  const cd = src.read(cdOff, cdSize);
  const entries = [];
  for (let p = 0, i = 0; i < count; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP central directory is damaged');
    const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10), crc = cd.readUInt32LE(p + 16);
    let comp = cd.readUInt32LE(p + 20), size = cd.readUInt32LE(p + 24), local = cd.readUInt32LE(p + 42);
    const nl = cd.readUInt16LE(p + 28), el = cd.readUInt16LE(p + 30), cl = cd.readUInt16LE(p + 32);
    if (p + 46 + nl + el + cl > cd.length) throw new Error('ZIP central directory is damaged');
    const rawName = cd.subarray(p + 46, p + 46 + nl);
    const extra = cd.subarray(p + 46 + nl, p + 46 + nl + el);
    let aes = null;
    for (let q = 0; q + 4 <= extra.length;) { // ZIP64 extra field: only the fields that are 0xFFFFFFFF are present
      const id = extra.readUInt16LE(q), len = extra.readUInt16LE(q + 2);
      if (id === 0x9901 && method === AES_METHOD && len >= 7 && q + 11 <= extra.length) {
        aes = { version: extra.readUInt16LE(q + 4), strength: extra[q + 8], method: extra.readUInt16LE(q + 9) };
      }
      if (id === 0x0001) {
        let r = q + 4;
        const take = () => { const v = num(extra.readBigUInt64LE(r)); r += 8; return v; };
        if (size === 0xffffffff) size = take();
        if (comp === 0xffffffff) comp = take();
        if (local === 0xffffffff) local = take();
      }
      q += 4 + len;
    }
    p += 46 + nl + el + cl;
    const name = decodeZipName(rawName, flags);
    if (name.endsWith('/')) continue; // folder entry
    entries.push({ name, flags, method, crc, comp, size, local, aes });
  }
  return entries;
}

/** A ZIP opened for reading. Use ZipFS.open(path) or ZipFS.fromBuffer(buf). */
export class ZipFS {
  constructor(src, prefix = '', shared = null) {
    this.src = src; this.prefix = prefix;
    if (shared) { this.files = shared.files; this.nfc = shared.nfc; this.skipped = shared.skipped; this.lockState = shared.lockState; return; }
    this.files = new Map(); this.nfc = new Map(); this.skipped = []; this.lockState = { password: null };
    for (const e of readCentralDirectory(src)) {
      const safe = safeEntryName(e.name);
      if (!safe) { this.skipped.push(e.name); continue; }
      if (safe.startsWith('__MACOSX/')) continue;
      if (this.files.has(safe)) continue; // the first entry of a name wins
      this.files.set(safe, e);
      if (!this.nfc.has(safe.normalize('NFC'))) this.nfc.set(safe.normalize('NFC'), safe);
    }
  }
  static open(file) {
    const fd = fs.openSync(file, 'r');
    try { return new ZipFS(new FdSource(fd, fs.fstatSync(fd).size)); } catch (e) { fs.closeSync(fd); throw e; }
  }
  static fromBuffer(buf) { return new ZipFS(new BufferSource(buf)); }
  /** @param {{size: number, read: Function, close: Function}} src any byte source with random access */
  static fromSource(src) { return new ZipFS(src); }

  get label() { return this.prefix || '(ZIP)'; }
  /** True if any file in the archive needs a password. The names of the files can be read without it. */
  get encrypted() { return [...this.files.values()].some((e) => e.method === AES_METHOD); }
  get unlocked() { return this.lockState.password !== null; }
  /** Check the password and keep it until lock(): every file has its own salt, so it is needed again for each one. */
  unlock(password) {
    if (this.unlocked) return; // the export is read again (other settings, the import itself) without asking again
    const pw = Buffer.from(String(password ?? ''), 'utf8');
    if (!pw.length) throw new UserError('exportPassword');
    const e = [...this.files.values()].find((x) => x.method === AES_METHOD);
    if (!e) return;
    if (!AES_STRENGTH[e.aes?.strength]) throw new UserError('exportDamaged', { detail: `unknown encryption: ${e.name}` });
    const n = AES_STRENGTH[e.aes.strength].salt, head = this.src.read(this.#start(e), n + 2);
    if (!aesKeys(pw, head.subarray(0, n), e.aes.strength).verify.equals(head.subarray(n, n + 2))) { pw.fill(0); throw new UserError('exportPasswordWrong'); }
    this.lockState.password = pw;
  }
  lock() { this.lockState.password?.fill(0); this.lockState.password = null; }
  names() { return [...this.files.keys()].filter((n) => n.startsWith(this.prefix)).map((n) => n.slice(this.prefix.length)); }
  resolve(name) {
    const safe = safeEntryName(path.posix.normalize(String(name).replace(/\\/g, '/')));
    if (!safe) return null;
    const full = this.prefix + safe;
    if (this.files.has(full)) return safe;
    const hit = this.nfc.get(full.normalize('NFC'));
    return hit && hit.startsWith(this.prefix) ? hit.slice(this.prefix.length) : null;
  }
  has(name) { return this.resolve(name) !== null; }
  /** Size of a file when unpacked (0 if there is none): lets the importer say what it is about to read. */
  sizeOf(name) { const real = this.resolve(name); return real === null ? 0 : this.files.get(this.prefix + real).size; }
  read(name) {
    const real = this.resolve(name);
    if (real === null) throw new Error(`File not found in the export: ${name}`);
    return this.#extract(this.files.get(this.prefix + real));
  }
  readText(name) { return this.read(name).toString('utf8'); }
  subdirs() { return [...new Set(this.names().filter((n) => n.includes('/')).map((n) => n.split('/')[0]))]; }
  sub(dir) { return new ZipFS(this.src, `${this.prefix}${dir}/`, this); }
  close() { this.lock(); this.src.close(); }

  /**
   * Hands a file over in pieces, in order, so a big one never has to be in memory as a whole. Every check of read() applies (size limits,
   * bomb ratio, size and CRC at the end). A stored file is cut into pieces as it is read. A compressed one is unpacked piece by piece where the
   * runtime can do that (the browser build can); elsewhere it is unpacked whole and then cut.
   */
  stream(name, onPiece, piece = 4 * 1048576, timing = null) {
    const real = this.resolve(name);
    if (real === null) throw new Error(`File not found in the export: ${name}`);
    const e = this.files.get(this.prefix + real);
    if (e.method === AES_METHOD) { const whole = this.#extract(e); for (let off = 0; off < whole.length; off += piece) onPiece(whole.subarray(off, off + piece)); return; }
    const dataAt = this.#check(e);
    let crc = 0, total = 0;
    // `timing` ({ readMs, crcMs, inflateMs }, optional) is filled with where the time of this call went: the debug report shows it
    const now = () => globalThis.performance?.now?.() ?? Date.now();
    const read = (off, len) => { if (!timing) return this.src.read(dataAt + off, len); const t = now(); const b = this.src.read(dataAt + off, len); timing.readMs += now() - t; return b; };
    const emit = (b) => {
      total += b.length; if (total > e.size) throw new Error(`ZIP entry has the wrong size: ${e.name}`);
      const t = timing ? now() : 0; crc = zlib.crc32(b, crc) >>> 0; if (timing) timing.crcMs += now() - t;
      onPiece(b);
    };
    if (e.method === 0) for (let off = 0; off < e.comp; off += piece) emit(read(off, Math.min(piece, e.comp - off)));
    else if (typeof zlib.inflateRawStream === 'function') {
      const inf = zlib.inflateRawStream(emit);
      if (!e.comp) inf.push(Buffer.alloc(0), true);
      for (let off = 0; off < e.comp; off += piece) { const b = read(off, Math.min(piece, e.comp - off)), t = timing ? now() : 0; inf.push(b, off + piece >= e.comp); if (timing) timing.inflateMs += now() - t; }
    } else { const whole = this.#extract(e); for (let off = 0; off < whole.length; off += piece) emit(whole.subarray(off, off + piece)); return; }
    if (total !== e.size) throw new Error(`ZIP entry has the wrong size: ${e.name}`);
    if (e.size > 0 && crc !== e.crc) throw new Error(`ZIP entry is damaged (checksum): ${e.name}`);
  }

  /**
   * A piece of a STORED file (not compressed), for looking at a few bytes without reading the rest: null if the file is compressed
   * (it can only be read from the start) or the piece is outside it. No checksum is checked: this is for probing, a real read checks it.
   */
  readRange(name, off, len) {
    const real = this.resolve(name);
    const e = real === null ? null : this.files.get(this.prefix + real);
    if (!e || e.method !== 0 || off < 0 || len < 0 || off + len > e.comp) return null;
    return this.src.read(this.#check(e) + off, len);
  }

  /** Where the bytes of a STORED file lie in the archive ({ offset, length }), so that they can be used without copying; null if compressed. */
  storedRange(name) {
    const real = this.resolve(name);
    const e = real === null ? null : this.files.get(this.prefix + real);
    return e && e.method === 0 ? { offset: this.#check(e), length: e.comp } : null;
  }

  /** The checks that come before any byte of an entry is read; returns where its data starts. */
  #check(e) {
    const method = e.method === AES_METHOD ? e.aes?.method : e.method;
    if (e.flags & 1 && !(e.method === AES_METHOD && AES_STRENGTH[e.aes?.strength])) throw new Error(`Encrypted ZIP entries of this kind are not supported: ${e.name}`);
    if (method !== 0 && method !== 8) throw new Error(`Unsupported ZIP compression method ${e.method}: ${e.name}`);
    if (e.size > ZIP_LIMITS.maxEntryBytes) throw new Error(`ZIP entry is too large: ${e.name}`);
    if (e.size > ZIP_LIMITS.bombMinBytes && e.size / Math.max(1, e.comp) > ZIP_LIMITS.bombRatio) throw new Error(`ZIP entry expands suspiciously (possible ZIP bomb): ${e.name}`);
    return this.#start(e);
  }

  /** Where the data of an entry starts. */
  #start(e) {
    const head = this.src.read(e.local, 30);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('ZIP local header is damaged');
    return e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  }

  #extract(e) {
    const dataAt = this.#check(e);
    let raw = this.src.read(dataAt, e.comp), method = e.method;
    if (method === AES_METHOD) { raw = this.#decrypt(e, raw); method = e.aes.method; }
    const out = method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) });
    if (out.length !== e.size) throw new Error(`ZIP entry has the wrong size: ${e.name}`);
    // the newer variant of the encrypted format (AE-2) stores no checksum: its signature, checked above, covers the content
    if (e.size > 0 && e.aes?.version !== 2 && (zlib.crc32(out) >>> 0) !== e.crc) throw new Error(`ZIP entry is damaged (checksum): ${e.name}`);
    return out;
  }

  /** salt | 2 bytes to check the password | encrypted data | 10 bytes of HMAC-SHA1 over the encrypted data. */
  #decrypt(e, raw) {
    if (!this.unlocked) throw new UserError('exportPassword');
    const n = AES_STRENGTH[e.aes.strength].salt;
    if (raw.length < n + 12) throw new Error(`ZIP entry is damaged (too short): ${e.name}`);
    const keys = aesKeys(this.lockState.password, raw.subarray(0, n), e.aes.strength);
    if (!keys.verify.equals(raw.subarray(n, n + 2))) throw new UserError('exportPasswordWrong');
    const body = raw.subarray(n + 2, raw.length - 10);
    const mac = crypto.createHmac('sha1', keys.mac).update(body).digest().subarray(0, 10);
    if (!crypto.timingSafeEqual(mac, raw.subarray(raw.length - 10))) throw new Error(`ZIP entry is damaged (signature): ${e.name}`);
    return aesCtr(keys.enc, body);
  }
}

/** A folder opened as an export. Names that point outside of it are refused. */
export class DirFS {
  constructor(root) { this.root = path.resolve(root); }
  get label() { return this.root; }
  #inside(p) { return p === this.root || p.startsWith(this.root + path.sep); }
  names() {
    const out = [];
    const walk = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(d, e.name), `${rel}${e.name}/`); else if (e.isFile()) out.push(rel + e.name);
      }
    };
    walk(this.root, '');
    return out;
  }
  /** The file a name points to, with symlinks followed: a link inside the folder that points out of it is not part of the export (a real test read /etc/hosts this way). */
  #stays(rel) {
    if (rel === null) return null;
    try {
      this.realRoot ??= fs.realpathSync(this.root);
      const real = fs.realpathSync(path.join(this.root, rel));
      return real === this.realRoot || real.startsWith(this.realRoot + path.sep) ? rel : null;
    } catch (e) { return e instanceof TypeError ? rel : null; } // no realpath (the browser's folders): the name check above is all there is
  }
  resolve(name) { return this.#stays(this.#resolveName(name)); }
  #resolveName(name) {
    const direct = path.resolve(this.root, String(name));
    if (direct === this.root || !this.#inside(direct)) return null;
    const rel = (p) => path.relative(this.root, p).split(path.sep).join('/');
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return rel(direct);
    const parent = path.dirname(direct);
    if (!fs.existsSync(parent)) return null;
    const want = path.basename(direct).normalize('NFC');
    const hit = fs.readdirSync(parent).find((f) => f.normalize('NFC') === want);
    return hit && fs.statSync(path.join(parent, hit)).isFile() ? rel(path.join(parent, hit)) : null;
  }
  sizeOf(name) { const r = this.resolve(name); try { return r === null ? 0 : fs.statSync(path.join(this.root, r)).size; } catch { return 0; } }
  /** Hands a file over in pieces (see ZipFS.stream). Where the file cannot be read piece by piece (the browser's folders) it comes whole, cut into pieces. */
  stream(name, onPiece, piece = 4 * 1048576) {
    const real = this.resolve(name);
    if (real === null) throw new Error(`File not found in the export: ${name}`);
    let fd = null;
    try { fd = fs.openSync(path.join(this.root, real), 'r'); } catch { fd = null; }
    if (fd === null) { const whole = fs.readFileSync(path.join(this.root, real)); for (let off = 0; off < whole.length; off += piece) onPiece(whole.subarray(off, off + piece)); return; }
    try {
      for (let pos = 0; ;) { const buf = Buffer.allocUnsafe(piece), n = fs.readSync(fd, buf, 0, piece, pos); if (!n) break; onPiece(buf.subarray(0, n)); pos += n; }
    } finally { fs.closeSync(fd); }
  }
  has(name) { return this.resolve(name) !== null; }
  /** A piece of a file, for looking at a few bytes without reading the rest (see ZipFS.readRange); null if it is outside the file. */
  readRange(name, off, len) {
    const real = this.resolve(name);
    if (real === null || off < 0 || len < 0) return null;
    let fd = null;
    try {
      fd = fs.openSync(path.join(this.root, real), 'r');
      const buf = Buffer.alloc(len), n = fs.readSync(fd, buf, 0, len, off);
      return n === len ? buf : null;
    } catch { return null; } finally { if (fd !== null) fs.closeSync(fd); }
  }
  read(name) {
    const real = this.resolve(name);
    if (real === null) throw new Error(`File not found in the export: ${name}`);
    return fs.readFileSync(path.join(this.root, real));
  }
  readText(name) { return this.read(name).toString('utf8'); }
  subdirs() { return fs.readdirSync(this.root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); }
  sub(dir) { return new DirFS(path.join(this.root, dir)); }
  close() {}
}

/**
 * A single chat text file as an export ("WhatsApp Chat with X.txt", or _chat.txt without the ZIP around it): an export without
 * media. It shows up as the one file `_chat.txt`, which is what the WhatsApp source looks for, whatever the file is called.
 */
export class TextFS {
  constructor(src, name = '_chat.txt') { this.src = src; this.name = name; }
  static open(file) { const fd = fs.openSync(file, 'r'); try { return new TextFS(new FdSource(fd, fs.fstatSync(fd).size)); } catch (e) { fs.closeSync(fd); throw e; } }
  static fromSource(src) { return new TextFS(src); }
  get label() { return '(text file)'; }
  names() { return [this.name]; }
  resolve(name) { return String(name).normalize('NFC') === this.name ? this.name : null; }
  sizeOf(name) { return this.resolve(name) === null ? 0 : this.src.size; }
  has(name) { return this.resolve(name) !== null; }
  read(name) {
    if (this.resolve(name) === null) throw new Error(`File not found in the export: ${name}`);
    return Buffer.from(this.src.read(0, this.src.size));
  }
  readText(name) { return this.read(name).toString('utf8'); }
  stream(name, onPiece, piece = 4 * 1048576) {
    if (this.resolve(name) === null) throw new Error(`File not found in the export: ${name}`);
    for (let off = 0; off < this.src.size; off += piece) onPiece(this.src.read(off, Math.min(piece, this.src.size - off)));
  }
  subdirs() { return []; }
  sub() { return this; }
  close() { this.src.close?.(); }
}

/** A chosen file is a ZIP (it starts with "PK") or else a chat text file. */
export function openSourceExport(src) {
  const head = src.size >= 2 ? Buffer.from(src.read(0, 2)) : Buffer.alloc(0);
  return head[0] === 0x50 && head[1] === 0x4b ? ZipFS.fromSource(src) : TextFS.fromSource(src);
}

/** Opens an export given as a path (folder or .zip). Export file systems pass through unchanged. */
export function openExport(x) {
  if (x instanceof ZipFS || x instanceof DirFS) return x;
  if (x && typeof x === 'object' && typeof x.resolve === 'function' && typeof x.read === 'function') return x; // any export file system (e.g. an unlocked encrypted export)
  const abs = path.resolve(String(x));
  if (fs.statSync(abs).isDirectory()) return new DirFS(abs);
  const fd = fs.openSync(abs, 'r'), head = Buffer.alloc(2);
  try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
  return head[0] === 0x50 && head[1] === 0x4b ? ZipFS.open(abs) : TextFS.open(abs); // a ZIP, or a single chat text file
}
