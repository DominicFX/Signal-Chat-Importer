import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { AccountEntropyPool } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { writeSnapshot } from '../src/backup.js';
import { enc } from '../src/protobuf.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { mkTmp } from './helpers/tmp.js';

// The output holds a private copy of the whole chat history: every file must be owner-only, and the files of
// the existing backup must be real copies (a hard link would share the original's permissions).
test('output: all files owner-only, old media copied (not linked), original untouched', { skip: process.platform === 'win32' }, async () => {
  const root = mkTmp('sci-out-');
  try {
    const aep = AccountEntropyPool.generate();
    const backupKey = AccountEntropyPool.deriveBackupKey(aep), backupId = crypto.randomBytes(16);
    const mbk = new MessageBackupKey({ backupKey, backupId: new Uint8Array(backupId) });
    const frames = [
      Buffer.concat([enc.uint(1, 1), enc.bytes(3, crypto.randomBytes(32))]), // header
      enc.msg(1, [enc.bytes(1, crypto.randomBytes(32)), enc.msg(9, [1, 3, 4, 9, 11, 12, 14, 23, 27, 28, 31, 33, 36].map((f) => enc.uint(f, 1)).concat([enc.uint(17, 2), enc.uint(29, 3)]))]), // account data
      enc.msg(2, [enc.uint(1, 1), enc.msg(5, [])]), // recipient 1: self
      enc.msg(3, [enc.uint(1, 1), enc.uint(2, 1)]), // chat 1: note to self
    ];
    const { dir: snap } = writeSnapshot(path.join(root, 'in', 'SignalBackups'), frames, { mbk, metaKey: Buffer.from(backupKey.deriveLocalBackupMetadataKey()), backupId });
    const blob = path.join(root, 'in', 'SignalBackups', 'files', 'ab', 'ab' + 'cd'.repeat(31));
    fs.mkdirSync(path.dirname(blob), { recursive: true });
    fs.writeFileSync(blob, 'old media', { mode: 0o644 });
    fs.chmodSync(blob, 0o644);

    const exp = path.join(root, 'export'); fs.mkdirSync(exp);
    fs.writeFileSync(path.join(exp, '_chat.txt'), '[01.02.26, 10:00:00] Alex: Hello\n[01.02.26, 10:01:00] ⠀: Hi\n');
    const prep = await prepareExport(exp);
    const out = path.join(root, 'out');
    const r = await runJobs({ snapshotDir: snap, key: aep, outDir: out, jobs: [{ label: 't', exportDir: prep.dir, source: prep.source, target: { mode: 'new', name: 'Alex', phone: '+15555550100' }, timeZone: 'UTC' }] });
    prep.cleanup();
    assert.equal(r.validation.ok, true, JSON.stringify(r.validation));

    const all = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); all.push(p); if (e.isDirectory()) walk(p); } })(out);
    assert.ok(all.length > 4);
    for (const p of all) assert.equal(fs.statSync(p).mode & 0o077, 0, `owner-only: ${p}`);

    const copy = path.join(out, 'SignalBackups', 'files', 'ab', path.basename(blob));
    assert.equal(fs.readFileSync(copy, 'utf8'), 'old media');
    assert.equal(fs.statSync(copy).ino === fs.statSync(blob).ino, false, 'not a hard link');
    assert.equal(fs.statSync(blob).mode & 0o777, 0o644, 'the original backup is left as it was');
    assert.equal(fs.statSync(blob).nlink, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
