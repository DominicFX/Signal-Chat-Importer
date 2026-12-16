// Local server for the user interface. It listens on 127.0.0.1 only and is locked down:
//  - the start link carries a one-time token; opening it sets an HttpOnly, SameSite=Strict cookie and redirects to a
//    clean address, so the token does not stay in the browser history (and a second use of the link is refused),
//  - every request must carry that cookie plus a custom header, and a matching Origin / Sec-Fetch-Site,
//  - the page is served with a strict Content-Security-Policy (script and style only with a per-response nonce),
//  - nothing from the chat or the key is ever written to disk here; uploads go to the scratch store (RAM or encrypted),
//  - after a period of inactivity (or on request) the opened backup, the key and all loaded chats are wiped from memory.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { findSnapshots, extractZip } from './zip.js';
import { ScratchStore } from './scratch.js';
import { workDirKind } from './media.js';
import { ZipFS } from './zipfs.js';
import { inspectBackup, runJobs, prepareExport } from './pipeline.js';
import { describeExport } from './exports.js';
import { suggestTarget, suggestGroup, suggestMembers } from './matching.js';
import { SOURCES, getSource } from './sources/index.js';
import { UserError, checkTimeZone } from './errors.js';
import { safeFileName } from './text.js';

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const json = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true });

const MAX_JSON = 2 * 1024 * 1024;
const readPrefs = (p) => { try { return p ? JSON.parse(fs.readFileSync(p, 'utf8')) : {}; } catch { return {}; } };

export function createServer({ pickPath = null, prefsPath = null, idleMinutes = null, idleCheckMs = 5_000, maxUploadBytes = 8 * 1024 ** 3 } = {}) {
  const token = crypto.randomBytes(24).toString('hex');   // one-time start link
  const cookieSecret = crypto.randomBytes(32).toString('hex');
  let tokenUsed = false;
  let port = 0;
  let tmpRoot = null;               // only for an unpacked (still encrypted) Signal backup; created when needed
  let session = null;               // the opened Signal backup: { snapshotDir, k (derived keys), frames, summary } - memory only, the key text is not kept
  const exports = new Map();        // id -> { id, fileName, prep, info, loaded: Map(settings -> loaded) }
  const uploads = new Map();        // upload handle -> original file name
  let nextId = 1, busy = 0, lastActive = Date.now(), lockedWhy = null;

  // Privacy settings (not secret, remembered with the other preferences in the desktop app)
  const saved = readPrefs(prefsPath).privacy ?? {};
  const privacy = {
    idleMinutes: idleMinutes ?? (Number.isFinite(saved.idleMinutes) ? saved.idleMinutes : 15),
    scratchMode: saved.scratchMode === 'encrypted' && saved.scratchDir ? 'encrypted' : 'memory',
    scratchDir: saved.scratchDir ?? null,
    convertVoice: saved.convertVoice !== false,
  };
  const makeScratch = () => { try { return new ScratchStore({ mode: privacy.scratchMode, dir: privacy.scratchDir, maxBytes: maxUploadBytes }); } catch { return new ScratchStore({ mode: 'memory', maxBytes: maxUploadBytes }); } };
  let scratch = makeScratch();
  const oldScratch = [];            // stores that still back running exports after the setting changed
  const writePrefs = (prefs) => { fs.mkdirSync(path.dirname(prefsPath), { recursive: true, mode: 0o700 }); fs.writeFileSync(prefsPath, JSON.stringify(prefs), { mode: 0o600 }); };
  const getTmp = () => (tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), 'signal-chat-importer-ui-')));

  /** Wipes everything that came from the user's data from memory: backup, key, loaded chats, uploads. */
  const lock = (why) => {
    if (session) {
      session.k.metaKey?.fill?.(0); session.k.backupId?.fill?.(0);
      for (const f of session.frames) f.fill(0);
    }
    session = null;
    for (const e of exports.values()) e.prep.cleanup();
    exports.clear(); uploads.clear();
    scratch.destroy(); for (const s of oldScratch.splice(0)) s.destroy();
    scratch = makeScratch();
    if (tmpRoot) { rmrf(tmpRoot); tmpRoot = null; }
    lockedWhy = why;
  };
  const idleTimer = setInterval(() => {
    if (session && privacy.idleMinutes > 0 && !busy && Date.now() - lastActive > privacy.idleMinutes * 60_000) lock('idle');
  }, idleCheckMs);
  idleTimer.unref();

  const chatList = () => session.summary.chats.map((c) => ({
    chatId: c.chatId, type: c.recipient?.type ?? 'other', name: c.recipient?.name ?? '?', e164: c.recipient?.e164 ?? null, messageCount: c.messageCount,
    members: c.recipient?.members?.map((m) => ({ id: m.id, name: m.name, e164: m.e164 })),
  }));

  const view = (e) => {
    if (!e.info) return { id: e.id, fileName: e.fileName, needsPassword: true }; // a password-protected export that is not unlocked yet
    const sug = !session ? null : e.info.isGroup ? suggestGroup(e.info.groupName ?? e.info.title, session.summary.chats)
      : suggestTarget({ phones: e.info.phones, names: e.info.names }, session.summary.chats);
    return {
      id: e.id, fileName: e.fileName, ...e.info,
      suggestion: sug ? { chatId: sug.chatId, reason: sug.reason, label: sug.label, detail: sug.detail ?? null } : null,
      defaults: { name: e.info.title, phone: e.info.phones[0] ?? '' },
    };
  };

  /** Load (and cache) an export with the user's current "who am I" and time-zone settings. */
  const loadFor = (e, me, tz) => {
    const k = `${me ?? ''}|${tz ?? ''}`;
    if (!e.loaded.has(k)) e.loaded.set(k, e.prep.source.load(e.prep.dir, { me: me || null, timeZone: checkTimeZone(tz || 'Europe/Berlin') }));
    return e.loaded.get(k);
  };

  /** Read the export and describe it. The password is only used here to derive keys; it is not kept. */
  const describe = (e, tz, password) => {
    const zone = checkTimeZone(tz || 'Europe/Berlin');
    const { info, loaded } = describeExport(e.prep.source, e.prep.dir, e.fileName, { timeZone: zone, password });
    e.info = info; e.loaded = new Map([[`|${tz || ''}`, loaded]]);
  };
  const addExport = async (p, tz) => {
    const fileName = p.startsWith('upload:') ? (uploads.get(p) ?? 'export.zip') : path.basename(p);
    const prep = await prepareExport(p.startsWith('upload:') ? { zipSource: scratch.source(p.slice(7)) } : p, 'auto');
    const e = { id: String(nextId++), fileName, prep, info: null, loaded: new Map() };
    try { describe(e, tz, null); } catch (err) {
      if (err.code !== 'exportPassword') { prep.cleanup(); throw err; } // a protected export waits for its password in the list
    }
    exports.set(e.id, e);
    return e;
  };
  const unlocked = (e) => { if (!e?.info) throw new UserError(e ? 'exportPassword' : 'exportNotFound'); return e; };

  /** A dropped path may be an export (ZIP or folder) or a folder that contains several export ZIPs. */
  const expandPath = (p) => {
    if (typeof p === 'string' && p.startsWith('upload:')) { if (!uploads.has(p)) throw new UserError('exportRemoved'); return [p]; }
    const abs = path.resolve(p);
    if (!fs.existsSync(abs)) throw new UserError('notFound', { path: abs });
    if (fs.statSync(abs).isDirectory() && !SOURCES.some((s) => (s.markers ?? [s.marker]).some((m) => fs.existsSync(path.join(abs, m))))) {
      const zips = fs.readdirSync(abs).filter((f) => f.toLowerCase().endsWith('.zip')).map((f) => path.join(abs, f));
      if (zips.length) return zips;
    }
    return [abs];
  };

  const toJobs = (jobs) => jobs.filter((j) => j.include !== false).map((j) => {
    const e = exports.get(String(j.id));
    if (!e) throw new UserError('exportRemoved');
    unlocked(e);
    const me = j.me || e.info.me || null;
    return {
      label: e.info.title, exportDir: e.prep.dir, source: e.prep.source, me, timeZone: j.tz || undefined, stickers: j.stickers || undefined,
      loaded: loadFor(e, me, j.tz), target: j.target.mode === 'existing' ? { mode: 'existing', chatId: BigInt(j.target.chatId), mapping: j.target.mapping } : j.target,
    };
  });

  const handlers = {
    async '/api/pick'({ kind }) {
      if (!pickPath) throw new UserError('pickerUnavailable');
      return { path: await pickPath(kind) };
    },
    async '/api/backup'({ path: p, key }) {
      if (!p || !key) throw new UserError('needBackupAndKey');
      const upload = typeof p === 'string' && p.startsWith('upload:');
      let root = upload ? p : path.resolve(p);
      if (upload || root.toLowerCase().endsWith('.zip')) { // a zipped backup (still encrypted): unpack once into a private temp folder
        const dest = path.join(getTmp(), 'backup'); rmrf(dest); fs.mkdirSync(dest);
        if (upload) { const z = ZipFS.fromSource(scratch.source(p.slice(7))); await extractZip(z, dest); } else await extractZip(root, dest);
        root = dest;
      }
      const snaps = findSnapshots(root);
      if (!snaps.length) throw new UserError('noBackupFound');
      const snapshotDir = snaps[snaps.length - 1];
      const { k, frames, summary } = inspectBackup(snapshotDir, key);
      session = { snapshotDir, k, frames, summary }; lockedWhy = null;
      return { snapshot: path.basename(snapshotDir), snapshots: snaps.length, chats: chatList(), exports: [...exports.values()].map(view) };
    },
    async '/api/exports/add'({ paths, tz }) {
      const added = [], failed = [];
      for (const p of paths ?? []) {
        let list; try { list = expandPath(p); } catch (e) { failed.push({ path: path.basename(p), error: e.message, code: e.code, params: e.params }); continue; }
        for (const q of list) {
          try { added.push(view(await addExport(q, tz))); } catch (e) { failed.push({ path: path.basename(q), error: e.message, code: e.code, params: e.params }); }
        }
      }
      return { added, failed };
    },
    async '/api/exports/remove'({ id }) {
      const e = exports.get(String(id));
      if (e) { e.prep.cleanup(); exports.delete(e.id); }
      return {};
    },
    async '/api/exports/unlock'({ id, password, tz }) {
      const e = exports.get(String(id));
      if (!e) throw new UserError('exportNotFound');
      if (!e.info) describe(e, tz, password); // wrong password: stays locked, the card asks again
      return view(e);
    },
    async '/api/exports/settings'({ id, me, tz }) {
      const e = unlocked(exports.get(String(id)));
      const { info } = describeExport(e.prep.source, e.prep.dir, e.fileName, { me: me || null, timeZone: checkTimeZone(tz || 'Europe/Berlin') });
      return { counts: info.counts, firstTs: info.firstTs, lastTs: info.lastTs, me: info.me, warnings: info.warnings };
    },
    async '/api/exports/members'({ id, chatId, me }) {
      const e = exports.get(String(id));
      const chat = session?.summary.chats.find((c) => c.chatId === BigInt(chatId));
      if (!e || !chat) throw new UserError('groupNotFound');
      unlocked(e);
      const senders = e.info.senders.filter((n) => n !== (me || e.info.me));
      return { suggestions: suggestMembers(senders, chat.recipient?.members ?? []) };
    },
    // Interface language and time zone are remembered between runs (desktop app only; the browser version starts from the computer's settings).
    async '/api/prefs'() {
      const { lang, tz } = readPrefs(prefsPath);
      return { ...(lang ? { lang } : {}), ...(tz ? { tz } : {}) };
    },
    async '/api/prefs/set'({ lang, tz }) {
      if (!prefsPath) return {};
      const prefs = readPrefs(prefsPath);
      if (typeof lang === 'string' && /^[a-z]{2,3}$/.test(lang)) prefs.lang = lang;
      if (tz) prefs.tz = checkTimeZone(tz);
      writePrefs(prefs);
      return {};
    },
    // Privacy: what is kept where, and when the program forgets. Nothing here is secret.
    async '/api/privacy'() {
      return { ...privacy, voiceTemp: workDirKind(privacy.scratchMode === 'encrypted' ? privacy.scratchDir : null), open: !!session, locked: lockedWhy };
    },
    async '/api/privacy/set'(b) {
      if (b.idleMinutes !== undefined) { const n = Number(b.idleMinutes); if (Number.isFinite(n) && n >= 0 && n <= 24 * 60) privacy.idleMinutes = n; }
      if (typeof b.convertVoice === 'boolean') privacy.convertVoice = b.convertVoice;
      if (b.scratchMode === 'memory' || b.scratchMode === 'encrypted') {
        const dir = b.scratchMode === 'encrypted' ? path.resolve(String(b.scratchDir ?? privacy.scratchDir ?? '')) : privacy.scratchDir;
        if (b.scratchMode === 'encrypted' && !(b.scratchDir || privacy.scratchDir)) throw new UserError('needScratchFolder');
        if (b.scratchMode !== privacy.scratchMode || (b.scratchMode === 'encrypted' && dir !== privacy.scratchDir)) {
          const next = new ScratchStore({ mode: b.scratchMode, dir: b.scratchMode === 'encrypted' ? dir : null, maxBytes: maxUploadBytes }); // throws on a bad folder
          oldScratch.push(scratch); scratch = next;
          privacy.scratchMode = b.scratchMode; privacy.scratchDir = b.scratchMode === 'encrypted' ? dir : privacy.scratchDir;
        }
      }
      if (prefsPath) { const prefs = readPrefs(prefsPath); prefs.privacy = { ...privacy }; writePrefs(prefs); }
      return { ...privacy };
    },
    /** Wipes the opened backup, the key and everything loaded from memory right now. */
    async '/api/lock'() { lock('manual'); return {}; },
    async '/api/ping'() { return {}; },
    async '/api/status'() { return { open: !!session, locked: lockedWhy, idleMinutes: privacy.idleMinutes }; },
    async '/api/plan'({ jobs }) {
      if (!session) throw new UserError('openBackupFirst');
      return runJobs({ snapshotDir: session.snapshotDir, session, jobs: toJobs(jobs), outDir: null });
    },
    async '/api/import'({ jobs, outPath }) {
      if (!session) throw new UserError('openBackupFirst');
      if (!outPath) throw new UserError('needOutputFolder');
      return runJobs({ snapshotDir: session.snapshotDir, session, jobs: toJobs(jobs), outDir: path.resolve(outPath), convertVoice: privacy.convertVoice, scratchDir: privacy.scratchMode === 'encrypted' ? privacy.scratchDir : null });
    },
  };

  const eq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const hasCookie = (req) => (req.headers.cookie ?? '').split(/;\s*/).some((c) => c.startsWith('sci=') && eq(c.slice(4), cookieSecret));
  const SECURITY_HEADERS = {
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  };
  const send = (res, status, body, type = 'text/plain; charset=utf-8', extra = {}) => res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type, ...extra }).end(body);
  const sendJson = (res, status, v) => send(res, status, json(v), 'application/json');
  const err = (e) => ({ error: e.message, code: e.code, params: e.params });

  const server = http.createServer(async (req, res) => {
    try {
      // Only requests addressed to exactly this server count (also protects against DNS rebinding).
      if ((req.headers.host ?? '') !== `127.0.0.1:${port}`) return send(res, 403, 'Forbidden');
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      const origin = `http://127.0.0.1:${port}`;

      if (req.method === 'GET' && url.pathname === '/') {
        const t = url.searchParams.get('t');
        if (t !== null) { // the start link: valid once; it sets the cookie and moves on to a clean address
          if (tokenUsed || !eq(t, token)) return send(res, 403, 'This link was already used or is wrong. Restart the program to get a new one.');
          tokenUsed = true;
          return send(res, 303, '', 'text/plain', { location: '/', 'set-cookie': `sci=${cookieSecret}; HttpOnly; SameSite=Strict; Path=/` });
        }
        if (!hasCookie(req)) return send(res, 403, 'Forbidden');
        const nonce = crypto.randomBytes(16).toString('base64');
        const read = (f) => fs.readFileSync(path.join(uiDir, f), 'utf8');
        // flags and translations are part of the page itself (one document, no extra requests)
        const html = read('index.html').replace('/*__FLAGS__*/', () => read('flags.js')).replace('/*__I18N__*/', () => read('i18n.js'))
          .replace('__PICKER__', String(!!pickPath)).replace(/<(script|style)>/g, `<$1 nonce="${nonce}">`);
        return send(res, 200, html, 'text/html; charset=utf-8', {
          'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        });
      }

      // Everything else is an API call: cookie, custom header, same origin.
      const site = req.headers['sec-fetch-site'];
      const fromHere = hasCookie(req) && req.headers['x-requested-with'] === 'sci' && req.method === 'POST'
        && (req.headers.origin === undefined || req.headers.origin === origin) && (site === undefined || site === 'same-origin');
      if (!fromHere) return send(res, 404, 'Not found');
      if (url.pathname !== '/api/status') lastActive = Date.now(); // the status poll must not keep the session alive

      if (url.pathname === '/api/upload') {
        // Browser fallback: a dropped export is streamed into the scratch store (RAM, or encrypted) - never a plain temp file.
        try {
          const name = safeFileName(url.searchParams.get('name'));
          const id = await scratch.put(req);
          const handle = `upload:${id}`;
          uploads.set(handle, name);
          return sendJson(res, 200, { path: handle });
        } catch (e) { return sendJson(res, 400, err(e)); }
      }
      const handler = handlers[url.pathname];
      if (!handler) return send(res, 404, 'Not found');
      let body = '', size = 0;
      for await (const c of req) { size += c.length; if (size > MAX_JSON) return send(res, 413, 'Too large'); body += c; }
      const heavy = url.pathname === '/api/plan' || url.pathname === '/api/import' || url.pathname === '/api/backup';
      if (heavy) busy++;
      try { return sendJson(res, 200, await handler(JSON.parse(body || '{}'))); }
      catch (e) { return sendJson(res, 400, err(e)); }
      finally { if (heavy) { busy--; lastActive = Date.now(); } }
    } catch (e) { try { send(res, 500, 'Error'); } catch { /* connection gone */ } }
  });

  return {
    token,
    start: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(`http://127.0.0.1:${port}/?t=${token}`); })),
    lock,
    stop: () => { clearInterval(idleTimer); server.close(); server.closeAllConnections?.(); lock(null); scratch.destroy(); },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = createServer();
  s.start().then((u) => console.log(`UI running at:\n${u}\nOpen this link once in your browser (it works a single time). Press Ctrl+C to quit.`));
  process.on('SIGINT', () => { s.stop(); process.exit(0); });
}
