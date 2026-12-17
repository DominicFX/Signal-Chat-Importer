import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { ScratchStore } from '../src/scratch.js';
import { mkTmp } from './helpers/tmp.js';

const pieces = (buf, step) => Readable.from((function* () { for (let i = 0; i < buf.length; i += step) yield buf.subarray(i, i + step); })());

test('scratch store: memory and encrypted mode return exactly what was stored, for every size around the chunk borders', async () => {
  const dir = mkTmp('sci-scr-');
  try {
    for (const mode of ['memory', 'encrypted']) {
      const store = new ScratchStore({ mode, dir });
      for (const size of [0, 1, 15, 16, 65535, 65536, 65537, 131072, 300001]) {
        const data = crypto.randomBytes(size);
        const id = await store.put(pieces(data, 7001));
        const src = store.source(id);
        assert.equal(src.size, size, `${mode} ${size}`);
        assert.deepEqual(src.read(0, size), data, `${mode} ${size}`);
        if (size > 100) {
          for (const [off, len] of [[3, 50], [size - 20, 20], [Math.floor(size / 2), Math.min(70000, size - Math.floor(size / 2))]]) assert.deepEqual(src.read(off, len), data.subarray(off, off + len));
        }
        assert.throws(() => src.read(size - 1, 2), /truncated or damaged/);
        src.close(); store.drop(id);
      }
      store.destroy();
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('scratch store: the file on disk holds no plain bytes, a changed or cut file is detected, destroy removes everything', async () => {
  const dir = mkTmp('sci-scr-');
  try {
    const store = new ScratchStore({ mode: 'encrypted', dir });
    const secret = Buffer.from('SCRATCH-CANARY-9d41');
    const data = Buffer.concat([secret, crypto.randomBytes(200000)]);
    const id = await store.put(pieces(data, 50000));
    const [file] = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.enc')).map((f) => path.join(dir, f));
    const raw = fs.readFileSync(file);
    assert.ok(!raw.includes(secret));
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'owner-only access');
    // flip one byte in the middle -> reading that part fails
    const bad = Buffer.from(raw); bad[100000] ^= 1; fs.writeFileSync(file, bad);
    assert.throws(() => store.source(id).read(70000, 100), /./);
    // cut after a whole chunk: the missing last-chunk marker is noticed when it is opened
    fs.writeFileSync(file, raw.subarray(0, 8 + 2 * (65536 + 16)));
    assert.throws(() => store.source(id), /./);
    // too large
    const small = new ScratchStore({ mode: 'encrypted', dir, maxBytes: 1000 });
    await assert.rejects(() => small.put(pieces(Buffer.alloc(5000), 100)), (e) => e.code === 'uploadTooLarge');
    assert.deepEqual(fs.readdirSync(small.dir), [], 'a refused upload leaves nothing behind');
    small.destroy();
    const where = store.dir;
    store.destroy();
    assert.ok(!fs.existsSync(where));
    assert.throws(() => new ScratchStore({ mode: 'encrypted' }), (e) => e.code === 'needScratchFolder');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('scratch store: a registered byte source is handed out as it is, nothing is copied, and drop/destroy close it', () => {
  const data = crypto.randomBytes(1000); let closed = 0, reads = 0;
  const mk = () => ({ size: data.length, read: (o, l) => { reads++; return data.subarray(o, o + l); }, close() { closed++; } });
  const src = mk();
  const store = new ScratchStore({ mode: 'memory' });
  const id = store.putSource(src);
  assert.ok(store.has(id));
  assert.equal(store.source(id), src, 'the very same source');
  assert.deepEqual(store.source(id).read(10, 5), data.subarray(10, 15)); assert.equal(reads, 1);
  store.drop(id); assert.equal(closed, 1); assert.equal(store.has(id), false);
  const id2 = store.putSource(mk()); store.source(id2); store.destroy(); assert.equal(closed, 2, 'destroy closes the sources that are in use');
});
