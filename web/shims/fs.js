// `node:fs` for the browser build: a virtual file system in memory.
//  - Small files (main, metadata, new attachments, chat exports) are held as bytes.
//  - The old media files of a Signal backup can be hundreds of megabytes. They are only *referenced* (as File objects
//    chosen by the user) and are never read into memory: the program just copies them from the old backup to the new
//    one, which here means pointing at the same File. They are read once, when the result is saved.
import { Buffer } from 'buffer';
import path from './path.js';

const err = (code, msg, p) => Object.assign(new Error(`${code}: ${msg}, '${p}'`), { code, path: p });
const root = () => ({ dir: true, kids: new Map() });
let tree = root();

const split = (p) => path.resolve(String(p)).split('/').filter(Boolean);
function find(p) { let n = tree; for (const s of split(p)) { if (!n.dir || !n.kids.has(s)) return null; n = n.kids.get(s); } return n; }
function ensureDir(p) {
  let n = tree;
  for (const s of split(p)) {
    if (!n.kids.has(s)) n.kids.set(s, root());
    n = n.kids.get(s);
    if (!n.dir) throw err('ENOTDIR', 'not a directory', p);
  }
  return n;
}
const parentOf = (p, create) => {
  const parts = split(p); const name = parts.pop();
  let n = tree;
  for (const s of parts) { if (!n.kids.has(s)) { if (!create) throw err('ENOENT', 'no such file or directory', p); n.kids.set(s, root()); } n = n.kids.get(s); if (!n.dir) throw err('ENOTDIR', 'not a directory', p); }
  return [n, name];
};
const size = (n) => (n.data ? n.data.length : n.blob ? n.blob.size : 0);
const asBytes = (d) => (typeof d === 'string' ? Buffer.from(d, 'utf8') : d instanceof Uint8Array ? d : Buffer.from(d));

export const existsSync = (p) => find(p) !== null;
export function readFileSync(p, opt) {
  const n = find(p);
  if (!n) throw err('ENOENT', 'no such file or directory', p);
  if (n.dir) throw err('EISDIR', 'illegal operation on a directory', p);
  if (!n.data) throw err('EBUSY', 'this file is only referenced, not loaded (browser version)', p);
  const buf = Buffer.from(n.data.buffer, n.data.byteOffset, n.data.byteLength);
  const enc = typeof opt === 'string' ? opt : opt?.encoding;
  return enc ? buf.toString(enc) : buf;
}
export function writeFileSync(p, data) { const [dir, name] = parentOf(p, false); dir.kids.set(name, { dir: false, data: asBytes(data), blob: null }); }
export function mkdirSync(p, opt) { if (opt?.recursive) return void ensureDir(p); const [dir, name] = parentOf(p, false); if (dir.kids.has(name)) throw err('EEXIST', 'file already exists', p); dir.kids.set(name, root()); }
export function readdirSync(p, opt) {
  const n = find(p);
  if (!n) throw err('ENOENT', 'no such file or directory', p);
  if (!n.dir) throw err('ENOTDIR', 'not a directory', p);
  const names = [...n.kids.keys()].sort();
  return opt?.withFileTypes ? names.map((name) => ({ name, isDirectory: () => n.kids.get(name).dir, isFile: () => !n.kids.get(name).dir })) : names;
}
export function statSync(p) {
  const n = find(p);
  if (!n) throw err('ENOENT', 'no such file or directory', p);
  return { isDirectory: () => n.dir, isFile: () => !n.dir, size: n.dir ? 0 : size(n), mtimeMs: 0 };
}
export function copyFileSync(src, dst) {
  const n = find(src);
  if (!n || n.dir) throw err('ENOENT', 'no such file', src);
  const [dir, name] = parentOf(dst, false);
  dir.kids.set(name, { dir: false, data: n.data, blob: n.blob }); // same bytes or same File: nothing is duplicated
}
export function rmSync(p, opt) {
  const parts = split(p); if (!parts.length) { tree = root(); return; }
  let n = tree; for (const s of parts.slice(0, -1)) { n = n.kids.get(s); if (!n?.dir) { if (opt?.force) return; throw err('ENOENT', 'no such file', p); } }
  const last = parts.at(-1);
  if (!n.kids.has(last)) { if (opt?.force) return; throw err('ENOENT', 'no such file', p); }
  n.kids.delete(last);
}
export function mkdtempSync(prefix) { const p = prefix + Math.random().toString(36).slice(2, 8); ensureDir(p); return p; }
export const chmodSync = () => {};
export const accessSync = (p) => { if (!find(p)) throw err('ENOENT', 'no such file or directory', p); };
export const constants = { COPYFILE_FICLONE: 2, F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1 };

// A small read-only file-descriptor layer (the ZIP reader can open files by path).
const fds = new Map(); let nextFd = 10;
export function openSync(p) { const n = find(p); if (!n || n.dir || !n.data) throw err('ENOENT', 'no such file or not loaded', p); fds.set(nextFd, n); return nextFd++; }
export function readSync(fd, buf, off, len, pos) { const n = fds.get(fd); const end = Math.min(n.data.length, pos + len); const c = Math.max(0, end - pos); buf.set(n.data.subarray(pos, pos + c), off); return c; }
export const fstatSync = (fd) => ({ size: fds.get(fd).data.length });
export const closeSync = (fd) => { fds.delete(fd); };
export const writeSync = () => { throw new Error('writeSync is not available in the browser version'); };
export const fsyncSync = () => {};

/** Used by the browser runtime (not part of node:fs). */
export const __vfs = {
  /** A file whose bytes are held in memory. */
  putBytes(p, bytes) { const [dir, name] = parentOf(p, true); dir.kids.set(name, { dir: false, data: asBytes(bytes), blob: null }); },
  /** A file that is only referenced (a File/Blob chosen by the user): its bytes are not read now. */
  putBlob(p, blob) { const [dir, name] = parentOf(p, true); dir.kids.set(name, { dir: false, data: null, blob }); },
  /** Every file below a folder as { path (relative, "/"), size, data|null, blob|null }, in a stable order. */
  walk(p) {
    const out = []; const base = find(p);
    if (!base?.dir) return out;
    const go = (n, rel) => { for (const name of [...n.kids.keys()].sort()) { const k = n.kids.get(name); const r = rel ? `${rel}/${name}` : name; if (k.dir) go(k, r); else out.push({ path: r, size: size(k), data: k.data, blob: k.blob }); } };
    go(base, '');
    return out;
  },
  /** Forget everything (also overwrites the byte arrays that held the user's data). */
  wipe() { const zero = (n) => { if (n.dir) n.kids.forEach(zero); else n.data?.fill?.(0); }; zero(tree); tree = root(); fds.clear(); },
};

export default { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, copyFileSync, rmSync, mkdtempSync, chmodSync, accessSync, constants, openSync, readSync, fstatSync, closeSync, writeSync, fsyncSync };
