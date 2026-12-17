import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { deriveKeys, writeSnapshot } from '../src/backup.js';
import { verifySnapshot } from '../src/verify.js';
import { enc } from '../src/protobuf.js';
import { makeBackup, T } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// A real account has attachments that were never downloaded to the phone (they only exist on Signal's servers).
// Their entry has no file key and no hash, and there is nothing in files/ to check. The check after writing used to crash on them
// ("undefined is not an object (evaluating 'list[i2].length')" in Safari) and no backup was produced.
test('verification: an attachment that is not stored in the backup is counted, not a crash', () => {
  const tmp = mkTmp('sci-verify-');
  const { aep, dir, frames } = makeBackup(tmp);
  const k = deriveKeys(dir, aep);
  const onlineOnly = enc.msg(4, [enc.uint(1, 2), enc.uint(2, 1), enc.uint(3, T(9)),
    enc.msg(11, [enc.msg(3, [enc.msg(1, [enc.msg(13, [enc.bytes(1, Buffer.alloc(32, 7)), enc.uint(3, 5)])])])])]); // size and a server key, no local key, no hash
  const noLocator = enc.msg(4, [enc.uint(1, 2), enc.uint(2, 1), enc.uint(3, T(10)), enc.msg(11, [enc.msg(3, [enc.msg(1, [])])])]);        // not even a locator
  const { dir: out } = writeSnapshot(path.join(tmp, 'out', 'SignalBackups'), [...frames, onlineOnly, noLocator], { mbk: k.mbk, metaKey: k.metaKey, backupId: k.backupId });
  const r = verifySnapshot(out, aep);
  assert.deepEqual(r.problems, []);
  assert.equal(r.notStored, 2);
  assert.equal(r.checkedAttachments, 0);
});
