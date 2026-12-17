import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deriveKeys, readFrames, summarize } from '../src/backup.js';
import { findSnapshots } from '../src/zip.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { zipSync } from 'fflate';
import { makeBackup } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// Everything is invented. The same person twice (a ZIP with a photo and a .txt that overlaps it only partly), and the person has no Signal chat yet.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
const at = (hms) => `[01.02.26, ${hms}]`;
const ZIP_CHAT = [`${at('10:00:00')} Anna: Hallo`, `${at('10:01:00')} Ich: Hi`, `${at('10:02:00')} Anna: <Anhang: 0001-PHOTO-2026.jpg>`, `${at('10:03:00')} Ich: ok`].join('\n') + '\n';
const TXT_CHAT = [`${at('09:59:00')} Anna: früher`, `${at('10:01:00')} Ich: Hi`, `${at('10:02:00')} Anna: <Anhang: 0001-PHOTO-2026.jpg>`, `${at('10:03:00')} Ich: ok`, `${at('10:04:00')} Anna: neu`].join('\n') + '\n';

async function run(order) {
  const root = mkTmp('two-');
  const { aep, dir } = makeBackup(root);
  const zip = path.join(root, 'WhatsApp Chat - Anna.zip');
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from(ZIP_CHAT), '0001-PHOTO-2026.jpg': JPEG }));
  const txt = path.join(root, 'WhatsApp Chat mit Anna.txt'); fs.writeFileSync(txt, TXT_CHAT);
  const paths = { zip, txt };
  const jobs = [];
  for (const k of order) {
    const prep = await prepareExport(paths[k]);
    jobs.push({ label: k, exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', update: true, target: { mode: 'new', name: 'Anna Beispiel', phone: '+49 155 50199 01' } });
  }
  const plan = await runJobs({ snapshotDir: dir, key: aep, outDir: null, jobs });
  const out = path.join(root, 'out');
  const log = [];
  const r = await runJobs({ snapshotDir: dir, key: aep, outDir: out, validate: null, jobs, debug: { shapes: false }, log: (l) => log.push(l) });
  return { plan, r, out, aep, log };
}

for (const order of [['zip', 'txt'], ['txt', 'zip']]) {
  test(`one person twice, new chat, partly overlapping (${order.join(' then ')}): one chat with every message once`, async () => {
    const { plan, r, out, aep, log } = await run(order);
    assert.ok(r.results.every((x) => x.ok), JSON.stringify(r.results.map((x) => x.error)));
    assert.ok(log.some((l) => /written file: structure of a picture message, ours, incoming, file in backup, one attachment: \{.*"image\/jpeg"/.test(l)), 'the debug report shows the structure of a picture message');
    assert.ok(log.some((l) => /written file: chat #\d+ twin media \{"ofMedia":1,"twinPairs":0,/.test(l)), 'and looks for pictures in a row that look the same');
    assert.equal(r.results[0].createdChat?.phone, '+4915550199 01'.replace(' ', ''));
    assert.equal(r.results[1].mergedIntoNewChat, true, 'the second export goes into the chat the first one made');
    assert.ok(r.results[1].stats.skippedExisting >= 2, 'what both exports have is skipped the second time');
    assert.equal(plan.results[1].stats.skippedExisting, r.results[1].stats.skippedExisting, 'the preview tells the same');
    const snap = findSnapshots(out).at(-1), k = deriveKeys(snap, aep);
    const sum = summarize(readFrames(snap, k.mbk));
    const chats = sum.chats.filter((c) => c.recipient?.e164 === '+4915550199' + '01');
    assert.equal(chats.length, 1, 'only one chat for the person');
    assert.equal(chats[0].messageCount, 6, 'früher, Hallo, Hi, photo, ok, neu - each once');
    assert.equal(r.newMedia, order[0] === 'zip' ? 1 : 1, 'the photo is stored once');
  });
}

test('a caption in an export without media ("Bild weggelassen" + caption) is not added next to the picture the other export has', async () => {
  const root = mkTmp('cap-');
  const { aep, dir } = makeBackup(root);
  const zip = path.join(root, 'WhatsApp Chat - Anna.zip');
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from([`${at('10:00:00')} Anna: Hallo`, `${at('10:02:00')} Anna: <Anhang: 0001-PHOTO-2026.jpg>\nSchau mal`].join('\n') + '\n'), '0001-PHOTO-2026.jpg': JPEG }));
  const txt = path.join(root, 'WhatsApp Chat mit Anna.txt');
  fs.writeFileSync(txt, [`${at('10:00:00')} Anna: Hallo`, `${at('10:02:00')} Anna: Schau mal ${'\u200e'}Bild weggelassen`, `${at('10:03:00')} Anna: Bild weggelassen\nNur im Text`].join('\n') + '\n');
  const jobs = [];
  for (const f of [zip, txt]) { const prep = await prepareExport(f); jobs.push({ label: f, exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Anna Beispiel', phone: '+49 155 50199 01' } }); }
  const out = path.join(root, 'out');
  const r = await runJobs({ snapshotDir: dir, key: aep, outDir: out, validate: null, jobs });
  assert.ok(r.results.every((x) => x.ok));
  const snap = findSnapshots(out).at(-1), k = deriveKeys(snap, aep);
  const chat = summarize(readFrames(snap, k.mbk)).chats.find((c) => c.recipient?.e164 === '+4915550199' + '01');
  assert.equal(chat.messageCount, 3, 'Hallo, the photo with its caption, and the caption that only the text export has (without the placeholder line)');
});

// The same two exports in the other order: the export without media comes first and holds the caption as a plain text message. The ZIP
// then brings the picture with that caption. The caption must not stay behind as a second message (a real report: 59 of them).
for (const order of ['txt-first', 'zip-first']) {
  test(`a caption of a picture is one message whichever export is imported first (${order})`, async () => {
    const root = mkTmp('cap2-');
    const { aep, dir } = makeBackup(root);
    const zip = path.join(root, 'WhatsApp Chat - Anna.zip');
    fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from([`${at('10:00:00')} Anna: Hallo`, `${at('10:02:00')} Anna: <Anhang: 0001-PHOTO-2026.jpg>\nSchau mal`, `${at('10:05:00')} Anna: Schau mal`].join('\n') + '\n'), '0001-PHOTO-2026.jpg': JPEG }));
    const txt = path.join(root, 'WhatsApp Chat mit Anna.txt');
    fs.writeFileSync(txt, [`${at('10:00:00')} Anna: Hallo`, `${at('10:02:00')} Anna: Schau mal ${'\u200e'}Bild weggelassen`, `${at('10:05:00')} Anna: Schau mal`, `${at('10:06:00')} Anna: Bild weggelassen\nNur im Text`].join('\n') + '\n');
    const jobs = [];
    for (const f of order === 'txt-first' ? [txt, zip] : [zip, txt]) { const prep = await prepareExport(f); jobs.push({ label: f, exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Anna Beispiel', phone: '+49 155 50199 01' } }); }
    const out = path.join(root, 'out');
    const r = await runJobs({ snapshotDir: dir, key: aep, outDir: out, validate: null, jobs });
    assert.ok(r.results.every((x) => x.ok));
    const snap = findSnapshots(out).at(-1), k = deriveKeys(snap, aep);
    const chat = summarize(readFrames(snap, k.mbk)).chats.find((c) => c.recipient?.e164 === '+4915550199' + '01');
    // Hallo, the picture with its caption, the real text "Schau mal" three minutes later, the caption only the text export has
    assert.equal(chat.messageCount, 4, 'Hallo, picture with caption, the separate text, the caption without picture');
    assert.equal(r.newMedia, 1);
  });
}

// The preview must show what the import will write. The dry run once built its stand-in picture messages without the caption, so the export
// without media could not match its caption lines against them: the preview counted those captions as new messages, the import did not.
for (const order of ['txt-first', 'zip-first']) {
  test(`the preview and the import agree on the number of messages when captions overlap (${order})`, async () => {
    const root = mkTmp('cap3-');
    const { aep, dir } = makeBackup(root);
    const zip = path.join(root, 'WhatsApp Chat - Anna.zip');
    fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from([`${at('10:00:00')} Anna: Hallo`, `${at('10:02:00')} Anna: <Anhang: 0001-PHOTO-2026.jpg>\nSchau mal`, `${at('10:05:00')} Anna: Schau mal`].join('\n') + '\n'), '0001-PHOTO-2026.jpg': JPEG }));
    const txt = path.join(root, 'WhatsApp Chat mit Anna.txt');
    fs.writeFileSync(txt, [`${at('10:00:00')} Anna: Hallo`, `${at('10:02:00')} Anna: Schau mal ${'\u200e'}Bild weggelassen`, `${at('10:05:00')} Anna: Schau mal`, `${at('10:06:00')} Anna: Bild weggelassen\nNur im Text`].join('\n') + '\n');
    const jobs = [];
    for (const f of order === 'txt-first' ? [txt, zip] : [zip, txt]) { const prep = await prepareExport(f); jobs.push({ label: f, exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Anna Beispiel', phone: '+49 155 50199 01' } }); }
    const plan = await runJobs({ snapshotDir: dir, key: aep, outDir: null, jobs });
    const out = path.join(root, 'out');
    const r = await runJobs({ snapshotDir: dir, key: aep, outDir: out, validate: null, jobs });
    assert.ok(plan.results.every((x) => x.ok) && r.results.every((x) => x.ok));
    const pick = (x) => x.results.map((j) => ({ text: j.stats?.text, skipped: j.stats?.skippedExisting }));
    assert.deepEqual(pick(plan), pick(r), 'every job: the same number of new messages in the preview and in the import');
  });
}
