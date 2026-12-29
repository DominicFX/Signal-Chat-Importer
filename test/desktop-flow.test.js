import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { zipSync } from 'fflate';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createServer } from '../src/server.js';
import { setFfmpegTool } from '../src/media.js';
import { mkTmp } from './helpers/tmp.js';
import { makeBackup } from './helpers/mergeFixture.js';

// The page as the desktop app shows it (local server, "Browse..." answered by the program), driven in a real Chromium.
let playwright = null; try { playwright = createRequire(import.meta.url)('playwright'); } catch { /* not installed */ }

test('desktop flow: every Browse button, the three steps and Create backup', { skip: !playwright && 'Playwright is not installed', timeout: 120_000 }, async () => {
  const tmp = mkTmp('sci-desk-');
  const { aep } = makeBackup(tmp);
  const backup = path.join(tmp, 'in', 'SignalBackups'), out = path.join(tmp, 'out'), zip = path.join(tmp, 'WhatsApp Chat - Anna Meier.zip');
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from('[01.02.26, 10:00:00] Anna Meier: Hallo\n[01.02.26, 10:01:00] ⠀: Antwort\n') }));
  const srv = createServer({ pickPath: async (kind) => (kind === 'backup' ? backup : kind === 'out' ? out : [zip]) });
  const url = await srv.start();
  const browser = await playwright.chromium.launch();
  try {
    const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
    const problems = []; page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(url); await page.waitForSelector('#langFlag svg');
    assert.equal(await page.locator('#c2.shut').count() + await page.locator('#c3.shut').count(), 2, 'only the first step is open');
    await page.click('#bBrowse'); await page.waitForFunction(() => document.getElementById('bpath').value !== '');
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c2:not(.shut)', { timeout: 60_000 });
    assert.equal(await page.locator('#c1.shut.done').count(), 1, 'the finished step folds up');
    await page.click('#eAddZip'); await page.waitForSelector('.chat');
    await page.waitForFunction(() => !document.getElementById('bNext').disabled, null, { timeout: 30_000 });
    await page.click('#bNext');
    assert.equal(await page.locator('#go').isDisabled(), true, 'no output folder yet');
    await page.click('#oBrowse');
    await page.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 30_000 }); // used to stay grey after "Browse..."
    await page.click('#go'); await page.waitForSelector('#gMsg .msg.ok', { timeout: 60_000 });
    assert.ok(fs.existsSync(path.join(out, 'SignalBackups')));
    await page.click('#c1 h2'); assert.equal(await page.locator('#c1.shut').count(), 0, 'a finished step can be opened again');
    assert.deepEqual(problems, []);
  } finally { await browser.close(); srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

// Without an AAC encoder and without ffmpeg (for example the desktop app on Linux), step 3 offers the add-on.
const bundled = (() => { try { return fs.existsSync(createRequire(import.meta.url)('ffmpeg-static')); } catch { return false; } })();

test('desktop flow: voice messages offer the add-on, one click installs it', { skip: (!playwright && 'Playwright is not installed') || (bundled && 'ffmpeg-static is installed here') || (process.platform === 'win32' && 'uses a shell script as the program'), timeout: 120_000 }, async () => {
  const tmp = mkTmp('sci-voice-'), path0 = process.env.PATH;
  process.env.PATH = ''; setFfmpegTool(null); // no ffmpeg on this "computer"
  const gz = zlib.gzipSync(Buffer.from('#!/bin/sh\nexit 0\n'));
  const file = { sha256: crypto.createHash('sha256').update(gz).digest('hex'), size: gz.length };
  const { aep } = makeBackup(tmp);
  const backup = path.join(tmp, 'in', 'SignalBackups'), zip = path.join(tmp, 'WhatsApp Chat - Anna Meier.zip');
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from('[01.02.26, 10:00:00] Anna Meier: ‎<Anhang: 00000001-AUDIO-2026-02-01-10-00-00.opus>\n[01.02.26, 10:01:00] ⠀: Antwort\n'), '00000001-AUDIO-2026-02-01-10-00-00.opus': Buffer.from('OggS') }));
  const srv = createServer({ pickPath: async (kind) => (kind === 'backup' ? backup : [zip]), voiceTool: { dir: path.join(tmp, 'tools'), file, fetch: async () => new Response(gz) } });
  const url = await srv.start();
  const browser = await playwright.chromium.launch({ env: { ...process.env, PATH: path0 } });
  try {
    const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
    const problems = []; page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(url); await page.waitForSelector('#langFlag svg');
    await page.click('#bBrowse'); await page.waitForFunction(() => document.getElementById('bpath').value !== '');
    await page.fill('#bkey', aep); await page.click('#bOpen'); await page.waitForSelector('#c2:not(.shut)', { timeout: 60_000 });
    await page.click('#eAddZip'); await page.waitForSelector('.chat');
    await page.waitForFunction(() => !document.getElementById('bNext').disabled, null, { timeout: 30_000 });
    await page.click('#bNext');
    await page.waitForSelector('#voiceInstall');
    assert.match(await page.locator('#voiceBox').innerText(), /Voice messages in this import: 1\b/);
    await page.click('#voiceInstall'); await page.waitForSelector('#voiceBox .msg.ok');
    assert.ok(fs.existsSync(path.join(tmp, 'tools', 'ffmpeg')));
    assert.deepEqual(problems, []);
  } finally { process.env.PATH = path0; setFfmpegTool(null); await browser.close(); srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
