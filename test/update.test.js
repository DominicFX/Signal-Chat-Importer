import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deriveKeys, readFrames, summarize } from '../src/backup.js';
import { findSnapshots } from '../src/zip.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { buildFrames, existingItems, existingKind } from '../src/importer.js';
import { parse, get, enc, build } from '../src/protobuf.js';
import { makeBackup, say, T } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// Everything is invented. Chat 2 of the fixture is the chat that Signal made; it holds "Hallo" (them), "Hi" (you), "gleich" (them).
const CHAT = 2n, A_ID = 2n;
const target = { chatId: CHAT, selfId: 1n, contactId: A_ID };
const call = (ts, state, outgoing = false) => ({ kind: 'call', ts: T(ts), outgoing, video: false, callState: state, text: '', sender: 'Anna' });
const run = (frames, msgs, update = true) => buildFrames(frames, target, msgs, null, { update });
const applyReplace = (frames, replace) => frames.map((f) => replace.get(f) ?? f);
const itemOf = (frames, text) => existingItems(frames, CHAT).find((o) => o.text === text);
const frameOf = (o) => parse(o.raw)[0].v;

test('update: re-importing the same messages changes nothing', () => {
  const { frames } = makeBackup(mkTmp('upd-'));
  const r = run(frames, [say(1, 'Hallo', false), say(2, 'Hi', true), say(5, 'gleich', false)]);
  assert.equal(r.frames.length, 0); assert.equal(r.replace.size, 0);
  assert.equal(r.stats.skippedExisting, 3); assert.equal(r.stats.updated, 0);
});

test('update off (the default): a message that is read differently now stays as it was', () => {
  const { frames } = makeBackup(mkTmp('upd-'));
  const r = run(frames, [call(1, 'MISSED')], false);
  assert.equal(r.replace.size, 0); assert.equal(r.frames.length, 1); // new, next to the old "Hallo" of the same second
});

test('update: a call that was imported as a line of text becomes a call, and new messages are added', () => {
  const { frames } = makeBackup(mkTmp('upd-'));
  // "Hallo" (them, minute 1) was what an older version made of the call line
  const r = run(frames, [call(1, 'MISSED'), say(2, 'Hi', true), say(9, 'neu', true)]);
  assert.equal(r.stats.updated, 1); assert.equal(r.replace.size, 1);
  assert.equal(r.frames.length, 1); assert.equal(existingKind(parse(get(parse(r.frames[0]), 4)))[1], 'neu');
  const [oldRaw, fresh] = [...r.replace][0];
  assert.equal(existingKind(parse(parse(oldRaw)[0].v))[1], 'Hallo');
  const item = parse(get(parse(fresh), 4));
  assert.equal(existingKind(item)[0], 'call');
  assert.equal(get(item, 2), 1n);                // a call is made by you
  assert.ok(get(item, 10));                      // and has no direction
  assert.equal(get(item, 3), BigInt(T(1)));
  const out = applyReplace(frames, r.replace);
  assert.equal(out.length, frames.length);       // replaced, not added
  assert.equal(itemOf(out, 'Hallo'), undefined);
});

test('update: a call that was read wrongly is corrected and keeps its call id', () => {
  const { frames } = makeBackup(mkTmp('upd-'));
  const first = run(frames, [call(20, 'MISSED')], true); // a new call
  const withCall = [...frames, ...first.frames];
  const callId = (raw) => get(parse(get(parse(get(parse(parse(raw)[0].v), 15)), 7)), 1);
  const oldId = callId(first.frames[0]);
  const r = run(withCall, [call(20, 'ACCEPTED')]);
  assert.equal(r.stats.updated, 1); assert.equal(r.frames.length, 0);
  const [, fresh] = [...r.replace][0];
  assert.equal(callId(fresh), oldId);
  assert.equal(get(parse(get(parse(get(parse(parse(fresh)[0].v), 15)), 7)), 4), 1n); // ACCEPTED
});

test('update: a call that an older version wrote as plain "missed" becomes "missed because of Focus" and keeps its call id', () => {
  const { frames } = makeBackup(mkTmp('upd-'));
  const first = run(frames, [call(20, 'MISSED')], true);
  const withCall = [...frames, ...first.frames];
  const state = (raw) => get(parse(get(parse(get(parse(parse(raw)[0].v), 15)), 7)), 4);
  const idOf = (raw) => get(parse(get(parse(get(parse(parse(raw)[0].v), 15)), 7)), 1);
  assert.equal(state(first.frames[0]), 3n);
  const r = run(withCall, [call(20, 'MISSED_NOTIFICATION_PROFILE')]);
  assert.equal(r.stats.updated, 1);
  const [, fresh] = [...r.replace][0];
  assert.equal(state(fresh), 4n); // MISSED_NOTIFICATION_PROFILE, which Signal for iPhone shows as missed because of Do Not Disturb
  assert.equal(idOf(fresh), idOf(first.frames[0]));
});

test('update: what only Signal knows stays (read state, exact time, extra parts of the text message)', () => {
  const { frames } = makeBackup(mkTmp('upd-'));
  const old = itemOf(frames, 'Hallo');
  const fields = old.item.map((x) => {
    if (x.f === 3) return { ...x, v: x.v + 345n };                                           // the exact time in Signal
    if (x.f === 8) return { f: 8, w: 2, v: build([...parse(x.v), { f: 9, w: 0, v: 777n }]) }; // extra detail of the incoming state
    if (x.f === 11) return { f: 11, w: 2, v: build([...parse(x.v), { f: 6, w: 2, v: Buffer.from('reaction') }]) };
    return x;
  });
  const touched = frames.map((f) => (f === old.raw ? enc.msg(4, [build(fields)]) : f));
  const r = run(touched, [say(1, 'Hallo!', false)]);   // the text differs now (a newer version of the export)
  assert.equal(r.stats.updated, 1);
  const item = parse(get(parse([...r.replace.values()][0]), 4));
  assert.equal(get(item, 3), BigInt(T(1)) + 345n);                           // same second: the exact time stays
  assert.equal(get(parse(get(item, 8)), 9), 777n);                           // the state stays
  assert.equal(get(parse(get(item, 11)), 6).toString(), 'reaction');         // the extra part stays
  assert.equal(existingKind(item)[1], 'Hallo!');                             // the text is the new one
});

test('update: a message with an edit history is left alone', () => {
  const { frames } = makeBackup(mkTmp('upd-'));
  const old = itemOf(frames, 'Hallo');
  const touched = frames.map((f) => (f === old.raw ? enc.msg(4, [build([...old.item, { f: 6, w: 2, v: Buffer.from([8, 1]) }])]) : f));
  const r = run(touched, [say(1, 'Hallo!', false)]);
  assert.equal(r.replace.size, 0); assert.equal(r.stats.keptEdited, 1);
});

test('update: the same second of another sender is not taken for the same message (only a call is)', () => {
  const { frames } = makeBackup(mkTmp('upd-'));
  const r = run(frames, [say(1, 'andere Antwort', true)]); // you, in the second of their "Hallo"
  assert.equal(r.replace.size, 0); assert.equal(r.frames.length, 1);
});

test('update through the pipeline: a photo that is already in the backup is not written a second time, a changed file is', async () => {
  const root = mkTmp('upd-');
  const { aep, dir } = makeBackup(root);
  const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////', 'base64');
  const exp = path.join(root, 'exp'); fs.mkdirSync(exp);
  const ts = (s) => `[01.02.26, 10:00:${String(s).padStart(2, '0')}]`;
  const write = (photo) => {
    fs.writeFileSync(path.join(exp, '_chat.txt'), [`${ts(1)} Anna: hallo`, `${ts(2)} Anna: <Anhang: 0001-PHOTO-2026.jpg>`].join('\n') + '\n');
    fs.writeFileSync(path.join(exp, '0001-PHOTO-2026.jpg'), photo);
  };
  const step = async (snapshotDir, outDir, update) => {
    const prep = await prepareExport(exp);
    const r = await runJobs({ snapshotDir, key: aep, outDir, validate: null, jobs: [{ label: 'c', exportDir: prep.dir, source: prep.source, timeZone: 'UTC', me: 'Ich', update, target: { mode: 'existing', chatId: CHAT } }] });
    return r;
  };
  write(JPEG);
  const r1 = await step(dir, path.join(root, 'o1'), false);
  assert.equal(r1.newMedia, 1);
  const snap1 = findSnapshots(path.join(root, 'o1')).at(-1);
  const r2 = await step(snap1, path.join(root, 'o2'), true);
  assert.equal(r2.results[0].ok, true);
  assert.equal(r2.newMedia ?? 0, 0);                               // reused
  assert.equal(r2.results[0].stats.updated ?? 0, 0);
  const photo2 = Buffer.concat([JPEG, Buffer.from([1, 2, 3])]);    // the export has another file under the same name now
  write(photo2);
  const snap2 = findSnapshots(path.join(root, 'o2')).at(-1);
  const r3 = await step(snap2, path.join(root, 'o3'), true);
  assert.equal(r3.results[0].stats.updated, 1);
  assert.equal(r3.newMedia, 1);
  const k = deriveKeys(findSnapshots(path.join(root, 'o3')).at(-1), aep);
  const sum = summarize(readFrames(findSnapshots(path.join(root, 'o3')).at(-1), k.mbk));
  assert.equal(sum.chats.find((c) => c.chatId === CHAT).messageCount, 5); // 3 + hallo + photo, not more
});
