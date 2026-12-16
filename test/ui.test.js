import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../ui/flags.js';
import '../ui/i18n.js';
import { ERROR_CODES, UserError, checkTimeZone } from '../src/errors.js';
import { createServer } from '../src/server.js';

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
  const used = new Set([...html.matchAll(/data-i18n(?:-html)?="([\w.]+)"/g)].map((m) => m[1]));
  for (const m of html.matchAll(/\bt\('([\w.]+)'/g)) if (!m[1].endsWith('.')) used.add(m[1]); // keys built at run time ("kind." + name) are checked below
  for (const k of used) assert.ok(T.en[k], `key "${k}" is used in index.html but missing`);
  for (const k of ['kind.text', 'kind.attachment', 'kind.contact', 'kind.poll', 'kind.call', 'kind.deleted', 'why.number', 'why.name', 'why.partial', 'why.group', 'why.only']) assert.ok(T.en[k]);
});

test('error codes: the common ones are translated; the rare ones fall back to the English text', () => {
  const rare = ['exportRemoved', 'exportNotFound', 'groupNotFound', 'pickerUnavailable', 'notFound', 'noExportFound', 'chatMissing', 'groupForOneToOne', 'oneToOneForGroup', 'noMembers'];
  for (const code of ERROR_CODES) if (!rare.includes(code)) assert.ok(T.en['err.' + code], `err.${code} is not translated`);
  assert.equal(new UserError('keyInvalid').code, 'keyInvalid');
  assert.match(new UserError('numberExists', { digits: '49', name: 'Anna' }).message, /\+49.*Anna/);
});

test('time zone check accepts IANA names (old and new spelling) and refuses nonsense', () => {
  for (const z of ['Europe/Berlin', 'Asia/Kolkata', 'Asia/Calcutta', 'Europe/Kyiv', 'UTC', 'America/Argentina/Buenos_Aires']) assert.equal(checkTimeZone(z), z);
  for (const z of ['Mars/Olympus', '', 'Europe/', 'GMT+99']) assert.throws(() => checkTimeZone(z), (e) => e.code === 'badTimeZone', z);
});

test('server: page contains flags and texts, preferences are stored and checked, errors carry a code', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sci-prefs-'));
  const prefsPath = path.join(dir, 'p', 'preferences.json');
  const srv = createServer({ prefsPath });
  const url = await srv.start(); const base = new URL(url).origin;
  try {
    const page = await (await fetch(url)).text();
    assert.ok(!page.includes('__TOKEN__') && !page.includes('/*__I18N__*/') && !page.includes('/*__FLAGS__*/'), 'placeholders replaced');
    assert.ok(page.includes('globalThis.I18N') && page.includes('globalThis.FLAGS') && page.includes('Pacific/Auckland') === false);
    const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'x-token': srv.token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.deepEqual(await (await post('/api/prefs', {})).json(), {});
    assert.equal((await post('/api/prefs/set', { lang: 'ar', tz: 'Asia/Kolkata' })).status, 200);
    assert.deepEqual(await (await post('/api/prefs', {})).json(), { lang: 'ar', tz: 'Asia/Kolkata' });
    const bad = await post('/api/prefs/set', { tz: 'Mars/Olympus' });
    assert.equal(bad.status, 400); assert.equal((await bad.json()).code, 'badTimeZone');
    await post('/api/prefs/set', { lang: '../../x' }); // not a language code: ignored
    assert.equal(JSON.parse(fs.readFileSync(prefsPath, 'utf8')).lang, 'ar');
    const noKey = await post('/api/backup', { path: dir, key: '' });
    assert.equal((await noKey.json()).code, 'needBackupAndKey');
    assert.equal((await fetch(base + '/api/prefs', { method: 'POST' })).status, 404); // no token
  } finally { srv.stop(); }
  // without a preferences file (browser mode) nothing is written
  const plain = createServer(); const u2 = await plain.start();
  try { const r = await fetch(new URL(u2).origin + '/api/prefs/set', { method: 'POST', headers: { 'x-token': plain.token }, body: JSON.stringify({ lang: 'fr' }) }); assert.equal(r.status, 200); }
  finally { plain.stop(); }
});
