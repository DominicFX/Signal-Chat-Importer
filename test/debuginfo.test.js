import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { shapeOf, anonymize, lineShapes, kindCounts, messageKinds, makeCompare, dayGaps } from '../src/debugInfo.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { makeBackup } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// Everything is invented. The debug detail may hold counts and shapes, but never a name, a number, a link or the text of a message.
const NAMES = ['Zacharias Quelle', 'Quelle'];

test('shapes keep WhatsApp\'s own words and mask everything else', () => {
  assert.equal(shapeOf('Zacharias Quelle hat Ofelia Wurm hinzugefügt', NAMES), '<S> hat a a hinzugefügt');
  assert.equal(shapeOf('Sprachanruf. 1 Std. 5 Min.'), 'Sprachanruf. 9 Std. 9 Min.');
  assert.equal(shapeOf('‎Bild weggelassen'), 'Bild weggelassen');
  assert.equal(shapeOf('+49 160 1234567 hat die Gruppe Strandurlaub erstellt'), '<N> hat die Gruppe a erstellt');
  assert.match(shapeOf('Mehr unter https://beispiel.invalid/geheim?x=1'), /<URL>/);
  assert.ok(!/geheim|beispiel/.test(shapeOf('Mehr unter https://beispiel.invalid/geheim?x=1')));
  assert.ok(shapeOf('x'.repeat(500)).length <= 120);
});

test('anonymize replaces sender names, numbers and links but keeps the sentence', () => {
  const t = anonymize('Zacharias Quelle schrieb an +49 160 1234567: siehe https://beispiel.invalid/a', NAMES);
  assert.equal(t, '<S> schrieb an <N>: siehe <URL>');
});

test('line shapes: system lines, left-out media and calls with a status; counted, most frequent first', () => {
  const msgs = [
    { kind: 'text', text: 'ganz privat' },
    { kind: 'system', text: 'Zacharias Quelle hat Ofelia Wurm hinzugefügt' }, { kind: 'system', text: 'Zacharias Quelle hat Ben Roth hinzugefügt' },
    { kind: 'empty', text: 'Bild weggelassen' },
    { kind: 'call', video: false, callStatusText: '1 Std.' },
  ];
  const r = lineShapes(msgs, NAMES);
  assert.deepEqual(r.shapes[0], ['system: <S> hat a a hinzugefügt', 2]);
  assert.equal(r.shapes.length, 3); assert.deepEqual(r.samples, []);
  assert.ok(!JSON.stringify(r).includes('privat'), 'the text of a message never appears');
  const s = lineShapes(msgs, NAMES, { samples: true });
  assert.ok(s.samples.length === 3 && s.samples.every(([, v]) => !/Zacharias|Quelle/.test(v)));
  assert.deepEqual(messageKinds(msgs), { text: 1, system: 2, empty: 1, call: 1 });
});

test('the import log carries the detail only when the debug page asks for it, and never a name or a text', async () => {
  const root = mkTmp('dbg-');
  const { aep, dir } = makeBackup(root);
  const NOTICE = '[01.02.26, 09:00:00] Zacharias Quelle: ‎Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.';
  const exp = path.join(root, 'WhatsApp Chat - Zacharias Quelle.txt');
  fs.writeFileSync(exp, [NOTICE, '[01.02.26, 10:00:00] Zacharias Quelle: Geheimer Satz Nummer eins', '[01.02.26, 10:01:00] Ich: Antwort', '[01.02.26, 10:02:00] Zacharias Quelle: ‎Bild weggelassen', '[01.02.26, 10:03:00] Zacharias Quelle: ‎Sprachanruf. ‎1 Std.'].join('\n') + '\n');
  const run = async (debug) => {
    const prep = await prepareExport(exp);
    const lines = [];
    const r = await runJobs({ snapshotDir: dir, key: aep, outDir: path.join(root, 'o' + String(!!debug)), validate: null, log: (t) => lines.push(t), debug,
      jobs: [{ label: 'x', exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Zacharias Quelle', phone: '+4915550123456' } }] });
    assert.ok(r.results[0].ok, r.results[0].error);
    return lines;
  };
  assert.equal((await run(undefined)).filter((l) => l.startsWith('debug:')).length, 0, 'no detail without the debug option');
  const lines = (await run({ shapes: true, samples: false })).filter((l) => l.startsWith('debug:'));
  const all = lines.join('\n');
  assert.match(all, /debug: job 1: messages by kind as read/);
  assert.match(all, /line shape x1: call: Sprachanruf\. 9 Std\./);
  assert.match(all, /job 1: chat #\d+ \(contact\) before \{\} after \{.*"text":2.*\}; matched exactly 0, within 2 s 0, paired by second 0, new frames/);
  assert.match(all, /end result: chat #\d+ \{/);
  assert.match(all, /debug: job 1: month 2026-02 of the export: \{.*"added":3.*\}/);
  assert.match(all, /end result: chat #\d+ month 2026-02: \{"all":\d+,"media":0\}/);
  assert.match(all, /end result: chat #\d+ media checks \{"media":0,"noLocalFile":0,"sameFileTwice":0,"sameFileExtra":0,"sameSecondMedia":0\}/);
  assert.match(all, /debug: encrypting and writing the snapshot took \d+ ms/);
  assert.ok(!/Zacharias|Quelle|Geheimer|Antwort|Satz|4915550123456/.test(all), 'no name, text or number: ' + all);
  const none = (await run({ shapes: false, samples: false })).filter((l) => /line shape/.test(l));
  assert.equal(none.length, 0, 'shapes can be switched off');
  const withSamples = (await run({ shapes: true, samples: true })).join('\n');
  assert.match(withSamples, /sample of "call: Sprachanruf\. 9 Std\.": Sprachanruf\. 1 Std\./);
});

test('kind counts of a chat', () => {
  const { frames } = makeBackup(mkTmp('dbg-'));
  assert.deepEqual(kindCounts(frames, 2n), { text: 3 });
  assert.deepEqual(kindCounts(frames, 99n), {});
});

test('debug: month by month what became of each export, and a photo that is in a chat twice is found', async () => {
  const root = mkTmp('dbg-');
  const { aep, dir } = makeBackup(root);
  const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
  const ts = (d, s) => `[${d}.02.26, 10:00:${String(s).padStart(2, '0')}]`;
  const exp = path.join(root, 'exp'); fs.mkdirSync(exp);
  fs.writeFileSync(path.join(exp, '_chat.txt'), [`${ts('01', 1)} Anna: eins`, `${ts('02', 2)} Anna: <Anhang: 0001-PHOTO-2026.jpg>`, `${ts('03', 3)} Anna: <Anhang: 0002-PHOTO-2026.jpg>`, `${ts('04', 4)} Anna: ‎Bild weggelassen`].join('\n') + '\n');
  fs.writeFileSync(path.join(exp, '0001-PHOTO-2026.jpg'), JPEG);
  fs.writeFileSync(path.join(exp, '0002-PHOTO-2026.jpg'), JPEG); // the same picture under another name, in another message
  const lines = [];
  const prep = await prepareExport(exp);
  await runJobs({ snapshotDir: dir, key: aep, outDir: path.join(root, 'o'), validate: null, log: (t) => lines.push(t), debug: { shapes: false },
    jobs: [{ label: 'x', exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Anna Test', phone: '+4915550987654' } }] });
  const all = lines.join('\n');
  assert.match(all, /debug: job 1: month 2026-02 of the export: \{"skipped":1,"added":3\}/); // text + two photos added, the placeholder skipped
  assert.match(all, /media checks \{"media":2,"noLocalFile":0,"sameFileTwice":1,"sameFileExtra":1,"sameSecondMedia":0\}/);
  assert.match(all, /month 2026-02: \{"all":3,"media":2\}/);
});

test('debug: stretches of days without a message', () => {
  const day = 86400000, base = Date.UTC(2026, 8, 1, 12);
  const g = dayGaps([base, base + day, base + 2 * day, base + 9 * day, base + 10 * day, base + 12 * day]); // 3..8 empty (6 days), 11 empty (1 day)
  assert.equal(g.total, 1); assert.deepEqual(g.list, ['2026-09-04..2026-09-09 (6 days)']);
  assert.equal(dayGaps([base, base + day]).total, 0);
});

test('debug: a new message next to old ones is compared by kind of relation, never by text', () => {
  const sec = (n) => BigInt(1_770_000_000_000 + n * 1000);
  const olds = [{ authorId: 2n, dateSent: sec(1), kind: 'text', text: 'Hallo Welt' }, { authorId: 2n, dateSent: sec(2), kind: 'media', text: 'Schau mal, das Bild' },
    { authorId: 2n, dateSent: sec(3), kind: 'text', text: 'ganz anders' }, { authorId: 1n, dateSent: sec(4), kind: 'text', text: 'Ja klar' }, { authorId: 2n, dateSent: sec(6), kind: 'text', text: 'Moment' }];
  const c = makeCompare();
  const msg = (n, text, kind = 'text', who = 2n) => ({ m: { text }, kind, authorId: who, dateSent: sec(n), isContact: false });
  c.compare(msg(1, 'Hallo, Welt!'), olds);                 // equal but for punctuation
  c.compare(msg(2, 'Schau mal'), olds);                    // the caption of a media message
  c.compare(msg(3, 'etwas Neues'), olds);                  // a different text
  c.compare(msg(4, 'ja klar'), olds);                      // the same text, but the other sender is at that second
  c.compare(msg(5, 'Moment'), olds);                       // one second off? (olds: second 6)
  c.compare(msg(50, 'allein'), olds);                      // nothing near
  c.compare(msg(9, 'x'), []);                              // nothing to compare with: not counted
  const all = JSON.stringify(c.counts());
  assert.match(all, /text: same second and sender, text equal but for invisible characters or punctuation/);
  assert.match(all, /text: the text is the caption of a media message at that second/);
  assert.match(all, /text: same second and sender, a different text/);
  assert.match(all, /text: the same text at that second, but from the other sender/);
  assert.match(all, /text: the same text 1-2 seconds off/);
  assert.match(all, /text: nothing at that time/);
  assert.equal(c.counts().reduce((a, [, n]) => a + n, 0), 6);
  assert.ok(!/Welt|Schau|Moment|klar|allein/.test(all), 'no text in the result');
});

test('debug through the pipeline: the second export of a chat is compared with the first, and day gaps are shown', async () => {
  const root = mkTmp('dbg-');
  const { aep, dir } = makeBackup(root);
  const ts = (d, s) => `[${d}.02.26, 10:00:${String(s).padStart(2, '0')}]`;
  const NOTICE = '[01.02.26, 09:00:00] Anna Test: ‎Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.';
  const a = path.join(root, 'a.txt'), b = path.join(root, 'b.txt');
  fs.writeFileSync(a, [NOTICE, `${ts('01', 1)} Anna Test: Hallo Welt`, `${ts('02', 2)} Ich: Ja`, `${ts('20', 3)} Anna Test: spaet`].join('\n') + '\n');
  fs.writeFileSync(b, [NOTICE, `${ts('01', 1)} Anna Test: Hallo, Welt!`, `${ts('02', 2)} Ich: Ja`, `${ts('20', 3)} Anna Test: spaet`].join('\n') + '\n');
  const lines = [];
  const jobs = [];
  for (const f of [a, b]) { const prep = await prepareExport(f); jobs.push({ label: f, exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Anna Test', phone: '+4915550111222' } }); }
  const r = await runJobs({ snapshotDir: dir, key: aep, outDir: path.join(root, 'o'), validate: null, log: (t) => lines.push(t), debug: { shapes: false }, jobs });
  assert.ok(r.results.every((x) => x.ok), JSON.stringify(r.results));
  const all = lines.join('\n');
  assert.match(all, /debug: job 2: new messages written next to old ones of the chat, by how they relate to what is at that time: \{"text: same second and sender, text equal but for invisible characters or punctuation":1\}/);
  assert.match(all, /debug: job 1: stretches of 3\+ days without a message in the export: 2026-02-03\.\.2026-02-19 \(17 days\)/);
  assert.match(all, /end result: chat #\d+ stretches of 3\+ days without a message: 2026-02-03\.\.2026-02-19 \(17 days\)/);
  assert.ok(!/Hallo|Welt|spaet|Anna|Test/.test(all.replace(/Anna Test/g, '')), 'no text in the log');
});
