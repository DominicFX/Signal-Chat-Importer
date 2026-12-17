// A tiny static web server for the built site that applies the rules of its `_headers` file, like a static host does.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export function serveSite(dir) {
  const rules = []; let cur = null;
  for (const raw of fs.readFileSync(path.join(dir, '_headers'), 'utf8').split('\n')) {
    if (!raw.trim()) { cur = null; continue; }
    if (raw.trim().startsWith('#')) continue;
    if (!raw.startsWith(' ')) { cur = { pat: raw.trim(), set: [], del: [] }; rules.push(cur); continue; }
    const l = raw.trim();
    if (l.startsWith('! ')) cur.del.push(l.slice(2).toLowerCase()); else { const i = l.indexOf(':'); cur.set.push([l.slice(0, i).toLowerCase(), l.slice(i + 1).trim()]); }
  }
  const match = (pat, p) => (pat === '/*' ? true : pat.endsWith('/*') ? p.startsWith(pat.slice(0, -1)) || p === pat.slice(0, -2) : pat === p);
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
  const requests = [];
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname); requests.push(p);
    let f = path.join(dir, p); if (p.endsWith('/')) f = path.join(f, 'index.html');
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    const h = new Map();
    for (const r of rules) if (match(r.pat, p)) { for (const d of r.del) h.delete(d); for (const [k, v] of r.set) h.set(k, v); }
    h.set('content-type', types[path.extname(f)] ?? 'application/octet-stream');
    res.writeHead(200, Object.fromEntries(h)); res.end(fs.readFileSync(f));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() })));
}
