// Removes whole chats from a backup (for the debug page: a trimmed copy that can be shared). The chat, all its
// messages and the media files that only these messages used are dropped. The contact entry of the chat stays (other
// chats, groups and calls may still refer to it), as with merging.
import crypto from 'node:crypto';
import { parse, get } from './protobuf.js';
import { UserError } from './errors.js';

/**
 * Names of the media files (`files/<2 hex>/<name>`) a frame refers to. A file is named sha256(plaintext hash + file key); both sit
 * in the attachment's locator (field 9 = file key, field 10 = hash). Looked for in any depth, so quotes, link previews and stickers
 * count as well as ordinary attachments. Bytes that are no message are skipped.
 */
export function mediaNames(raw, into = new Set(), depth = 0) {
  let fields;
  try { fields = parse(raw); } catch { return into; }
  const key = get(fields, 9), hash = get(fields, 10);
  if (Buffer.isBuffer(key) && Buffer.isBuffer(hash) && hash.length === 32 && key.length === 64) {
    into.add(crypto.createHash('sha256').update(Buffer.concat([hash, key])).digest('hex'));
  }
  if (depth < 12) for (const x of fields) if (x.w === 2 && x.v.length > 20) mediaNames(x.v, into, depth + 1);
  return into;
}

/**
 * @param {Buffer[]} frames   backup frames (not changed)
 * @param {object} summary    summarize(frames)
 * @param {bigint[]} ids      chats to remove
 * @returns {{frames: Buffer[], chats: number, messages: number, dropMedia: Set<string>}}
 *          dropMedia: media files that no remaining message uses (safe to leave out of the new backup)
 */
export function removeChats(frames, summary, ids) {
  const gone = new Set(ids);
  const have = new Set(summary.chats.map((c) => c.chatId));
  for (const id of gone) if (!have.has(id)) throw new UserError('removeChatMissing');
  const out = [], removed = [];
  let chats = 0, messages = 0;
  frames.forEach((raw, i) => {
    if (i === 0) return void out.push(raw);
    const top = parse(raw)[0];
    if (top.f === 3 && gone.has(get(parse(top.v), 1))) { chats++; return; }
    if (top.f === 4 && gone.has(get(parse(top.v), 1))) { messages++; removed.push(top.v); return; }
    out.push(raw);
  });
  const dropMedia = new Set();
  for (const m of removed) mediaNames(m, dropMedia);
  if (dropMedia.size) { // a file a remaining frame still uses stays
    const kept = new Set();
    for (const raw of out.slice(1)) { const top = parse(raw)[0]; if (top.f === 4) mediaNames(top.v, kept); }
    for (const n of kept) dropMedia.delete(n);
  }
  return { frames: out, chats, messages, dropMedia };
}
