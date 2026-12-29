// The browser build replaces node:crypto / node:zlib with small pure-JS versions. They must behave exactly like Node's.
import test from 'node:test';
import assert from 'node:assert/strict';
import nodeCrypto from 'node:crypto';
import nodeZlib from 'node:zlib';
import * as wc from '../web/shims/crypto.js';
import * as wz from '../web/shims/zlib.js';
import * as wp from '../web/shims/path.js';
import nodePath from 'node:path';

const rnd = (n) => nodeCrypto.randomBytes(n);

test('web shim crypto: SHA-256 and HMAC (in pieces) equal Node', () => {
  for (const n of [0, 1, 55, 56, 64, 65, 1000, 100_000]) {
    const d = rnd(n), key = rnd(32);
    assert.ok(wc.createHash('sha256').update(d.subarray(0, n >> 1)).update(d.subarray(n >> 1)).digest().equals(nodeCrypto.createHash('sha256').update(d).digest()));
    assert.ok(wc.createHmac('sha256', key).update(d).digest().equals(nodeCrypto.createHmac('sha256', key).update(d).digest()));
  }
  assert.equal(wc.createHash('sha256').update('abc').digest('hex'), nodeCrypto.createHash('sha256').update('abc').digest('hex'));
  assert.throws(() => wc.createHash('md5'), /not available/);
});

test('web shim crypto: PBKDF2, random bytes, constant-time compare', () => {
  const pw = Buffer.from('pässwörd 1!'), salt = rnd(16);
  assert.ok(wc.pbkdf2Sync(pw, salt, 1000, 32, 'sha256').equals(nodeCrypto.pbkdf2Sync(pw, salt, 1000, 32, 'sha256')));
  assert.equal(wc.randomBytes(100_000).length, 100_000);
  assert.notDeepEqual(wc.randomBytes(16), wc.randomBytes(16));
  assert.equal(wc.timingSafeEqual(Buffer.from('ab'), Buffer.from('ab')), true);
  assert.equal(wc.timingSafeEqual(Buffer.from('ab'), Buffer.from('ac')), false);
  assert.throws(() => wc.timingSafeEqual(Buffer.from('a'), Buffer.from('ab')), RangeError);
});

test('web shim crypto: AES-256-CBC with padding, both directions, equals Node', () => {
  for (const n of [0, 1, 15, 16, 17, 31, 32, 1000, 65_536, 200_001]) {
    const key = rnd(32), iv = rnd(16), d = rnd(n);
    const a = Buffer.concat([wc.createCipheriv('aes-256-cbc', key, iv).update(d), wc.createCipheriv('aes-256-cbc', key, iv).final()]);
    const c1 = wc.createCipheriv('aes-256-cbc', key, iv); const enc = Buffer.concat([c1.update(d), c1.final()]);
    const c2 = nodeCrypto.createCipheriv('aes-256-cbc', key, iv); const ref = Buffer.concat([c2.update(d), c2.final()]);
    assert.ok(enc.equals(ref), `encrypt ${n}`);
    const d1 = wc.createDecipheriv('aes-256-cbc', key, iv); assert.ok(Buffer.concat([d1.update(ref), d1.final()]).equals(d), `decrypt ${n}`);
    void a;
  }
  // a wrong key or a damaged padding must fail, not return garbage silently
  const key = rnd(32), iv = rnd(16); const c = nodeCrypto.createCipheriv('aes-256-cbc', key, iv); const ct = Buffer.concat([c.update(rnd(100)), c.final()]);
  // A wrong key decrypts to garbage whose padding is valid by chance in about 1 of 250 cases, and Node does not throw then either.
  // So the shim must do exactly what Node does with the same wrong key (throw or return the same bytes), and fail in nearly all cases.
  let thrown = 0;
  for (let i = 0; i < 60; i++) {
    const wrong = rnd(32), run = (lib) => { try { const d = lib.createDecipheriv('aes-256-cbc', wrong, iv); return Buffer.concat([d.update(ct), d.final()]).toString('hex'); } catch { return 'throws'; } };
    const [shim, node] = [run(wc), run(nodeCrypto)];
    assert.equal(shim, node, 'same outcome as Node');
    if (shim === 'throws') thrown++;
  }
  assert.ok(thrown >= 50, `a wrong key failed ${thrown} of 60 times`);
});

test('web shim crypto: AES-256-CTR equals Node, including the counter carrying over', () => {
  const key = rnd(32);
  const ivs = [rnd(16), Buffer.concat([rnd(12), Buffer.alloc(4)]), Buffer.concat([rnd(8), Buffer.alloc(8)]), Buffer.from('00000000000000000000000000fffffc', 'hex'), Buffer.from('ffffffffffffffffffffffffffffffe0', 'hex'), Buffer.from('0000000000000000ffffffffffffffe0', 'hex')];
  for (const iv of ivs) for (const n of [0, 5, 16, 1000, 70_000]) {
    const d = rnd(n);
    const r = nodeCrypto.createCipheriv('aes-256-ctr', key, iv); const ref = Buffer.concat([r.update(d), r.final()]);
    const w = wc.createDecipheriv('aes-256-ctr', key, iv); assert.ok(Buffer.concat([w.update(d), w.final()]).equals(ref), `ctr ${iv.toString('hex')} ${n}`);
  }
});

test('web shim zlib: gzip/gunzip (also with zero padding behind it), raw inflate with a limit, CRC-32', () => {
  for (const n of [0, 1, 1000, 300_000]) {
    const d = Buffer.concat([rnd(Math.min(n, 5000)), Buffer.alloc(Math.max(0, n - 5000), 7)]);
    assert.ok(nodeZlib.gunzipSync(wz.gzipSync(d)).equals(d), `node reads our gzip ${n}`);
    const g = nodeZlib.gzipSync(d);
    assert.ok(wz.gunzipSync(g).equals(d), `we read node gzip ${n}`);
    assert.ok(wz.gunzipSync(Buffer.concat([g, Buffer.alloc(65_536)])).equals(d), `trailing zeros ${n}`); // Signal pads `main` this way
    const raw = nodeZlib.deflateRawSync(d);
    assert.ok(wz.inflateRawSync(raw, { maxOutputLength: Math.max(1, n) }).subarray(0, n).equals(d), `raw ${n}`);
    assert.equal(wz.crc32(d), nodeZlib.crc32(d) >>> 0, `crc ${n}`);
  }
  // a bomb is cut at the declared size instead of filling memory
  const bomb = nodeZlib.deflateRawSync(Buffer.alloc(5_000_000));
  assert.ok(wz.inflateRawSync(bomb, { maxOutputLength: 1000 }).length <= 1000);
});

test('web shim path equals node:path.posix for what the program uses', () => {
  const cases = [['/a/b', '../c', 'd.txt'], ['a', 'b'], ['/', 'x'], ['/a/', '/b'], ['a/./b', '..', 'c']];
  for (const c of cases) assert.equal(wp.join(...c), nodePath.posix.join(...c));
  for (const p of ['/a/b/c.txt', '/a', '/', 'a/b', 'x.tar.gz', '/a/b/']) {
    assert.equal(wp.dirname(p), nodePath.posix.dirname(p)); assert.equal(wp.basename(p), nodePath.posix.basename(p)); assert.equal(wp.extname(p), nodePath.posix.extname(p));
  }
  assert.equal(wp.resolve('/a/b', '../c'), nodePath.posix.resolve('/a/b', '../c'));
  assert.equal(wp.relative('/a/b', '/a/c/d'), nodePath.posix.relative('/a/b', '/a/c/d'));
  assert.equal(wp.basename('/x/y.zip', '.zip'), 'y');
});

test('web shim crypto: SHA-1 (HMAC, PBKDF2) and AES-ECB, as the password-protected ZIP format needs them, equal Node', () => {
  const key = rnd(32), data = rnd(4096);
  assert.ok(wc.createHmac('sha1', key).update(data).digest().equals(nodeCrypto.createHmac('sha1', key).update(data).digest()));
  assert.ok(wc.pbkdf2Sync(Buffer.from('pw'), key, 1000, 66, 'sha1').equals(nodeCrypto.pbkdf2Sync(Buffer.from('pw'), key, 1000, 66, 'sha1')));
  const a = wc.createCipheriv('aes-256-ecb', key, null), b = nodeCrypto.createCipheriv('aes-256-ecb', key, null);
  a.setAutoPadding(false); b.setAutoPadding(false);
  assert.ok(a.update(data).equals(b.update(data)));
});
