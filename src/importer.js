// Builds Signal backup frames (ChatItem) from normalized chat messages (any source).
// Field numbers come from Signal's Backup.proto; they were cross-checked against the data of a real
// test backup and are validated by libsignal when writing.
import crypto from 'node:crypto';
import { parse, get, enc, cat } from './protobuf.js';
import { UserError } from './errors.js';
import { pollBody, pollFitsSignal } from './bodies.js';
import { textBody, plainText } from './format.js';
import { asciiDigits, stripBidi } from './text.js';
import { isLeftOut } from './content.js';

const CALL_TYPE = { audio: 1n, video: 2n };
const CALL_DIRECTION = { incoming: 1n, outgoing: 2n };
const CALL_STATE = { ACCEPTED: 1n, NOT_ACCEPTED: 2n, MISSED: 3n };

const second = (ms) => BigInt(ms) / 1000n;
// Compared without WhatsApp markup: an export imported before (literal *bold*) and after the style conversion is the same message.
const clean = (t) => stripBidi(plainText((t ?? '').normalize('NFC').replace(/\r\n?/g, '\n'))).trim();

/** Comparable fingerprint of a message: who, which second, what kind (and the text for plain text messages). */
export function messageKey(authorId, dateSent, kind, text = '') {
  return `${authorId}|${second(dateSent)}|${kind}${kind === 'text' || kind === 'poll' ? '|' + clean(text) : ''}`;
}

export function existingKind(item) {
  const std = get(item, 11);
  if (std) {
    const f = parse(std);
    if (get(f, 3)) return ['media', ''];
    const body = get(parse(get(f, 2) ?? Buffer.alloc(0)), 1);
    return ['text', body ? body.toString('utf8') : ''];
  }
  if (get(item, 13)) return ['media', ''];
  if (get(item, 14)) return ['deleted', ''];
  if (get(item, 12)) return ['contact', ''];
  const poll = get(item, 20);
  if (poll) { const q = get(parse(poll), 1); return ['poll', q ? q.toString('utf8') : '']; }
  const upd = get(item, 15);
  if (upd && get(parse(upd), 7)) return ['call', ''];
  return null;
}

/**
 * Messages already present in a chat, as a multiset (fingerprint -> count). Counting matters: two identical
 * "ok" messages in the same second are two messages, and importing the same export twice must skip both.
 */
export function existingKeys(frames, chatId) {
  const keys = new Map();
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f !== 4) continue;
    const item = parse(top.v);
    if (get(item, 1) !== chatId) continue;
    const k = existingKind(item);
    if (!k) continue;
    const key = messageKey(get(item, 2), get(item, 3), k[0], k[1]);
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  return keys;
}

/** Next free recipient and chat ids of a frame list. */
export function nextIds(frames) {
  let r = 0n, c = 0n;
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f === 2) { const id = get(parse(top.v), 1); if (id > r) r = id; }
    else if (top.f === 3) { const id = get(parse(top.v), 1); if (id > c) c = id; }
  }
  return { recipientId: r + 1n, chatId: c + 1n };
}

/** "+49 170 1234567" -> "491701234567"; null if it does not look like an international number. */
export function phoneDigits(text) {
  const t = asciiDigits(text ?? '').trim();
  if (!t.startsWith('+')) return null;
  const d = t.replace(/\D/g, '');
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/**
 * Add a new 1:1 chat with a contact that only has a name and a phone number (no Signal account data).
 * Inserts the recipient after the last recipient and the chat after the last chat (Signal expects this order).
 * Mutates `frames`.
 */
export function createContactChat(frames, { name, phone }) {
  const digits = phoneDigits(phone);
  if (!digits) throw new UserError('needPhone');
  if (!clean(name)) throw new UserError('needName');
  const { recipientId, chatId } = nextIds(frames);
  const recipient = enc.msg(2, [
    enc.uint(1, recipientId),
    enc.msg(2, [enc.uint(4, BigInt(digits)), enc.msg(8, [enc.uint(1, BigInt(Date.now()))]), enc.str(11, clean(name))]),
  ]);
  const chat = enc.msg(3, [enc.uint(1, chatId), enc.uint(2, recipientId), enc.uint(10, 1n)]);
  const lastOf = (f) => { let at = -1; frames.forEach((raw, i) => { if (i > 0 && parse(raw)[0].f === f) at = i; }); return at; };
  const r = lastOf(2);
  frames.splice(r + 1, 0, recipient);
  const c = lastOf(3);
  frames.splice((c >= 0 ? c : r + 1) + 1, 0, chat);
  return { recipientId, chatId };
}

function chatItem({ chatId, authorId, dateSent, direction, recipients, body }) {
  let dir;
  if (direction === 'incoming') dir = enc.msg(8, [enc.uint(1, dateSent), enc.uint(2, dateSent), enc.bool(3, true)]);
  else if (direction === 'outgoing') {
    dir = enc.msg(9, [
      // one delivery status ("read") per recipient: the contact in a 1:1 chat, every other member in a group
      ...recipients.map((r) => enc.msg(1, [enc.uint(1, r), enc.uint(2, dateSent), enc.msg(6, [])])),
      enc.uint(2, dateSent),
    ]);
  } else dir = enc.msg(10, []);
  return enc.msg(4, [cat(enc.uint(1, chatId), enc.uint(2, authorId), enc.uint(3, dateSent), dir, body)]);
}

/**
 * @param {Buffer[]} frames  existing frames
 * @param {{chatId: bigint, selfId: bigint, contactId: bigint, group?: {members: bigint[], authors: Map<string, bigint>}}} target
 *        For a group chat: `members` are the other members (recipient ids), `authors` maps the sender names of the export to members.
 * @param {object[]} messages  normalized messages (see src/sources/README.md)
 * @param {(msg: object) => (Buffer|null)} attachmentBody  optional: builds the message body for attachments
 */
export function buildFrames(frames, target, messages, attachmentBody = null, { content = null } = {}) {
  const { chatId, selfId, contactId, group } = target;
  const seen = existingKeys(frames, chatId);
  const out = [];
  // Times that real messages of this list use: extra contact cards must not land on one of them.
  const taken = new Set(messages.map((x) => x.ts));
  const stats = { text: 0, attachment: 0, contact: 0, poll: 0, call: 0, deleted: 0, pollAsText: 0, skippedExisting: 0, skippedOther: 0, skippedFiltered: 0 };

  for (const raw of messages) {
    if (raw.kind === 'system' || raw.kind === 'empty') { stats.skippedOther++; continue; }
    // Calls in a group are group calls, which this tool does not create: keep the line as text.
    const m = group && raw.kind === 'call' ? { ...raw, kind: 'text' } : raw;
    if (isLeftOut(content, m)) { stats.skippedFiltered++; continue; } // not written and, above all, not read: its file stays unloaded
    // A poll becomes a native Signal poll if it fits (2-10 options, no votes), otherwise it stays readable text.
    const nativePoll = m.kind === 'poll' && pollFitsSignal(m.poll);
    const kind = m.kind === 'poll' && !nativePoll ? 'text' : m.kind;
    const isContact = kind === 'attachment' && attachmentBody?.kindOf?.(m) === 'contact';
    const direction = kind === 'call' ? 'directionless' : (m.outgoing ? 'outgoing' : 'incoming');
    const authorId = kind === 'call' || m.outgoing ? selfId : (group ? group.authors.get(m.sender) : contactId);
    if (authorId === undefined) { stats.skippedOther++; stats.unmappedSender = (stats.unmappedSender ?? 0) + 1; continue; }
    const dateSent = BigInt(m.ts);
    const key = messageKey(authorId, dateSent, isContact ? 'contact' : kind === 'attachment' ? 'media' : kind, kind === 'poll' ? m.poll.question : m.text);
    if ((seen.get(key) ?? 0) > 0) { seen.set(key, seen.get(key) - 1); stats.skippedExisting++; continue; }

    let body, counted = isContact ? 'contact' : kind;
    if (kind === 'text') {
      body = enc.msg(11, [textBody(m.rich ?? m.text, { always: true })]);
      if (m.kind === 'poll') stats.pollAsText++;
    } else if (kind === 'poll') {
      body = pollBody(m.poll);
    } else if (kind === 'deleted') {
      body = enc.msg(14, []);
    } else if (kind === 'call') {
      const callId = BigInt('0x' + crypto.randomBytes(8).toString('hex'));
      body = enc.msg(15, [enc.msg(7, [
        enc.uint(1, callId),
        enc.uint(2, m.video ? CALL_TYPE.video : CALL_TYPE.audio),
        enc.uint(3, m.outgoing ? CALL_DIRECTION.outgoing : CALL_DIRECTION.incoming),
        enc.uint(4, CALL_STATE[m.callState]),
        enc.uint(5, dateSent),
        enc.bool(6, true),
      ])]);
    } else if (kind === 'attachment') {
      body = attachmentBody ? attachmentBody(m) : null;
      if (!body) { stats.skippedOther++; continue; }
    } else { stats.skippedOther++; continue; }

    out.push(chatItem({ chatId, authorId, dateSent, direction, recipients: group ? group.members : [contactId], body }));
    stats[counted]++;
    // A .vcf with several cards: Signal restores only ONE card per message (it merged two people into one card),
    // so every further card becomes its own message a few milliseconds later, on a free time.
    if (isContact) {
      let t = m.ts;
      for (let i = 1, n = attachmentBody.cardCount?.(m) ?? 1; i < n; i++) {
        do { t++; } while (taken.has(t));
        taken.add(t);
        out.push(chatItem({ chatId, authorId, dateSent: BigInt(t), direction, recipients: group ? group.members : [contactId], body: attachmentBody(m, i) }));
        stats.contact++;
      }
    }
  }
  return { frames: out, stats };
}
