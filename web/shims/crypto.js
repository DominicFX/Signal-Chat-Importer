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

/**
 * AES-CBC in pieces, like node:crypto: update() returns the blocks that are complete, final() the rest (with PKCS#7 padding, as Node does).
 * The IV of each piece is the last cipher block before it. Decrypting keeps the last block back until final() (it carries the padding).
 * This is what lets a huge attachment be encrypted or checked without ever being in memory as a whole.
 */
class CbcStream {
  constructor(key, iv, decrypt) { this.key = toBytes(key); this.iv = new Uint8Array(toBytes(iv)); this.decrypt = decrypt; this.rest = new Uint8Array(0); }
  #run(blocks) {
    if (!blocks.length) return Buffer.alloc(0);
    const c = cbc(this.key, this.iv, { disablePadding: true });
    if (this.decrypt) { const next = blocks.slice(blocks.length - 16); const out = c.decrypt(blocks); this.iv = next; return wrap(out); }
    const out = c.encrypt(blocks); this.iv = out.slice(out.length - 16); return wrap(out);
  }
  update(d, enc) {
    const data = toBytes(d, enc);
    let all = data;
    if (this.rest.length) { all = new Uint8Array(this.rest.length + data.length); all.set(this.rest); all.set(data, this.rest.length); }
    let n = all.length - (all.length % 16);
    if (this.decrypt && n === all.length && n > 0) n -= 16; // keep the last block: it holds the padding
    this.rest = n === all.length ? new Uint8Array(0) : all.slice(n); // a copy: the caller may reuse its buffer
    return this.#run(all.subarray(0, n));
  }
  final() {
    if (this.decrypt) {
      if (this.rest.length !== 16) throw new Error('bad decrypt');
      const out = this.#run(this.rest); this.rest = new Uint8Array(0);
      const pad = out[out.length - 1];
      if (pad < 1 || pad > 16 || pad > out.length) throw new Error('bad decrypt');
      for (let i = out.length - pad; i < out.length; i++) if (out[i] !== pad) throw new Error('bad decrypt'); // every padding byte must say the same, as in Node
      return out.subarray(0, out.length - pad);
    }
    const pad = 16 - (this.rest.length % 16), last = new Uint8Array(this.rest.length + pad);
    last.set(this.rest); last.fill(pad, this.rest.length);
    this.rest = new Uint8Array(0);
    return this.#run(last);
  }
}

/** update() collects, final() returns everything: callers here only ever join the two results. */
class Stream {
  constructor(run) { this.run = run; this.parts = []; }
  update(d, enc) { this.parts.push(toBytes(d, enc)); return Buffer.alloc(0); }
  final() { return wrap(this.run(this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts))); } // one piece: no joined copy of a big file
}

function make(alg, key, iv, decrypt) {
  if (alg === 'aes-256-cbc') return new CbcStream(key, iv, decrypt);
  if (alg === 'aes-256-ctr') { const c = ctr(toBytes(key), toBytes(iv)); return new Stream((d) => (decrypt ? c.decrypt(d) : c.encrypt(d))); }
  throw new Error(`Cipher not available in the browser build: ${alg}`);
}
export const createCipheriv = (alg, key, iv) => make(alg, key, iv, false);
export const createDecipheriv = (alg, key, iv) => make(alg, key, iv, true);

export default { randomBytes, timingSafeEqual, createHash, createHmac, pbkdf2Sync, createCipheriv, createDecipheriv };
