import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFrames, existingItems } from '../src/importer.js';
import { makeBackup, say, T } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// Everything is invented. Chat 2 of the fixture holds "Hallo" (them, T(1)), "Hi" (you, T(2)), "gleich" (them, T(5)).
const CHAT = 2n;
const target = { chatId: CHAT, selfId: 1n, contactId: 2n };
const times = (frames, author) => existingItems(frames, CHAT).filter((o) => o.authorId === author).map((o) => o.dateSent);

test('messages of the same sender in the same second get a time of their own (photos sent together are not confused by Signal)', () => {
  const { frames } = makeBackup(mkTmp('time-'));
  // three lines of the same second from them, one more in the second that "gleich" already has, and one of you in that same second
  const msgs = [say(9, 'a', false), say(9, 'b', false), say(9, 'c', false), say(5, 'neu', false), say(5, 'von mir', true)];
  const r = buildFrames(frames, target, msgs, null, {});
  assert.equal(r.frames.length, 5);
  const all = [...frames, ...r.frames];
  const them = times(all, 2n);
  assert.equal(new Set(them.map(String)).size, them.length, 'no sender has two messages at one time');
  const mine = times(all, 1n);
  assert.equal(new Set(mine.map(String)).size, mine.length);
  const byText = (t) => existingItems(all, CHAT).find((o) => o.text === t).dateSent;
  assert.equal(byText('a'), BigInt(T(9))); assert.equal(byText('b'), BigInt(T(9)) + 1n); assert.equal(byText('c'), BigInt(T(9)) + 2n); // the order of the export stays
  assert.equal(byText('neu'), BigInt(T(5)) + 1n);          // "gleich" has T(5) already
  assert.equal(byText('von mir'), BigInt(T(5)));            // another sender: the time is free
  // the same export again is recognised (by sender and second) and adds nothing
  const again = buildFrames(all, target, msgs, null, {});
  assert.equal(again.frames.length, 0); assert.equal(again.stats.skippedExisting, 5);
});

test('the same text of the same sender 1-2 seconds off is the same message (two exports of one chat from different phones)', () => {
  const { frames } = makeBackup(mkTmp('time-'));
  const off = (n, text, ms, who = false) => ({ ...say(n, text, who), ts: T(n) + ms });
  // "gleich" (them, T(5)) is in the chat; the other export has it 1 s later, "Hi" (you, T(2)) 2 s earlier, "Hallo" 3 s later (too far)
  const r = buildFrames(frames, target, [off(5, 'gleich', 1000), off(2, 'Hi', -2000, true), off(1, 'Hallo', 3000)], null, {});
  assert.equal(r.stats.matchedNear, 2); assert.equal(r.stats.skippedExisting, 2);
  assert.equal(r.frames.length, 1, 'only "Hallo", 3 s off, is new');
  // two identical texts one second apart stay two messages when only one of them is in the chat: one is exact, the other is new
  const r2 = buildFrames(frames, target, [off(5, 'gleich', 0), off(5, 'gleich', 1000)], null, {});
  assert.equal(r2.stats.matchedExact, 1); assert.equal(r2.stats.matchedNear, 0); assert.equal(r2.frames.length, 1);
  // ...and two identical new texts a second apart, with nothing in the chat, are both written
  const r3 = buildFrames(frames, target, [off(30, 'ok', 0), off(30, 'ok', 1000)], null, {});
  assert.equal(r3.frames.length, 2);
  // another sender at that time is another message
  const r4 = buildFrames(frames, target, [off(5, 'gleich', 1000, true)], null, {});
  assert.equal(r4.stats.matchedNear, 0); assert.equal(r4.frames.length, 1);
  // a message with an old time within 2 s is used once
  const r5 = buildFrames(frames, target, [off(5, 'gleich', 1000), off(5, 'gleich', 2000)], null, {});
  assert.equal(r5.stats.matchedNear, 1); assert.equal(r5.frames.length, 1);
});
