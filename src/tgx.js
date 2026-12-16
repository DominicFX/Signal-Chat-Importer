// Password-protected Telegram exports ("TGX1").
//
// Telegram's newer export is an HTML viewer ("Telegram Export.html") next to a "data" folder whose files only contain
// encrypted text. The scheme was read from the viewer script that is part of every such export (it must be able to open
// the file in a browser, so the script contains the whole algorithm):
//   key      PBKDF2-HMAC-SHA256(password as NFC text, salt, iterations) -> 32 bytes ("master")
//   keys     HMAC-SHA256(master, label || 0x01) with the labels "TGX1 encryption key" / "TGX1 authentication key"
//   check    HMAC(authKey, "TGX1 password check" || exportId) must equal kdf.check (tells a wrong password)
//   chunk    data/<id[0..2]>/<id>.<n>.js contains tgx("<id>", n, "<base64>"); bytes = counter(16) | ciphertext | tag(32);
//            tag = HMAC(authKey, "TGX1" || exportId(16) || id(8) || n as 32 bit big endian || last-chunk flag || counter | ciphertext)
//            plaintext = AES-256-CTR(encKey, counter) of the ciphertext
//   index    file `config.index` (JSON { v: 1, files: [[path, id, size, chunks], ...], entry }) lists every file
// Everything is decrypted in memory, file by file, when it is read: no decrypted copy is ever written to disk, and the
// password is not kept (only the derived keys, until close()).
import crypto from 'node:crypto';
import { UserError } from './errors.js';

const MAGIC = Buffer.from('TGX1');
const TAG = 32;
const HTML_NAME = 'Telegram Export.html';
const CONFIG_RE = /<script type="application\/json" id="tgx-config">([\s\S]*?)<\/script>/;

/** The encryption settings of an export file system, or null if it is not an encrypted Telegram export. */
export function readTgxConfig(root) {
  if (!root.has(HTML_NAME)) return null;
  let m;
  try { m = CONFIG_RE.exec(root.readText(HTML_NAME)); } catch { return null; }
  if (!m) return null;
  let c;
  try { c = JSON.parse(m[1]); } catch { return null; }
  const ok = c && c.format === 1 && c.cipher === 'AES-256-CTR+HMAC-SHA256' && c.kdf && typeof c.kdf.salt === 'string'
    && /^[0-9a-f]{64}$/.test(c.kdf.check ?? '') && Number.isInteger(c.kdf.iterations) && c.kdf.iterations >= 1 && c.kdf.iterations <= 10_000_000
    && /^[0-9a-f]{32}$/.test(c.export ?? '') && c.index && /^[0-9a-f]{16}$/.test(c.index.id ?? '') && c.index.chunks >= 1;
  return ok ? c : null;
}

const hmac = (key, ...parts) => crypto.createHmac('sha256', key).update(Buffer.concat(parts)).digest();
const eq = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

/**
 * An encrypted export as an export file system (same methods as ZipFS / DirFS). Locked until unlock(password) succeeds;
 * afterwards the decrypted files appear under their original names.
 */
export class TgxFS {
  constructor(root, config) {
    this.root = root; this.config = config;
    this.encKey = null; this.macKey = null; this.files = null; this.entry = null; this.prefix = '';
  }
  get encrypted() { return true; }
  get unlocked() { return this.files !== null; }
  get label() { return this.root.label; }

  /** Derive the keys and read the index. Throws exportPasswordWrong for a wrong password, exportPassword if none was given. */
  unlock(password) {
    if (this.unlocked) return;
    const pw = String(password ?? '').replace(/^\s+|\s+$/g, '');
    if (!pw) throw new UserError('exportPassword');
    const c = this.config;
    const master = crypto.pbkdf2Sync(Buffer.from(pw.normalize('NFC'), 'utf8'), Buffer.from(c.kdf.salt, 'base64'), c.kdf.iterations, 32, 'sha256');
    const expand = (label) => hmac(master, Buffer.from(label), Buffer.from([1]));
    const encKey = expand('TGX1 encryption key'), macKey = expand('TGX1 authentication key');
    master.fill(0);
    const exportId = Buffer.from(c.export, 'hex');
    const check = hmac(macKey, Buffer.from('TGX1 password check'), exportId);
    if (!eq(check, Buffer.from(c.kdf.check, 'hex'))) { encKey.fill(0); macKey.fill(0); throw new UserError('exportPasswordWrong'); }
    this.encKey = encKey; this.macKey = macKey; this.exportId = exportId;
    let index;
    try {
      index = JSON.parse(this.#readFile(c.index.id, c.index.chunks).toString('utf8'));
      if (!index || index.v !== 1 || !Array.isArray(index.files)) throw new Error('index');
    } catch (e) {
      this.lock();
      throw new UserError('exportDamaged', { detail: String(e.message ?? e) });
    }
    const files = new Map(); const nfc = new Map();
    for (const row of index.files) {
      if (!Array.isArray(row) || row.length < 4) continue;
      const [name, id, size, chunks] = row;
      if (typeof name !== 'string' || !/^[0-9a-f]{16}$/.test(id) || !(chunks >= 1) || name.includes('\0')) continue;
      const parts = name.replace(/\\/g, '/').split('/');
      if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || parts.includes('..')) continue; // never leave the export
      files.set(name, { id, size: Number(size), chunks: Number(chunks) });
      nfc.set(name.normalize('NFC'), name);
    }
    this.files = files; this.nfc = nfc; this.entry = typeof index.entry === 'string' ? index.entry : null;
  }

  /** Forget the keys and the file list. */
  lock() {
    this.encKey?.fill(0); this.macKey?.fill(0);
    this.encKey = this.macKey = this.files = this.nfc = null;
  }

  #chunk(id, n, isLast) {
    const file = `data/${id.slice(0, 2)}/${id}.${n}.js`;
    if (!this.root.has(file)) throw new UserError('exportDamaged', { detail: `missing ${file}` });
    const m = /tgx\("([0-9a-f]{16})",\s*(\d+),\s*"([A-Za-z0-9+/=_-]+)"\)/.exec(this.root.readText(file));
    if (!m || m[1] !== id || Number(m[2]) !== n) throw new UserError('exportDamaged', { detail: file });
    const bytes = Buffer.from(m[3], 'base64');
    if (bytes.length < 16 + TAG) throw new UserError('exportDamaged', { detail: file });
    const tagAt = bytes.length - TAG;
    const num = Buffer.alloc(4); num.writeUInt32BE(n);
    const signed = [MAGIC, this.exportId, Buffer.from(id, 'hex'), num, Buffer.from([isLast ? 1 : 0]), bytes.subarray(0, tagAt)];
    if (!eq(hmac(this.macKey, ...signed), bytes.subarray(tagAt)) || bytes.subarray(8, 16).some((b) => b !== 0)) {
      throw new UserError('exportDamaged', { detail: `authentication failed: ${file}` });
    }
    const d = crypto.createDecipheriv('aes-256-ctr', this.encKey, bytes.subarray(0, 16));
    return Buffer.concat([d.update(bytes.subarray(16, tagAt)), d.final()]);
  }
  #readFile(id, chunks) {
    const parts = [];
    for (let n = 0; n < chunks; n++) parts.push(this.#chunk(id, n, n === chunks - 1));
    return Buffer.concat(parts);
  }

  #need() { if (!this.unlocked) throw new UserError('exportPassword'); }
  names() { this.#need(); return [...this.files.keys()]; }
  resolve(name) {
    // Before unlocking the export looks like what it is: a viewer file and its data folder.
    if (!this.unlocked) return this.root.resolve(name);
    const n = String(name).replace(/\\/g, '/');
    if (this.files.has(n)) return n;
    return this.nfc.get(n.normalize('NFC')) ?? null;
  }
  has(name) { return this.resolve(name) !== null; }
  read(name) {
    const real = this.resolve(name);
    if (real === null) throw new Error(`File not found in the export: ${name}`);
    if (!this.unlocked) return this.root.read(real);
    const f = this.files.get(real);
    const out = this.#readFile(f.id, f.chunks);
    if (out.length !== f.size) throw new UserError('exportDamaged', { detail: `wrong size: ${real}` });
    return out;
  }
  readText(name) { return this.read(name).toString('utf8'); }
  subdirs() { return this.unlocked ? [...new Set(this.names().filter((n) => n.includes('/')).map((n) => n.split('/')[0]))] : []; }
  sub() { throw new Error('An encrypted export has no sub-folders to open'); }
  close() { this.lock(); } // the underlying ZIP is closed by whoever opened it
}
