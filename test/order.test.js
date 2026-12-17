import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deriveKeys, readFrames, summarize } from '../src/backup.js';
import { findSnapshots } from '../src/zip.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { orderInfo } from '../src/debugInfo.js';
import { zipSync } from 'fflate';
import { makeBackup } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// Invented data. Two exports of one person: the first (ZIP) has the later months, the second (.txt) fills in earlier days.
// The messages of the written chat must sit in time order in the file, however the exports were added.
const day = (m, d, who, n) => `[${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}.26, 12:00:${String(n).padStart(2, '0')}] ${who}: Text ${m}-${d}-${n}`;
const lines = (months) => months.flatMap((m) => [1, 2, 3].flatMap((d) => [day(m, d, 'Anna', d), day(m, d, 'Ich', d + 1)])).join('\n') + '\n';

test('chat items of a chat built from two exports are written in time order, and the debug report reads the file back', async () => {
  const root = mkTmp('ord-'); const { aep, dir } = makeBackup(root);
  const zip = path.join(root, 'WhatsApp Chat - Anna.zip'); fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from(lines([3, 4, 5])) }));
  const txt = path.join(root, 'WhatsApp Chat mit Anna.txt'); fs.writeFileSync(txt, lines([1, 2, 3, 4]));
  const jobs = [];
  for (const f of [zip, txt]) { const prep = await prepareExport(f); jobs.push({ label: path.basename(f), exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Anna Beispiel', phone: '+49 155 50199 01' } }); }
  const log = [];
  const r = await runJobs({ snapshotDir: dir, key: aep, outDir: path.join(root, 'out'), validate: null, jobs, debug: { shapes: false }, log: (l) => log.push(l) });
  assert.ok(r.results.every((x) => x.ok));
  const snap = findSnapshots(path.join(root, 'out')).at(-1), k = deriveKeys(snap, aep);
  const frames = readFrames(snap, k.mbk);
  const chat = summarize(frames).chats.find((c) => c.recipient?.e164 === '+4915550199' + '01');
  const info = orderInfo(frames, chat.chatId);
  assert.equal(info.inversions, 0, JSON.stringify(info));
  assert.equal(info.count, 30);
  assert.equal(info.first, '2026-01-01'); assert.equal(info.last, '2026-05-03');
  assert.ok(log.some((l) => /written file: chat #\d+ \{"count":30,/.test(l)), 'the debug report shows what the written file holds');
  assert.ok(log.some((l) => /written file: chat #\d+ file checks \{"sameSenderAndTime":0,"mediaMessages":0,/.test(l)), 'and whether the file holds duplicates');
  assert.ok(log.some((l) => /debug: order before sorting: chat #\d+ .*"inversions":[1-9]/.test(l)), 'and that the order had to be corrected');
});
