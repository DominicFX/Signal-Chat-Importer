import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../ui/flags.js';
import '../ui/i18n.js';
import { ERROR_CODES, UserError, checkTimeZone } from '../src/errors.js';
import http from 'node:http';
import crypto from 'node:crypto';
import { AccountEntropyPool } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { writeSnapshot } from '../src/backup.js';
import { enc } from '../src/protobuf.js';
import { createServer } from '../src/server.js';
import { mkTmp } from './helpers/tmp.js';

const { LANGS, T } = globalThis.I18N;
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const tags = (s) => (s.match(/<\/?b>/g) ?? []).join('');

test('languages: the ten most spoken (by total speakers) plus German, each with a flag and a complete set of texts', () => {
  assert.deepEqual(LANGS.map((l) => l.code), ['en', 'zh', 'hi', 'es', 'ar', 'fr', 'bn', 'pt', 'ru', 'ur', 'de']);
  assert.deepEqual(LANGS.filter((l) => l.rtl).map((l) => l.code), ['ar', 'ur']);
  for (const l of LANGS) {
    assert.match(globalThis.FLAGS[l.code], /^<svg[\s\S]*<\/svg>$/, `flag ${l.code}`);
    assert.deepEqual(Object.keys(T[l.code]).sort(), Object.keys(T.en).sort(), `${l.code}: same keys as English`);
    for (const [k, v] of Object.entries(T[l.code])) {
      assert.ok(v.trim(), `${l.code} ${k} is empty`);
      assert.equal(placeholders(v), placeholders(T.en[k]), `${l.code} ${k}: placeholders differ from English`);
      assert.equal(tags(v), tags(T.en[k]), `${l.code} ${k}: <b> tags differ`);
    }
  }
});

test('every button, label and message that the page uses has a text (keys used in index.html exist)', () => {
  const html = fs.readFileSync(new URL('../ui/index.html', import.meta.url), 'utf8');
  const used = new Set([...html.matchAll(/data-i18n(?:-html|-ph)?="([\w.]+)"/g)].map((m) => m[1]));
  for (const m of html.matchAll(/\bt\('([\w.]+)'/g)) if (!m[1].endsWith('.')) used.add(m[1]); // keys built at run time ("kind." + name) are checked below
  for (const k of used) assert.ok(T.en[k], `key "${k}" is used in index.html but missing`);
  for (const k of ['kind.text', 'kind.attachment', 'kind.contact', 'kind.poll', 'kind.call', 'kind.deleted', 'why.number', 'why.name', 'why.partial', 'why.group', 'why.only']) assert.ok(T.en[k]);
});

test('error codes: the common ones are translated; the rare ones fall back to the English text', () => {
  const rare = ['exportDamaged', 'exportRemoved', 'exportNotFound', 'groupNotFound', 'pickerUnavailable', 'notFound', 'noExportFound', 'chatMissing', 'groupForOneToOne', 'oneToOneForGroup', 'noMembers', 'removeChatMissing', 'removeTargetUsed'];
  for (const code of ERROR_CODES) if (!rare.includes(code)) assert.ok(T.en['err.' + code], `err.${code} is not translated`);
  assert.equal(new UserError('keyInvalid').code, 'keyInvalid');
  assert.match(new UserError('numberExists', { digits: '49', name: 'Anna' }).message, /\+49.*Anna/);
});

test('time zone check accepts IANA names (old and new spelling) and refuses nonsense', () => {
  for (const z of ['Europe/Berlin', 'Asia/Kolkata', 'Asia/Calcutta', 'Europe/Kyiv', 'UTC', 'America/Argentina/Buenos_Aires']) assert.equal(checkTimeZone(z), z);
  for (const z of ['Mars/Olympus', '', 'Europe/', 'GMT+99']) assert.throws(() => checkTimeZone(z), (e) => e.code === 'badTimeZone', z);
});

/** Opens the start link the way a browser does: once, keeping the cookie it sets. */
async function connect(srv) {
  const url = await srv.start(); const base = new URL(url).origin;
  const first = await fetch(url, { redirect: 'manual' });
  const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0];
  const post = (p, body, extra = {}) => fetch(base + p, { method: 'POST', headers: { cookie, 'x-requested-with': 'sci', 'content-type': 'application/json', ...extra }, body: JSON.stringify(body ?? {}) });
  return { url, base, first, cookie, post, page: () => fetch(base + '/', { headers: { cookie } }) };
}

test('server: page contains flags and texts, preferences are stored and checked, errors carry a code', async () => {
  const dir = mkTmp('sci-prefs-');
  const prefsPath = path.join(dir, 'p', 'preferences.json');
  const srv = createServer({ prefsPath });
  const c = await connect(srv);
  try {
    const page = await (await c.page()).text();
    assert.ok(!page.includes('__TOKEN__') && !page.includes('/*__I18N__*/') && !page.includes('/*__FLAGS__*/'), 'placeholders replaced');
    assert.ok(page.includes('globalThis.I18N') && page.includes('globalThis.FLAGS') && page.includes('Pacific/Auckland') === false);
    const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    assert.ok(page.includes(`const VERSION = '${version}'`) && !page.includes('__VERSION__'), 'the version of package.json is put into the page');
    assert.deepEqual(await (await c.post('/api/prefs')).json(), {});
    assert.equal((await c.post('/api/prefs/set', { lang: 'ar', tz: 'Asia/Kolkata' })).status, 200);
    assert.deepEqual(await (await c.post('/api/prefs')).json(), { lang: 'ar', tz: 'Asia/Kolkata' });
    const bad = await c.post('/api/prefs/set', { tz: 'Mars/Olympus' });
    assert.equal(bad.status, 400); assert.equal((await bad.json()).code, 'badTimeZone');
    await c.post('/api/prefs/set', { lang: '../../x' }); // not a language code: ignored
    assert.equal(JSON.parse(fs.readFileSync(prefsPath, 'utf8')).lang, 'ar');
    const noKey = await c.post('/api/backup', { path: dir, key: '' });
    assert.equal((await noKey.json()).code, 'needBackupAndKey');
  } finally { srv.stop(); }
  // without a preferences file (browser mode) nothing is written
  const plain = createServer(); const p = await connect(plain);
  try { assert.equal((await p.post('/api/prefs/set', { lang: 'fr' })).status, 200); }
  finally { plain.stop(); }
});

test('server security: one-time start link, cookie, custom header, origin, CSP, limits', async () => {
  const srv = createServer();
  const c = await connect(srv);
  try {
    assert.equal(c.first.status, 303); assert.equal(c.first.headers.get('location'), '/');
    assert.match(c.first.headers.get('set-cookie'), /HttpOnly/); assert.match(c.first.headers.get('set-cookie'), /SameSite=Strict/);
    // the start link works exactly once
    assert.equal((await fetch(c.url, { redirect: 'manual' })).status, 403);
    // no cookie, no page
    assert.equal((await fetch(c.base + '/')).status, 403);
    const page = await c.page();
    assert.equal(page.status, 200);
    const csp = page.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'nonce-/); assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), 'no unsafe-inline for scripts');
    assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /connect-src 'self'/);
    const html = await page.text();
    const nonce = /nonce-([A-Za-z0-9+/=]+)/.exec(csp)[1];
    assert.ok(html.includes(`<script nonce="${nonce}">`) && html.includes(`<style nonce="${nonce}">`));
    assert.ok(!/<script>|<style>/.test(html), 'every inline script/style carries the nonce');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff'); assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.ok(!html.includes(srv.token), 'the one-time token is not in the page');
    // API: every one of these must be refused
    const refuse = async (r, why) => assert.equal(r.status, 404, why);
    await refuse(await fetch(c.base + '/api/prefs', { method: 'POST', headers: { 'x-requested-with': 'sci' } }), 'no cookie');
    await refuse(await fetch(c.base + '/api/prefs', { method: 'POST', headers: { cookie: c.cookie } }), 'no custom header');
    await refuse(await c.post('/api/prefs', {}, { origin: 'http://evil.example' }), 'foreign origin');
    await refuse(await c.post('/api/prefs', {}, { 'sec-fetch-site': 'cross-site' }), 'cross-site request');
    await refuse(await fetch(c.base + '/api/prefs', { headers: { cookie: c.cookie, 'x-requested-with': 'sci' } }), 'GET');
    assert.equal((await c.post('/api/prefs', {}, { origin: c.base, 'sec-fetch-site': 'same-origin' })).status, 200);
    // other host names (DNS rebinding): a request addressed to another name is refused
    const port = new URL(c.base).port;
    const hostStatus = await new Promise((resolve) => { const r = http.request({ host: '127.0.0.1', port, path: '/', headers: { host: 'attacker.example:' + port, cookie: c.cookie } }, (res) => { res.resume(); resolve(res.statusCode); }); r.on('error', () => resolve(0)); r.end(); });
    assert.equal(hostStatus, 403);
    // oversized JSON body
    assert.equal((await fetch(c.base + '/api/prefs', { method: 'POST', headers: { cookie: c.cookie, 'x-requested-with': 'sci' }, body: 'x'.repeat(3 * 1024 * 1024) })).status, 413);
  } finally { srv.stop(); }
});

function fakeSnapshot() {
  const aep = AccountEntropyPool.generate();
  const dir = mkTmp('sci-fake-');
  const backupKey = AccountEntropyPool.deriveBackupKey(aep), backupId = crypto.randomBytes(16);
  const mbk = new MessageBackupKey({ backupKey, backupId: new Uint8Array(backupId) });
  const frames = [enc.uint(1, 1), enc.msg(3, [enc.uint(1, 2), enc.uint(2, 3)]), enc.msg(2, [enc.uint(1, 1), enc.msg(5, [])])];
  writeSnapshot(dir, frames, { mbk, metaKey: Buffer.from(backupKey.deriveLocalBackupMetadataKey()), backupId });
  return { aep, dir };
}

test('server: lock wipes the session, idle timeout locks, status is readable', async () => {
  const srv = createServer({ idleMinutes: 0.001, idleCheckMs: 20 }); // 60 ms idle limit, checked every 20 ms
  const c = await connect(srv);
  const snap = fakeSnapshot();
  try {
    assert.deepEqual(await (await c.post('/api/status')).json(), { open: false, locked: null, idleMinutes: 0.001 });
    const r = await (await c.post('/api/privacy/set', { idleMinutes: 5, convertVoice: false })).json();
    assert.equal(r.idleMinutes, 5); assert.equal(r.convertVoice, false);
    assert.equal((await (await c.post('/api/privacy/set', { idleMinutes: 'x' })).json()).idleMinutes, 5, 'nonsense is ignored');
    // open a backup, then lock it by hand
    assert.equal((await c.post('/api/backup', { path: snap.dir, key: snap.aep.toUpperCase() })).status, 200);
    assert.equal((await (await c.post('/api/status')).json()).open, true);
    assert.equal((await c.post('/api/lock')).status, 200);
    assert.deepEqual(await (await c.post('/api/status')).json(), { open: false, locked: 'manual', idleMinutes: 5 });
    assert.equal((await (await c.post('/api/plan', { jobs: [] })).json()).code, 'openBackupFirst');
    // idle timeout; polling the status must not count as activity
    await c.post('/api/privacy/set', { idleMinutes: 0.001 });
    assert.equal((await c.post('/api/backup', { path: snap.dir, key: snap.aep.toUpperCase() })).status, 200);
    let st; for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 25)); st = await (await c.post('/api/status')).json(); if (!st.open) break; }
    assert.deepEqual([st.open, st.locked], [false, 'idle']);
  } finally { srv.stop(); fs.rmSync(snap.dir, { recursive: true, force: true }); }
});

test('server: uploads go to the scratch store, not to a plain temp file', async () => {
  const tmp = mkTmp('sci-up-');
  const scratchDir = path.join(tmp, 'scratch');
  const oldTmp = process.env.TMPDIR; process.env.TMPDIR = tmp;
  const srv = createServer();
  const c = await connect(srv);
  try {
    const secret = Buffer.from('UPLOAD-CANARY-31f0c8');
    const up = (name) => fetch(c.base + '/api/upload?name=' + name, { method: 'POST', headers: { cookie: c.cookie, 'x-requested-with': 'sci' }, body: Buffer.concat([secret, Buffer.alloc(200000, 7)]) });
    const mem = await (await up('a.zip')).json();
    assert.match(mem.path, /^upload:/);
    assert.deepEqual(fs.readdirSync(tmp).filter((f) => f !== 'scratch'), [], 'memory mode writes nothing to the temp folder');
    const set = await c.post('/api/privacy/set', { scratchMode: 'encrypted', scratchDir });
    assert.equal(set.status, 200);
    const enc = await (await up('b.zip')).json();
    const found = fs.readdirSync(scratchDir, { recursive: true }).filter((f) => f.endsWith('.enc'));
    assert.equal(found.length, 1);
    const raw = fs.readFileSync(path.join(scratchDir, found[0]));
    assert.ok(raw.length > 200000 && !raw.includes(secret), 'the spooled file holds no plain bytes');
    assert.ok(enc.path.startsWith('upload:'));
    assert.equal((await (await c.post('/api/privacy/set', { scratchMode: 'encrypted', scratchDir: '' })).json()).scratchMode, 'encrypted'); // keeps the chosen folder
    await c.post('/api/lock');
    assert.deepEqual(fs.readdirSync(scratchDir), [], 'locking removes the spooled files');
  } finally { srv.stop(); if (oldTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmp; fs.rmSync(tmp, { recursive: true, force: true }); }
});
