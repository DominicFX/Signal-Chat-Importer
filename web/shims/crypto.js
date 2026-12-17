// `node:crypto` for the browser build: only what this program uses, on top of audited pure-JS primitives
// (@noble/hashes, @noble/ciphers). Synchronous on purpose, so the shared core needs no changes.
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { cbc, ctr } from '@noble/ciphers/aes.js';
import { Buffer } from 'buffer';

const wrap = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
const toBytes = (d, enc) => (typeof d === 'string' ? Buffer.from(d, enc) : d);
const finish = (u8, enc) => (enc ? wrap(u8).toString(enc) : wrap(u8));

export function randomBytes(n) {
  const out = Buffer.alloc(n);
  for (let i = 0; i < n; i += 65536) globalThis.crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length');
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const needSha256 = (alg) => { if (alg !== 'sha256') throw new Error(`Hash not available in the browser build: ${alg}`); };

export function createHash(alg) {
  needSha256(alg);
  const h = sha256.create();
  return { update(d, enc) { h.update(toBytes(d, enc)); return this; }, digest(enc) { return finish(h.digest(), enc); } };
}

export function createHmac(alg, key) {
  needSha256(alg);
  const h = hmac.create(sha256, toBytes(key));
  return { update(d, enc) { h.update(toBytes(d, enc)); return this; }, digest(enc) { return finish(h.digest(), enc); } };
}

export function pbkdf2Sync(password, salt, iterations, keylen, digest) {
  needSha256(digest);
  return wrap(pbkdf2(sha256, toBytes(password), toBytes(salt), { c: iterations, dkLen: keylen }));
}

/** update() collects, final() returns everything: callers here only ever join the two results. */
class Stream {
  constructor(run) { this.run = run; this.parts = []; }
  update(d, enc) { this.parts.push(toBytes(d, enc)); return Buffer.alloc(0); }
  final() { return wrap(this.run(this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts))); } // one piece: no joined copy of a big file
}

function make(alg, key, iv, decrypt) {
  if (alg === 'aes-256-cbc') { const c = cbc(toBytes(key), toBytes(iv)); return new Stream((d) => (decrypt ? c.decrypt(d) : c.encrypt(d))); }
  if (alg === 'aes-256-ctr') { const c = ctr(toBytes(key), toBytes(iv)); return new Stream((d) => (decrypt ? c.decrypt(d) : c.encrypt(d))); }
  throw new Error(`Cipher not available in the browser build: ${alg}`);
}
export const createCipheriv = (alg, key, iv) => make(alg, key, iv, false);
export const createDecipheriv = (alg, key, iv) => make(alg, key, iv, true);

export default { randomBytes, timingSafeEqual, createHash, createHmac, pbkdf2Sync, createCipheriv, createDecipheriv };
