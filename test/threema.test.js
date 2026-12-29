import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseThreema } from '../src/sources/threema.js';
import { detectSource } from '../src/sources/index.js';
import { ZipFS } from '../src/zipfs.js';
import { titleFromFileName } from '../src/matching.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { existingItems } from '../src/importer.js';
import { deriveKeys, readFrames } from '../src/backup.js';
import { findSnapshots } from '../src/zip.js';
import { makeBackup } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';
import { aesZip } from './helpers/aeszip.js';

// Everything is invented. The layout of the lines is the one of the iPhone app.
const at = (time) => `16. Dezember 2026 um ${time} MEZ: `;
const chat = (...lines) => lines.map((l) => `${l}\r\n`).join('');
const PHOTO = '20261216-100300-123-file-image-20261216-100300-100.jpeg';
const VOICE = '20261216-100400-456-file-voice_recording_2026-12-16_10-04-00_ABC.m4a';

test('threema: own and other messages, lines inside a message, exact times from the zone', () => {
  const r = parseThreema(chat(`>>> ${at('10:00:00')}Hallo\nzweite Zeile`, `<<< ${at('10:01:00')}Hi`), { fileName: 'Threema_Robin_202612161005.zip' });
  assert.deepEqual(r.messages.map((m) => [m.kind, m.outgoing, m.sender, m.text]), [['text', true, 'Ich', 'Hallo\nzweite Zeile'], ['text', false, 'Robin', 'Hi']]);
  assert.equal(new Date(r.messages[0].ts).toISOString(), '2026-12-16T09:00:00.000Z');
  assert.equal(r.isGroup, undefined); assert.deepEqual(r.senders, ['Ich', 'Robin']);
});

test('threema: summer time, a numbered zone, and the English date', () => {
  const r = parseThreema(chat('>>> 1. Juli 2026 um 10:00:00 MESZ: a', '>>> 1. Juli 2026 um 11:00:00 GMT+5:30: b'));
  assert.deepEqual(r.messages.map((m) => new Date(m.ts).toISOString()), ['2026-07-01T05:30:00.000Z', '2026-07-01T08:00:00.000Z']);
  const en = parseThreema(chat('>>> December 16, 2026 at 3:00:00 PM GMT+1: c', '>>> December 16, 2026 at 12:00:00 AM GMT+1: d'));
  assert.deepEqual(en.messages.map((m) => [m.text, new Date(m.ts).toISOString()]), [['d', '2026-12-15T23:00:00.000Z'], ['c', '2026-12-16T14:00:00.000Z']]);
  assert.equal(en.me, 'Me');
});

test('threema: a group with names, its notices are no messages, its name is taken over', () => {
  const r = parseThreema(chat(`>>> ${at('09:00:00')}*Sie sind alleine hier*\nVerwenden Sie diesen Chat als Notizbuch.`, `>>> ${at('09:00:01')}Gruppe umbenannt in «Wandern»`,
    `>>> ${at('09:00:02')}Gruppenbild aktualisiert`, `<<< (Ben (Büro)) ${at('09:01:00')}Ben hat die Gruppe verlassen`, `>>> ${at('09:02:00')}ok`));
  assert.equal(r.isGroup, true); assert.equal(r.groupName, 'Wandern');
  assert.deepEqual(r.senders, ['Ich', 'Ben (Büro)']);
  // a sentence that somebody wrote is a message, even if it reads like a notice
  assert.deepEqual(r.messages.map((m) => m.text), ['Ben hat die Gruppe verlassen', 'ok']);
});

test('threema: files, captions, voice messages, a file that is not there, and a text that only looks like a file', () => {
  const r = parseThreema(chat(`>>> ${at('10:03:00')}Datei (${PHOTO}), Untertitel: Schau (hier)`, `>>> ${at('10:04:00')}Datei (${VOICE})`,
    `>>> ${at('10:05:00')}Datei (20261216-100500-000-file-weg.pdf Datei wurde gelöscht oder nicht heruntergeladen.)`, `>>> ${at('10:06:00')}Datei (liegt im Regal)`),
  { has: (n) => n === PHOTO || n === VOICE });
  assert.deepEqual(r.messages.map((m) => [m.kind, m.file ?? null, m.text, m.voice === true]),
    [['attachment', PHOTO, 'Schau (hier)', false], ['attachment', VOICE, '', true], ['empty', null, '', false], ['text', null, 'Datei (liegt im Regal)', false]]);
  assert.match(r.warnings.join(' '), /1 file\(s\) named in the export/);
});

test('threema: calls, a poll', () => {
  const r = parseThreema(chat(`>>> ${at('10:00:00')}Ausgehender Anruf`, `<<< ${at('10:01:00')}Verpasster Anruf`, `>>> ${at('10:02:00')}Umfrage: Wann?- Heute\n- Morgen\n`));
  assert.deepEqual(r.messages.map((m) => [m.kind, m.callState ?? m.text]), [['call', 'ACCEPTED'], ['call', 'MISSED'], ['text', '📊 Wann?\n- Heute\n- Morgen']]);
});

test('threema: a reply refers to the message it quotes', () => {
  const r = parseThreema(chat(`<<< ${at('10:00:00')}Wann treffen wir uns?`, `>>> ${at('10:01:00')}[Robin: "Wann treffen wir uns?"] Um acht`, `<<< ${at('10:02:00')}[Ich: "nicht dabei"] ok`),
    { fileName: 'Threema_Robin_202612161005.zip' });
  const [q, a, b] = r.messages;
  assert.equal(a.replyTo, q.tgId); assert.ok(q.tgId);
  assert.equal(a.bare.text, 'Um acht'); assert.equal(a.text, '↩ Wann treffen wir uns?\nUm acht');
  assert.equal(b.replyTo, undefined); assert.equal(b.text, '↩ nicht dabei\nok');
});

test('threema: the chat name in the export file name', () => {
  assert.equal(titleFromFileName('Threema_Robin Muster_202612291559.zip'), 'Robin Muster');
  assert.equal(titleFromFileName('Threema_Gruppe_A_202612291559 (1).zip'), 'Gruppe A');
});

test('password-protected ZIP (AES): read with the right password only; a changed file is noticed', () => {
  for (const version of [1, 2]) {
    const zip = aesZip({ 'messages.txt': chat(`>>> ${at('10:00:00')}geheim`), 'big.bin': Buffer.alloc(3 * 1048576 + 7, 5), 'leer.txt': '' }, 'passwort', { version });
    const z = ZipFS.fromBuffer(zip);
    assert.equal(z.encrypted, true);
    assert.throws(() => z.readText('messages.txt'), { code: 'exportPassword' });
    assert.throws(() => z.unlock('falsch'), { code: 'exportPasswordWrong' });
    z.unlock('passwort');
    assert.match(z.readText('messages.txt'), /geheim/);
    assert.ok(z.read('big.bin').equals(Buffer.alloc(3 * 1048576 + 7, 5)));
    assert.equal(z.read('leer.txt').length, 0);
    let got = 0; z.stream('big.bin', (b) => { got += b.length; });
    assert.equal(got, 3 * 1048576 + 7);
    assert.equal(z.readRange('big.bin', 0, 4), null);
    const bad = Buffer.from(zip); bad[bad.indexOf('messages.txt') + 12 + 11 + 16 + 2 + 3] ^= 1; // a byte of the encrypted text
    const d = ZipFS.fromBuffer(bad); d.unlock('passwort');
    assert.throws(() => d.readText('messages.txt'), /damaged/);
    z.close(); assert.equal(z.unlocked, false);
  }
});

test('threema: recognized by its ZIP; the Android app is named as not yet readable', () => {
  const dir = mkTmp('thr-det-');
  fs.writeFileSync(path.join(dir, 'a.zip'), aesZip({ 'messages.txt': '[29.12.2026, 15:43] Ich: Hallo\n' }, 'x1'));
  const found = detectSource(path.join(dir, 'a.zip'));
  assert.equal(found.source.id, 'threema');
  assert.throws(() => found.source.load(found.dir, { password: 'x1' }), { code: 'threemaAndroid' });
});

test('threema through the pipeline: the protected export is imported and Signal\'s validator accepts the backup', async () => {
  const root = mkTmp('thr-e2e-');
  const { aep, dir } = makeBackup(root);
  const file = path.join(root, 'Threema_Anna Meier_202612161005.zip');
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
  fs.writeFileSync(file, aesZip({
    'messages.txt': chat(`<<< ${at('10:00:00')}Wann?`, `>>> ${at('10:01:00')}[Anna Meier: "Wann?"] Um acht`, `>>> ${at('10:03:00')}Datei (${PHOTO}), Untertitel: Foto`, `>>> ${at('10:04:00')}Ausgehender Anruf`),
    [PHOTO]: jpeg,
  }, 'passwort'));
  const prep = await prepareExport(file);
  const out = path.join(root, 'out');
  const r = await runJobs({ snapshotDir: dir, key: aep, outDir: out, jobs: [{ label: 'c', fileName: path.basename(file), password: 'passwort', exportDir: prep.dir, source: prep.source, target: { mode: 'existing', chatId: 2n } }] });
  assert.equal(r.results[0].ok, true, JSON.stringify(r.results[0]));
  assert.equal(r.validation.ok, true, JSON.stringify(r.validation));
  assert.equal(r.verification.problems.length, 0);
  assert.deepEqual([r.results[0].stats.text, r.results[0].stats.attachment, r.results[0].stats.call], [2, 1, 1]);
  const snap = findSnapshots(out).at(-1), k = deriveKeys(snap, aep);
  const texts = existingItems(readFrames(snap, k.mbk), 2n).map((o) => o.text);
  assert.ok(texts.includes('Um acht'), 'the reply is written with a quote, without its reply line');
  // the export stays unlocked: reading it again (other settings, the import) needs no password
  assert.equal(prep.source.load(prep.dir, { timeZone: 'UTC' }).messages.length, 4);
  prep.cleanup();
});
