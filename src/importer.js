// Builds Signal backup frames (ChatItem) from normalized chat messages (any source).
// Field numbers come from Signal's Backup.proto; they were cross-checked against the data of a real
// test backup and are validated by libsignal when writing.
import crypto from 'node:crypto';
import { parse, get, enc, cat, build } from './protobuf.js';
import { UserError } from './errors.js';
import { pollBody, pollFitsSignal } from './bodies.js';
import { textBody, plainText } from './format.js';
import { asciiDigits, stripBidi } from './text.js';
import { isLeftOut } from './content.js';

const CALL_TYPE = { audio: 1n, video: 2n };
const CALL_DIRECTION = { incoming: 1n, outgoing: 2n };
// MISSED_NOTIFICATION_PROFILE: an incoming call that a Focus / Do Not Disturb mode silenced; Signal for iPhone shows it as such
const CALL_STATE = { ACCEPTED: 1n, NOT_ACCEPTED: 2n, MISSED: 3n, MISSED_NOTIFICATION_PROFILE: 4n };

const second = (ms) => BigInt(ms) / 1000n;
// A Telegram reply that could not become a real Signal reply starts with a line "↩ ..." (the answered message). It is left out when messages are
// compared, so the same message is found whether it was imported with that line or as a real reply.
const stripReply = (t) => (t ?? '').replace(/^↩ [^\n]*(?:\n|$)/, '');

const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4a: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', pdf: 'application/pdf' };
const mimeOfName = (name) => MIME[/\.([a-z0-9]+)$/i.exec(name ?? '')?.[1]?.toLowerCase()] ?? 'application/octet-stream';
const trimBytes = (t, max) => { let b = Buffer.from(t, 'utf8'); if (b.length <= max) return t; b = b.subarray(0, max); let s = b.toString('utf8'); return s.replace(/\uFFFD+$/, ''); };

/** The "quote" part of a Signal reply: which message (its sent time and author) and what it said. */
function quoteOf({ sentAt, authorId, text, file }) {
  const body = (text ?? '').trim();
  if (!body && !file) return null;
  return enc.msg(1, [
    enc.uint(1, sentAt), enc.uint(2, authorId),
    body ? enc.msg(3, [enc.str(1, trimBytes(body, 2048))]) : null,
    !body && file ? enc.msg(4, [enc.str(1, mimeOfName(file)), enc.str(2, file.split('/').pop())]) : null,
    enc.uint(5, 1n), // type NORMAL
  ]);
}
/** A standard message (field 11) with a quote put in front of its other parts. */
function withQuote(body, quote) {
  const std = get(parse(body), 11);
  return std ? enc.msg(11, [quote, std]) : body;
}
// Compared without WhatsApp markup: an export imported before (literal *bold*) and after the style conversion is the same message.
const clean = (t) => stripBidi(plainText((t ?? '').normalize('NFC').replace(/\r\n?/g, '\n'))).trim();

/** Comparable fingerprint of a message: who, which second, what kind (and the text for plain text messages). */
export function messageKey(authorId, dateSent, kind, text = '') {
  return `${authorId}|${second(dateSent)}|${kind}${kind === 'text' || kind === 'poll' ? '|' + clean(stripReply(text)) : ''}`;
}

/** "sender|time" of every message of a chat (any kind): the times that are already taken. */
function sentTimes(frames, chatId) {
  const set = new Set();
  frames.forEach((raw, i) => {
    if (i === 0) return;
    const top = parse(raw)[0];
    if (top.f !== 4) return;
    const item = parse(top.v);
    if (get(item, 1) === chatId) set.add(`${get(item, 2)}|${get(item, 3)}`);
  });
  return set;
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

/**
 * The messages of a chat as a list (one entry per message that has a known kind). `raw` is the frame itself: it is
 * the identity by which an updated message replaces the old one.
 */
/**
 * Puts the messages of the given chats in time order inside the frame list (each message takes the place of another message of
 * the same chat, so every other frame stays where it is). Imports add older messages behind newer ones, and two exports of one
 * person are written one after the other; Signal's own backups list a chat's messages oldest first, so the result does too.
 * @returns {Map<bigint, number>} chat id -> how many messages had to move
 */
export function sortChatItems(frames, chatIds) {
  const slots = new Map([...chatIds].map((id) => [id, []]));
  frames.forEach((raw, i) => {
    if (i === 0) return;
    const top = parse(raw)[0];
    if (top.f !== 4) return;
    const item = parse(top.v), id = get(item, 1);
    if (slots.has(id)) slots.get(id).push({ i, t: get(item, 3) ?? 0n, raw });
  });
  const moved = new Map();
  for (const [id, list] of slots) {
    const sorted = [...list].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.i - b.i));
    let n = 0;
    list.forEach((slot, k) => { if (sorted[k].raw !== slot.raw) { frames[slot.i] = sorted[k].raw; n++; } });
    moved.set(id, n);
  }
  return moved;
}

export function existingItems(frames, chatId) {
  const list = [];
  frames.forEach((raw, i) => {
    if (i === 0) return;
    const top = parse(raw)[0];
    if (top.f !== 4) return;
    const item = parse(top.v);
    if (get(item, 1) !== chatId) return;
    const k = existingKind(item);
    if (!k) return;
    const authorId = get(item, 2), dateSent = get(item, 3);
    list.push({ raw, item, authorId, dateSent, kind: k[0], text: k[1], key: messageKey(authorId, dateSent, k[0], k[1]), used: false });
  });
  return list;
}

const DIRECTION = new Set([8, 9, 10]);

/** What decides whether a message "changed": sender, direction, kind, the text with its formatting, the state of a call. */
function signature(item) {
  const dir = item.find((x) => DIRECTION.has(x.f))?.f;
  let body = '';
  const std = get(item, 11), upd = get(item, 15);
  if (std) body = (get(parse(std), 2) ?? Buffer.alloc(0)).toString('hex');
  else if (upd && get(parse(upd), 7)) { const c = parse(get(parse(upd), 7)); body = `${get(c, 2)}|${get(c, 3)}|${get(c, 4)}`; }
  return `${get(item, 2)}|${dir}|${existingKind(item)?.[0]}|${body}`;
}

/**
 * The updated message: everything that the program builds comes from the new version; everything that only Signal
 * knows stays: the delivery and read state of the old message (when the direction is the same), the exact time (when
 * it is the same second), the timer fields, and the extra parts of a text message (quote, link preview, reactions).
 */
function carryOver(old, fresh) {
  const oldDir = old.item.find((x) => DIRECTION.has(x.f));
  const out = [];
  for (const x of fresh) {
    if (DIRECTION.has(x.f) && oldDir && oldDir.f === x.f) out.push(oldDir);
    else if (x.f === 3 && old.dateSent !== undefined && second(old.dateSent) === second(x.v)) out.push({ f: 3, w: 0, v: old.dateSent });
    else if (x.f === 11 && get(old.item, 11)) {
      const nf = parse(x.v);
      const extra = parse(get(old.item, 11)).filter((y) => y.f !== 2 && y.f !== 3 && !nf.some((z) => z.f === y.f));
      out.push({ f: 11, w: 2, v: build([...nf, ...extra]) });
    } else out.push(x);
  }
  for (const x of old.item) if ([4, 5, 7].includes(x.f) && !fresh.some((y) => y.f === x.f)) out.push(x);
  return out;
}

/** The first media pointer of an old message: its file name and size (null if there is none). */
function oldPointer(item) {
  const std = get(item, 11);
  const att = std ? get(parse(std), 3) : null;
  const ptr = att ? get(parse(att), 1) : null;
  if (!ptr) return null;
  const f = parse(ptr);
  const name = get(f, 7);
  const loc = get(f, 13);
  const size = loc ? get(parse(loc), 3) : undefined;
  return { name: name ? name.toString('utf8') : '', size };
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
 * @param {{content?: object, update?: boolean}} options  `update`: a message that is already in the chat is not only skipped but
 *        updated if the program now builds it differently (see README, "Updating imported chats"). Returned in `replace`: old frame -> new frame.
 */
export function buildFrames(frames, target, messages, attachmentBody = null, { content = null, update = false, tally = null, diag = null } = {}) {
  const { chatId, selfId, contactId, group } = target;
  const olds = existingItems(frames, chatId);
  const byKey = new Map();
  for (const o of olds) { if (!byKey.has(o.key)) byKey.set(o.key, []); byKey.get(o.key).push(o); }
  const out = [];
  const replace = new Map();
  // Times that real messages of this list use: extra contact cards must not land on one of them.
  // Signal holds one message per sender and sent time (in milliseconds) in a chat; a second message with the same sender and time is
  // confused with the first (a photo can then show up twice). A WhatsApp export knows only whole seconds, and photos sent together share
  // one, so every new message gets its own millisecond: the first keeps the time, the next ones come 1 ms later (in the order of the export).
  const used = sentTimes(frames, chatId);
  const freeTime = (authorId, t) => { let x = BigInt(t); while (used.has(`${authorId}|${x}`)) x++; used.add(`${authorId}|${x}`); return x; };
  const stats = { text: 0, attachment: 0, contact: 0, poll: 0, call: 0, deleted: 0, pollAsText: 0, skippedExisting: 0, skippedOther: 0, skippedFiltered: 0, updated: 0, keptEdited: 0, matchedExact: 0, matchedNear: 0, matchedPaired: 0 };
  const recipients = group ? group.members : [contactId];
  // Debug page only: what became of every message of the export (by its time), so that a report can show it month by month.
  const note = (what, ts) => { if (tally) tally(what, ts); };
  // Telegram replies: where every message of this import ended up (its Signal sent time and author), by its Telegram id.
  const placed = new Map();
  const place = (raw, authorId, sent) => { if (raw.tgId !== undefined) placed.set(raw.tgId, { sentAt: BigInt(sent), authorId, text: raw.bare?.text ?? raw.text, file: raw.kind === 'attachment' ? raw.file : null }); };

  // Pass 1: what every message is, and which old message it is exactly (sender, second, kind, text).
  let list = [];
  for (const raw of messages) {
    if (raw.kind === 'system' || raw.kind === 'empty') { stats.skippedOther++; note('skipped', raw.ts); continue; }
    // Calls in a group are group calls, which this tool does not create: keep the line as text.
    const m = group && raw.kind === 'call' ? { ...raw, kind: 'text' } : raw;
    if (isLeftOut(content, m)) { stats.skippedFiltered++; note('filtered', m.ts); continue; } // not written and, above all, not read: its file stays unloaded
    // A poll becomes a native Signal poll if it fits (2-10 options, no votes), otherwise it stays readable text.
    const nativePoll = m.kind === 'poll' && pollFitsSignal(m.poll);
    const kind = m.kind === 'poll' && !nativePoll ? 'text' : m.kind;
    const isContact = kind === 'attachment' && attachmentBody?.kindOf?.(m) === 'contact';
    const direction = kind === 'call' ? 'directionless' : (m.outgoing ? 'outgoing' : 'incoming');
    const authorId = kind === 'call' || m.outgoing ? selfId : (group ? group.authors.get(m.sender) : contactId);
    if (authorId === undefined) { stats.skippedOther++; stats.unmappedSender = (stats.unmappedSender ?? 0) + 1; note('skipped', m.ts); continue; }
    const dateSent = BigInt(m.ts);
    const key = messageKey(authorId, dateSent, isContact ? 'contact' : kind === 'attachment' ? 'media' : kind, kind === 'poll' ? m.poll.question : m.text);
    const old = byKey.get(key)?.find((o) => !o.used) ?? null;
    if (old) {
      old.used = true; stats.matchedExact++;
      place(m, authorId, old.dateSent ?? dateSent);
      if (!update) { stats.skippedExisting++; note('existing', m.ts); continue; }
    }
    list.push({ m, kind, isContact, direction, authorId, dateSent, key, old });
  }

  // Pass 1b: a text that matched nothing exactly may be the same message with a time that is 1-2 seconds off - two exports of one chat from
  // different phones do that (a real report: 150 of 2949 texts). The same sender and the same text within 2 seconds is the same message;
  // an old message is used once, and the exact matches above come first, so two identical texts sent a second apart stay two messages.
  for (const e of list) {
    if (e.old || e.kind !== 'text') continue;
    for (const d of [1, -1, 2, -2]) {
      const o = byKey.get(messageKey(e.authorId, e.dateSent + BigInt(d * 1000), 'text', e.m.text))?.find((x) => !x.used);
      if (o) { o.used = true; e.near = true; stats.matchedNear++; place(e.m, e.authorId, o.dateSent ?? e.dateSent); break; }
    }
  }
  // Pass 1c: in an export without media a picture with a caption is "Bild weggelassen" plus the caption. If the chat already holds that picture
  // (from the other export) with the same caption, the caption is not a new message.
  const captionOf = (o) => { const f = get(o.item, 11); const b = f ? get(parse(get(parse(f), 2) ?? Buffer.alloc(0)), 1) : null; return b ? b.toString('utf8') : ''; };
  for (const e of list) {
    if (e.old || e.near || e.kind !== 'text' || !e.m.captionOfOmitted) continue;
    const want = e.m.text.trim(), sec = second(e.dateSent);
    const o = olds.find((x) => x.kind === 'media' && x.authorId === e.authorId && Math.abs(Number(second(x.dateSent) - sec)) <= 2 && captionOf(x).trim() === want);
    if (o) { e.near = true; place(e.m, e.authorId, o.dateSent ?? e.dateSent); }
  }
  // Pass 1d: the other way round. A picture with a caption that the chat holds only as a plain text message (the export without media came
  // first, where the caption is a line of its own) takes the place of that text, so the caption stays one message and does not appear twice.
  // Texts that an exact match above already claimed, and messages Signal itself has edited, stay as they are.
  for (const e of list) {
    if (e.old || e.kind !== 'attachment' || e.isContact || !e.m.text || !clean(e.m.text)) continue;
    const want = clean(e.m.text), sec = second(e.dateSent);
    const o = olds.find((x) => x.kind === 'text' && !x.used && x.authorId === e.authorId && Math.abs(Number(second(x.dateSent) - sec)) <= 2 && clean(stripReply(x.text)) === want && get(x.item, 6) === undefined);
    if (o) { o.used = true; e.old = o; e.joinsCaption = true; }
  }
  list = list.filter((e) => { if (!e.near) return true; stats.skippedExisting++; note('existing', e.m.ts); return false; }); // already there: nothing to add or change

  // Pass 2 (update only): a message that matched nothing exactly may still be an old message that was read differently
  // before: same second and same sender (a call may also be an old text line of the other side).
  const bySecond = new Map();
  if (update) {
    for (const o of olds) { const k = String(second(o.dateSent)); if (!bySecond.has(k)) bySecond.set(k, []); bySecond.get(k).push(o); }
  }
  const pair = (e) => {
    const c = bySecond.get(String(second(e.dateSent)))?.find((o) => !o.used && (o.authorId === e.authorId || o.kind === 'call' || e.kind === 'call'));
    if (c) c.used = true;
    return c ?? null;
  };

  // Pass 3: build.
  for (const e of list) {
    const { kind, isContact, direction, authorId, dateSent } = e;
    // A Telegram reply to a message that is part of this import becomes a real Signal reply (quote); the "↩ ..." line is then not needed.
    const answered = e.m.replyTo !== undefined && e.m.bare && (kind === 'text' || (kind === 'attachment' && !isContact)) ? placed.get(e.m.replyTo) : undefined;
    const quote = answered ? quoteOf(answered) : null;
    const m = quote ? { ...e.m, text: e.m.bare.text, rich: e.m.bare.rich } : e.m;
    let old = e.old;
    if (!old && update) { old = pair(e); if (old) stats.matchedPaired++; }
    const counted = isContact ? 'contact' : kind;
    if (old && get(old.item, 6) !== undefined) { stats.keptEdited++; note('existing', m.ts); continue; } // a message with an edit history is Signal's own now
    if (old && (old.kind === 'contact' && isContact || old.kind === 'deleted' && kind === 'deleted' || old.kind === 'poll' && kind === 'poll')) { stats.skippedExisting++; note('existing', m.ts); continue; }

    const sentAt = old ? dateSent : freeTime(authorId, dateSent); // an updated message keeps the time it has
    place(e.m, authorId, old?.dateSent && second(old.dateSent) === second(sentAt) ? old.dateSent : sentAt);
    let body, rebuilt = false;
    if (kind === 'text') {
      body = enc.msg(11, [textBody(m.rich ?? m.text, { always: true })]);
      if (m.kind === 'poll' && !old) stats.pollAsText++;
    } else if (kind === 'poll') {
      body = pollBody(m.poll);
    } else if (kind === 'deleted') {
      body = enc.msg(14, []);
    } else if (kind === 'call') {
      // an updated call keeps its call id
      const old7 = old && get(old.item, 15) ? get(parse(get(old.item, 15)), 7) : null;
      const callId = old7 ? get(parse(old7), 1) : BigInt('0x' + crypto.randomBytes(8).toString('hex'));
      body = enc.msg(15, [enc.msg(7, [
        enc.uint(1, callId),
        enc.uint(2, m.video ? CALL_TYPE.video : CALL_TYPE.audio),
        enc.uint(3, m.outgoing ? CALL_DIRECTION.outgoing : CALL_DIRECTION.incoming),
        enc.uint(4, CALL_STATE[m.callState]),
        enc.uint(5, sentAt),
        enc.bool(6, true),
      ])]);
    } else if (kind === 'attachment') {
      if (old && old.kind === 'media' && !isContact) {
        // The file is already in the backup: keep it (no new encryption, no second copy) unless the export has another file now.
        if (get(old.item, 13)) { stats.skippedExisting++; note('existing', m.ts); continue; } // a sticker stays as it is
        const ptr = oldPointer(old.item);
        const info = attachmentBody?.fileInfo?.(m) ?? null;
        const sameName = !info || !ptr || ptr.name === info.name || ptr.name === info.name.replace(/\.[^.]+$/, '') + '.m4a';
        const sameSize = !info || !ptr || ptr.name !== info.name || !info.size || ptr.size === undefined || ptr.size === BigInt(info.size);
        if (ptr && sameName && sameSize) {
          const oldStd = parse(get(old.item, 11));
          body = enc.msg(11, [m.text ? textBody(m.rich ?? m.text) : null, build(oldStd.filter((x) => x.f !== 2))]);
        }
      }
      if (!body) { body = attachmentBody ? attachmentBody(m) : null; rebuilt = true; }
      if (!body) { stats.skippedOther++; note('skipped', m.ts); continue; }
    } else { stats.skippedOther++; note('skipped', m.ts); continue; }

    if (quote && body && get(parse(body), 11)) body = withQuote(body, quote);
    const frame = chatItem({ chatId, authorId, dateSent: sentAt, direction, recipients, body });
    if (old) {
      const merged = carryOver(old, parse(get(parse(frame), 4)));
      if (!rebuilt && signature(merged) === signature(old.item)) { stats.skippedExisting++; note('existing', m.ts); continue; } // nothing new to say
      replace.set(old.raw, enc.msg(4, [build(merged)]));
      if (e.joinsCaption) { stats[counted]++; stats.captionsJoined = (stats.captionsJoined ?? 0) + 1; note('added', m.ts); } // the picture is new to the chat; its caption was there as text
      else { stats.updated++; note('updated', m.ts); }
    } else {
      out.push(frame);
      stats[counted]++; note('added', m.ts);
      if (diag) diag({ m, kind, isContact, authorId, dateSent }, olds); // debug page: how does this new message relate to the old ones?
    }
    // A .vcf with several cards: Signal restores only ONE card per message (it merged two people into one card),
    // so every further card becomes its own message a few milliseconds later, on a free time.
    if (isContact) {
      for (let i = 1, n = attachmentBody.cardCount?.(m) ?? 1; i < n; i++) {
        out.push(chatItem({ chatId, authorId, dateSent: freeTime(authorId, m.ts), direction, recipients, body: attachmentBody(m, i) }));
        stats.contact++;
      }
    }
  }
  return { frames: out, stats, replace };
}
