// Builds Signal backup frames (ChatItem) from normalized chat messages (any source).
// Field numbers come from Signal's Backup.proto; they were cross-checked against the data of a real
// test backup and are validated by libsignal when writing.
import crypto from 'node:crypto';
import { parse, get, enc, cat } from './protobuf.js';

const CALL_TYPE = { audio: 1n, video: 2n };
const CALL_DIRECTION = { incoming: 1n, outgoing: 2n };
const CALL_STATE = { ACCEPTED: 1n, NOT_ACCEPTED: 2n, MISSED: 3n };

/** (author, time) pairs already present in a chat, to avoid importing twice. */
export function existingKeys(frames, chatId) {
  const keys = new Set();
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f !== 4) continue;
    const item = parse(top.v);
    if (get(item, 1) === chatId) keys.add(`${get(item, 2)}:${get(item, 3)}`);
  }
  return keys;
}

function chatItem({ chatId, authorId, dateSent, direction, contactId, body }) {
  let dir;
  if (direction === 'incoming') dir = enc.msg(8, [enc.uint(1, dateSent), enc.uint(2, dateSent), enc.bool(3, true)]);
  else if (direction === 'outgoing') {
    dir = enc.msg(9, [
      enc.msg(1, [enc.uint(1, contactId), enc.uint(2, dateSent), enc.msg(6, [])]), // status "read"
      enc.uint(2, dateSent),
    ]);
  } else dir = enc.msg(10, []);
  return enc.msg(4, [cat(enc.uint(1, chatId), enc.uint(2, authorId), enc.uint(3, dateSent), dir, body)]);
}

/**
 * @param {Buffer[]} frames  existing frames
 * @param {{chatId: bigint, selfId: bigint, contactId: bigint}} target
 * @param {object[]} messages  normalized messages (see src/sources/README.md)
 * @param {(msg: object) => (Buffer|null)} attachmentBody  optional: builds the message body for attachments
 */
export function buildFrames(frames, target, messages, attachmentBody = null) {
  const { chatId, selfId, contactId } = target;
  const seen = existingKeys(frames, chatId);
  const out = [];
  const stats = { text: 0, attachment: 0, call: 0, deleted: 0, skippedExisting: 0, skippedOther: 0 };

  for (const m of messages) {
    if (m.kind === 'system' || m.kind === 'empty') { stats.skippedOther++; continue; }
    const direction = m.kind === 'call' ? 'directionless' : (m.outgoing ? 'outgoing' : 'incoming');
    const authorId = m.kind === 'call' || m.outgoing ? selfId : contactId;
    const dateSent = BigInt(m.ts);
    if (seen.has(`${authorId}:${dateSent}`)) { stats.skippedExisting++; continue; }

    let body;
    if (m.kind === 'text') {
      body = enc.msg(11, [enc.msg(2, [enc.str(1, m.text, true)])]);
    } else if (m.kind === 'deleted') {
      body = enc.msg(14, []);
    } else if (m.kind === 'call') {
      const callId = BigInt('0x' + crypto.randomBytes(8).toString('hex'));
      body = enc.msg(15, [enc.msg(7, [
        enc.uint(1, callId),
        enc.uint(2, m.video ? CALL_TYPE.video : CALL_TYPE.audio),
        enc.uint(3, m.outgoing ? CALL_DIRECTION.outgoing : CALL_DIRECTION.incoming),
        enc.uint(4, CALL_STATE[m.callState]),
        enc.uint(5, dateSent),
        enc.bool(6, true),
      ])]);
    } else if (m.kind === 'attachment') {
      body = attachmentBody ? attachmentBody(m) : null;
      if (!body) { stats.skippedOther++; continue; }
    } else { stats.skippedOther++; continue; }

    out.push(chatItem({ chatId, authorId, dateSent, direction, contactId, body }));
    stats[m.kind]++;
  }
  return { frames: out, stats };
}
