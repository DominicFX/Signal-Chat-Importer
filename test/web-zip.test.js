import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import nodeZlib from 'node:zlib';
import { zipBlob, crc32Of } from '../web/zipwriter.js';
import { ZipFS } from '../src/zipfs.js';
import { mkTmp } from './helpers/tmp.js';

const files = () => [
  { path: 'SignalBackups/signal-backup-1/main', size: 5, data: Uint8Array.from([1, 2, 3, 4, 5]), blob: null },
  { path: 'SignalBackups/files/ab/cd', size: 4000, data: null, blob: new Blob([new Uint8Array(4000).fill(9)]) },
  { path: 'SignalBackups/files/ä ö/日本語', size: 0, data: new Uint8Array(0), blob: null },
];

test('web zip writer: the ZIP is read back correctly by the strict ZIP reader and by the unzip tool', async () => {
  const blob = await zipBlob(files());
  const buf = Buffer.from(await blob.arrayBuffer());
  const zip = ZipFS.fromBuffer(buf);
  assert.deepEqual(zip.names().sort(), ['SignalBackups/files/ab/cd', 'SignalBackups/files/ä ö/日本語', 'SignalBackups/signal-backup-1/main']);
  assert.deepEqual([...zip.read('SignalBackups/signal-backup-1/main')], [1, 2, 3, 4, 5]);
  assert.equal(zip.read('SignalBackups/files/ab/cd').length, 4000);
  assert.equal(zip.read('SignalBackups/files/ä ö/日本語').length, 0);
  const dir = mkTmp('webzip'); const f = path.join(dir, 'a.zip'); fs.writeFileSync(f, buf);
  try { const out = execFileSync('unzip', ['-t', f], { encoding: 'utf8' }); assert.match(out, /No errors detected/); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
});

test('web zip writer: CRC-32 of bytes and of a Blob equals zlib', async () => {
  const d = Buffer.from(Array.from({ length: 100_000 }, (_, i) => (i * 7) & 255));
  assert.equal(await crc32Of(d), nodeZlib.crc32(d) >>> 0);
  assert.equal(await crc32Of(new Blob([d])), nodeZlib.crc32(d) >>> 0);
});

test('web zip writer: more than 65,535 files switches to ZIP64 and stays readable', async () => {
  const many = Array.from({ length: 66_000 }, (_, i) => ({ path: `f/${i}`, size: 1, data: Uint8Array.of(i & 255), blob: null }));
  const buf = Buffer.from(await (await zipBlob(many)).arrayBuffer());
  const tail = buf.subarray(buf.length - 22); assert.equal(tail.readUInt16LE(10), 0xffff, 'classic end record points to ZIP64');
  const dir = mkTmp('webzip64'); const f = path.join(dir, 'b.zip'); fs.writeFileSync(f, buf);
  try {
    const out = execFileSync('unzip', ['-l', f], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.match(out, /66000 files/);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  void os;
});
