import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deriveKeys, readFrames, summarize } from '../src/backup.js';
import { findSnapshots } from '../src/zip.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { contentKindOf, isLeftOut, cleanContent } from '../src/content.js';
import { parse, get } from '../src/protobuf.js';
import { makeBackup } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// Everything is invented. Chat 2 of the fixture is the chat that Signal made (it already holds three messages).
const CHAT = 2n;
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(40, 1)]);
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(60, 2)]);

function writeExport(root, name, lines, files = {}) {
  const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '_chat.txt'), lines.join('\n') + '\n');
  for (const [f, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), data);
  return dir;
}
const line = (m, sec, who, text) => `[01.02.26, 10:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}] ${who}: ${text}`;
const ME = '⠀';
async function job(dir, extra = {}) {
  const prep = await prepareExport(dir);
  return { prep, job: { label: path.basename(dir), exportDir: prep.dir, source: prep.source, target: { mode: 'existing', chatId: CHAT }, timeZone: 'UTC', ...extra } };
}
const sumOf = (out, aep) => { const snap = findSnapshots(out).at(-1); const k = deriveKeys(snap, aep); return { snap, k, sum: summarize(readFrames(snap, k.mbk)) }; };
const countOf = (out, aep) => sumOf(out, aep).sum.chats.find((c) => c.chatId === CHAT).messageCount;

test('content kinds: guessed from the source flags and the file name, before any file is read', () => {
  const att = (file, more = {}) => ({ kind: 'attachment', file, ...more });
  assert.equal(contentKindOf({ kind: 'text' }), 'text'); assert.equal(contentKindOf({ kind: 'poll' }), 'text'); assert.equal(contentKindOf({ kind: 'deleted' }), 'text');
  assert.equal(contentKindOf({ kind: 'call' }), 'calls'); assert.equal(contentKindOf({ kind: 'system' }), null);
  assert.equal(contentKindOf(att('0001-PHOTO-2026.jpg')), 'image'); assert.equal(contentKindOf(att('a.HEIC')), 'image');
  assert.equal(contentKindOf(att('0002-VIDEO-2026.mp4')), 'video');
  assert.equal(contentKindOf(att('0003-AUDIO-2026.opus')), 'audio'); assert.equal(contentKindOf(att('x.ogg', { voice: true })), 'audio'); assert.equal(contentKindOf(att('song.mp3')), 'audio');
  assert.equal(contentKindOf(att('0004-STICKER-2026.webp')), 'sticker'); assert.equal(contentKindOf(att('s.webp', { sticker: true })), 'sticker');
  assert.equal(contentKindOf(att('report.pdf')), 'file'); assert.equal(contentKindOf(att('noext')), 'file'); assert.equal(contentKindOf(att('card.vcf')), 'file');
  assert.equal(isLeftOut({ image: false }, att('a.jpg')), true); assert.equal(isLeftOut({ image: false }, att('a.mp4')), false); assert.equal(isLeftOut(null, att('a.jpg')), false);
  assert.deepEqual(cleanContent({ image: false, text: 'x', bogus: false, video: true }), { image: false, video: true });
});

test('content filter: text first, the media in a second run - nothing is doubled, and skipped files are never read', async () => {
  const root = mkTmp('sci-content-');
  const { aep, dir: snap } = makeBackup(root);
  const lines = [line(0, 0, 'Anna Meier', 'Hallo'), line(1, 0, ME, 'Hi'),
    line(2, 0, 'Anna Meier', '‎<Anhang: 00000001-PHOTO-2026-02-01-10-02-00.jpg>'), line(3, 0, 'Anna Meier', '‎<Anhang: 00000002-VIDEO-2026-02-01-10-03-00.mp4>'),
    line(4, 0, 'Anna Meier', '‎<Anhang: 00000003-AUDIO-2026-02-01-10-04-00.opus>')];
  const exp = writeExport(root, 'WhatsApp Chat - Anna Meier', lines); // the three media files are NOT there: reading one would give a warning
  const textOnly = { image: false, video: false, audio: false, sticker: false, file: false };
  const a = await job(exp, { content: textOnly });
  const out1 = path.join(root, 'out1');
  const r1 = await runJobs({ snapshotDir: snap, key: aep, outDir: out1, convertVoice: false, jobs: [a.job] }); a.prep.cleanup();
  assert.equal(r1.validation.ok, true); assert.deepEqual(r1.warnings, [], 'no file was looked for, so none is missing');
  assert.equal(r1.results[0].stats.text, 2); assert.equal(r1.results[0].stats.skippedFiltered, 3); assert.equal(r1.newMedia, 0);
  assert.equal(countOf(out1, aep), 5, '3 old + 2 text');

  // second run on the new backup, now with the files and everything switched on
  writeExport(root, 'WhatsApp Chat - Anna Meier', lines, { '00000001-PHOTO-2026-02-01-10-02-00.jpg': JPEG, '00000002-VIDEO-2026-02-01-10-03-00.mp4': MP4, '00000003-AUDIO-2026-02-01-10-04-00.opus': OGG });
  const b = await job(exp);
  const out2 = path.join(root, 'out2');
  const r2 = await runJobs({ snapshotDir: findSnapshots(out1).at(-1), key: aep, outDir: out2, convertVoice: false, jobs: [b.job] }); b.prep.cleanup();
  assert.equal(r2.validation.ok, true); assert.equal(r2.verification.problems.length, 0);
  assert.equal(r2.results[0].stats.skippedExisting, 2, 'the two texts are recognized'); assert.equal(r2.results[0].stats.attachment, 3);
  assert.equal(countOf(out2, aep), 8, 'each message exactly once');
  // and the same run again changes nothing
  const c = await job(exp);
  const r3 = await runJobs({ snapshotDir: findSnapshots(out2).at(-1), key: aep, outDir: path.join(root, 'out3'), convertVoice: false, jobs: [c.job] }); c.prep.cleanup();
  assert.equal(r3.results[0].stats.skippedExisting, 5); assert.equal(r3.newMedia, 0);
});

test('an older and a newer export of the same chat: messages missing in one are added, the overlap is not doubled, in either order and in one or two runs', async () => {
  const root = mkTmp('sci-overlap-');
  const { aep, dir: snap } = makeBackup(root);
  const older = writeExport(root, 'WhatsApp Chat - old', ['A', 'B', 'C'].map((t, i) => line(i, 0, i === 1 ? ME : 'Anna Meier', 'msg ' + t)));
  const newer = writeExport(root, 'WhatsApp Chat - new', ['B', 'C', 'D', 'E'].map((t, i) => line(i + 1, 0, i === 0 ? ME : 'Anna Meier', 'msg ' + t)));
  const texts = (out) => { const { sum, snap: s, k } = sumOf(out, aep); const fr = readFrames(s, k.mbk); void sum;
    return fr.slice(1).map((x) => parse(x)[0]).filter((t) => t.f === 4).map((t) => parse(t.v)).filter((i) => get(i, 1) === CHAT && get(i, 11)).map((i) => get(parse(get(parse(get(i, 11)), 2)), 1).toString('utf8')).filter((x) => x.startsWith('msg ')).sort(); };

  for (const order of [[older, newer], [newer, older]]) {
    // one run, two jobs into the same chat
    const jobs = []; const preps = [];
    for (const dir of order) { const j = await job(dir); preps.push(j.prep); jobs.push(j.job); }
    const out = path.join(root, 'one-' + path.basename(order[0]));
    const r = await runJobs({ snapshotDir: snap, key: aep, outDir: out, jobs }); preps.forEach((p) => p.cleanup());
    assert.equal(r.validation.ok, true);
    assert.deepEqual(texts(out), ['msg A', 'msg B', 'msg C', 'msg D', 'msg E'], 'one run, ' + path.basename(order[0]));
    assert.equal(r.results[0].stats.skippedExisting + r.results[1].stats.skippedExisting, 2, 'exactly the two overlapping messages are skipped');

    // two runs, the second one on the result of the first
    const j1 = await job(order[0]); const o1 = path.join(root, 'two-a-' + path.basename(order[0]));
    await runJobs({ snapshotDir: snap, key: aep, outDir: o1, jobs: [j1.job] }); j1.prep.cleanup();
    const j2 = await job(order[1]); const o2 = path.join(root, 'two-b-' + path.basename(order[0]));
    await runJobs({ snapshotDir: findSnapshots(o1).at(-1), key: aep, outDir: o2, jobs: [j2.job] }); j2.prep.cleanup();
    assert.deepEqual(texts(o2), ['msg A', 'msg B', 'msg C', 'msg D', 'msg E'], 'two runs, ' + path.basename(order[0]));
  }
});

test('whatsapp: placeholder lines of an export without media are not imported as messages', async () => {
  const root = mkTmp('sci-omitted-');
  const { aep, dir: snap } = makeBackup(root);
  const exp = writeExport(root, 'WhatsApp Chat - Anna Meier', [line(0, 0, 'Anna Meier', 'Hallo'), line(1, 0, 'Anna Meier', '‎Bild weggelassen'), line(2, 0, ME, '‎<Medien ausgeschlossen>'), line(3, 0, 'Anna Meier', 'image omitted'), line(4, 0, 'Anna Meier', 'Das Bild weggelassen ist ein Satz')]);
  const j = await job(exp);
  const r = await runJobs({ snapshotDir: snap, key: aep, outDir: path.join(root, 'o'), jobs: [j.job] }); j.prep.cleanup();
  assert.equal(r.results[0].stats.text, 2, 'the real texts stay (also one that merely contains the words)');
  assert.ok(r.warnings.some((w) => /3 placeholder line/.test(w)), r.warnings.join('|'));
});
