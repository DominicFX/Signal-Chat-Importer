import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AccountEntropyPool } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { writeSnapshot, deriveKeys, readFrames, summarize } from '../src/backup.js';
import { validateMain } from '../src/validate.js';
import { verifySnapshot } from '../src/verify.js';
import { findSnapshots, extractZip } from '../src/zip.js';
import { ZipFS } from '../src/zipfs.js';
import { enc } from '../src/protobuf.js';
import { mkTmp } from './helpers/tmp.js';
import { serveSite } from './helpers/static.js';

// The browser version, driven in a real Chromium (skipped where Playwright is not installed).
// Everything is invented data. What is checked: the page makes no network connection of its own, the Content-Security-Policy
// is not violated, and the backup that comes out of the browser is accepted by Signal's own validator.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let playwright = null; try { playwright = createRequire(import.meta.url)('playwright'); } catch { /* not installed */ }

test('browser version: import in Chromium, download the ZIP, Signal accepts it', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });

  // an invented Signal backup (only "Note to Self") and an invented WhatsApp export folder
  const aep = AccountEntropyPool.generate();
  const backupKey = AccountEntropyPool.deriveBackupKey(aep), backupId = crypto.randomBytes(16);
  const mbk = new MessageBackupKey({ backupKey, backupId: new Uint8Array(backupId) });
  const frames = [
    Buffer.concat([enc.uint(1, 1), enc.bytes(3, crypto.randomBytes(32))]),
    enc.msg(1, [enc.bytes(1, crypto.randomBytes(32)), enc.msg(9, [1, 3, 4, 9, 11, 12, 14, 23, 27, 28, 31, 33, 36].map((f) => enc.uint(f, 1)).concat([enc.uint(17, 2), enc.uint(29, 3)]))]),
    enc.msg(2, [enc.uint(1, 1), enc.msg(5, [])]),
    enc.msg(3, [enc.uint(1, 1), enc.uint(2, 1)]),
  ];
  const input = path.join(tmp, 'in', 'SignalBackups');
  writeSnapshot(input, frames, { mbk, metaKey: Buffer.from(backupKey.deriveLocalBackupMetadataKey()), backupId });
  const blob = path.join(input, 'files', 'ab', 'ab' + 'cd'.repeat(31));
  fs.mkdirSync(path.dirname(blob), { recursive: true }); fs.writeFileSync(blob, 'old media');
  const exp = path.join(tmp, 'WhatsApp Chat - Alex'); fs.mkdirSync(exp);
  fs.writeFileSync(path.join(exp, '_chat.txt'), [
    '[01.02.26, 10:00:00] Alex: Привет! 你好 مرحبا',
    '[01.02.26, 10:01:00] ⠀: Hello Alex',
    '[01.02.26, 10:02:00] Alex: ‎<attached: 00000001-PHOTO-2026-02-01-10-02-00.jpg>',
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(exp, '00000001-PHOTO-2026-02-01-10-02-00.jpg'), Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64'));

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US' })).newPage();
    const problems = [], external = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    page.on('request', (r) => { if (!r.url().startsWith(srv.url) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => { (window.__csp ??= []).push(e.violatedDirective); }));
    const resp = await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    assert.match(resp.headers()['content-security-policy'], /connect-src 'none'/, 'the importer may not open any connection');

    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.waitForSelector('#bPicked span');
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddDir')]); await fc.setFiles(exp);
    await page.waitForSelector('.chat input[dir=ltr]', { timeout: 60_000 });
    await page.fill('.chat input[dir=ltr]', '+15555550100');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
    assert.match(await page.locator('#gMsg .msg.ok').innerText(), /added 3/, 'three messages added');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#gMsg button.primary').click()]);
    const zipPath = path.join(tmp, 'result.zip'); await dl.saveAs(zipPath);

    assert.deepEqual(await page.evaluate(() => window.__csp ?? []), [], 'no Content-Security-Policy violations');
    assert.deepEqual(external, [], 'no requests to other hosts'); assert.deepEqual(problems, [], 'no page errors');
    assert.ok(srv.requests.every((p) => p.startsWith('/importer/') || p === '/importer'), 'only the page files were requested: ' + [...new Set(srv.requests)].join(' '));

    // what came out of the browser is a valid Signal backup with the new chat
    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zipPath), out);
    const snap = findSnapshots(out).at(-1);
    const k = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), k)).ok, true, "Signal's validator accepts the backup written by the browser");
    assert.equal(verifySnapshot(snap, k).problems.length, 0);
    const sum = summarize(readFrames(snap, k.mbk));
    const chat = sum.chats.find((c) => c.recipient?.name === 'Alex');
    assert.equal(chat?.messageCount, 3);
    assert.equal(fs.readFileSync(path.join(out, 'SignalBackups', 'files', 'ab', path.basename(blob)), 'utf8'), 'old media', 'the old media came along unchanged');

    // locking wipes everything the page held
    await page.click('#privBtn'); await page.click('#privLock'); await page.waitForTimeout(300);
    const st = await page.evaluate(async () => (await fetch('/api/plan', { method: 'POST', body: '{"jobs":[]}' })).status);
    assert.equal(st, 400); assert.equal(await page.locator('.chat').count(), 0);
  } finally { await browser.close(); srv.close(); }
});
