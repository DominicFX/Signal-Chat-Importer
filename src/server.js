// Local server for the user interface. It listens on 127.0.0.1 only and requires a random token,
// so no other web page or program can abuse it.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { findSnapshots, extractZip } from './zip.js';
import { inspectBackup, runJobs, prepareExport } from './pipeline.js';
import { describeExport } from './exports.js';
import { suggestTarget, suggestGroup, suggestMembers } from './matching.js';
import { SOURCES, getSource } from './sources/index.js';
import { UserError, checkTimeZone } from './errors.js';
import { safeFileName } from './text.js';

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const json = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true });

export function createServer({ pickPath = null, prefsPath = null } = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  let port = 0;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-chat-importer-ui-'));
  let session = null;               // the opened Signal backup (kept in memory only)
  const exports = new Map();        // id -> { id, fileName, prep, info, loaded: Map(settings -> loaded) }
  let nextId = 1;

  const chatList = () => session.summary.chats.map((c) => ({
    chatId: c.chatId, type: c.recipient?.type ?? 'other', name: c.recipient?.name ?? '?', e164: c.recipient?.e164 ?? null, messageCount: c.messageCount,
    members: c.recipient?.members?.map((m) => ({ id: m.id, name: m.name, e164: m.e164 })),
  }));

  const view = (e) => {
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

  const addExport = async (p, tz) => {
    const fileName = path.basename(p);
    const prep = await prepareExport(p, 'auto');
    const zone = checkTimeZone(tz || 'Europe/Berlin');
    const { info, loaded } = describeExport(prep.source, prep.dir, fileName, { timeZone: zone });
    const e = { id: String(nextId++), fileName, prep, info, loaded: new Map([[`|${tz || ''}`, loaded]]) };
    exports.set(e.id, e);
    return e;
  };

  /** A dropped path may be an export (ZIP or folder) or a folder that contains several export ZIPs. */
  const expandPath = (p) => {
    const abs = path.resolve(p);
    if (!fs.existsSync(abs)) throw new UserError('notFound', { path: abs });
    if (fs.statSync(abs).isDirectory() && !SOURCES.some((s) => fs.existsSync(path.join(abs, s.marker)))) {
      const zips = fs.readdirSync(abs).filter((f) => f.toLowerCase().endsWith('.zip')).map((f) => path.join(abs, f));
      if (zips.length) return zips;
    }
    return [abs];
  };

  const toJobs = (jobs) => jobs.filter((j) => j.include !== false).map((j) => {
    const e = exports.get(String(j.id));
    if (!e) throw new UserError('exportRemoved');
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
      let root = path.resolve(p);
      if (root.toLowerCase().endsWith('.zip')) { // a zipped backup: unpack once into the temp folder
        const dest = path.join(tmpRoot, 'backup'); rmrf(dest); fs.mkdirSync(dest);
        await extractZip(root, dest); root = dest;
      }
      const snaps = findSnapshots(root);
      if (!snaps.length) throw new UserError('noBackupFound');
      const snapshotDir = snaps[snaps.length - 1];
      const { k, frames, summary } = inspectBackup(snapshotDir, key);
      session = { snapshotDir, key, k, frames, summary };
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
    async '/api/exports/settings'({ id, me, tz }) {
      const e = exports.get(String(id));
      if (!e) throw new UserError('exportNotFound');
      const { info } = describeExport(e.prep.source, e.prep.dir, e.fileName, { me: me || null, timeZone: checkTimeZone(tz || 'Europe/Berlin') });
      return { counts: info.counts, firstTs: info.firstTs, lastTs: info.lastTs, me: info.me, warnings: info.warnings };
    },
    async '/api/exports/members'({ id, chatId, me }) {
      const e = exports.get(String(id));
      const chat = session?.summary.chats.find((c) => c.chatId === BigInt(chatId));
      if (!e || !chat) throw new UserError('groupNotFound');
      const senders = e.info.senders.filter((n) => n !== (me || e.info.me));
      return { suggestions: suggestMembers(senders, chat.recipient?.members ?? []) };
    },
    // Interface language and time zone are remembered between runs (desktop app only; the browser version starts from the computer's settings).
    async '/api/prefs'() {
      try { return prefsPath ? JSON.parse(fs.readFileSync(prefsPath, 'utf8')) : {}; } catch { return {}; }
    },
    async '/api/prefs/set'({ lang, tz }) {
      if (!prefsPath) return {};
      let prefs = {}; try { prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')); } catch { /* first time */ }
      if (typeof lang === 'string' && /^[a-z]{2,3}$/.test(lang)) prefs.lang = lang;
      if (tz) prefs.tz = checkTimeZone(tz);
      fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
      fs.writeFileSync(prefsPath, JSON.stringify(prefs));
      return {};
    },
    async '/api/plan'({ jobs }) {
      if (!session) throw new UserError('openBackupFirst');
      return runJobs({ snapshotDir: session.snapshotDir, key: session.key, session, jobs: toJobs(jobs), outDir: null });
    },
    async '/api/import'({ jobs, outPath }) {
      if (!session) throw new UserError('openBackupFirst');
      if (!outPath) throw new UserError('needOutputFolder');
      return runJobs({ snapshotDir: session.snapshotDir, key: session.key, session, jobs: toJobs(jobs), outDir: path.resolve(outPath) });
    },
  };

  const server = http.createServer(async (req, res) => {
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${port}`) { res.writeHead(403).end('Forbidden'); return; }
    const url = new URL(req.url, `http://${host}`);
    if (req.method === 'GET' && url.pathname === '/') {
      if (url.searchParams.get('t') !== token) { res.writeHead(403).end('Forbidden'); return; }
      const read = (f) => fs.readFileSync(path.join(uiDir, f), 'utf8');
      // flags and translations are part of the page itself (one document, no extra requests)
      const html = read('index.html').replace('/*__FLAGS__*/', () => read('flags.js')).replace('/*__I18N__*/', () => read('i18n.js'))
        .replace('__TOKEN__', token).replace('__PICKER__', String(!!pickPath));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" }).end(html);
      return;
    }
    if (req.method === 'POST' && req.headers['x-token'] === token && url.pathname === '/api/upload') {
      // Browser fallback: a dropped export is streamed to a temp file (browsers hide real file paths).
      try {
        const name = safeFileName(url.searchParams.get('name'));
        const dir = fs.mkdtempSync(path.join(tmpRoot, 'upload-'));
        const file = path.join(dir, name);
        await pipeline(req, fs.createWriteStream(file));
        res.writeHead(200, { 'content-type': 'application/json' }).end(json({ path: file }));
      } catch (e) { res.writeHead(400, { 'content-type': 'application/json' }).end(json({ error: e.message })); }
      return;
    }
    const handler = handlers[url.pathname];
    if (req.method !== 'POST' || !handler || req.headers['x-token'] !== token) { res.writeHead(404).end('Not found'); return; }
    let body = '';
    for await (const c of req) body += c;
    try {
      const result = await handler(JSON.parse(body || '{}'));
      res.writeHead(200, { 'content-type': 'application/json' }).end(json(result));
    } catch (e) {
      res.writeHead(400, { 'content-type': 'application/json' }).end(json({ error: e.message, code: e.code, params: e.params }));
    }
  });

  return {
    token,
    start: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(`http://127.0.0.1:${port}/?t=${token}`); })),
    stop: () => { server.close(); for (const e of exports.values()) e.prep.cleanup(); exports.clear(); session = null; rmrf(tmpRoot); },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = createServer();
  s.start().then((u) => console.log(`UI running at:\n${u}\n(press Ctrl+C to quit)`));
  process.on('SIGINT', () => { s.stop(); process.exit(0); });
}
