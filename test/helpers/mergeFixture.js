import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AccountEntropyPool } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { writeSnapshot } from '../../src/backup.js';
import { buildFrames } from '../../src/importer.js';
import { enc } from '../../src/protobuf.js';

// Two chats of one person: an imported one (a contact with only a name and a number) and the one Signal made (a contact with an account).
export const T = (n) => 1_770_000_000_000 + n * 60_000; // message times, one minute apart
export const A_ID = 2n, B_ID = 3n; // recipient ids of the two contacts; their chats are 2 and 3
export const say = (ts, text, outgoing) => ({ kind: 'text', text, ts: T(ts), outgoing, sender: outgoing ? 'Me' : 'Anna' });

/** `crowd`: also invented contacts like a real account has: some named, one with a number only, and many with nothing but an account id. */
export function makeBackup(root, { crowd = 0, onlineOnly = false } = {}) {
  const aep = AccountEntropyPool.generate();
  const backupKey = AccountEntropyPool.deriveBackupKey(aep), backupId = crypto.randomBytes(16);
  const mbk = new MessageBackupKey({ backupKey, backupId: new Uint8Array(backupId) });
  const frames = [
    Buffer.concat([enc.uint(1, 1), enc.bytes(3, crypto.randomBytes(32))]),
    enc.msg(1, [enc.bytes(1, crypto.randomBytes(32)), enc.msg(9, [1, 3, 4, 9, 11, 12, 14, 23, 27, 28, 31, 33, 36].map((f) => enc.uint(f, 1)).concat([enc.uint(17, 2), enc.uint(29, 3)]))]),
    enc.msg(2, [enc.uint(1, 1), enc.msg(5, [])]),                                                                              // you
    enc.msg(2, [enc.uint(1, A_ID), enc.msg(2, [enc.bytes(1, crypto.randomBytes(16)), enc.msg(7, []), enc.str(11, 'Anna Meier')])]), // with a Signal account (no number known: two contacts can never share one, Signal's validator refuses that)
    enc.msg(2, [enc.uint(1, B_ID), enc.msg(2, [enc.uint(4, 4915550100n), enc.msg(8, [enc.uint(1, 1_700_000_000_000n)]), enc.str(11, 'Anna Meier')])]),        // imported: number only
    enc.msg(3, [enc.uint(1, 1), enc.uint(2, 1)]),
    enc.msg(3, [enc.uint(1, 2), enc.uint(2, A_ID)]),
    enc.msg(3, [enc.uint(1, 3), enc.uint(2, B_ID)]),
  ];
  if (crowd) {
    const add = (id, parts) => { frames.push(enc.msg(2, [enc.uint(1, id), enc.msg(2, parts)]), enc.msg(3, [enc.uint(1, id), enc.uint(2, id)])); };
    add(5n, [enc.bytes(1, crypto.randomBytes(16)), enc.msg(7, []), enc.str(11, 'Ben Schulz')]);
    add(6n, [enc.uint(4, 4915550123n), enc.msg(8, [enc.uint(1, 1_700_000_000_000n)]), enc.str(11, 'D')]); // a short name and a number, no account
    for (let i = 0; i < crowd; i++) add(100n + BigInt(i), [enc.bytes(1, crypto.randomBytes(16)), enc.msg(7, [])]); // only an account id
  }
  const into = (chatId, contactId, msgs) => frames.push(...buildFrames(frames, { chatId, selfId: 1n, contactId }, msgs).frames);
  into(2n, A_ID, [say(1, 'Hallo', false), say(2, 'Hi', true), say(5, 'gleich', false)]);
  into(3n, B_ID, [say(0, 'alt', false), say(2, 'Hi', true), say(3, 'mitte', false), say(5, 'gleich', false), say(6, 'spaeter', true)]);
  if (crowd) {
    into(5n, 5n, [say(1, 'Moin', false), say(2, 'Hi', true), say(3, 'ok', false)]);
    into(6n, 6n, [say(1, 'Hey', false)]);
    for (let i = 0; i < crowd; i++) into(100n + BigInt(i), 100n + BigInt(i), [say(1, 'Hallo', false)]);
  }
  if (onlineOnly) { // attachments that were never downloaded to the phone: no file key, no hash (a real account has many)
    const msg = (ts, inner) => enc.msg(4, [enc.uint(1, 2), enc.uint(2, 1), enc.uint(3, T(ts)), enc.msg(11, [enc.msg(3, [enc.msg(1, inner)])])]);
    frames.push(msg(20, [enc.msg(13, [enc.bytes(1, Buffer.alloc(32, 7)), enc.uint(3, 5)])]), msg(21, []));
  }
  const input = path.join(root, 'in', 'SignalBackups');
  const { dir } = writeSnapshot(input, frames, { mbk, metaKey: Buffer.from(backupKey.deriveLocalBackupMetadataKey()), backupId });
  return { aep, dir, frames };
}
