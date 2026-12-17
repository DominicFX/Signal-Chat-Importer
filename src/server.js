// Local server for the user interface. It listens on 127.0.0.1 only and is locked down:
//  - the start link carries a one-time token; opening it sets an HttpOnly, SameSite=Strict cookie and redirects to a
//    clean address, so the token does not stay in the browser history (and a second use of the link is refused),
//  - every request must carry that cookie plus a custom header, and a matching Origin / Sec-Fetch-Site,
//  - the page is served with a strict Content-Security-Policy (script and style only with a per-response nonce),
//  - nothing from the chat or the key is ever written to disk here; uploads go to the scratch store (RAM or encrypted),
//  - after a period of inactivity (or on request) the opened backup, the key and all loaded chats are wiped from memory.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApi } from './api.js';

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
let appVersion = ''; // shown next to the title; stays empty if package.json is not shipped with the app
try { appVersion = JSON.parse(fs.readFileSync(path.join(uiDir, '..', 'package.json'), 'utf8')).version ?? ''; } catch { /* no version to show */ }
const json = (v) => JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
const MAX_JSON = 2 * 1024 * 1024;

export function createServer(opts = {}) {
  const api = createApi(opts);
  const token = crypto.randomBytes(24).toString('hex');   // one-time start link
  const cookieSecret = crypto.randomBytes(32).toString('hex');
  let tokenUsed = false;
  let port = 0;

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
          .replace('__PICKER__', String(api.pickerAvailable)).replace('__VERSION__', () => appVersion).replace(/<(script|style)>/g, `<$1 nonce="${nonce}">`);
        return send(res, 200, html, 'text/html; charset=utf-8', {
          'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        });
      }

      // Everything else is an API call: cookie, custom header, same origin.
      const site = req.headers['sec-fetch-site'];
      const fromHere = hasCookie(req) && req.headers['x-requested-with'] === 'sci' && req.method === 'POST'
        && (req.headers.origin === undefined || req.headers.origin === origin) && (site === undefined || site === 'same-origin');
      if (!fromHere) return send(res, 404, 'Not found');

      if (url.pathname === '/api/upload') {
        // Browser fallback: a dropped export is streamed into the scratch store (RAM, or encrypted) - never a plain temp file.
        try { return sendJson(res, 200, { path: await api.upload(url.searchParams.get('name'), req) }); } catch (e) { return sendJson(res, 400, err(e)); }
      }
      if (!api.has(url.pathname)) return send(res, 404, 'Not found');
      let body = '', size = 0;
      for await (const c of req) { size += c.length; if (size > MAX_JSON) return send(res, 413, 'Too large'); body += c; }
      try { return sendJson(res, 200, await api.call(url.pathname, JSON.parse(body || '{}'))); }
      catch (e) { return sendJson(res, 400, err(e)); }
    } catch (e) { try { send(res, 500, 'Error'); } catch { /* connection gone */ } }
  });

  return {
    token,
    start: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(`http://127.0.0.1:${port}/?t=${token}`); })),
    lock: api.lock,
    stop: () => { server.close(); server.closeAllConnections?.(); api.destroy(); },
  };
}

// Started directly (node src/server.js, npm run ui)? Node gives import.meta.url as a percent-encoded URL of the real file, argv[1] as typed:
// a space, an umlaut or a symlink in the path made the two differ and the program started nothing and said nothing.
const startedDirectly = (() => { try { return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href; } catch { return false; } })();
if (startedDirectly) {
  const s = createServer();
  s.start().then((u) => console.log(`UI running at:\n${u}\nOpen this link once in your browser (it works a single time). Press Ctrl+C to quit.`));
  process.on('SIGINT', () => { s.stop(); process.exit(0); });
}
