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
import { makeBackup } from './helpers/mergeFixture.js';
import { zipSync } from 'fflate';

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

    // the recovery key is a masked text field: a password field makes browsers (iOS Safari did) offer to save the key
    assert.equal(await page.locator('input[type=password]').count(), 0, 'no password fields');
    const dots = () => page.evaluate(() => getComputedStyle(document.getElementById('bkey')).webkitTextSecurity);
    assert.equal(await dots(), 'disc', 'the key is drawn as dots'); await page.click('#bShow'); assert.equal(await dots(), 'none', 'Show reveals it'); await page.click('#bShow'); assert.equal(await dots(), 'disc');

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

test('browser version: merge two chats of one person (suggestion, swap, manual pair), Signal accepts the result', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-merge-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp); // an invented backup: one chat made by Signal (with account) and one imported chat (number only), both named like the same person
  const input = path.join(tmp, 'in', 'SignalBackups');

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US' })).newPage();
    const problems = [], external = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    page.on('request', (r) => { if (!r.url().startsWith(srv.url) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => { (window.__csp ??= []).push(e.violatedDirective); }));
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    assert.ok(await page.locator('#cM.off').count(), 'the merge card is hidden until a backup is open');

    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.waitForSelector('#bPicked span');
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    await page.waitForSelector('#cM:not(.off) .mrow');
    assert.equal(await page.locator('.mrow').count(), 1, 'the same person is suggested once');
    assert.match(await page.locator('.mrow').innerText(), /Anna Meier/);
    assert.match(await page.locator('.mrow .badge.strong').innerText(), /Signal account/, 'the chat that has an account is the one to keep');
    assert.equal(await page.locator('#go').isDisabled(), true, 'nothing is merged until the box is ticked');

    await page.check('.mrow input[type=checkbox]');
    await page.waitForFunction(() => /move over/.test(document.getElementById('mv0').textContent), null, { timeout: 30_000 });
    assert.match(await page.locator('#mv0').innerText(), /3 messages move over, 2 already exist/);
    await page.click('.mrow .acts button >> nth=0'); // swap: now the number-only chat is kept
    await page.waitForFunction(() => /1 messages move over/.test(document.getElementById('mv0').textContent), null, { timeout: 30_000 });
    assert.match(await page.locator('#mv0').innerText(), /1 messages move over, 2 already exist/);
    await page.click('.mrow .acts button >> nth=0'); // and back
    await page.waitForFunction(() => /3 messages move over/.test(document.getElementById('mv0').textContent), null, { timeout: 30_000 });

    // choosing the same two chats by hand does not make a second row
    await page.click('#mergeManual summary');
    const opts = await page.locator('#mgInto option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
    assert.equal(opts.length, 2, 'only chats with one person can be picked');
    await page.selectOption('#mgInto', opts[0]); await page.selectOption('#mgFrom', opts[1]); await page.click('#mgAdd');
    assert.equal(await page.locator('.mrow').count(), 1);

    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 30_000 });
    await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
    assert.match(await page.locator('#gMsg .msg.ok').innerText(), /3 moved, 2 duplicates skipped/);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#gMsg button.primary').click()]);
    const zipPath = path.join(tmp, 'result.zip'); await dl.saveAs(zipPath);
    assert.deepEqual(await page.evaluate(() => window.__csp ?? []), [], 'no Content-Security-Policy violations');
    assert.deepEqual(external, [], 'no requests to other hosts'); assert.deepEqual(problems, [], 'no page errors');

    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zipPath), out);
    const snap = findSnapshots(out).at(-1);
    const k = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), k)).ok, true, "Signal's validator accepts the merged backup");
    const sum = summarize(readFrames(snap, k.mbk));
    assert.deepEqual(sum.chats.map((c) => c.chatId), [1n, 2n], 'the emptied chat is gone');
    assert.equal(sum.chats.find((c) => c.chatId === 2n).messageCount, 6);
  } finally { await browser.close(); srv.close(); }
});

test('browser version: phone layout (buttons below the title, nothing runs off the screen, popovers stay inside)', { skip: !playwright && 'Playwright is not installed', timeout: 120_000 }, async () => {
  const tmp = mkTmp('sci-web-phone-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    for (const locale of ['de-DE', 'ar', 'hi-IN']) { // long words, right-to-left, wide script
      const page = await (await browser.newContext({ ...playwright.devices['iPhone 13'], locale })).newPage();
      await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
      const m = await page.evaluate(() => {
        const h1 = document.querySelector('h1').getBoundingClientRect(), tools = document.querySelector('.tools').getBoundingClientRect();
        return { w: innerWidth, scroll: document.documentElement.scrollWidth, h1Bottom: h1.bottom, toolsTop: tools.top, toolsRight: tools.right, toolsLeft: tools.left, h1Width: h1.width };
      });
      assert.ok(m.scroll <= m.w, `${locale}: no horizontal scrolling (${m.scroll} > ${m.w})`);
      assert.ok(m.toolsTop >= m.h1Bottom - 1, `${locale}: the buttons sit below the title`);
      assert.ok(m.toolsLeft >= 0 && m.toolsRight <= m.w, `${locale}: the buttons are inside the screen`);
      assert.ok(m.h1Width > m.w / 2, `${locale}: the title has room`);
      for (const [btn, pop] of [['#privBtn', '#privPop'], ['#tzBtn', '#tzPop'], ['#langBtn', '#langPop']]) {
        await page.click(btn);
        const r = await page.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return { l: b.left, r: b.right, w: innerWidth }; }, pop);
        assert.ok(r.l >= -1 && r.r <= r.w + 1, `${locale}: ${pop} stays inside the screen`);
        await page.click(btn);
      }
    }
  } finally { await browser.close(); srv.close(); }
});

test('browser version: a chosen or dropped export ZIP is read in place and imports like a folder', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-zip-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const input = path.join(tmp, 'in', 'SignalBackups');
  const photo = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
  const zipOf = (name) => zipSync({
    [`WhatsApp Chat - ${name}/_chat.txt`]: Buffer.from(`[01.02.26, 10:00:00] ${name}: Hallo aus dem ZIP\n[01.02.26, 10:01:00] ⠀: Antwort\n[01.02.26, 10:02:00] ${name}: ‎<attached: 00000001-PHOTO-2026-02-01-10-02-00.jpg>\n`),
    [`WhatsApp Chat - ${name}/00000001-PHOTO-2026-02-01-10-02-00.jpg`]: photo,
  });
  fs.writeFileSync(path.join(tmp, 'WhatsApp Chat - Anna Meier.zip'), zipOf('Anna Meier'));
  fs.writeFileSync(path.join(tmp, 'WhatsApp Chat - Ben.zip'), zipOf('Ben'));

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US' })).newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    await page.addInitScript(() => { window.SCI_BIG_BYTES = 200; }); // the warning for big exports, triggered by these tiny ZIPs
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles(path.join(tmp, 'WhatsApp Chat - Anna Meier.zip'));
    await page.waitForSelector('.chat', { timeout: 60_000 });
    assert.equal(await page.locator('#bigMsg .msg.warn').count(), 1, 'a big export gets the memory warning');
    assert.match(await page.locator('#bigMsg .msg.warn').innerText(), /six times/);
    // a dropped ZIP takes the other way in (a file handed to the page by the drop)
    const bytes = fs.readFileSync(path.join(tmp, 'WhatsApp Chat - Ben.zip')).toString('base64');
    await page.evaluate(async (b64) => {
      const dt = new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'WhatsApp Chat - Ben.zip', { type: 'application/zip' }));
      document.getElementById('dropExp').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, bytes);
    await page.waitForFunction(() => document.querySelectorAll('.chat').length === 2, null, { timeout: 60_000 });
    assert.match(await page.locator('.chat').first().innerText(), /Anna Meier/); assert.match(await page.locator('.chat').nth(1).innerText(), /Ben/);
    for (const n of [0, 1]) { // new chats for both, so the run does not depend on the suggestions
      const card = page.locator('.chat').nth(n);
      await card.locator('input[type=radio][name^=m]').nth(1).check();
      await card.locator('.grid2 input[dir=auto]').fill(n ? 'Ben' : 'Anna Neu');
      await card.locator('.grid2 input[dir=ltr]').fill(n ? '+15555550102' : '+15555550101');
      await page.waitForTimeout(100);
    }
    // "What to import": without photos each card leaves one message out, and the photo is not read
    await page.uncheck('#ct-image');
    await page.waitForFunction(() => [...document.querySelectorAll('.preview')].every((p) => /left out by your choice/.test(p.textContent)), null, { timeout: 60_000 });
    assert.equal(await page.locator('.preview').first().innerText().then((x) => /1 left out/.test(x)), true);
    await page.check('#ct-image');
    await page.waitForFunction(() => [...document.querySelectorAll('.preview')].every((p) => !/left out by your choice/.test(p.textContent) && /new/i.test(p.textContent)), null, { timeout: 60_000 });
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
    assert.match(await page.locator('#gMsg .msg.ok').innerText(), /added 3[\s\S]*added 3/, 'both ZIPs imported with their photo');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#gMsg button.primary').click()]);
    const zipPath = path.join(tmp, 'result.zip'); await dl.saveAs(zipPath);
    assert.deepEqual(problems, [], 'no page errors');
    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zipPath), out);
    const snap = findSnapshots(out).at(-1); const k = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), k)).ok, true, "Signal's validator accepts the backup");
    assert.equal(verifySnapshot(snap, k).problems.length, 0, 'both photos are in the backup and verified');
  } finally { await browser.close(); srv.close(); }
});
