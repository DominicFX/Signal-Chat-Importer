// Merges two one-to-one chats of the same person: all messages of one chat move into the other, messages that are
// in both are not duplicated, and the emptied chat is removed. Nothing else in the backup is touched: the contact
// entry of the removed chat stays (other chats, groups and calls may still refer to it).
//
// Only references that must follow the messages are changed: the author of a message (the old contact becomes the
// kept chat's contact) and the contact a sent message was delivered to. Quotes, reactions and poll votes inside moved
// messages still point at the old contact entry, which keeps existing, so they stay valid.
import { parse, get, build, enc } from './protobuf.js';
import { UserError } from './errors.js';
import { existingKeys, existingKind, messageKey } from './importer.js';

const swap = (fields, f, from, to) => fields.map((x) => (x.f === f && x.w === 0 && x.v === from ? { ...x, v: to } : x));

/** The same message, now in chat `into` and with the kept contact as the author. `item` = parse() of a ChatItem. */
function moveItem(item, from, into) {
  const fields = swap(item.map((x) => (x.f === 1 && x.w === 0 ? { ...x, v: into.chatId } : x)), 2, from.recipientId, into.recipientId);
  const moved = fields.map((x) => {
    if (x.f !== 9 || x.w !== 2) return x; // OutgoingMessageDetails { sendStatus = 1 { recipientId = 1, ... }, dateReceived = 2 }
    const details = parse(x.v).map((s) => (s.f === 1 && s.w === 2 ? { ...s, v: build(swap(parse(s.v), 1, from.recipientId, into.recipientId)) } : s));
    return { ...x, v: build(details) };
  });
  return enc.msg(4, [build(moved)]);
}

/**
 * @param {Buffer[]} frames   backup frames (not changed)
 * @param {object} summary    summarize(frames)
 * @param {{from: bigint, into: bigint}} m  chat ids: `from` is emptied and removed, `into` is kept
 * @returns {{frames: Buffer[], moved: number, duplicates: number, shifted: number, fromName: string, intoName: string}}
 */
export function mergeChats(frames, summary, { from, into }) {
  const A = summary.chats.find((c) => c.chatId === into), B = summary.chats.find((c) => c.chatId === from);
  if (!A || !B) throw new UserError('mergeChatMissing');
  if (A.chatId === B.chatId || A.recipientId === B.recipientId) throw new UserError('mergeSame');
  if (A.recipient?.type !== 'contact' || B.recipient?.type !== 'contact') throw new UserError('mergeNeedContacts');
  const have = existingKeys(frames, A.chatId); // what the kept chat holds already (counted: two equal messages are two messages)
  const out = [];
  let moved = 0, duplicates = 0, shifted = 0;
  // Signal keeps one message per chat, sender and sent time: Android rebuilds a unique index for that after a restore, and the whole
  // restore fails on a pair that differs. A moved message whose time is taken gets the next free millisecond.
  const used = new Set();
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f !== 4) continue;
    const item = parse(top.v);
    if (get(item, 1) === A.chatId) used.add(`${get(item, 2)}|${get(item, 3)}`);
  }
  frames.forEach((raw, i) => {
    if (i === 0) return void out.push(raw); // header
    const top = parse(raw)[0];
    if (top.f === 3) { if (get(parse(top.v), 1) !== B.chatId) out.push(raw); return; } // the emptied chat goes away
    if (top.f !== 4) return void out.push(raw);
    const item = parse(top.v);
    if (get(item, 1) !== B.chatId) return void out.push(raw);
    const kind = existingKind(item);
    if (kind) { // the same message in both chats (same author, second, kind and text) is kept once
      const author = get(item, 2) === B.recipientId ? A.recipientId : get(item, 2);
      const key = messageKey(author, get(item, 3), kind[0], kind[1]);
      const left = have.get(key) ?? 0;
      if (left > 0) { have.set(key, left - 1); duplicates++; return; }
    }
    const author = get(item, 2) === B.recipientId ? A.recipientId : get(item, 2), sent = get(item, 3);
    let free = sent;
    while (used.has(`${author}|${free}`)) free++;
    used.add(`${author}|${free}`);
    if (free !== sent) shifted++;
    out.push(moveItem(free === sent ? item : item.map((x) => (x.f === 3 && x.w === 0 ? { ...x, v: free } : x)), B, A)); moved++;
  });
  return { frames: out, moved, duplicates, shifted, fromName: B.recipient.name, intoName: A.recipient.name };
}
