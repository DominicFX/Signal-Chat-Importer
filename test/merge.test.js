import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AccountEntropyPool } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { writeSnapshot, deriveKeys, readFrames, summarize } from '../src/backup.js';
import { buildFrames } from '../src/importer.js';
import { mergeChats } from '../src/merge.js';
import { suggestMerges } from '../src/matching.js';
import { findSnapshots } from '../src/zip.js';
import { parse, get, enc } from '../src/protobuf.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { mkTmp } from './helpers/tmp.js';

import { makeBackup, T, A_ID, B_ID, say } from './helpers/mergeFixture.js';

const texts = (frames, chatId) => frames.slice(1).map((r) => parse(r)[0]).filter((t) => t.f === 4).map((t) => parse(t.v)).filter((i) => get(i, 1) === chatId)
  .map((i) => ({ at: Number(get(i, 3)), author: get(i, 2), text: get(parse(get(parse(get(i, 11)), 2)), 1).toString('utf8'), item: i }));

const CHAT_A = 2n, CHAT_B = 3n; // the kept chat (with the account) and the imported chat

test('merge: messages move, duplicates are skipped, authors and delivery targets follow, the old contact stays', () => {
  const { frames } = makeBackup(mkTmp('sci-merge-'));
  const r = mergeChats(frames, summarize(frames), { from: CHAT_B, into: CHAT_A });
  assert.equal(r.moved, 3); assert.equal(r.duplicates, 2);
  const after = summarize(r.frames);
  assert.deepEqual(after.chats.map((c) => c.chatId), [1n, 2n], 'the emptied chat is gone');
  assert.equal(after.chats.find((c) => c.chatId === CHAT_A).messageCount, 6);
  const msgs = texts(r.frames, CHAT_A).sort((x, y) => x.at - y.at);
  assert.deepEqual(msgs.map((m) => m.text), ['alt', 'Hallo', 'Hi', 'mitte', 'gleich', 'spaeter']);
  for (const m of msgs) assert.ok(m.author === 1n || m.author === A_ID, 'every author is you or the kept contact, never the old contact');
  assert.equal(msgs.find((m) => m.text === 'mitte').author, A_ID);
  // the moved outgoing message ("spaeter") was delivered to the kept contact now
  const out = parse(get(msgs.find((m) => m.text === 'spaeter').item, 9));
  assert.equal(get(parse(get(out, 1)), 1), A_ID);
  assert.ok(after.nextRecipientId > B_ID, 'both contacts are still in the backup');
  assert.equal(summarize(frames).chats.length, 3, 'the input frames were not changed');
});

test('merge: same chat, group, note to self and unknown chats are refused', () => {
  const { frames } = makeBackup(mkTmp('sci-merge-'));
  const s = summarize(frames);
  const code = (m) => { try { mergeChats(frames, s, m); } catch (e) { return e.code; } return null; };
  assert.equal(code({ from: CHAT_A, into: CHAT_A }), 'mergeSame');
  assert.equal(code({ from: 1n, into: CHAT_A }), 'mergeNeedContacts'); // note to self
  assert.equal(code({ from: 99n, into: CHAT_A }), 'mergeChatMissing');
});

test('merge: written backup is valid (libsignal), attachments verified, original untouched, import and merge in one run', async () => {
  const root = mkTmp('sci-merge-');
  const { aep, dir: snap } = makeBackup(root);
  const exp = path.join(root, 'WhatsApp Chat - Anna Meier'); fs.mkdirSync(exp);
  fs.writeFileSync(path.join(exp, '_chat.txt'), '[01.02.26, 10:00:00] Anna Meier: Neu aus WhatsApp\n[01.02.26, 10:01:00] ⠀: Antwort\n');
  const prep = await prepareExport(exp);
  const out = path.join(root, 'out');
  const r = await runJobs({
    snapshotDir: snap, key: aep, outDir: out, merges: [{ from: CHAT_B, into: CHAT_A }],
    jobs: [{ label: 'wa', exportDir: prep.dir, source: prep.source, target: { mode: 'existing', chatId: CHAT_B }, timeZone: 'UTC' }],
  });
  prep.cleanup();
  assert.equal(r.validation.ok, true, JSON.stringify(r.validation));
  assert.equal(r.verification.problems.length, 0);
  assert.deepEqual(r.merges.map((m) => [m.ok, m.moved, m.duplicates]), [[true, 5, 2]], 'the two new messages moved with the three old ones');
  const k = deriveKeys(findSnapshots(out).at(-1), aep);
  const sum = summarize(readFrames(findSnapshots(out).at(-1), k.mbk));
  assert.equal(sum.chats.length, 2);
  assert.equal(sum.chats.find((c) => c.chatId === CHAT_A).messageCount, 8);
  // the original backup still has both chats
  const orig = deriveKeys(snap, aep);
  assert.equal(summarize(readFrames(snap, orig.mbk)).chats.length, 3);
});

test('merge: a merge alone (no import) writes a backup; a bad merge writes nothing', async () => {
  const root = mkTmp('sci-merge-');
  const { aep, dir: snap } = makeBackup(root);
  const ok = await runJobs({ snapshotDir: snap, key: aep, outDir: path.join(root, 'o1'), jobs: [], merges: [{ from: CHAT_B, into: CHAT_A }] });
  assert.equal(ok.validation.ok, true);
  const bad = await runJobs({ snapshotDir: snap, key: aep, outDir: path.join(root, 'o2'), jobs: [], merges: [{ from: 99n, into: CHAT_A }] });
  assert.equal(bad.aborted, true); assert.equal(bad.merges[0].code, 'mergeChatMissing');
  assert.equal(fs.existsSync(path.join(root, 'o2')), false, 'nothing is written when a merge is refused');
  const preview = await runJobs({ snapshotDir: snap, key: aep, outDir: null, jobs: [], merges: [{ from: CHAT_B, into: CHAT_A }] });
  assert.deepEqual([preview.merges[0].moved, preview.merges[0].duplicates], [3, 2], 'the preview tells what would happen');
});

test('merge suggestions: same number or same name; the chat with an account is kept', () => {
  const chat = (chatId, name, e164, aci, n) => ({ chatId, messageCount: n, recipient: { type: 'contact', name, e164, aciHex: aci } });
  const s = suggestMerges([
    chat(2n, 'Anna Meier', '+4915550100', 'aa', 5), chat(3n, 'A. Meier', '+4915550100', null, 50),   // same number
    chat(4n, 'Jörg Schröder', null, null, 3), chat(5n, 'jorg schroder', null, 'bb', 1),             // same name (accents, case)
    chat(6n, 'Max', null, null, 9), chat(7n, '+49 170 1', '+49170', null, 1), chat(8n, 'Max Muster', null, null, 1),
  ]);
  assert.deepEqual(s.map((x) => [x.into, x.from, x.reason]), [[2n, 3n, 'number'], [5n, 4n, 'name']]);
  // numbered contacts ("Contact 62" / "Contact 141") are different people, many chats with one name are ambiguous, two accounts are two people
  const many = []; for (let n = 1; n <= 60; n++) many.push(chat(BigInt(n + 10), 'Contact ' + n, null, n % 2 ? 'a' + n : null, 1));
  assert.deepEqual(suggestMerges(many), [], 'names that differ by a number are not the same name');
  assert.deepEqual(suggestMerges([chat(2n, 'Anna Meier', null, 'a1', 1), chat(3n, 'Anna Meier', null, 'a2', 1)]), [], 'two accounts with one name are two people');
  assert.deepEqual(suggestMerges([chat(2n, 'Anna Meier', null, 'a1', 1), chat(3n, 'Anna Meier', null, 'a2', 1), chat(4n, 'Anna Meier', '+49170', null, 1)]), [], 'ambiguous: which account is meant?');
  assert.deepEqual(suggestMerges([chat(2n, 'Anna Meier', null, null, 1), chat(3n, 'Anna Meier', null, null, 1)]), [], 'two chats without an account are not paired by name');
  assert.deepEqual(suggestMerges([chat(2n, '李小龍', null, 'x', 4), chat(3n, '李小龍', '+8613', null, 9)]).map((x) => [x.into, x.from, x.reason]), [[2n, 3n, 'name']], 'names without spaces work');
  assert.deepEqual(suggestMerges([{ chatId: 1n, messageCount: 1, recipient: { type: 'group', name: 'G' } }, { chatId: 2n, messageCount: 1, recipient: { type: 'group', name: 'G' } }]), [], 'groups are never suggested');
});

// Signal on Android keeps ONE message per chat, sender and sent time (a unique index, rebuilt after a restore): two different
// messages with the same three would make the whole restore fail. Two chats of one person can hold such a pair.
test('merge: two different messages of one sender at the same millisecond get two times', () => {
  const { frames } = makeBackup(mkTmp('sci-merge-'));
  frames.push(...buildFrames(frames, { chatId: 2n, selfId: 1n, contactId: A_ID }, [say(8, 'erste Fassung', false), say(8, 'auch ich', true)]).frames);
  frames.push(...buildFrames(frames, { chatId: 3n, selfId: 1n, contactId: B_ID }, [say(8, 'andere Fassung', false), say(8, 'und ich', true)]).frames);
  const r = mergeChats(frames, summarize(frames), { from: CHAT_B, into: CHAT_A });
  const msgs = texts(r.frames, CHAT_A);
  const keys = msgs.map((m) => `${m.author}|${m.at}`);
  assert.equal(new Set(keys).size, keys.length, `two messages share sender and time: ${keys.join(' ')}`);
  assert.equal(msgs.find((m) => m.text === 'erste Fassung').at, T(8), 'the kept chat keeps its time');
  assert.equal(msgs.find((m) => m.text === 'andere Fassung').at, T(8) + 1, 'the moved one comes a millisecond later');
  assert.equal(msgs.find((m) => m.text === 'und ich').at, T(8) + 1);
});
