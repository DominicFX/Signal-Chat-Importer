// `node:fs` for the browser build: a virtual file system in memory.
//  - Small files (main, metadata, new attachments, chat exports) are held as bytes.
//  - The old media files of a Signal backup can be hundreds of megabytes. They are only *referenced* (as File objects
//    chosen by the user) and are never read into memory: the program just copies them from the old backup to the new
//    one, which here means pointing at the same File. They are read once, when the result is saved.
//  - The NEW attachments (encrypted) can be just as big. In a browser that has the origin-private file system (OPFS) they are written into one
//    file there as soon as they are made (the "arena"), and the virtual file only remembers where they are. The memory stays small; the
//    result is put together from slices of that file when it is saved. Without OPFS they are held in memory like before.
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
const size = (n) => (n.data ? n.data.length : n.ref ? n.ref.length : n.blob ? n.blob.size : 0);
/** Where a new attachment lives in the arena (OPFS file). Passed to writeFileSync instead of the bytes. */
class ArenaRef { constructor(arena, off, length) { this.arena = arena; this.off = off; this.length = length; } }
let arena = null; // { name, dir, fileHandle, handle (sync access handle; null once closed), size, file (a File of the finished arena) }
const opfsRoot = async () => { try { return (await globalThis.navigator?.storage?.getDirectory?.()) ?? null; } catch { return null; } };
const ARENA = 'sci-arena-';
const asBytes = (d) => (typeof d === 'string' ? Buffer.from(d, 'utf8') : d instanceof Uint8Array ? d : Buffer.from(d));

export const existsSync = (p) => find(p) !== null;
export function readFileSync(p, opt) {
  const n = find(p);
  if (!n) throw err('ENOENT', 'no such file or directory', p);
  if (n.dir) throw err('EISDIR', 'illegal operation on a directory', p);
  if (n.ref) { // a new attachment kept in the arena: read it back (the check after writing does)
    if (!n.ref.arena.handle) throw err('EBUSY', 'the arena is closed', p);
    const out = Buffer.alloc(n.ref.length); n.ref.arena.handle.read(out, { at: n.ref.off });
    const e2 = typeof opt === 'string' ? opt : opt?.encoding; return e2 ? out.toString(e2) : out;
  }
  if (!n.data) throw err('EBUSY', 'this file is only referenced, not loaded (browser version)', p);
  const buf = Buffer.from(n.data.buffer, n.data.byteOffset, n.data.byteLength);
  const enc = typeof opt === 'string' ? opt : opt?.encoding;
  return enc ? buf.toString(enc) : buf;
}
export function writeFileSync(p, data) {
  const [dir, name] = parentOf(p, false);
  dir.kids.set(name, data instanceof ArenaRef ? { dir: false, data: null, blob: null, ref: data } : { dir: false, data: asBytes(data), blob: null });
}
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
  dir.kids.set(name, { dir: false, data: n.data, blob: n.blob, ref: n.ref }); // same bytes, same File or same place in the arena: nothing is duplicated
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
export function openSync(p) { const n = find(p); if (!n || n.dir || !(n.data || n.ref)) throw err('ENOENT', 'no such file or not loaded', p); fds.set(nextFd, n); return nextFd++; }
export function readSync(fd, buf, off, len, pos) {
  const n = fds.get(fd);
  if (n.ref) { // a new attachment in the arena: read the piece straight from the browser's disk
    if (!n.ref.arena.handle) throw err('EBUSY', 'the arena is closed', '');
    const c = Math.max(0, Math.min(n.ref.length, pos + len) - pos);
    if (c) n.ref.arena.handle.read(buf.subarray(off, off + c), { at: n.ref.off + pos });
    return c;
  }
  const end = Math.min(n.data.length, pos + len); const c = Math.max(0, end - pos); buf.set(n.data.subarray(pos, pos + c), off); return c;
}
export const fstatSync = (fd) => { const n = fds.get(fd); return { size: n.ref ? n.ref.length : n.data.length }; };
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
    const go = (n, rel) => { for (const name of [...n.kids.keys()].sort()) { const k = n.kids.get(name); const r = rel ? `${rel}/${name}` : name; if (k.dir) go(k, r); else out.push({ path: r, size: size(k), data: k.data, blob: k.blob ?? (k.ref?.arena.file ? k.ref.arena.file.slice(k.ref.off, k.ref.off + k.ref.length) : null) }); } };
    go(base, '');
    return out;
  },
  /** Starts a new arena (an OPFS file) for the attachments of the coming run. Resolves false if the browser cannot do it: nothing changes then. */
  async arenaOpen() {
    await this.arenaDrop();
    const dir = await opfsRoot(); if (!dir) return false;
    let name = null;
    try {
      name = `${ARENA}${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const fileHandle = await dir.getFileHandle(name, { create: true });
      if (typeof fileHandle.createSyncAccessHandle !== 'function') throw new Error('no sync access handle');
      const handle = await fileHandle.createSyncAccessHandle();
      handle.truncate(0);
      arena = { name, dir, fileHandle, handle, size: 0, file: null };
      // While this tab lives it holds a lock under the file's name: another tab (or a later visit) can tell a leftover file from one in use.
      globalThis.navigator?.locks?.request?.(name, () => new Promise(() => {}))?.catch?.(() => {});
      return true;
    } catch { arena = null; if (name) await dir.removeEntry(name).catch(() => {}); return false; }
  },
  /** Bytes the virtual file system holds in memory (files that are only referenced or live in the arena do not count). For the debug report. */
  memBytes() { let n = 0; const go = (d) => { for (const k of d.kids.values()) { if (k.dir) go(k); else n += k.data?.length ?? 0; } }; go(tree); return n; },
  /**
   * A way to write ONE new attachment into the arena piece by piece (null when there is no arena). write() appends, finish() returns the
   * stand-in for writeFileSync, abort() takes back what was written. A write that does not fit (disk full) throws.
   */
  stashStream() {
    const a = arena; if (!a?.handle) return null;
    const start = a.size; let at = start;
    return {
      write(bytes) {
        let n; try { n = a.handle.write(bytes, { at }); } catch (e) { throw new Error(`The browser's storage is full or not writable (${e?.name ?? 'error'}). Free some space or import fewer files at once.`); }
        if (n !== bytes.length) throw new Error("The browser's storage is full. Free some space or import fewer files at once.");
        at += n; a.size = at;
      },
      finish() { return new ArenaRef(a, start, at - start); },
      abort() { try { a.handle.truncate(start); } catch { /* the arena is dropped with the run anyway */ } a.size = start; },
    };
  },
  /** Bytes written to the arena so far (0 when there is none). */
  arenaBytes() { return arena?.size ?? 0; },
  /** Moves the encrypted bytes of one attachment into the arena. Returns a stand-in for writeFileSync, or null (no arena, disk full): keep the bytes. */
  stash(bytes) {
    if (!arena?.handle) return null;
    try {
      const at = arena.size, n = arena.handle.write(bytes, { at });
      if (n !== bytes.length) { arena.handle.truncate(at); return null; }
      arena.size = at + n;
      return new ArenaRef(arena, at, n);
    } catch { return null; }
  },
  /** The run is over: finish the file so that slices of it can be read later (to save the result). */
  async arenaClose() {
    const a = arena; if (!a?.handle) return;
    try { a.handle.flush(); a.handle.close(); a.handle = null; a.file = await a.fileHandle.getFile(); } catch { a.handle = null; }
  },
  /** Deletes the arena file. */
  async arenaDrop() {
    const a = arena; arena = null; if (!a) return;
    try { a.handle?.close(); } catch { /* already closed */ }
    try { await a.dir.removeEntry(a.name); } catch { /* the browser deletes it with the site data in the end */ }
  },
  /** Deletes arenas that no live tab holds (left behind by a tab that was closed or killed). */
  async arenaSweep() {
    const dir = await opfsRoot(); if (!dir || !globalThis.navigator?.locks?.request) return 0;
    let gone = 0;
    try {
      const names = []; for await (const name of dir.keys()) if (name.startsWith(ARENA)) names.push(name);
      for (const name of names) {
        if (arena?.name === name) continue;
        await navigator.locks.request(name, { ifAvailable: true }, async (lock) => { if (lock) { try { await dir.removeEntry(name); gone++; } catch { /* in use */ } } });
      }
    } catch { /* not supported here */ }
    return gone;
  },
  /** Forget everything (also overwrites the byte arrays that held the user's data). */
  wipe() { const zero = (n) => { if (n.dir) n.kids.forEach(zero); else n.data?.fill?.(0); }; zero(tree); tree = root(); fds.clear(); this.arenaDrop(); },
};

export default { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, copyFileSync, rmSync, mkdtempSync, chmodSync, accessSync, constants, openSync, readSync, fstatSync, closeSync, writeSync, fsyncSync };
