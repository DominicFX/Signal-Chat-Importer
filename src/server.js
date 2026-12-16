// Local server for the user interface. It listens on 127.0.0.1 only and requires a random token,
// so no other web page or program can abuse it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { findSnapshots } from './zip.js';
import { inspectBackup, importChat, prepareExport } from './pipeline.js';
import { SOURCES } from './sources/index.js';

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const json = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));

export function createServer({ pickPath = null } = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  let port = 0;
  const handlers = {
    async '/api/pick'({ kind }) {
      if (!pickPath) throw new Error('The file picker is only available in the desktop app - please paste the path instead.');
      return { path: await pickPath(kind) };
    },
    async '/api/sources'() { return { sources: SOURCES.map((s) => ({ id: s.id, label: s.label })) }; },
    async '/api/inspect'({ backupPath, key }) {
      const snaps = findSnapshots(path.resolve(backupPath));
      if (!snaps.length) throw new Error('No Signal backup found in this folder (looking for a folder containing "main" and "metadata").');
      const snap = snaps[snaps.length - 1];
      const { summary } = inspectBackup(snap, key);
      return { snapshot: path.basename(snap), chats: summary.chats.filter((c) => c.recipient?.type !== 'group') };
    },
    async '/api/export'({ exportPath, source, me, tz }) {
      const prep = await prepareExport(exportPath, source || 'auto');
      try {
        const r = prep.source.load(prep.dir, { me: me || null, timeZone: tz || 'Europe/Berlin' });
        const counts = {};
        for (const m of r.messages) counts[m.kind] = (counts[m.kind] ?? 0) + 1;
        return { source: prep.source.id, senders: r.senders, me: r.me, counts, warnings: r.warnings };
      } finally { prep.cleanup(); }
    },
    async '/api/import'({ backupPath, key, exportPath, source, chatId, me, tz, outPath, stickers }) {
      const snaps = findSnapshots(path.resolve(backupPath));
      const prep = await prepareExport(exportPath, source || 'auto');
      try {
        return await importChat({ snapshotDir: snaps[snaps.length - 1], key, exportDir: prep.dir, source: prep.source, outDir: path.resolve(outPath), chatId: BigInt(chatId), me: me || undefined, timeZone: tz || undefined, stickers: stickers || undefined });
      } finally { prep.cleanup(); }
    },
  };

  const server = http.createServer(async (req, res) => {
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${port}`) { res.writeHead(403).end('Forbidden'); return; }
    const url = new URL(req.url, `http://${host}`);
    if (req.method === 'GET' && url.pathname === '/') {
      if (url.searchParams.get('t') !== token) { res.writeHead(403).end('Forbidden'); return; }
      const html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8').replace('__TOKEN__', token);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" }).end(html);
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
      res.writeHead(400, { 'content-type': 'application/json' }).end(json({ error: e.message }));
    }
  });

  return {
    token,
    start: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(`http://127.0.0.1:${port}/?t=${token}`); })),
    stop: () => server.close(),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = createServer();
  s.start().then((u) => console.log(`UI running at:\n${u}\n(press Ctrl+C to quit)`));
}
