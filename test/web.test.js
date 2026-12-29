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
import { validateMain } from './helpers/libsignal.js';
import { verifySnapshot } from '../src/verify.js';
import { findSnapshots, extractZip } from '../src/zip.js';
import { ZipFS } from '../src/zipfs.js';
import { enc } from '../src/protobuf.js';
import { mkTmp } from './helpers/tmp.js';
import { serveSite } from './helpers/static.js';
import { makeBackup } from './helpers/mergeFixture.js';
import { aesZip } from './helpers/aeszip.js';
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
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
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
    const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
    assert.equal(await page.locator('#ver').innerText(), 'v' + version, 'the version is shown next to the title');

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
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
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
    await page.click('#contentBox summary'); await page.uncheck('#ct-image');
    await page.waitForFunction(() => [...document.querySelectorAll('.preview')].every((p) => /left out by your choice/.test(p.textContent)), null, { timeout: 60_000 });
    assert.equal(await page.locator('.preview').first().innerText().then((x) => /1 left out/.test(x)), true);
    await page.check('#ct-image');
    await page.waitForFunction(() => [...document.querySelectorAll('.preview')].every((p) => !/left out by your choice/.test(p.textContent) && /new/i.test(p.textContent)), null, { timeout: 60_000 });
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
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

test('browser version: a big contact list is searchable, nameless contacts are hidden, a number that already has a chat is pointed out', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-pick-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp, { crowd: 40 }); // invented: 5 chats with a name or number and 40 that only have an account id
  const input = path.join(tmp, 'in', 'SignalBackups');
  fs.writeFileSync(path.join(tmp, 'WhatsApp Chat - Zoe.zip'), Buffer.from(zipSync({ 'WhatsApp Chat - Zoe/_chat.txt': Buffer.from('[01.02.26, 10:00:00] Zoe: Hallo\n[01.02.26, 10:01:00] \u2800: Antwort\n') })));

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles(path.join(tmp, 'WhatsApp Chat - Zoe.zip'));
    await page.waitForSelector('.chat', { timeout: 60_000 });
    const card = page.locator('.chat').first();
    await card.locator('input[type=radio][name^=m]').nth(0).check(); // add to an existing chat
    const names = () => card.locator('.target select option').evaluateAll((os) => os.map((o) => o.textContent));
    let shown = await names();
    assert.equal(shown.length, 1 + 5, 'the placeholder plus the chats with a name or number (the 40 nameless ones are hidden)');
    assert.match(shown[1], /Note to Self|Anna Meier|Ben Schulz/);
    assert.deepEqual(shown.filter((x) => /Contact \d+/.test(x)), []);
    assert.match(await card.locator('.pick .small').innerText(), /40 chats without a name or number are hidden/);
    assert.ok(shown.every((x) => !/\+4915550123 \(\+4915550123\)/.test(x)), 'a number is not written twice');

    await card.locator('input[type=search]').fill('ben');
    shown = await names(); assert.equal(shown.length, 2); assert.match(shown[1], /Ben Schulz/);
    await card.locator('input[type=search]').fill('555 0123'); // by the number, with a space
    shown = await names(); assert.equal(shown.length, 2); assert.match(shown[1], /^D \(\+4915550123\)/);
    await card.locator('input[type=search]').fill('contact 1'); // nameless contacts show up when you search for them
    assert.ok((await names()).length > 5);
    await card.locator('input[type=search]').fill('zzz');
    assert.equal((await names()).length, 1); assert.match(await card.locator('.pick .small').innerText(), /No chat matches/);
    await card.locator('input[type=search]').fill('');

    // a new chat with a number that already has a chat: pointed out at once, one click switches to that chat
    await card.locator('input[type=radio][name^=m]').nth(1).check();
    await card.locator('.grid2 input[dir=ltr]').fill('+49 155 50123');
    assert.match(await card.locator('.msg.warn').innerText(), /already has a chat with this number: D/);
    await card.locator('.msg.warn button').click();
    assert.equal(await card.locator('input[type=radio][name^=m]').nth(0).isChecked(), true);
    assert.match(await card.locator('.target select option:checked').innerText(), /^D /);
    assert.deepEqual(problems, [], 'no page errors');

    // the same search field in the manual merge
    await page.click('#mergeManual summary');
    assert.equal(await page.locator('#mgInto option').count(), 1 + 4, 'four contacts with a name or number (Anna twice, Ben, D)');
    await page.fill('#mgQ', 'schulz'); assert.equal(await page.locator('#mgFrom option').count(), 2);
  } finally { await browser.close(); srv.close(); }
});

test('debug page: /importer/debug/ shows a report with the steps, an error with its stack and names removed; it survives a reload', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-debug-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp, { onlineOnly: true }); // with attachments that are not stored in the backup: the import used to fail at the check after writing
  const input = path.join(tmp, 'in', 'SignalBackups');
  fs.writeFileSync(path.join(tmp, 'WhatsApp Chat - Geheimname Nachname.zip'), Buffer.from(zipSync({ 'WhatsApp Chat - Geheimname Nachname/_chat.txt': Buffer.from('[01.02.26, 10:00:00] Geheimname Nachname: Hallo\n[01.02.26, 10:01:00] \u2800: Antwort\n') })));
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const ctx = await browser.newContext({ locale: 'en-US', permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await ctx.newPage();
    const external = [], csp = [];
    page.on('request', (r) => { if (!r.url().startsWith(srv.url) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => { (window.__csp ??= []).push(e.violatedDirective); }));
    // the normal page shows no report until something fails
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    assert.equal(await page.locator('#dbg').isHidden(), true);

    await page.goto(`${srv.url}/importer/debug/`); await page.waitForSelector('#langFlag svg');
    assert.equal(await page.locator('#dbg').isVisible(), true, 'the report is always visible on /importer/debug/');
    let report = await page.inputValue('#dbgText');
    assert.match(report, new RegExp(`Signal Chat Importer v${version.replace(/\./g, '\\.')} - debug report`));
    assert.match(report, /Browser: .*Chrom/); assert.match(report, /page loaded \(debug page\)/);
    assert.match(report, new RegExp(`Worker \\(the engine\\): version ${version.replace(/\./g, '\\.')}\\n`), 'the report names the version of the worker');
    assert.match(report, new RegExp(`worker: version ${version.replace(/\./g, '\\.')}\\n`), 'and the log says it too');

    // a wrong key: the error is in the report, with its stack
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.fill('#bkey', 'wrong'.repeat(13)); await page.click('#bOpen');
    await page.waitForFunction(() => /ERROR in api \/api\/backup/.test(document.getElementById('dbgText').value), null, { timeout: 60_000 });
    report = await page.inputValue('#dbgText');
    assert.match(report, /api \/api\/backup \.\.\./); assert.match(report, /FAILED after \d+ ms/);
    assert.match(report, /ERROR in api \/api\/backup: UserError: .*\[code keyInvalid\]/, 'the error is named with its code');
    assert.ok(!report.includes('wrongwrong'), 'the key is not in the report');

    // a real run: the steps of the engine show up, the export's name does not
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles(path.join(tmp, 'WhatsApp Chat - Geheimname Nachname.zip'));
    await page.waitForSelector('.chat', { timeout: 60_000 });
    await page.locator('.chat input[type=radio][name^=m]').nth(1).check();
    await page.locator('.grid2 input[dir=auto]').fill('Neu'); await page.locator('.grid2 input[dir=ltr]').fill('+15555550199');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg.ok', { timeout: 120_000 });
    report = await page.inputValue('#dbgText');
    for (const step of [/backup: read, \d+ frames, \d+ chats/, /import: 1 export\(s\)/, /job 1\/1: export read, 2 messages/, /write: \d+ frames/, /verify: checked 0, not stored 2, problems 0/, /api \/api\/import ok in/]) assert.match(report, step);
    assert.ok(!/Geheimname|Nachname/.test(report), 'the name of the export is not in the report');
    assert.ok(!report.includes('+15555550199'), 'phone numbers are replaced');

    await page.click('#dbgCheck'); await page.waitForFunction(() => /Done\. Copy/.test(document.getElementById('dbgMsg').textContent), null, { timeout: 30_000 });
    assert.match(await page.inputValue('#dbgText'), /self-check engine answers: ok/);
    await page.click('#dbgCopy');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await page.inputValue('#dbgText'), 'the copy button copies the whole report');

    // after a reload the report tells what the page did before
    await page.reload(); await page.waitForSelector('#langFlag svg');
    report = await page.inputValue('#dbgText');
    assert.match(report, /The page was loaded before in this tab/); assert.match(report, /api \/api\/import ok in/);
    assert.deepEqual(await page.evaluate(() => window.__csp ?? []), [], 'no Content-Security-Policy violations');
    assert.deepEqual(external, [], 'no requests to other hosts');
  } finally { await browser.close(); srv.close(); }
});

test('browser version: new attachments go to the browser disk (OPFS), the result can be saved in parts, leftovers are swept', { skip: !playwright && 'Playwright is not installed', timeout: 240_000 }, async () => {
  const tmp = mkTmp('sci-web-arena-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const input = path.join(tmp, 'in', 'SignalBackups');
  const photo = (n) => { const b = Buffer.alloc(3000 + n * 700, n); Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////', 'base64').copy(b); return b; }; // JPEG header, then filler
  const lines = [], files = {};
  for (let i = 1; i <= 26; i++) { const n = `${String(i).padStart(8, '0')}-PHOTO-2026-02-01-10-${String(i).padStart(2, '0')}-00.jpg`; lines.push(`[01.02.26, 10:${String(i).padStart(2, '0')}:00] Zoe: \u200e<Anhang: ${n}>`); files[`WhatsApp Chat - Zoe/${n}`] = photo(i % 200 + 1); }
  files['WhatsApp Chat - Zoe/_chat.txt'] = Buffer.from(lines.join('\n') + '\n[01.02.26, 10:09:00] \u2800: Antwort\n');
  fs.writeFileSync(path.join(tmp, 'WhatsApp Chat - Zoe.zip'), Buffer.from(zipSync(files)));

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US' })).newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    const arenas = () => page.evaluate(async () => { const d = await navigator.storage.getDirectory(); const out = []; for await (const [name, h] of d.entries()) if (name.startsWith('sci-arena-')) out.push({ name, size: (await h.getFile()).size }); return out; });
    await page.goto(`${srv.url}/importer/debug/`); await page.waitForSelector('#langFlag svg');
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles(path.join(tmp, 'WhatsApp Chat - Zoe.zip'));
    await page.waitForSelector('.chat', { timeout: 60_000 });
    await page.locator('.chat input[type=radio][name^=m]').nth(1).check();
    await page.locator('.grid2 input[dir=auto]').fill('Zoe'); await page.locator('.grid2 input[dir=ltr]').fill('+15555550142');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    assert.deepEqual(await arenas(), [], 'nothing on the disk before a run');
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg.ok', { timeout: 120_000 });
    assert.match(await page.inputValue('#dbgText'), /storage: new attachments go to the browser's disk \(OPFS\)/);
    const used = await arenas();
    assert.equal(used.length, 1, 'one arena file'); assert.ok(used[0].size > 26 * 3000, 'the encrypted attachments are in it');
    assert.match(await page.inputValue('#dbgText'), /media: 25 files done, 0\.\d MB read, largest 0\.\d MB \[browser disk \d+ MB\]/, 'progress lines name counts and sizes, and how much is on the browser disk');

    // save in parts: a part size of 100 KB (an option only this test adds) gives several parts
    await page.evaluate(() => { const s = document.getElementById('partSel'); s.append(new Option('test', '0.1')); s.value = '0.1'; });
    await page.locator('#gMsg button.primary').click();
    await page.waitForSelector('.partLink', { timeout: 60_000 });
    const links = page.locator('.partLink'); const k = await links.count();
    assert.ok(k >= 4, `several parts (${k})`);
    assert.match(await links.first().innerText(), new RegExp(`^Part 1 of ${k} \\(`));
    const out = path.join(tmp, 'unpacked');
    for (let i = 0; i < k; i++) {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), links.nth(i).click()]).catch((e) => { throw new Error(`part ${i + 1} of ${k}: ${e.message}`); });
      assert.match(dl.suggestedFilename(), new RegExp(`-part${i + 1}of${k}\\.zip$`));
      const zp = path.join(tmp, `part${i}.zip`); await dl.saveAs(zp);
      await extractZip(ZipFS.open(zp), out); // all parts into the same folder
    }
    const snap = findSnapshots(out).at(-1); const keys = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), keys)).ok, true, "Signal's validator accepts the backup made from the parts");
    const v = verifySnapshot(snap, keys);
    assert.equal(v.problems.length, 0, 'every attachment of every part is there and decrypts'); assert.equal(v.checkedAttachments, 26);

    // after a reload nobody holds the arena any more: the new page sweeps it
    await page.reload(); await page.waitForSelector('#langFlag svg');
    await page.waitForFunction(async () => { const d = await navigator.storage.getDirectory(); for await (const [n] of d.entries()) if (n.startsWith('sci-arena-')) return false; return true; }, null, { timeout: 15_000 });
    assert.deepEqual(problems, [], 'no page errors');
  } finally { await browser.close(); srv.close(); }
});

test('browser version: without OPFS sync handles the import still works, in memory', { skip: !playwright && 'Playwright is not installed', timeout: 240_000 }, async () => {
  const tmp = mkTmp('sci-web-nofs-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const input = path.join(tmp, 'in', 'SignalBackups');
  const photo = (n) => { const b = Buffer.alloc(3000 + n * 700, n); Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////', 'base64').copy(b); return b; }; // JPEG header, then filler
  const lines = [], files = {};
  for (let i = 1; i <= 26; i++) { const n = `${String(i).padStart(8, '0')}-PHOTO-2026-02-01-10-${String(i).padStart(2, '0')}-00.jpg`; lines.push(`[01.02.26, 10:${String(i).padStart(2, '0')}:00] Zoe: \u200e<Anhang: ${n}>`); files[`WhatsApp Chat - Zoe/${n}`] = photo(i % 200 + 1); }
  files['WhatsApp Chat - Zoe/_chat.txt'] = Buffer.from(lines.join('\n') + '\n[01.02.26, 10:09:00] \u2800: Antwort\n');
  fs.writeFileSync(path.join(tmp, 'WhatsApp Chat - Zoe.zip'), Buffer.from(zipSync(files)));

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US' })).newPage();
    // the worker starts without sync access handles, as in a browser that lacks them
    await page.route('**/worker.js*', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: 'delete globalThis.FileSystemFileHandle?.prototype.createSyncAccessHandle;\n' + await res.text() });
    });
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    const arenas = () => page.evaluate(async () => { const d = await navigator.storage.getDirectory(); const out = []; for await (const [name, h] of d.entries()) if (name.startsWith('sci-arena-')) out.push({ name, size: (await h.getFile()).size }); return out; });
    await page.goto(`${srv.url}/importer/debug/`); await page.waitForSelector('#langFlag svg');
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles(path.join(tmp, 'WhatsApp Chat - Zoe.zip'));
    await page.waitForSelector('.chat', { timeout: 60_000 });
    await page.locator('.chat input[type=radio][name^=m]').nth(1).check();
    await page.locator('.grid2 input[dir=auto]').fill('Zoe'); await page.locator('.grid2 input[dir=ltr]').fill('+15555550142');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg.ok', { timeout: 120_000 });
    assert.match(await page.inputValue('#dbgText'), /storage: no OPFS here/);
    assert.deepEqual(await arenas(), [], 'no arena file was left');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#gMsg button.primary').click()]);
    const zp = path.join(tmp, 'out.zip'); await dl.saveAs(zp);
    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zp), out);
    const snap = findSnapshots(out).at(-1); const keys = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), keys)).ok, true);
    const v = verifySnapshot(snap, keys);
    assert.equal(v.problems.length, 0); assert.equal(v.checkedAttachments, 26);
    assert.deepEqual(problems, [], 'no page errors');
  } finally { await browser.close(); srv.close(); }
});

test('debug page: remove chats and a new recovery key; the tools are only on /importer/debug/; the old key does not open the result', { skip: !playwright && 'Playwright is not installed', timeout: 240_000 }, async () => {
  const tmp = mkTmp('sci-web-tools-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  assert.ok(fs.existsSync(path.join(site, 'importer', 'debug', 'index.html')), 'the debug page is under /importer/debug/');
  assert.equal(fs.existsSync(path.join(site, 'debug')), false, 'and no longer at /debug/');
  const { aep } = makeBackup(tmp, { crowd: 3 });
  const input = path.join(tmp, 'in', 'SignalBackups');
  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const ctx = await browser.newContext({ acceptDownloads: true, locale: 'en-US' }); await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: srv.url }).catch(() => {});
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    const open = async (url) => {
      await page.goto(url); await page.waitForSelector('#langFlag svg');
      const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
      await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    };
    await open(`${srv.url}/importer/`);
    assert.equal(await page.locator('#cD').isVisible(), false, 'the debug tools are not on the normal page');

    await open(`${srv.url}/importer/debug/`);
    assert.equal(await page.locator('#cD').isVisible(), true);
    // remove the chat of "Ben Schulz" and the chat with only a number
    assert.equal(await page.locator('#rmBox').evaluate((d) => d.open), false, 'the list of chats is folded away until it is wanted');
    await page.locator('#rmBox summary').click();
    await page.locator('#rmQ').fill('Ben');
    await page.locator('#rmList label', { hasText: 'Ben Schulz' }).locator('input').check();
    await page.locator('#rmQ').fill('');
    await page.waitForSelector('#rmSum:has-text("1 chat(s) will be removed")', { timeout: 30_000 });
    // the new key: suggested at once, 64 characters, another suggestion differs
    await page.check('#rkOn');
    const shown = async () => (await page.inputValue('#rkKey'));
    const k1 = await shown();
    assert.match(k1.replace(/ /g, ''), /^[a-z0-9]{64}$/); assert.equal(k1.split(' ').length, 16);
    await page.click('#rkNew'); const k2 = await shown(); assert.notEqual(k1, k2);
    await page.click('#rkCopy'); await page.waitForFunction(() => /Copied|copy it by hand/.test(document.getElementById('rkMsg').textContent));
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg.ok', { timeout: 120_000 });
    assert.match(await page.locator('#gMsg').innerText(), /Removed 1 chat\(s\) with 3 messages/);
    assert.match(await page.locator('#gMsg').innerText(), /NEW recovery key/);
    assert.ok((await page.locator('#gMsg code').innerText()).replace(/\s/g, '') === k2.replace(/ /g, ''), 'the result shows the key that was used');

    assert.equal(await page.inputValue('#partSel'), '0', 'one ZIP is the default');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#gMsg button.primary').click()]);
    await page.waitForSelector('a.zipLink', { timeout: 30_000 }); assert.equal(await page.locator('.partLink').count(), 0, 'one ZIP: a link to tap, no parts');
    assert.match(await page.locator('a.zipLink').innerText(), /^SignalBackups-\d{4}-\d\d-\d\d-\d{4}\.zip \(\d+ MB\)$/);
    const zp = path.join(tmp, 'out.zip'); await dl.saveAs(zp);
    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zp), out);
    const snap = findSnapshots(out).at(-1), key = k2.replace(/ /g, '');
    const keys = deriveKeys(snap, key);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), keys)).ok, true, "Signal's validator accepts it");
    const chats = summarize(readFrames(snap, keys.mbk)).chats;
    assert.equal(chats.some((c) => c.recipient?.name === 'Ben Schulz'), false, 'the chat is gone');
    assert.equal(chats.length, 7, 'the other chats are there');
    assert.throws(() => readFrames(snap, deriveKeys(snap, aep).mbk), 'the real key does not open the copy');
    assert.equal(verifySnapshot(snap, key).problems.length, 0);
    assert.deepEqual(problems, [], 'no page errors');
  } finally { await browser.close(); srv.close(); }
});

test('debug page: after a page that was ended by the system, the report says where it ended', { skip: !playwright && 'Playwright is not installed', timeout: 120_000 }, async () => {
  const tmp = mkTmp('sci-web-cut-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
    // the log of an earlier load that stops without "pagehide": what a page ended by the system leaves behind
    await page.addInitScript(() => sessionStorage.setItem('sci-debug-log', JSON.stringify([
      '[   0.0s] page loaded (debug page)', '[  90.1s] media: 125 files done, 410 MB read, largest 40 MB [browser disk 512 MB]', '[  91.0s] media: about to read file no. 126, 90 MB (125 done, 410 MB so far)'])));
    await page.goto(`${srv.url}/importer/debug/`); await page.waitForSelector('#langFlag svg');
    const report = await page.inputValue('#dbgText');
    assert.match(report, /--- Where the earlier page ended ---\nLast step logged: media: about to read file no\. 126, 90 MB \(125 done, 410 MB so far\)\nLast media progress: media: 125 files done, 410 MB read, largest 40 MB \[browser disk 512 MB\]/);
    assert.match(report, /most likely ended by the system/);
    assert.ok(!/The run itself had finished/.test(report));
    // an earlier load whose run was logged to its end (import and save) and was put away later: no talk of lack of memory
    const page2 = await (await browser.newContext({ locale: 'en-US' })).newPage();
    await page2.addInitScript(() => sessionStorage.setItem('sci-debug-log', JSON.stringify([
      '[   0.0s] page loaded (debug page)', '[  10.0s] api /api/import ...', '[  60.0s] media: 125 files done, 410 MB read, largest 40 MB', '[  70.0s] api /api/import ok in 60000 ms', '[  80.0s] save: done', '[ 300.0s] page is visible'])));
    await page2.goto(`${srv.url}/importer/debug/`); await page2.waitForSelector('#langFlag svg');
    const report2 = await page2.inputValue('#dbgText');
    assert.match(report2, /The run itself had finished/);
    assert.ok(!/lack of memory\)\. Memory itself/.test(report2));
  } finally { await browser.close(); srv.close(); }
});

test('browser version: big files (stored and compressed in the ZIP) are encrypted and checked in pieces, and the result is valid', { skip: !playwright && 'Playwright is not installed', timeout: 400_000 }, async () => {
  const tmp = mkTmp('sci-web-big-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const input = path.join(tmp, 'in', 'SignalBackups');
  // two "videos" of 20 MB: one stored, one compressed (random data does not shrink, but the entry is a real deflate stream)
  const video = (seed) => { const b = Buffer.alloc(20 * 1048576); for (let o = 0; o < b.length; o += 65536) crypto.randomBytes(Math.min(65536, b.length - o)).copy(b, o); Buffer.from('\0\0\0\x18ftypmp42').copy(b); b[20] = seed; return new Uint8Array(b); };
  const n1 = '00000001-VIDEO-2026-02-01-10-01-00.mp4', n2 = '00000002-VIDEO-2026-02-01-10-02-00.mp4', n3 = '00000003-PHOTO-2026-02-01-10-03-00.jpg';
  const v1 = video(1), v2 = video(2);
  const files = {
    [`WhatsApp Chat - Zoe/${n1}`]: [v1, { level: 0 }], [`WhatsApp Chat - Zoe/${n2}`]: [v2, { level: 6 }],
    [`WhatsApp Chat - Zoe/${n3}`]: Buffer.concat([Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////', 'base64'), crypto.randomBytes(5000)]),
    'WhatsApp Chat - Zoe/_chat.txt': Buffer.from(`[01.02.26, 10:01:00] Zoe: \u200e<Anhang: ${n1}>\n[01.02.26, 10:02:00] Zoe: \u200e<Anhang: ${n2}>\n[01.02.26, 10:03:00] Zoe: \u200e<Anhang: ${n3}>\n[01.02.26, 10:09:00] \u2800: Antwort\n`),
  };
  fs.writeFileSync(path.join(tmp, 'WhatsApp Chat - Zoe.zip'), Buffer.from(zipSync(files)));
  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US' })).newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    await page.goto(`${srv.url}/importer/debug/`); await page.waitForSelector('#langFlag svg');
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles(path.join(tmp, 'WhatsApp Chat - Zoe.zip'));
    await page.waitForSelector('.chat', { timeout: 60_000 });
    await page.locator('.chat input[type=radio][name^=m]').nth(1).check();
    await page.locator('.grid2 input[dir=auto]').fill('Zoe'); await page.locator('.grid2 input[dir=ltr]').fill('+15555550142');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 120_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg.ok', { timeout: 300_000 });
    const report = await page.inputValue('#dbgText');
    assert.match(report, /media: about to read file no\. 1, 20 MB \(0 done, 0\.0 MB so far, in pieces\)/);
    assert.match(report, /media: about to read file no\. 2, 20 MB \(1 done, 20 MB so far, in pieces\)/);
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), page.locator('#gMsg button.primary').click()]);
    const zp = path.join(tmp, 'out.zip'); await dl.saveAs(zp);
    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zp), out);
    const snap = findSnapshots(out).at(-1), keys = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), keys)).ok, true, "Signal's validator accepts it");
    const v = verifySnapshot(snap, aep); // the check in the test reads the big files in pieces as well
    assert.equal(v.problems.length, 0); assert.equal(v.checkedAttachments, 3);
    // what was stored is what went in: the hash of each original video is in the backup (and the check above decrypted every file against it)
    const frames = readFrames(snap, keys.mbk), raw = Buffer.concat(frames);
    for (const v of [v1, v2]) assert.equal(raw.includes(crypto.createHash('sha256').update(v).digest()), true, 'the hash of the original video is in the backup');
    assert.equal(summarize(frames).chats.find((c) => c.recipient?.name === 'Zoe').messageCount, 4);
    assert.deepEqual(problems, [], 'no page errors');
  } finally { await browser.close(); srv.close(); }
});

test('browser version: update messages that are already in a chat (a call that was imported as text), the box can be switched off', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-upd-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp); // chat 2 holds "Hallo" (minute 1, them), "Hi" (minute 2, you) and "gleich" (minute 5, them): 02:41, 02:42, 02:45 UTC
  const input = path.join(tmp, 'in', 'SignalBackups');
  const exp = path.join(tmp, 'WhatsApp Chat - Anna'); fs.mkdirSync(exp);
  fs.writeFileSync(path.join(exp, '_chat.txt'), [
    '[02.02.26, 02:41:00] Anna: ‎Sprachanruf. ‎Keine Antwort', // what the older version had read as the text "Hallo"
    '[02.02.26, 02:42:00] ⠀: Hi',
    '[02.02.26, 02:50:00] Anna: neu',
  ].join('\n') + '\n');

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US', timezoneId: 'UTC' })).newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.waitForSelector('#bPicked span');
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddDir')]); await fc2.setFiles(exp);
    await page.waitForSelector('.chat .target select', { timeout: 60_000 });
    await page.locator('.chat .target input[type=radio]').first().check();
    await page.locator('.chat .target select').selectOption('2');
    const box = page.locator('.chat label.check input[type=checkbox]');
    assert.equal(await box.isChecked(), true, 'updating is on by default');
    await page.waitForFunction(() => /Updated/.test(document.querySelector('.chat .preview')?.textContent ?? ''), null, { timeout: 60_000 });
    assert.match(await page.locator('.chat .preview').innerText(), /New messages: 1/);
    await box.uncheck();
    await page.waitForFunction(() => /New messages: 2/.test(document.querySelector('.chat .preview')?.textContent ?? ''), null, { timeout: 60_000 });
    assert.doesNotMatch(await page.locator('.chat .preview').innerText(), /Updated/);
    await box.check();
    await page.waitForFunction(() => /Updated/.test(document.querySelector('.chat .preview')?.textContent ?? ''), null, { timeout: 60_000 });
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#gMsg button.primary').click()]);
    const zipPath = path.join(tmp, 'result.zip'); await dl.saveAs(zipPath);
    assert.deepEqual(problems, [], 'no page errors');

    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zipPath), out);
    const snap = findSnapshots(out).at(-1);
    const k = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), k)).ok, true, "Signal's validator accepts the updated backup");
    const sum = summarize(readFrames(snap, k.mbk));
    assert.equal(sum.chats.find((c) => c.chatId === 2n).messageCount, 4, 'Hallo became the call, "neu" was added: 4, not 5');
  } finally { await browser.close(); srv.close(); }
});

test('browser version: several files at once, a chat .txt on its own, or a chat .txt together with its photos', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-txt-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const input = path.join(tmp, 'in', 'SignalBackups');
  const files = path.join(tmp, 'files'); fs.mkdirSync(files);
  const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
  const a = path.join(files, 'WhatsApp Chat mit Anna.txt'), b = path.join(files, 'WhatsApp Chat mit Ben.txt');
  fs.writeFileSync(a, '[01.02.26, 10:00:00] Anna: Hallo\n[01.02.26, 10:01:00] ⠀: Hi\n');
  fs.writeFileSync(b, '[01.02.26, 11:00:00] Ben: Moin\n[01.02.26, 11:01:00] ⠀: Hallo Ben\n[01.02.26, 11:02:00] Ben: ‎<Anhang: 0001-PHOTO-2026.jpg>\n');
  const photo = path.join(files, '0001-PHOTO-2026.jpg'); fs.writeFileSync(photo, JPEG);

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ locale: 'en-US', timezoneId: 'UTC' })).newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.waitForSelector('#bPicked span');
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });

    // two chat text files in one go: two chats
    const [fc1] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc1.setFiles([a, b]);
    await page.waitForFunction(() => document.querySelectorAll('.chat').length === 2, null, { timeout: 60_000 });
    assert.match(await page.locator('.chat .title').first().innerText(), /Anna/);
    // one chat text together with its photo: one chat that has the photo
    const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc2.setFiles([b, photo]);
    await page.waitForFunction(() => document.querySelectorAll('.chat').length === 3, null, { timeout: 60_000 });
    const meta = await page.locator('.chat .meta').allInnerTexts();
    assert.equal(meta.length, 3); assert.match(meta[2], /Files: 1/, 'the chat that came with its photo has the file: ' + meta.join(' | '));
    assert.deepEqual(problems, [], 'no page errors');
  } finally { await browser.close(); srv.close(); }
});

test('browser version: a ZIP and a .txt of the same new person share one target (type the number once), overlapping messages come once', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-same-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const input = path.join(tmp, 'in', 'SignalBackups');
  const at = (h) => `[01.02.26, ${h}]`;
  const NOTICE = `${at('09:00:00')} Clara Test: ‎Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.`;
  const zip = path.join(tmp, 'WhatsApp Chat - Clara Test.zip');
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from([NOTICE, `${at('10:00:00')} Clara Test: Hallo`, `${at('10:01:00')} Ich: Hi`, `${at('10:03:00')} Ich: ok`].join('\n') + '\n') }));
  const txt = path.join(tmp, 'WhatsApp Chat mit Clara Test.txt');
  fs.writeFileSync(txt, [NOTICE, `${at('09:59:00')} Clara Test: früher`, `${at('10:01:00')} Ich: Hi`, `${at('10:04:00')} Clara Test: neu`].join('\n') + '\n');

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US', timezoneId: 'UTC' })).newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.waitForSelector('#bPicked span');
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles([zip, txt]);
    await page.waitForFunction(() => document.querySelectorAll('.chat').length === 2, null, { timeout: 60_000 });
    assert.equal(await page.locator('.chat .msg.ok').count(), 1, 'the second export says it is the same chat');
    await page.locator('.chat').first().locator('input[dir=ltr]').fill('+4915550777001');
    assert.equal(await page.locator('.chat').nth(1).locator('input[dir=ltr]').inputValue(), '+4915550777001', 'the number appears on the other card at once');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#gMsg button.primary').click()]);
    const zipPath = path.join(tmp, 'result.zip'); await dl.saveAs(zipPath);
    assert.deepEqual(problems, [], 'no page errors');
    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zipPath), out);
    const snap = findSnapshots(out).at(-1), k = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), k)).ok, true);
    const chats = summarize(readFrames(snap, k.mbk)).chats.filter((c) => c.recipient?.e164 === '+4915550777001');
    assert.equal(chats.length, 1, 'one chat for the person');
    assert.equal(chats[0].messageCount, 5, 'früher, Hallo, Hi, ok, neu: each once');
  } finally { await browser.close(); srv.close(); }
});

test('debug page: the report carries counts, line shapes and step times (no names or texts); the normal page logs none of it', { skip: !playwright && 'Playwright is not installed', timeout: 240_000 }, async () => {
  const tmp = mkTmp('sci-web-dbgd-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const input = path.join(tmp, 'in', 'SignalBackups');
  const exp = path.join(tmp, 'WhatsApp Chat mit Zacharias Quelle.txt');
  fs.writeFileSync(exp, ['[01.02.26, 09:00:00] Zacharias Quelle: ‎Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.', '[01.02.26, 10:00:00] Zacharias Quelle: Geheimer Satz', '[01.02.26, 10:01:00] Ich: Antwort', '[01.02.26, 10:02:00] Zacharias Quelle: ‎Sprachanruf. ‎2 Std.'].join('\n') + '\n');
  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  const flow = async (url) => {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'en-US', timezoneId: 'UTC' })).newPage();
    await page.goto(url); await page.waitForSelector('#langFlag svg');
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(input);
    await page.waitForSelector('#bPicked span'); await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles([exp]);
    await page.waitForSelector('.chat input[dir=ltr]', { timeout: 60_000 });
    await page.fill('.chat input[dir=ltr]', '+4915550123456');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
    return page;
  };
  try {
    const dbg = await flow(`${srv.url}/importer/debug/`);
    assert.equal(await dbg.locator('#dbgShapes').isChecked(), true, 'shapes are on by default');
    assert.equal(await dbg.locator('#dbgSamples').isChecked(), false, 'sample lines are off by default');
    const report = await dbg.locator('#dbgText').inputValue();
    assert.match(report, /debug: job 1: messages by kind as read/);
    assert.match(report, /line shape x1: call: Sprachanruf\. 9 Std\./);
    assert.match(report, /debug: job 1: chat #\d+ .* before \{\} after \{.*\}; matched exactly 0/);
    assert.match(report, /debug: end result: chat #\d+/);
    assert.match(report, /debug: encrypting and writing the snapshot took \d+ ms/);
    assert.ok(!/Zacharias|Quelle|Geheimer|Antwort|4915550123456/.test(report), 'no name, text or number in the report');
    assert.ok(await dbg.locator('#dbgSave').count(), 'the report can be saved as a file');

    const normal = await flow(`${srv.url}/importer/`);
    const lines = await normal.evaluate(() => DBG.lines.join('\n'));
    assert.match(lines, /job 1\/1: \d+ frames built/, 'the normal log is still there');
    assert.ok(!/debug: /.test(lines), 'but none of the detail');
  } finally { await browser.close(); srv.close(); }
});

test('browser version: an old copy of the worker file from the browser\'s memory is noticed and replaced', { skip: !playwright && 'Playwright is not installed', timeout: 120_000 }, async () => {
  const tmp = mkTmp('sci-web-stale-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
    const asked = [];
    // the first request for the worker gets an old worker that does not say its version (like an older file kept by the browser)
    await page.route('**/importer/worker.js*', (route) => {
      asked.push(route.request().url());
      if (asked.length === 1) return route.fulfill({ status: 200, contentType: 'text/javascript', body: "self.postMessage({ event: 'ready' });" });
      return route.continue();
    });
    await page.goto(`${srv.url}/importer/debug/`); await page.waitForSelector('#langFlag svg');
    await page.waitForFunction(() => /worker: version/.test(document.getElementById('dbgText').value), null, { timeout: 30_000 });
    const report = await page.inputValue('#dbgText');
    assert.equal(asked.length, 2, 'the worker was fetched again');
    assert.match(asked[0], new RegExp(`worker\\.js\\?v=${version.replace(/\./g, '\\.')}$`), 'the version is part of the address');
    assert.match(asked[1], /&t=\d+$/, 'the second request cannot come from the memory');
    assert.match(report, /WORKER: it is version unknown .* the browser used an old copy/);
    assert.match(report, new RegExp(`worker: version ${version.replace(/\./g, '\\.')} \\(after an old copy was replaced\\)`));
    assert.match(report, new RegExp(`Worker \\(the engine\\): version ${version.replace(/\./g, '\\.')}\\n`));
    assert.ok(!/NOT the same/.test(report));
  } finally { await browser.close(); await srv.close(); }
});

test('developer report on the normal page: a file the program does not know becomes a report without its content, with no network', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-rep-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const file = path.join(tmp, 'WhatsApp Chat mit Zebulon.txt'); // the Android way of writing lines, which is not read yet
  fs.writeFileSync(file, '12.03.24, 14:06 - Zebulon: Kartoffelsalat\n12.03.24, 14:07 - Gartenzwerg: hunter2\n');
  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const ctx = await browser.newContext({ locale: 'de-DE', viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await ctx.newPage();
    const external = [], problems = [];
    page.on('request', (r) => { if (!r.url().startsWith(srv.url) && !/^(blob|data):/.test(r.url())) external.push(r.url()); });
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    await page.click('#repBox > summary');
    await page.setInputFiles('#repFiles', file);
    await page.fill('#repWhat', 'Export vom Android-Telefon wird nicht erkannt');
    await page.click('#repMake');
    await page.waitForSelector('#repText', { state: 'visible', timeout: 60_000 });
    const report = await page.inputValue('#repText');
    for (const word of ['Zebulon', 'Kartoffelsalat', 'Gartenzwerg', 'hunter2']) assert.ok(!report.includes(word), `the report holds "${word}":\n${report}`);
    assert.match(report, /developer report/); assert.match(report, /Export vom Android-Telefon/);
    assert.match(report, /99\.99\.99, 99:99 - /); assert.match(report, /recognized by the program: no/); assert.match(report, /Browser: .*Chrom/);
    await page.click('#repCopy');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), report);
    assert.match(await page.getAttribute('a[data-i18n="rep.issue"]', 'href'), /issues\/new\?template=report\.yml$/);
    assert.equal(await page.locator('#dbg').isHidden(), true, 'the debug card stays on the debug page');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
    assert.deepEqual(external, []); assert.deepEqual(problems, []);
  } finally { await browser.close(); await srv.close(); }
});

test('browser version: the backup can be chosen as a ZIP (stored or compressed), also on a narrow phone screen', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-webzip-'), site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts/build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const dir = path.join(tmp, 'in', 'SignalBackups'), entries = {};
  for (const f of fs.readdirSync(dir, { recursive: true })) { const full = path.join(dir, f); if (fs.statSync(full).isFile()) entries[`SignalBackups/${f.split(path.sep).join('/')}`] = fs.readFileSync(full); }
  const chat = path.join(tmp, 'WhatsApp Chat - Anna Meier.zip');
  fs.writeFileSync(chat, zipSync({ '_chat.txt': Buffer.from('[01.02.26, 10:00:00] Anna Meier: Hallo\n[01.02.26, 10:01:00] ⠀: Antwort\n') }));
  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    for (const level of [0, 6]) {
      const packed = path.join(tmp, `backup-${level}.zip`);
      fs.writeFileSync(packed, zipSync(entries, { level }));
      const page = await (await browser.newContext({ locale: 'en-US', viewport: { width: 360, height: 740 } })).newPage();
      const problems = []; page.on('pageerror', (e) => problems.push(e.message));
      await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
      const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bZip')]); await fc.setFiles(packed);
      await page.waitForFunction(() => document.getElementById('bpath').value !== '');
      await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c2:not(.shut)', { timeout: 60_000 });
      const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc2.setFiles(chat);
      await page.waitForSelector('.chat');
      await page.waitForFunction(() => !document.getElementById('bNext').disabled, null, { timeout: 60_000 });
      await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg.ok', { timeout: 60_000 });
      assert.deepEqual(problems, [], `ZIP level ${level}`);
      await page.context().close();
    }
  } finally { await browser.close(); srv.close?.(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('browser version: says so when the browser runs without its JavaScript accelerator, and only then', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-jit-'), site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts/build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const srv = await serveSite(site);
  try {
    for (const [args, shown] of [[[], false], [['--js-flags=--jitless'], true]]) {
      const browser = await playwright.chromium.launch({ args });
      try {
        const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
        await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg', { timeout: 60_000 });
        assert.equal(await page.locator('#slowBox').isVisible(), shown);
      } finally { await browser.close(); }
    }
  } finally { srv.close?.(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('browser version: a password-protected Threema export is unlocked and imported', { skip: !playwright && 'Playwright is not installed', timeout: 180_000 }, async () => {
  const tmp = mkTmp('sci-web-thr-');
  const site = path.join(tmp, 'site');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { env: { ...process.env, WEB_OUT: site }, stdio: 'pipe' });
  const { aep } = makeBackup(tmp);
  const photo = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
  const name = '20261216-100300-123-file-image-20261216-100300-100.jpeg';
  const line = (t, body) => `>>> 16. Dezember 2026 um ${t} MEZ: ${body}\r\n`;
  const file = path.join(tmp, 'Threema_Anna Neu_202612161005.zip');
  fs.writeFileSync(file, aesZip({ 'messages.txt': line('10:00:00', 'Hallo aus Threema') + line('10:03:00', `Datei (${name})`), [name]: photo }, 'passwort'));

  const srv = await serveSite(site);
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, locale: 'de-DE' })).newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`${srv.url}/importer/`); await page.waitForSelector('#langFlag svg');
    let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#bBrowse')]); await fc.setFiles(path.join(tmp, 'in', 'SignalBackups'));
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c1.done', { timeout: 60_000 });
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#eAddZip')]); await fc.setFiles(file);
    await page.waitForSelector('.chat input.secret, .chat input[type=password]', { timeout: 60_000 });
    const card = page.locator('.chat').first(), unlock = card.getByRole('button', { name: 'Entsperren' });
    await card.locator('input').fill('falsch'); await unlock.click();
    await page.waitForFunction(() => /Falsches Passwort/.test(document.body.innerText), null, { timeout: 60_000 });
    await card.locator('input').fill('passwort'); await unlock.click();
    await page.waitForFunction(() => /Threema · /.test(document.querySelector('.chat')?.innerText ?? ''), null, { timeout: 60_000 });
    await card.locator('input[type=radio][name^=m]').nth(1).check();
    await card.locator('.grid2 input[dir=auto]').fill('Anna Neu');
    await card.locator('.grid2 input[dir=ltr]').fill('+15555550101');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60_000 });
    await page.click('#bNext'); await page.click('#go'); await page.waitForSelector('#gMsg .msg', { timeout: 120_000 });
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#gMsg button.primary').click()]);
    const zipPath = path.join(tmp, 'result.zip'); await dl.saveAs(zipPath);
    assert.deepEqual(problems, [], 'no page errors');
    const out = path.join(tmp, 'unpacked'); await extractZip(ZipFS.open(zipPath), out);
    const snap = findSnapshots(out).at(-1); const k = deriveKeys(snap, aep);
    assert.equal((await validateMain(fs.readFileSync(path.join(snap, 'main')), k)).ok, true, "Signal's validator accepts the backup");
    assert.equal(verifySnapshot(snap, k).problems.length, 0);
  } finally { await browser.close(); srv.close(); }
});
