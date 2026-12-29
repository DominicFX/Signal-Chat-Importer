// Page side of the browser version. The desktop user interface (ui/) talks to a local server with `fetch('/api/...')`.
// In the browser there is no server: this file answers those same calls by sending them to the worker (web/worker.js),
// and it adds what only a page can do: choose files and folders, read dropped folders, and save the result.
//
// Nothing is sent over the network. The page's Content-Security-Policy forbids any connection (connect-src 'none').
const PAGE_VERSION = typeof __SCI_VERSION__ === 'string' ? __SCI_VERSION__ : '';
const BASE = document.currentScript?.src || location.href; // the worker lies next to this script (the debug page lives in another folder)
// The version is in the address, so a browser that kept an older worker file does not use it; `bust` adds a time to be sure.
const workerUrl = (bust) => new URL(`worker.js${PAGE_VERSION ? `?v=${PAGE_VERSION}` : ''}${bust ? `${PAGE_VERSION ? '&' : '?'}t=${Date.now()}` : ''}`, BASE);
let worker, retried = false;
const say = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));
const waiting = new Map();
let nextId = 1;
let onProgress = null;
let onLocked = null;
let readyResolve; const ready = new Promise((r) => { readyResolve = r; });

function startWorker(bust) {
worker = new Worker(workerUrl(bust));
worker.onmessage = ({ data }) => {
  if (data.event === 'ready') {
    globalThis.SCI_WORKER_VERSION = data.version ?? null;
    if (PAGE_VERSION && data.version !== PAGE_VERSION && !retried) { // an old copy of the worker file came from the browser's memory: fetch it again
      retried = true;
      say('sci-log', { text: `WORKER: it is version ${data.version ?? 'unknown (older than 0.11.5)'} but the page is ${PAGE_VERSION}: the browser used an old copy, loading the worker again` });
      const old = worker; startWorker(true); old.terminate(); return;
    }
    if (PAGE_VERSION && data.version !== PAGE_VERSION) say('sci-log', { text: `WORKER: still version ${data.version ?? 'unknown'} instead of ${PAGE_VERSION} after loading it again` });
    else say('sci-log', { text: `worker: version ${data.version ?? 'not reported'}${retried ? ' (after an old copy was replaced)' : ''}` });
    return readyResolve();
  }
  if (data.event === 'progress') return onProgress?.(data.done, data.total);
  if (data.event === 'locked') return onLocked?.();
  if (data.event === 'log') return say('sci-log', { text: data.text, heap: data.heap });
  const w = waiting.get(data.id); if (!w) return;
  waiting.delete(data.id);
  data.ok ? w.resolve(data.result) : w.reject(Object.assign(new Error(data.error.error), data.error));
};
worker.onerror = (e) => {
  say('sci-log', { text: `WORKER ERROR: ${e.message || 'the worker stopped'} (${(e.filename || '').split('/').pop()}:${e.lineno}:${e.colno})` });
  for (const w of waiting.values()) w.reject(new Error(e.message || 'The worker stopped.')); waiting.clear();
};
worker.onmessageerror = () => say('sci-log', { text: 'WORKER: a message could not be read (messageerror)' });
}
startWorker(false);

const call = async (op, args = {}) => { await ready; return new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, { resolve, reject }); worker.postMessage({ id, op, ...args }); }); };

const reply = (status, obj) => new Response(typeof obj === 'string' ? obj : JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
const fail = (e) => reply(e?.notFound ? 404 : 400, { error: e?.message ?? String(e), code: e?.code, params: e?.params, name: e?.name, stack: e?.stack });

// ---------- choosing files and folders ----------
// The inputs exist from the start and are clicked synchronously from the user's click: browsers only allow it there.
function makeInput(attrs) {
  const i = document.createElement('input'); i.type = 'file'; i.hidden = true;
  for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v);
  document.body.append(i); return i;
}
const inputs = {};
document.addEventListener('DOMContentLoaded', () => {
  inputs.folder = makeInput({ webkitdirectory: '', multiple: '' });
  inputs.backupZip = makeInput({ accept: '.zip,application/zip' });
  inputs.zips = makeInput({ multiple: '' }); // any files: ZIPs, chat .txt files, or a chat .txt together with its photos and videos
});
/** Opens a chooser and resolves with the chosen files ([] when cancelled). Call it synchronously from a click. */
function choose(input) {
  return new Promise((resolve) => {
    input.value = '';
    input.onchange = () => resolve([...input.files]);
    input.oncancel = () => resolve([]);
    input.click();
  });
}
const relOf = (f) => f.webkitRelativePath || f.name;

/** Reads a dropped folder (a FileSystemEntry) into [{ path, file }]. */
async function readEntry(entry) {
  const out = [];
  const walk = async (e) => {
    if (e.isFile) { const file = await new Promise((res, rej) => e.file(res, rej)); out.push({ path: e.fullPath.replace(/^\//, ''), file }); return; }
    const reader = e.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const k of batch) await walk(k);
    }
  };
  await walk(entry);
  return out;
}

const label = (path, n) => ({ path, label: { name: path.split('/').pop(), files: n } });

/** The program needs about six times the size of an export as memory (measured), and a tab that runs out of it reloads silently: warn early. */
const BIG_BYTES = 250 * 1024 * 1024;
const noteSize = (bytes) => { if (bytes > (globalThis.SCI_BIG_BYTES ?? BIG_BYTES)) document.dispatchEvent(new CustomEvent('sci-big', { detail: { bytes } })); };
async function mountFolder(kind, files) {
  if (!files.length) return { path: null };
  if (kind === 'export') noteSize(files.reduce((a, f) => a + (f.file?.size ?? 0), 0));
  const r = await call('mount', { kind, files });
  return label(r.path, files.length);
}

// ---------- the API the user interface sees ----------
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (url.origin !== location.origin || !url.pathname.includes('/api/')) return nativeFetch(input, init);
  const p = url.pathname.slice(url.pathname.indexOf('/api/'));
  try {
    if (p === '/api/pick') {
      const { kind } = JSON.parse(init.body || '{}');
      if (kind === 'out') return reply(200, { path: '/out' });
      if (kind === 'backupZip') { const files = await choose(inputs.backupZip); return reply(200, await mountFolder('backup', files.map((file) => ({ path: file.name, file })))); }
      if (kind === 'backup') { const files = await choose(inputs.folder); return reply(200, await mountFolder('backup', files.map((file) => ({ path: relOf(file), file })))); }
      if (kind === 'exportFolder') { const files = await choose(inputs.folder); return reply(200, await mountFolder('export', files.map((file) => ({ path: relOf(file), file })))); }
      if (kind === 'exports') {
        const files = await choose(inputs.zips); const paths = [], ignored = [];
        say('sci-log', { text: `pick: the browser handed over ${files.length} file(s): ` + files.map((f) => `${f.type || 'no type'} ${(f.size / 1048576).toFixed(1)} MB`).join(', ') });
        const isZip = (f) => /\.zip$/i.test(f.name) || f.type === 'application/zip', isTxt = (f) => /\.txt$/i.test(f.name);
        const loose = files.filter((f) => !isZip(f));
        const txts = loose.filter(isTxt), media = loose.filter((f) => !isTxt(f));
        // One chat text file picked together with other files: the files are the media of that chat (the same as a folder export).
        const together = txts.length === 1 && media.length > 0;
        if (together) paths.push((await mountFolder('export', loose.map((f) => ({ path: isTxt(f) ? '_chat.txt' : f.name, file: f })))).path);
        for (const f of files) {
          if (together && !isZip(f)) continue;
          if (!isZip(f) && !isTxt(f)) { ignored.push(f.name); continue; }
          noteSize(f.size); paths.push((await call('upload', { name: f.name, file: f })).path);
        }
        say('sci-log', { text: `pick: ${paths.length} export(s) stored, ${ignored.length} file(s) not used` });
        return reply(200, { path: paths, ignored, count: files.length });
      }
      return reply(400, { error: 'Unknown choice.' });
    }
    if (p === '/api/upload') {
      const name = url.searchParams.get('name') || 'export.zip';
      noteSize(init.body?.size ?? 0);
      return reply(200, await call('upload', { name, file: init.body }));
    }
    return reply(200, await call('api', { path: p, body: JSON.parse(init.body || '{}') }));
  } catch (e) { return fail(e); }
};

// ---------- saving the result ----------
const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; }; // with the time: two saves on one day are not mixed up
async function saveZip(progress, partMb = 0) {
  onProgress = progress;
  try {
    say('sci-log', { text: `save: composing the ZIP (${partMb ? `parts of about ${partMb} MB` : 'one ZIP'})` });
    const blobs = await call('zip', { partBytes: partMb * 1_000_000 }); // one Blob, or several when parts were asked for
    say('sci-log', { text: `save: ${blobs.length} ZIP(s) composed, ${blobs.map((b) => (b.size / 1048576).toFixed(0) + ' MB').join(', ')}; handing them to the browser` });
    const day = stamp();
    const parts = blobs.map((blob, i) => ({ url: URL.createObjectURL(blob), size: blob.size, name: blobs.length > 1 ? `SignalBackups-${day}-part${i + 1}of${blobs.length}.zip` : `SignalBackups-${day}.zip` }));
    if (parts.length === 1) { // one file: saved at once; with parts the page offers one link per part (a browser only allows a download per tap)
      const a = document.createElement('a'); a.href = parts[0].url; a.download = parts[0].name; a.hidden = true;
      document.body.append(a); a.click(); setTimeout(() => a.remove(), 1000);
      say('sci-log', { text: 'save: the download was started' });
    }
    setTimeout(() => parts.forEach((p) => URL.revokeObjectURL(p.url)), 6 * 60 * 60 * 1000); // long enough for a slow save of a big file
    return { parts };
  } finally { onProgress = null; }
}
const canSaveFolder = typeof window.showDirectoryPicker === 'function';
async function saveFolder(progress) {
  const handle = await window.showDirectoryPicker({ mode: 'readwrite' }); // must run straight from the click
  onProgress = progress;
  try { await call('saveFolder', { handle }); return {}; } finally { onProgress = null; }
}

// Some browsers switch off the just-in-time compiler for JavaScript (GrapheneOS's browser by default, iPhone Lockdown Mode).
// The encryption here is JavaScript and then takes about 30 times as long (measured), so the page says so before anything starts.
function noAccelerator() {
  const limit = globalThis.SCI_SLOW_MS ?? 30; // with the compiler this loop takes a few milliseconds, without it far longer
  for (let run = 0; run < 3; run++) {
    const t = performance.now(); let x = 0;
    for (let i = 0; i < 3e6; i++) x = (x + i * 7) & 0xffff;
    if (performance.now() - t < limit && x >= 0) return false;
  }
  return true;
}

window.SCI_WEB = {
  noAccelerator: noAccelerator(),
  canSaveFolder, saveZip, saveFolder,
  dropFolder: async (entry, kind) => mountFolder(kind, await readEntry(entry)),
  zipBackup: async (file) => mountFolder('backup', [{ path: file.name, file }]),
  set onLocked(fn) { onLocked = fn; },
  wipe: () => call('wipe'),
};
document.documentElement.classList.add('web');
