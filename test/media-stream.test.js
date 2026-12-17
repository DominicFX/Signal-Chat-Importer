import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { beginEncrypt, checkBlobStreamed, decryptBlob, encryptBlob, STREAM_FROM } from '../src/media.js';

const sinkOf = () => { const parts = []; return { parts, write: (b) => parts.push(Buffer.from(b)), finish: () => Buffer.concat(parts) }; };

for (const n of [0, 1, 15, 16, 4095, 70001, 1048577]) {
  test(`encrypt in pieces: ${n} bytes come out as a normal attachment (same layout, same check as encryptBlob)`, () => {
    const plain = crypto.randomBytes(n), sink = sinkOf();
    const e = beginEncrypt(n, sink);
    for (let o = 0; o < n; o += 9973) e.push(plain.subarray(o, o + 9973));
    const r = e.finish();
    assert.equal(r.plainHash.equals(crypto.createHash('sha256').update(plain).digest()), true);
    assert.equal(r.name, crypto.createHash('sha256').update(r.plainHash).update(r.localKey).digest('hex'), 'the file is named like the others');
    assert.equal(decryptBlob(r.handle, r.localKey, n).equals(plain), true, 'the old reader gets the plain file back');
    assert.equal(r.handle.length, encryptBlob(plain).blob.length, 'same size as the one-piece version (padding included)');
    assert.doesNotThrow(() => checkBlobStreamed((off, len) => r.handle.subarray(off, off + len), r.handle.length, r.localKey, n, r.plainHash));
  });
}

test('encrypt in pieces: a file that is not the size announced is refused; a damaged attachment fails the check', () => {
  const sink = sinkOf(), e = beginEncrypt(10, sink);
  assert.throws(() => e.push(Buffer.alloc(11)), /bigger/);
  const e2 = beginEncrypt(10, sinkOf()); e2.push(Buffer.alloc(9));
  assert.throws(() => e2.finish(), /smaller/);
  const plain = crypto.randomBytes(5000), s2 = sinkOf(), e3 = beginEncrypt(5000, s2); e3.push(plain);
  const r = e3.finish(), bad = Buffer.from(r.handle); bad[100] ^= 1;
  assert.throws(() => checkBlobStreamed((o, l) => bad.subarray(o, o + l), bad.length, r.localKey, 5000, r.plainHash), /HMAC/);
  assert.throws(() => checkBlobStreamed((o, l) => r.handle.subarray(o, o + l), r.handle.length, r.localKey, 5000, crypto.randomBytes(32)), /wrong hash/);
});

test('encrypt in pieces: from 16 MB on', () => assert.equal(STREAM_FROM, 16 * 1048576));
