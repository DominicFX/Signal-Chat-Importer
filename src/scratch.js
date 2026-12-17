// Temporary storage for files that arrive through the browser (a dropped export has no real path there).
//
//  - "memory": the bytes stay in RAM only.
//  - "encrypted": the bytes are spooled to a folder of the user's choice (for example on a drive that is encrypted
//    anyway), but always encrypted with a random key that exists only in this process' memory (AES-256-GCM in 64 KiB
//    chunks, each chunk bound to its position). Anything left behind after a crash is unreadable noise.
//
// Both can be read back with random access, so a ZIP is read in place and never has to be decrypted as a whole.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.js';

const CHUNK = 64 * 1024, TAG = 16, MAGIC = Buffer.from('SCI1'), HEADER = MAGIC.length + 4;

const nonce = (prefix, index) => { const n = Buffer.alloc(12); prefix.copy(n, 0); n.writeBigUInt64BE(BigInt(index), 4); return n; };
const aad = (index, last) => Buffer.from([last ? 1 : 0, ...Buffer.from(index.toString(16).padStart(16, '0'), 'hex')]);

/** Random-access reader for an encrypted scratch file; has the same interface as the ZIP byte sources. */
class EncryptedFileSource {
  constructor(file, key) {
    this.fd = fs.openSync(file, 'r'); this.key = key;
    const total = fs.fstatSync(this.fd).size;
    const head = Buffer.alloc(HEADER);
    if (total < HEADER + TAG || fs.readSync(this.fd, head, 0, HEADER, 0) !== HEADER || !head.subarray(0, 4).equals(MAGIC)) throw new Error('Scratch file is damaged');
    this.prefix = head.subarray(4);
    const body = total - HEADER, full = Math.floor(body / (CHUNK + TAG)), rest = body - full * (CHUNK + TAG);
    this.chunks = rest > 0 ? full + 1 : full;
    if (rest > 0 && rest < TAG) throw new Error('Scratch file is damaged');
    this.size = full * CHUNK + (rest > 0 ? rest - TAG : 0);
    // the last chunk (0 to 64 KiB) is always written and marked as last, so a file that was cut is detected below
    this.cache = new Map();
    this.verifyLast();
  }
  chunk(i) {
    const hit = this.cache.get(i);
    if (hit) { this.cache.delete(i); this.cache.set(i, hit); return hit; }
    const last = i === this.chunks - 1;
    const cl = last ? this.size - i * CHUNK + TAG : CHUNK + TAG;
    const buf = Buffer.alloc(cl);
    if (fs.readSync(this.fd, buf, 0, cl, HEADER + i * (CHUNK + TAG)) !== cl) throw new Error('Scratch file is damaged');
    const d = crypto.createDecipheriv('aes-256-gcm', this.key, nonce(this.prefix, i)); d.setAAD(aad(i, last)); d.setAuthTag(buf.subarray(cl - TAG));
    const plain = Buffer.concat([d.update(buf.subarray(0, cl - TAG)), d.final()]); // throws if changed or cut
    this.cache.set(i, plain);
    if (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value);
    return plain;
  }
  verifyLast() { if (this.chunks) this.chunk(this.chunks - 1); }
  read(off, len) {
    if (off < 0 || len < 0 || off + len > this.size) throw new Error('ZIP file is truncated or damaged');
    const out = Buffer.allocUnsafe(len);
    for (let pos = 0; pos < len;) {
      const i = Math.floor((off + pos) / CHUNK), c = this.chunk(i), at = off + pos - i * CHUNK, n = Math.min(len - pos, c.length - at);
      c.copy(out, pos, at, at + n); pos += n;
    }
    return out;
  }
  close() { if (this.fd !== null) { fs.closeSync(this.fd); this.fd = null; this.cache.clear(); } }
}

/** Holds uploaded files for one run of the program. */
export class ScratchStore {
  /** @param {{mode?: 'memory'|'encrypted', dir?: string|null, maxBytes?: number}} o */
  constructor({ mode = 'memory', dir = null, maxBytes = 8 * 1024 ** 3 } = {}) {
    this.mode = mode; this.maxBytes = maxBytes; this.items = new Map(); this.sources = new Set(); this.closed = new WeakSet();
    this.key = crypto.randomBytes(32);            // never written anywhere
    if (mode === 'encrypted') {
      if (!dir) throw new UserError('needScratchFolder');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      this.dir = fs.mkdtempSync(path.join(dir, 'sci-scratch-'));
    }
  }

  /** Stores a stream (an upload). Returns an opaque handle. */
  async put(stream) {
    const id = crypto.randomBytes(12).toString('hex');
    let size = 0;
    const limit = (n) => { size += n; if (size > this.maxBytes) throw new UserError('uploadTooLarge'); };
    if (this.mode === 'memory') {
      const parts = [];
      for await (const c of stream) { limit(c.length); parts.push(c); }
      this.items.set(id, { buf: Buffer.concat(parts) });
      return id;
    }
    const file = path.join(this.dir, `${id}.enc`);
    const prefix = crypto.randomBytes(4);
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      fs.writeSync(fd, Buffer.concat([MAGIC, prefix]));
      let pending = Buffer.alloc(0), index = 0;
      const seal = (plain, last) => {
        const c = crypto.createCipheriv('aes-256-gcm', this.key, nonce(prefix, index)); c.setAAD(aad(index, last));
        const out = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]); index++;
        fs.writeSync(fd, out);
      };
      for await (const c of stream) {
        limit(c.length);
        pending = pending.length ? Buffer.concat([pending, c]) : c;
        while (pending.length > CHUNK) { seal(pending.subarray(0, CHUNK), false); pending = pending.subarray(CHUNK); }
      }
      seal(pending, true); // 0 to 64 KiB, marked as the last chunk
      fs.fsyncSync(fd);
    } catch (e) { fs.closeSync(fd); fs.rmSync(file, { force: true }); throw e; }
    fs.closeSync(fd);
    this.items.set(id, { file });
    return id;
  }

  /** Registers a byte source that reads from somewhere else (the browser version: the chosen file itself). Nothing is copied. */
  putSource(src) {
    const id = crypto.randomBytes(12).toString('hex');
    this.items.set(id, { source: src });
    return id;
  }

  has(id) { return this.items.has(id); }

  /** A byte source (see zipfs.js) for a stored upload. */
  source(id) {
    const it = this.items.get(id);
    if (!it) throw new UserError('exportRemoved');
    if (it.source) { this.sources.add(it.source); return it.source; }
    const src = it.buf ? { buf: it.buf, size: it.buf.length, read: (o, l) => { if (o < 0 || l < 0 || o + l > it.buf.length) throw new Error('ZIP file is truncated or damaged'); return it.buf.subarray(o, o + l); }, close() {} } : new EncryptedFileSource(it.file, this.key);
    this.sources.add(src);
    return src;
  }

  drop(id) {
    const it = this.items.get(id);
    if (!it) return;
    if (it.file) fs.rmSync(it.file, { force: true });
    if (it.source) { this.closeOnce(it.source); this.sources.delete(it.source); }
    this.items.delete(id);
  }

  closeOnce(src) { if (!this.closed.has(src)) { this.closed.add(src); src.close(); } }

  /** Removes everything and forgets the key. */
  destroy() {
    for (const s of this.sources) this.closeOnce(s);
    this.sources.clear();
    for (const id of [...this.items.keys()]) this.drop(id);
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
    this.key.fill(0);
  }
}
