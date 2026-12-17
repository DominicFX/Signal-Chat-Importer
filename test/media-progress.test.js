import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createAttachmentFactory } from '../src/media.js';
import { ZipFS } from '../src/zipfs.js';
import { mkTmp } from './helpers/tmp.js';
import { zipSync } from 'fflate';

const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////', 'base64');

test('media progress: counts and sizes are logged (never a name), a big file is announced before it is read', () => {
  const dir = mkTmp('sci-progress-');
  for (let i = 1; i <= 26; i++) fs.writeFileSync(path.join(dir, `f${i}.jpg`), Buffer.concat([JPEG, crypto.randomBytes(500)]));
  fs.writeFileSync(path.join(dir, 'big.jpg'), Buffer.concat([JPEG, Buffer.alloc(17 * 1048576, 1)]));
  const lines = [], took = []; // the time a big file took is logged on its own line
  const { body } = createAttachmentFactory(dir, { convertVoice: false, log: (t) => (/ took /.test(t) ? took : lines).push(t) });
  for (let i = 1; i <= 26; i++) body({ file: `f${i}.jpg` });
  assert.deepEqual(lines, ['media: 25 files done, 0.0 MB read, largest 0.0 MB']);
  body({ file: 'big.jpg' });
  assert.match(lines[1], /^media: about to read file no\. 27, 17 MB \(26 done, 0\.0 MB so far\)$/);
  assert.equal(lines.length, 2, 'under 50 MB since the last line: no progress line yet');
  body({ file: 'big.jpg' }); body({ file: 'big.jpg' });
  assert.match(lines.at(-1), /^media: 29 files done, 51 MB read, largest 17 MB$/, 'over 50 MB since the last line: logged');
  assert.equal(took.length, 3, 'one line per big file');
  assert.match(took[0], /^media: file no\. 27, 17 MB, took \d+ ms \(\d+ MB\/s\)$/);
  assert.equal([...lines, ...took].some((l) => /f1|big|jpg/.test(l)), false, 'no file names in the log');
});

test('media progress: the size of a file in a ZIP is known before it is read', () => {
  const buf = Buffer.from(zipSync({ 'a/x.jpg': new Uint8Array(1234), 'a/_chat.txt': new Uint8Array(3) }));
  const zip = ZipFS.fromSource({ size: buf.length, read: (o, n) => buf.subarray(o, o + n), close() {} }).sub('a');
  assert.equal(zip.sizeOf('x.jpg'), 1234);
  assert.equal(zip.sizeOf('missing.jpg'), 0);
});
