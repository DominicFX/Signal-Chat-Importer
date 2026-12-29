// The browser version's engine. It runs in a Web Worker (so the page stays responsive) and uses the very same code
// as the desktop version (`src/`): the Node modules it needs (fs, crypto, zlib, ...) are replaced by small
// browser versions at build time (see web/shims/ and scripts/build-web.mjs).
//
// Nothing here ever talks to a network. Everything lives in this worker's memory until the tab is closed, the
// session is locked or the idle time is over; then the virtual file system is overwritten and forgotten.
import { createApi } from '../src/api.js';
import { __vfs, rmSync, mkdirSync } from 'node:fs';
import { zipParts, writeToDirectory } from './zipwriter.js';
import { ZipFS } from '../src/zipfs.js';
import { opusToM4a, webCodecsVoiceSupported } from '../src/voice.js';
let voiceSupported = null;
const voiceSupport = () => (voiceSupported ??= webCodecsVoiceSupported());

const BACKUP = '/backup', EXPORTS = '/exports', OUT = '/out';

const api = createApi({
  convertVoice: true,                  // no ffmpeg in the browser: the browser's own audio codecs (WebCodecs) convert Ogg/Opus to AAC, where it has an AAC encoder
  voiceConverter: (bytes) => voiceSupport().then((ok) => (ok ? opusToM4a(bytes) : null)),
  voiceSupport,
  light: true,                         // Signal's own validator is native code; every new attachment is verified instead
  maxUploadBytes: 3 * 1024 ** 3,
  idleMinutes: 15,
  stash: (bytes) => __vfs.stash(bytes),   // new attachments go to the browser's disk (OPFS) at once, where there is one
  stashStream: () => __vfs.stashStream(), // a big one is encrypted piece by piece and written to the arena as it is made
  onLock: () => { __vfs.wipe(); post({ event: 'locked' }); },
  log: (text) => post({ event: 'log', text: /^media:/.test(text) ? `${text} [browser disk ${(__vfs.arenaBytes() / 1048576).toFixed(0)} MB]` : text, heap: self.performance?.memory?.usedJSHeapSize }), // stages for the debug report (counts only)
});

const post = (m) => self.postMessage(m);
const json = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
const errorOf = (e) => ({ error: e?.message ?? String(e), code: e?.code, params: e?.params, notFound: !!e?.notFound, name: e?.name, stack: e?.stack });

/** An async iterable over a File's bytes (works in every browser, unlike `for await` over a ReadableStream). */
async function* chunks(file) {
  const r = file.stream().getReader();
  try { for (;;) { const { done, value } = await r.read(); if (done) return; yield value; } } finally { r.releaseLock(); }
}

/** A ZIP byte source (see src/zipfs.js) that reads slices of a File when asked. Needs a worker: FileReaderSync is synchronous. */
function blobSource(blob) {
  const reader = new FileReaderSync();
  let total = 0, logged = 0; // how much was read from the chosen file: the debug report shows it in steps of 100 MB
  const all = (globalThis.__readStats ??= { bytes: 0, calls: 0 }); // over all chosen files: the debug report shows what each step read
  return {
    size: blob.size,
    read(off, len) {
      if (off < 0 || len < 0 || off + len > blob.size) throw new Error('ZIP file is truncated or damaged');
      total += len; all.bytes += len; all.calls++;
      if (total - logged >= 100 * 1048576) { logged = total; post({ event: 'log', text: `read: ${(total / 1048576).toFixed(0)} MB read so far from a chosen file of ${(blob.size / 1048576).toFixed(0)} MB` }); }
      return Buffer.from(reader.readAsArrayBuffer(blob.slice(off, off + len)));
    },
    close() {},
  };
}

// Files of a Signal backup that the program reads completely must be loaded: the two small snapshot files and the
// file index. All other files (the old media, possibly gigabytes) are only referenced and copied by reference.
const mustLoad = (rel) => {
  const parts = rel.split('/'); const name = parts.at(-1), parent = parts.at(-2) ?? '';
  return /^signal-backup-/.test(parent) && (name === 'main' || name === 'metadata' || name === 'files');
};
const clean = (rel) => String(rel).split('/').filter((s) => s && s !== '.' && s !== '..').join('/');

let exportNo = 0;
let zipNo = 0;

/**
 * A backup packed into a ZIP (on a phone this is often the only way to hand a folder to the browser). It is not unpacked into
 * memory: a file that was stored without compression stays where it is, inside the chosen ZIP, and a compressed one is handed
 * to the browser's own file store as soon as it is unpacked.
 */
function mountZip(file) {
  const zip = ZipFS.fromSource(blobSource(file)), base = `${BACKUP}/zip-${++zipNo}`;
  const names = zip.names();
  if (!names.length) throw new Error('The folder is empty.');
  for (const name of names) {
    const rel = clean(name); if (!rel) continue;
    const at = `${base}/${rel}`, stored = mustLoad(rel) ? null : zip.storedRange(name);
    if (stored) __vfs.putBlob(at, file.slice(stored.offset, stored.offset + stored.length));
    else if (mustLoad(rel)) __vfs.putBytes(at, new Uint8Array(zip.read(name)));
    else __vfs.putBlob(at, new Blob([zip.read(name)]));
  }
  return { path: base };
}

const ops = {
  /** Calls one API route and returns its JSON text (so BigInt values survive). */
  async api({ path, body }) {
    const importing = path === '/api/import';
    if (importing) {
      rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true }); // a second run starts from a clean result
      post({ event: 'log', text: `memory: the virtual file system holds ${(__vfs.memBytes() / 1048576).toFixed(0)} MB` });
      post({ event: 'log', text: `storage: ${(await __vfs.arenaOpen()) ? 'new attachments go to the browser\'s disk (OPFS)' : 'no OPFS here, new attachments stay in memory'}` });
    }
    try { return json(await api.call(path, body)); } catch (e) { throw Object.assign(new Error(e.message), { payload: errorOf(e) }); }
    finally {
      if (importing) await __vfs.arenaClose();
      if (/^\/api\/(backup|exports\/add|plan|import)$/.test(path)) post({ event: 'log', text: `memory: after ${path}, the virtual file system holds ${(__vfs.memBytes() / 1048576).toFixed(0)} MB` });
    }
  },

  /** Stores a chosen ZIP in memory (like an upload in the desktop version) and returns its handle. */
  async upload({ name, file }) {
    // A chosen ZIP is read in place, piece by piece, when it is needed: it is not copied into memory (an export of several hundred MB
    // used to fill the tab's memory; on an iPhone Safari then reloaded the page). Without FileReaderSync the old way is the fallback.
    if (typeof FileReaderSync === 'function' && typeof Blob !== 'undefined' && file instanceof Blob) return { path: api.uploadSource(name, blobSource(file)) };
    return { path: await api.upload(name, chunks(file)) };
  },

  /** Puts the files of a chosen folder into the virtual file system and returns the folder's path there. */
  async mount({ kind, files }) {
    if (!files.length) throw new Error('The folder is empty.');
    if (kind === 'backup' && files.length === 1 && /\.zip$/i.test(files[0].path)) return mountZip(files[0].file);
    const base = kind === 'backup' ? BACKUP : `${EXPORTS}/${++exportNo}`;
    let root = null;
    for (const { path: rel0, file } of files) {
      const rel = clean(rel0); if (!rel) continue;
      root ??= rel.split('/')[0];
      const at = `${base}/${rel}`;
      if (kind === 'backup' && !mustLoad(rel)) __vfs.putBlob(at, file);
      else __vfs.putBytes(at, new Uint8Array(await file.arrayBuffer()));
    }
    return { path: `${base}/${root}` };
  },

  /** The finished backup as ZIP Blobs (stored, not compressed: the content is encrypted already); several if `partBytes` asks for parts. */
  async zip({ partBytes = 0 } = {}) {
    const files = __vfs.walk(`${OUT}/SignalBackups`);
    if (!files.length) throw new Error('There is nothing to save yet.');
    if (files.some((f) => !f.data && !f.blob)) throw new Error('Part of the result is not readable any more. Run the import again.');
    return zipParts(files, { partBytes, prefix: 'SignalBackups/', onProgress: (done, total) => post({ event: 'progress', done, total }) });
  },

  /** Writes the finished backup into a folder chosen with the browser's folder picker (Chrome, Edge). */
  async saveFolder({ handle }) {
    const files = __vfs.walk(`${OUT}/SignalBackups`);
    if (!files.length) throw new Error('There is nothing to save yet.');
    await writeToDirectory(handle, files, { prefix: 'SignalBackups/', onProgress: (done, total) => post({ event: 'progress', done, total }) });
    return {};
  },

  async lock() { api.lock('manual'); return {}; },
  async wipe() { api.destroy(); __vfs.wipe(); return {}; },
};

__vfs.arenaSweep().catch(() => {}); // leftovers of tabs that were closed or killed

self.onmessage = async ({ data }) => {
  const { id, op, ...args } = data;
  try {
    const fn = ops[op];
    if (!fn) throw new Error(`Unknown operation: ${op}`);
    post({ id, ok: true, result: await fn(args) });
  } catch (e) {
    post({ id, ok: false, error: e.payload ?? errorOf(e) });
  }
};
post({ event: 'ready', version: typeof __SCI_VERSION__ === 'string' ? __SCI_VERSION__ : null }); // the page compares it with its own version
