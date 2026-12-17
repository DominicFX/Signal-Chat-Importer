import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { createServer } from '../src/server.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { makeBackup } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// Findings of a test on macOS (everything invented here).
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
const at = (hms) => `[01.02.26, ${hms}]`;
const CHAT = [`${at('10:00:00')} Anna: Hallo`, `${at('10:01:00')} Ich: Hi`, `${at('10:02:00')} Anna: <Anhang: 0001-PHOTO-2026.jpg>`, `${at('10:03:00')} Ich: ok`].join('\n') + '\n';

function exportZip(root, name = 'WhatsApp Chat - Anna Meier.zip', chat = CHAT) {
  const zip = path.join(root, name);
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from(chat), '0001-PHOTO-2026.jpg': JPEG }));
  return zip;
}
const job = async (zip, chatId = 2n) => {
  const prep = await prepareExport(zip);
  return { label: 'x', exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'existing', chatId } };
};

// ---- the original backup is never written to
test('the output folder may not be the backup folder, its parent or a folder inside it; a neighbour is fine', async () => {
  const root = mkTmp('out-');
  const { aep, dir } = makeBackup(root); // <root>/in/SignalBackups/signal-backup-...
  const original = path.dirname(dir);
  const jobs = [await job(exportZip(root))];
  const before = fs.readdirSync(original).sort();
  for (const bad of [original, path.dirname(original), path.join(original, 'neu'), dir]) {
    await assert.rejects(() => runJobs({ snapshotDir: dir, key: aep, outDir: bad, validate: null, jobs }), (e) => e.code === 'outFolderInsideBackup', bad);
  }
  assert.deepEqual(fs.readdirSync(original).sort(), before, 'the original folder was not touched');
  assert.ok(!fs.existsSync(path.join(original, 'SignalBackups')));
  const ok = await runJobs({ snapshotDir: dir, key: aep, outDir: path.join(root, 'out'), validate: null, jobs });
  assert.ok(ok.results.every((r) => r.ok));
});

test('a symlink to the backup folder does not get around the check', async (t) => {
  const root = mkTmp('outl-');
  const { aep, dir } = makeBackup(root);
  const link = path.join(root, 'ziel');
  try { fs.symlinkSync(path.dirname(path.dirname(dir)), link); } catch { t.skip('no symlinks here'); return; } // <root>/ziel -> <root>/in
  const jobs = [await job(exportZip(root))];
  await assert.rejects(() => runJobs({ snapshotDir: dir, key: aep, outDir: link, validate: null, jobs }), (e) => e.code === 'outFolderInsideBackup');
});

// ---- npm run ui started nothing when the path had a space, an umlaut or a symlink
test('the UI server starts when the path holds a space, an umlaut or a symlink', async (t) => {
  const root = mkTmp('srv-');
  const folder = path.join(root, 'Prüfung Ordner');
  fs.mkdirSync(folder);
  const link = path.join(folder, 'server.js');
  try { fs.symlinkSync(path.join(ROOT, 'src', 'server.js'), link); } catch { t.skip('no symlinks here'); return; }
  const child = spawn(process.execPath, [link], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const said = await new Promise((resolve) => {
      let out = '';
      const timer = setTimeout(() => resolve(out), 15000);
      child.stdout.on('data', (d) => { out += d; if (/UI running at/.test(out)) { clearTimeout(timer); resolve(out); } });
      child.on('exit', () => { clearTimeout(timer); resolve(out); });
    });
    assert.match(said, /UI running at:\s+http:\/\/127\.0\.0\.1:\d+\//);
  } finally { child.kill(); }
});

// ---- the card of an export whose "me" is unknown starts as a group and turns into a one-to-one chat when the user says who they are
test('server: choosing "me" turns a card that looked like a group into a one-to-one chat with a suggestion', async () => {
  const root = mkTmp('me-');
  const { aep, dir } = makeBackup(root);
  const zip = exportZip(root);
  const srv = createServer({});
  try {
    const url = await srv.start(); const base = new URL(url).origin;
    const first = await fetch(url, { redirect: 'manual' });
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0];
    const post = (p, body) => fetch(base + p, { method: 'POST', headers: { cookie, 'x-requested-with': 'sci', 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());
    const opened = await post('/api/backup', { path: path.dirname(dir), key: aep });
    assert.ok(opened.chats, JSON.stringify(opened));
    const add = await post('/api/exports/add', { paths: [zip], tz: 'Europe/Berlin' });
    assert.equal(add.failed.length, 0, JSON.stringify(add.failed));
    const card = add.added[0];
    assert.equal(card.isGroup, true, 'without "me" both senders count as partners (this is why the card looked like a group)');
    const s = await post('/api/exports/settings', { id: card.id, me: 'Ich', tz: 'Europe/Berlin' });
    assert.equal(s.isGroup, false);
    assert.deepEqual(s.partners, ['Anna']);
    assert.ok(s.suggestion, 'the suggested chat is worked out again for a one-to-one chat');
    assert.equal(s.title, 'Anna');
  } finally { srv.stop(); }
});

// ---- command line: an option without a value, and plain messages instead of Node errors
test('command line: --chat without a value and missing paths give a plain message, nothing is written', () => {
  const root = mkTmp('cli-');
  const { aep, dir } = makeBackup(root);
  const zip = exportZip(root);
  const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'src', 'cli.js'), ...args], { encoding: 'utf8', env: { ...process.env, SIGNAL_KEY: aep } });
  const out = path.join(root, 'out');
  const base = [`--backup=${path.dirname(dir)}`, `--export=${zip}`];
  let r = run('import', ...base, '--chat', `--out=${out}`);
  assert.equal(r.status, 1); assert.match(r.stderr, /--chat needs a value/); assert.ok(!fs.existsSync(out), 'nothing was written');
  r = run('import', ...base, '--chat=abc', `--out=${out}`);
  assert.match(r.stderr, /--chat must be a chat number/);
  r = run('import', `--backup=${path.join(root, 'nix')}`, `--export=${zip}`, '--chat=2', `--out=${out}`);
  assert.match(r.stderr, /Backup folder not found/);
  r = run('import', `--backup=${zip}`, `--export=${zip}`, '--chat=2', `--out=${out}`);
  assert.match(r.stderr, /Not a folder/);
  r = run('import', ...base, '--chat=2', `--out=${out}`, `--key-file=${path.join(root, 'nix.txt')}`);
  assert.match(r.stderr, /File not found \(--key-file\)/);
  r = run('import', `--backup=${path.dirname(dir)}`, `--export=${path.join(root, 'nix.zip')}`, '--chat=2', `--out=${out}`);
  assert.match(r.stderr, /Export not found/);
  r = run('import', ...base, '--chat=2', `--out=${path.dirname(dir)}`, '--me=Ich');
  assert.equal(r.status, 1); assert.match(r.stderr, /output folder must not be/);
});

// ---- a symlink inside an export folder that points out of it
test('an export folder: a symlink that points out of the folder is not read as an attachment', async (t) => {
  const { openExport } = await import('../src/zipfs.js');
  const root = mkTmp('lnk-');
  const dir = path.join(root, 'export'), outside = path.join(root, 'geheim.txt');
  fs.mkdirSync(dir);
  fs.writeFileSync(outside, 'nicht Teil des Exports');
  fs.writeFileSync(path.join(dir, 'echt.jpg'), JPEG);
  try { fs.symlinkSync(outside, path.join(dir, 'link.jpg')); fs.symlinkSync(path.join(dir, 'echt.jpg'), path.join(dir, 'innen.jpg')); } catch { t.skip('no symlinks here'); return; }
  const fsx = openExport(dir);
  assert.equal(fsx.resolve('echt.jpg'), 'echt.jpg');
  assert.equal(fsx.resolve('innen.jpg'), 'innen.jpg', 'a link that stays inside the folder is fine');
  assert.equal(fsx.resolve('link.jpg'), null, 'a link to a file outside is not part of the export');
  assert.equal(fsx.sizeOf('link.jpg'), 0);
});

test('a name for "me" that is not a sender of the export is warned about', async () => {
  const root = mkTmp('me2-');
  const prep = await prepareExport(exportZip(root));
  const wrong = prep.source.load(prep.dir, { me: 'Nobody', timeZone: 'UTC' });
  assert.ok(wrong.warnings.some((w) => /not a sender of this export/.test(w)));
  assert.ok(!wrong.warnings.some((w) => w.includes('Nobody')), 'the warning does not repeat the name');
  const right = prep.source.load(prep.dir, { me: 'Ich', timeZone: 'UTC' });
  assert.ok(!right.warnings.some((w) => /not a sender/.test(w)));
  prep.cleanup();
});

test('an empty (0 byte) attachment is left out with a warning, in the preview as in the import', async () => {
  const root = mkTmp('empty-');
  const { aep, dir } = makeBackup(root);
  const zip = path.join(root, 'WhatsApp Chat - Anna Meier.zip');
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from(CHAT), '0001-PHOTO-2026.jpg': new Uint8Array(0) }));
  const jobs = [await job(zip)];
  const plan = await runJobs({ snapshotDir: dir, key: aep, outDir: null, jobs });
  const r = await runJobs({ snapshotDir: dir, key: aep, outDir: path.join(root, 'out'), validate: null, jobs });
  assert.equal(plan.results[0].stats.attachment, 0);
  assert.equal(r.results[0].stats.attachment, 0);
  assert.equal(r.newMedia, 0);
  assert.ok(r.warnings.some((w) => /empty \(0 bytes\)/.test(w)), JSON.stringify(r.warnings));
});

// ---- path fields: quotes, spaces at the ends, ~; no relative paths
test('server: path fields understand quotes, spaces and ~ and refuse a relative path', async () => {
  const root = mkTmp('paths-');
  const { aep, dir } = makeBackup(root);
  const zip = exportZip(root);
  const home = process.env.HOME;
  process.env.HOME = root; // so that "~/..." points into the test folder
  const srv = createServer({});
  try {
    const url = await srv.start(); const base = new URL(url).origin;
    const first = await fetch(url, { redirect: 'manual' });
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0];
    const post = (p, body) => fetch(base + p, { method: 'POST', headers: { cookie, 'x-requested-with': 'sci', 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
    const backupDir = path.dirname(dir);
    const rel = path.relative(root, backupDir);
    for (const typed of [`"${backupDir}"`, `'${backupDir}'`, ` ${backupDir}  `, `~/${rel}`]) {
      const r = await post('/api/backup', { path: typed, key: aep });
      assert.ok(r.chats, `${typed}: ${JSON.stringify(r)}`);
    }
    const relative = await post('/api/backup', { path: 'in/SignalBackups', key: aep });
    assert.equal(relative.code, 'pathNotAbsolute');
    const add = await post('/api/exports/add', { paths: [`"${zip}"`], tz: 'Europe/Berlin' });
    assert.equal(add.failed.length, 0, JSON.stringify(add.failed));
    const card = add.added[0];
    const out = await post('/api/import', { jobs: [{ id: card.id, me: 'Ich', tz: 'Europe/Berlin', include: true, target: { mode: 'existing', chatId: '2' } }], outPath: 'ergebnis' });
    assert.equal(out.code, 'pathNotAbsolute', 'a relative output folder is refused instead of being written next to wherever the program started');
  } finally { srv.stop(); if (home === undefined) delete process.env.HOME; else process.env.HOME = home; }
});

test('a line with a date or time that does not exist is part of the message before, with a warning', async () => {
  const { parseChat } = await import('../src/sources/whatsapp.js');
  const text = ['[01.02.26, 10:00:00] Anna: eins', '[31.02.26, 10:00:01] Anna: kein Datum', '[01.02.26, 24:00:00] Ich: keine Uhrzeit', '[00.00.26, 10:00:02] Ich: nichts', '[01.02.26, 10:01:00] Ich: zwei'].join('\n');
  const r = parseChat(text, { timeZone: 'UTC', me: 'Ich' });
  assert.equal(r.messages.length, 2);
  assert.match(r.messages[0].text, /eins\n\[31\.02\.26/);
  assert.ok(r.warnings.some((w) => /^3 line\(s\) look like the start of a message/.test(w)), JSON.stringify(r.warnings));
  const leap = parseChat(['[29.02.28, 10:00:00] Anna: Schaltjahr', '[29.02.27, 10:00:00] Anna: kein Schaltjahr'].join('\n'), { timeZone: 'UTC' });
  assert.equal(leap.messages.length, 1);
});
