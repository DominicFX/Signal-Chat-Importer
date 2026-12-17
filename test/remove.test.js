import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deriveKeys, readFrames, summarize } from '../src/backup.js';
import { removeChats, mediaNames } from '../src/remove.js';
import { findSnapshots } from '../src/zip.js';
import { parse, get, build } from '../src/protobuf.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { validateMain } from './helpers/libsignal.js';
import { verifySnapshot } from '../src/verify.js';
import { mkTmp } from './helpers/tmp.js';
import { makeBackup } from './helpers/mergeFixture.js';

const NEW_KEY = Array.from({ length: 64 }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789'[(i * 7 + 3) % 36]).join('');
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////', 'base64');

/** A backup in which chat 3 got a photo (so its media file exists), written by the real pipeline. */
async function withPhoto() {
  const root = mkTmp('sci-remove-');
  const { aep, dir: snap } = makeBackup(root);
  const exp = path.join(root, 'WhatsApp Chat - Anna Meier'); fs.mkdirSync(exp);
  fs.writeFileSync(path.join(exp, '_chat.txt'), '[01.02.26, 10:00:00] Anna Meier: Foto\n[01.02.26, 10:01:00] Anna Meier: \u200e<Anhang: 00000001-PHOTO-2026-02-01-10-01-00.jpg>\n[01.02.26, 10:02:00] ⠀: Antwort\n');
  fs.writeFileSync(path.join(exp, '00000001-PHOTO-2026-02-01-10-01-00.jpg'), Buffer.concat([JPEG, crypto.randomBytes(2000)]));
  const prep = await prepareExport(exp);
  const out = path.join(root, 'out1');
  const r = await runJobs({ snapshotDir: snap, key: aep, outDir: out, jobs: [{ label: 'wa', exportDir: prep.dir, source: prep.source, target: { mode: 'existing', chatId: 3n }, timeZone: 'UTC' }] });
  prep.cleanup();
  assert.equal(r.verification.problems.length, 0);
  assert.equal(r.newMedia, 1);
  return { root, aep, snap: findSnapshots(out).at(-1), out };
}
const mediaFiles = (out) => fs.readdirSync(path.join(out, 'SignalBackups', 'files'), { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => fs.readdirSync(path.join(out, 'SignalBackups', 'files', d.name)));

test('remove: a chat goes with its messages and its media; the other chats stay; a preview tells what would happen', async () => {
  const { root, aep, snap } = await withPhoto();
  assert.equal(mediaFiles(path.dirname(path.dirname(snap)).replace(/\/SignalBackups$/, '')).length, 1);
  const preview = await runJobs({ snapshotDir: snap, key: aep, outDir: null, jobs: [], removals: [3n] });
  assert.deepEqual([preview.removal.ok, preview.removal.chats, preview.removal.messages, preview.removal.media], [true, 1, 8, 1]);

  const out = path.join(root, 'out2');
  const r = await runJobs({ snapshotDir: snap, key: aep, outDir: out, jobs: [], removals: [3n] });
  assert.equal(r.validation.ok, true, JSON.stringify(r.validation));
  assert.equal(r.verification.problems.length, 0);
  const s2 = findSnapshots(out).at(-1), k = deriveKeys(s2, aep);
  const sum = summarize(readFrames(s2, k.mbk));
  assert.deepEqual(sum.chats.map((c) => c.chatId), [1n, 2n]);
  assert.equal(sum.chats.find((c) => c.chatId === 2n).messageCount, 3, 'the other chat is untouched');
  assert.deepEqual(mediaFiles(out), [], 'the photo of the removed chat is not in the new backup');
  assert.equal(fs.readFileSync(path.join(s2, 'files')).length, 0, 'and not in its index');
  assert.equal(mediaFiles(path.dirname(path.dirname(snap)).replace(/\/SignalBackups$/, '')).length, 1, 'the original still has it');
});

test('remove: a media file a remaining message still uses stays', async () => {
  const { aep, snap } = await withPhoto();
  const k = deriveKeys(snap, aep), frames = readFrames(snap, k.mbk), sum = summarize(frames);
  const photo = frames.slice(1).map((r) => parse(r)[0]).find((t) => t.f === 4 && get(parse(t.v), 1) === 3n && mediaNames(t.v).size === 1);
  assert.ok(photo);
  const copy = build(parse(photo.v).map((x) => (x.f === 1 ? { ...x, v: 2n } : x))); // the same photo, now also in chat 2
  frames.push(Buffer.concat([Buffer.from([0x22]), Buffer.from([...(copy.length < 128 ? [copy.length] : [(copy.length & 0x7f) | 0x80, copy.length >> 7])]), copy]));
  const r = removeChats(frames, summarize(frames), [3n]);
  assert.equal(r.dropMedia.size, 0);
  assert.equal(r.messages, 8);
  assert.equal(sum.chats.length, 3);
});

test('remove: a chat that does not exist is refused and nothing is written', async () => {
  const { root, aep, snap } = await withPhoto();
  const r = await runJobs({ snapshotDir: snap, key: aep, outDir: path.join(root, 'o9'), jobs: [], removals: [99n] });
  assert.equal(r.aborted, true); assert.equal(r.removal.code, 'removeChatMissing');
  assert.equal(fs.existsSync(path.join(root, 'o9')), false);
  const used = await runJobs({ snapshotDir: snap, key: aep, outDir: null, jobs: [], merges: [{ from: 3n, into: 2n }], removals: [2n] });
  assert.equal(used.removal.code, 'removeTargetUsed', 'a chat that others were merged into cannot also be removed');
});

test('new key: the backup opens with the new key and not with the old one; libsignal accepts it; attachments verify', async () => {
  const { root, aep, snap } = await withPhoto();
  const out = path.join(root, 'out3');
  const r = await runJobs({ snapshotDir: snap, key: aep, outDir: out, jobs: [], rekey: NEW_KEY });
  assert.equal(r.rekeyed, true);
  assert.equal(r.validation.ok, true, JSON.stringify(r.validation));
  assert.equal(r.verification.problems.length, 0); assert.equal(r.verification.checkedAttachments, 1);
  const s2 = findSnapshots(out).at(-1);
  const k = deriveKeys(s2, NEW_KEY);
  assert.equal(summarize(readFrames(s2, k.mbk)).chats.length, 3);
  assert.equal((await validateMain(fs.readFileSync(path.join(s2, 'main')), k)).ok, true);
  assert.equal(verifySnapshot(s2, NEW_KEY).problems.length, 0);
  assert.throws(() => readFrames(s2, deriveKeys(s2, aep).mbk), (e) => e.code === 'keyWrong' || /HMAC|key|metadata/i.test(e.message), 'the old key does not open it');
  assert.equal(fs.readFileSync(path.join(snap, 'main')).equals(fs.readFileSync(path.join(s2, 'main'))), false);
  assert.throws(() => deriveKeys(s2, 'too short'), (e) => e.code === 'keyInvalid');
  const bad = await runJobs({ snapshotDir: snap, key: aep, outDir: path.join(root, 'o8'), jobs: [], rekey: 'xyz' });
  assert.equal(bad.aborted, true); assert.equal(bad.removal.code, 'keyInvalid');
});

test('remove and new key together: the trimmed backup is what can be handed on', async () => {
  const { root, aep, snap } = await withPhoto();
  const out = path.join(root, 'out4');
  const r = await runJobs({ snapshotDir: snap, key: aep, outDir: out, jobs: [], removals: [3n], rekey: NEW_KEY });
  assert.equal(r.validation.ok, true); assert.equal(r.verification.problems.length, 0);
  const s2 = findSnapshots(out).at(-1), k = deriveKeys(s2, NEW_KEY);
  assert.deepEqual(summarize(readFrames(s2, k.mbk)).chats.map((c) => c.chatId), [1n, 2n]);
  assert.deepEqual(mediaFiles(out), []);
});
