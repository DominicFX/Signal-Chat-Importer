import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { ZipFS, DirFS, openExport, ZIP_LIMITS, safeEntryName } from '../src/zipfs.js';
import { prepareExport } from '../src/pipeline.js';
import { createAttachmentFactory } from '../src/media.js';
import { parseChat } from '../src/sources/whatsapp.js';

/** A small ZIP writer for tests: stored or deflated entries, UTF-8 flag, ZIP64 records, and deliberately broken fields. */
function makeZip(entries, { zip64 = false } = {}) {
  const locals = [], centrals = []; let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'), data = Buffer.from(e.data ?? '');
    const comp = e.deflate ? zlib.deflateRawSync(data) : data;
    const crc = e.badCrc ? 1 : zlib.crc32(data) >>> 0;
    const size = e.declaredSize ?? data.length, flags = e.flags ?? 0, method = e.deflate ? 8 : 0;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(name.length, 26);
    const extra = zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
    if (zip64) { extra.writeUInt16LE(1, 0); extra.writeUInt16LE(24, 2); extra.writeBigUInt64LE(BigInt(size), 4); extra.writeBigUInt64LE(BigInt(comp.length), 12); extra.writeBigUInt64LE(BigInt(offset), 20); }
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(45, 4); ch.writeUInt16LE(45, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(zip64 ? 0xffffffff : comp.length, 20); ch.writeUInt32LE(zip64 ? 0xffffffff : size, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(extra.length, 30); ch.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);
    locals.push(lh, name, comp); centrals.push(ch, name, extra); offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const parts = [...locals, cd];
  let end;
  if (zip64) {
    const z = Buffer.alloc(56); z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4); z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14);
    z.writeBigUInt64LE(BigInt(entries.length), 24); z.writeBigUInt64LE(BigInt(entries.length), 32); z.writeBigUInt64LE(BigInt(cd.length), 40); z.writeBigUInt64LE(BigInt(offset + 0), 48);
    z.writeBigUInt64LE(BigInt(offset), 48); // central directory starts after the local entries
    const loc = Buffer.alloc(20); loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(offset + cd.length), 8); loc.writeUInt32LE(1, 16);
    end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0xffff, 8); end.writeUInt16LE(0xffff, 10); end.writeUInt32LE(0xffffffff, 12); end.writeUInt32LE(0xffffffff, 16);
    parts.push(z, loc);
  } else {
    end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  }
  parts.push(end);
  return Buffer.concat(parts);
}

test('ZIP reader: stored and deflated entries, UTF-8 names, folders, Unicode-insensitive lookup', () => {
  const big = 'x'.repeat(100000);
  const zip = ZipFS.fromBuffer(makeZip([
    { name: '_chat.txt', data: 'hallo', deflate: true }, { name: 'Bericht Müller 日本語.pdf', data: 'PDF' },
    { name: 'inner/_chat.txt', data: 'x' }, { name: 'big.bin', data: big, deflate: true }, { name: 'e\u0301.txt', data: 'accent' }, { name: 'empty.txt', data: '' },
  ]));
  assert.equal(zip.readText('_chat.txt'), 'hallo');
  assert.equal(zip.readText('Bericht Müller 日本語.pdf'), 'PDF');
  assert.equal(zip.read('big.bin').length, 100000);
  assert.equal(zip.read('empty.txt').length, 0);
  assert.equal(zip.resolve('\u00e9.txt'), 'e\u0301.txt', 'composed name finds the decomposed entry');
  assert.deepEqual(zip.subdirs(), ['inner']);
  assert.equal(zip.sub('inner').readText('_chat.txt'), 'x');
  assert.equal(zip.has('missing'), false);
  assert.throws(() => zip.read('missing'), /not found/);
});

test('ZIP reader: ZIP64 records', () => {
  const zip = ZipFS.fromBuffer(makeZip([{ name: 'a.txt', data: 'one', deflate: true }, { name: 'b/c.txt', data: 'two' }], { zip64: true }));
  assert.equal(zip.readText('a.txt'), 'one');
  assert.equal(zip.readText('b/c.txt'), 'two');
});

test('ZIP reader: names that leave the export are never offered', () => {
  const evil = ['../evil.txt', '/abs.txt', 'C:\\win.txt', 'a/../../b.txt', 'nul\0.txt', '..\\up.txt'];
  const zip = ZipFS.fromBuffer(makeZip([...evil.map((name) => ({ name, data: 'x' })), { name: 'ok.txt', data: 'fine' }, { name: '__MACOSX/._ok.txt', data: 'junk' }]));
  assert.deepEqual(zip.names(), ['ok.txt']);
  assert.equal(zip.skipped.length, evil.length);
  assert.equal(zip.resolve('../ok.txt'), null);
  assert.equal(zip.resolve('/ok.txt'), null, 'absolute names are refused');
  for (const bad of ['../x', '/x/../../y', 'a/..']) assert.equal(safeEntryName(bad), null);
});

test('ZIP reader distrusts the file: wrong size, wrong checksum, bombs, damage, encryption, too many entries', () => {
  const lie = ZipFS.fromBuffer(makeZip([{ name: 'a', data: 'y'.repeat(5000), deflate: true, declaredSize: 10 }]));
  assert.throws(() => lie.read('a'), /./, 'an entry that expands beyond its declared size is refused');
  assert.throws(() => ZipFS.fromBuffer(makeZip([{ name: 'a', data: 'abc', badCrc: true }])).read('a'), /checksum/);
  assert.throws(() => ZipFS.fromBuffer(makeZip([{ name: 'a', data: 'abc', flags: 1 }])).read('a'), /Encrypted/);
  const good = makeZip([{ name: 'a', data: 'abc' }]);
  assert.throws(() => ZipFS.fromBuffer(good.subarray(0, good.length - 30)), /./, 'truncated archive');
  assert.throws(() => ZipFS.fromBuffer(Buffer.from('not a zip at all')), /Not a ZIP/);
  const old = { ...ZIP_LIMITS };
  try {
    Object.assign(ZIP_LIMITS, { bombMinBytes: 1000, bombRatio: 50 });
    const bomb = ZipFS.fromBuffer(makeZip([{ name: 'z', data: Buffer.alloc(200000), deflate: true }]));
    assert.throws(() => bomb.read('z'), /bomb/);
    Object.assign(ZIP_LIMITS, { maxEntries: 2 });
    assert.throws(() => ZipFS.fromBuffer(makeZip([1, 2, 3].map((n) => ({ name: `f${n}`, data: 'x' })))), /too many/);
    Object.assign(ZIP_LIMITS, { maxEntries: old.maxEntries, maxEntryBytes: 4 });
    assert.throws(() => ZipFS.fromBuffer(makeZip([{ name: 'a', data: 'longer than four bytes' }])).read('a'), /too large/);
  } finally { Object.assign(ZIP_LIMITS, old); }
});

test('folder export: same interface, nothing outside the folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sci-dirfs-'));
  fs.writeFileSync(path.join(dir, '_chat.txt'), 'chat'); fs.mkdirSync(path.join(dir, 'sub')); fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), 'a');
  const d = openExport(dir);
  assert.ok(d instanceof DirFS);
  assert.equal(d.readText('_chat.txt'), 'chat');
  assert.equal(d.readText('sub/a.txt'), 'a');
  assert.deepEqual(d.subdirs(), ['sub']);
  assert.equal(d.resolve('../_chat.txt'), null);
  assert.equal(d.resolve('sub'), null, 'folders are not files');
  assert.deepEqual(d.names().sort(), ['_chat.txt', 'sub/a.txt']);
  fs.rmSync(dir, { recursive: true });
});

test('importing a ZIP export leaves no plain copy of the chat or its media on disk', async () => {
  // Point the system temp folder at an empty folder, run the whole read path, and search everything left behind.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sci-canary-'));
  const oldTmp = process.env.TMPDIR; process.env.TMPDIR = tmp;
  const CANARY = 'CANARY-5c2e9f1b-chat-text', MEDIA = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.alloc(4, 1), Buffer.alloc(4, 1), Buffer.from('CANARY-media-bytes-77ab')]);
  const zipFile = path.join(tmp, 'export.zip'); // the user's own file; it is allowed to contain plain data
  fs.writeFileSync(zipFile, makeZip([
    { name: '_chat.txt', data: `[01.02.26, 10:00:00] Anna: ${CANARY}\n[01.02.26, 10:00:01] Me: <Anhang: foto.png>\n[01.02.26, 10:00:02] Me: Du hast diese Nachricht gelöscht.\n`, deflate: true },
    { name: 'foto.png', data: MEDIA, deflate: true },
  ]));
  const before = new Set(fs.readdirSync(tmp));
  try {
    const prep = await prepareExport(zipFile);
    const loaded = prep.source.load(prep.dir, { timeZone: 'UTC' });
    const media = createAttachmentFactory(prep.dir);
    for (const m of loaded.messages.filter((x) => x.kind === 'attachment')) assert.ok(media.body(m), 'attachment is readable straight from the ZIP');
    assert.equal(media.blobs.length, 1);
    assert.ok(loaded.messages.some((m) => m.text === CANARY));
    prep.cleanup();
    const after = fs.readdirSync(tmp).filter((f) => !before.has(f));
    assert.deepEqual(after, [], 'no file or folder was created in the temp folder');
    // the encrypted blob must not contain the plain bytes either
    assert.ok(!media.blobs[0].blob.includes(Buffer.from('CANARY-media-bytes-77ab')));
  } finally { if (oldTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmp; fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('parseChat is independent of the export being a ZIP or folder', () => {
  const t = '[01.02.26, 10:00:00] Anna: hi\n[01.02.26, 10:00:01] Me: Du hast diese Nachricht gelöscht.\n';
  const fromZip = ZipFS.fromBuffer(makeZip([{ name: '_chat.txt', data: t }]));
  assert.deepEqual(parseChat(fromZip.readText('_chat.txt'), { timeZone: 'UTC' }).messages.map((m) => m.text), ['hi', 'Du hast diese Nachricht gelöscht.']);
});
