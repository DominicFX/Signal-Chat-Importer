import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { AccountEntropyPool } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { normalizeKey, deriveKeys, buildMain, readFrames, buildMetadata, parseMetadata, paddedLength, writeSnapshot } from '../src/backup.js';
import { paddedSize, encryptBlob, decryptBlob, sniff, indexEntry } from '../src/media.js';
import { buildFrames, existingKeys } from '../src/importer.js';
import { enc, parse, get, cat } from '../src/protobuf.js';
import { parseChat } from '../src/sources/whatsapp.js';

test('key display: = is 0, # is o', () => {
  assert.equal(normalizeKey('AB=#C D'), 'ab0oc' + 'd');
});

test('attachment size classes match real Signal backups', () => {
  assert.deepEqual([27592, 677202, 89, 45716, 58463].map(paddedSize), [28167, 705093, 541, 45882, 58558]);
});

test('attachment: encrypt -> decrypt, name = sha256(hash||key)', () => {
  const plain = crypto.randomBytes(1234);
  const { name, blob, localKey, plainHash } = encryptBlob(plain);
  assert.equal(name, crypto.createHash('sha256').update(Buffer.concat([plainHash, localKey])).digest('hex'));
  assert.equal(blob.length, 16 + (Math.floor(paddedSize(1234) / 16) + 1) * 16 + 32); // IV + CBC mit PKCS7 + HMAC
  assert.deepEqual(decryptBlob(blob, localKey, plain.length), plain);
  const bad = Buffer.from(blob); bad[20] ^= 1;
  assert.throws(() => decryptBlob(bad, localKey, plain.length), /HMAC/);
  assert.equal(indexEntry(name).length, 67);
});

test('file type is detected from content', () => {
  const png = Buffer.alloc(32); Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(png); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
  assert.deepEqual(sniff('x.bin', png), { type: 'image/png', w: 640, h: 480 });
  assert.equal(sniff('x.opus', Buffer.from('OggS....')).type, 'audio/ogg');
  assert.equal(sniff('Text 72.txt', Buffer.from('hallo')).type, 'text/plain');
});

function fakeBackup() {
  const aep = AccountEntropyPool.generate();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w2s-'));
  const backupKey = AccountEntropyPool.deriveBackupKey(aep);
  const backupId = crypto.randomBytes(16);
  const mbk = new MessageBackupKey({ backupKey, backupId: new Uint8Array(backupId) });
  const metaKey = Buffer.from(backupKey.deriveLocalBackupMetadataKey());
  // Minimal frames: BackupInfo, chat 2 with recipient 3 (contact) and recipient 1 (me)
  const frames = [enc.uint(1, 1), enc.msg(3, [enc.uint(1, 2), enc.uint(2, 3)]), enc.msg(2, [enc.uint(1, 1), enc.msg(5, [])])];
  return { aep, dir, mbk, metaKey, backupId, frames };
}

test('main/metadata: write -> read back with the key text', () => {
  const b = fakeBackup();
  const { dir } = writeSnapshot(b.dir, b.frames, { mbk: b.mbk, metaKey: b.metaKey, backupId: b.backupId });
  const k = deriveKeys(dir, b.aep.toUpperCase());
  assert.deepEqual(k.backupId, b.backupId);
  assert.deepEqual(readFrames(dir, k.mbk), b.frames);
  assert.throws(() => deriveKeys(dir, '!'.repeat(64)), /invalid/);
  assert.throws(() => deriveKeys(dir, 'abc'), /invalid/);
  const { iv, ct } = parseMetadata(buildMetadata(b.metaKey, b.backupId));
  assert.equal(iv.length, 12); assert.equal(ct.length, 16);
  assert.equal(fs.statSync(path.join(dir, 'main')).size, 16 + paddedLength(100) + 16 + 32); // 64 KiB minimum size
});

test('wrong key is caught by the HMAC check', () => {
  const b = fakeBackup(); const other = fakeBackup();
  const { dir } = writeSnapshot(b.dir, b.frames, { mbk: b.mbk, metaKey: b.metaKey, backupId: b.backupId });
  assert.throws(() => readFrames(dir, other.mbk), /HMAC/);
});

test('import: messages are created, duplicate import is skipped', () => {
  const wa = parseChat(['[01.01.26, 10:00:00] Anna: Hallo', '[01.01.26, 10:00:05] Me: Hi', '[01.01.26, 10:00:06] Me: Du hast diese Nachricht gelöscht.', '[01.01.26, 10:01:00] Anna: Sprachanruf. Keine Antwort'].join('\n'));
  const b = fakeBackup();
  const target = { chatId: 2n, selfId: 1n, contactId: 3n };
  const r1 = buildFrames(b.frames, target, wa.messages);
  assert.deepEqual([r1.stats.text, r1.stats.deleted, r1.stats.call], [2, 1, 1]);
  const first = parse(parse(r1.frames[0])[0].v);
  assert.equal(get(first, 1), 2n); assert.equal(get(first, 2), 3n); // Anna = contact
  const second = parse(parse(r1.frames[1])[0].v);
  assert.equal(get(second, 2), 1n); // Me = self
  const again = buildFrames([...b.frames, ...r1.frames], target, wa.messages);
  assert.equal(again.stats.skippedExisting, 4); assert.equal(again.frames.length, 0);
  assert.equal(existingKeys([...b.frames, ...r1.frames], 2n).size, 4);
});

test('stickers become sticker messages (field 13), not attachments (field 11)', async () => {
  const { createAttachmentFactory } = await import('../src/media.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w2s-st-'));
  const webp = Buffer.alloc(40); webp.write('RIFF', 0); webp.write('WEBP', 8); webp.write('VP8X', 12); webp.writeUIntLE(511, 24, 3); webp.writeUIntLE(511, 27, 3);
  fs.writeFileSync(path.join(dir, '00000001-STICKER-2026-01-01-10-00-00.webp'), webp);
  fs.writeFileSync(path.join(dir, '00000002-STICKER_PACK-2026-01-01.zip'), Buffer.from('PK\x03\x04abcd'));
  const msg = (file) => ({ kind: 'attachment', file, text: '' });

  const f = createAttachmentFactory(dir);
  const sticker = parse(f.body(msg('00000001-STICKER-2026-01-01-10-00-00.webp')));
  assert.ok(sticker.find((x) => x.f === 13) && !sticker.find((x) => x.f === 11));
  const inner = parse(get(parse(get(sticker, 13)), 1));
  assert.equal(get(inner, 1).length, 16); assert.equal(get(inner, 2).length, 32);
  const data = parse(get(inner, 5));
  assert.equal(get(data, 4).toString(), 'image/webp'); assert.equal(get(data, 8), 512n);
  // sticker pack ZIPs stay normal file attachments
  assert.ok(parse(f.body(msg('00000002-STICKER_PACK-2026-01-01.zip'))).find((x) => x.f === 11));
  // option: as image instead of sticker
  assert.ok(parse(createAttachmentFactory(dir, { stickers: 'image' }).body(msg('00000001-STICKER-2026-01-01-10-00-00.webp'))).find((x) => x.f === 11));
});

test('voice note: Ogg/Opus becomes AAC/.m4a (if ffmpeg is available), flagged as voice message', async () => {
  const { createAttachmentFactory, findFfmpeg } = await import('../src/media.js');
  const ff = findFfmpeg();
  if (!ff) return; // cannot be tested without ffmpeg
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w2s-voice-'));
  const f = '00000001-AUDIO-2026-01-01-10-00-00.opus';
  const r = spawnSync(ff, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libopus', path.join(dir, f)]);
  if (r.status !== 0) return;
  const factory = createAttachmentFactory(dir);
  const body = parse(factory.body({ kind: 'attachment', file: f, text: '' }));
  const att = parse(get(parse(get(body, 11)), 3));
  const ptr = parse(get(att, 1));
  assert.equal(get(ptr, 4).toString(), 'audio/aac');
  assert.match(get(ptr, 7).toString(), /\.m4a$/);
  assert.equal(get(att, 2), 1n); // voice message
});
