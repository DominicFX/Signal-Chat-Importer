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
import { mkTmp } from './helpers/tmp.js';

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
  const dir = mkTmp('w2s-');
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
  const dir = mkTmp('w2s-st-');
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
  const dir = mkTmp('w2s-voice-');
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

test('preview of several chats in one run: later chats can read the frames of earlier ones', async () => {
  const { createDryRunFactory } = await import('../src/media.js');
  const { parse } = await import('../src/protobuf.js');
  const dir = mkTmp('dry-');
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'x');
  const body = createDryRunFactory(dir).body({ file: 'a.jpg' });
  assert.ok(parse(body).length > 0, 'placeholder must be valid protobuf');
  assert.equal(createDryRunFactory(dir).body({ file: 'missing.jpg' }), null);
  fs.rmSync(dir, { recursive: true });
});

test('polls: native Signal poll when it fits, readable text when it does not; both are deduplicated', () => {
  const opts = (n, votes = 0) => Array.from({ length: n }, (_, i) => `OPTION: Option ${i + 1} (${votes} Stimmen)`).join('\n');
  const wa = parseChat([
    '[01.01.26, 10:00:00] Anna: Hallo',
    `[01.01.26, 10:00:05] Me: ABSTIMMUNG:\nWann?\n${opts(3)}`,
    `[01.01.26, 10:00:10] Me: ABSTIMMUNG:\nZu viele\n${opts(12)}`,
    `[01.01.26, 10:00:15] Anna: ABSTIMMUNG:\nMit Stimmen\n${opts(2, 1)}`,
  ].join('\n'));
  const b = fakeBackup();
  const target = { chatId: 2n, selfId: 1n, contactId: 3n };
  const r = buildFrames(b.frames, target, wa.messages);
  assert.deepEqual([r.stats.text, r.stats.poll, r.stats.pollAsText], [3, 1, 2]);
  const items = r.frames.map((f) => parse(parse(f)[0].v));
  const poll = parse(get(items[1], 20));
  assert.equal(get(poll, 1).toString(), 'Wann?');
  assert.deepEqual(poll.filter((x) => x.f === 3).map((x) => get(parse(x.v), 1).toString()), ['Option 1', 'Option 2', 'Option 3']);
  assert.ok(get(parse(get(parse(get(items[2], 11)), 2)), 1).toString().startsWith('ABSTIMMUNG:\nZu viele')); // fallback keeps all information
  const again = buildFrames([...b.frames, ...r.frames], target, wa.messages);
  assert.equal(again.stats.skippedExisting, 4); assert.equal(again.frames.length, 0);
});

test('shared contacts (.vcf) become Signal contact messages and are deduplicated', async () => {
  const { createAttachmentFactory } = await import('../src/media.js');
  const dir = mkTmp('vcf-');
  fs.writeFileSync(path.join(dir, '00000001-Work.vcf'), 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;Jane;;;\r\nFN:Jane Doe\r\nTEL;type=CELL;type=VOICE;waid=15555550123:+1 555 555 0123\r\nEND:VCARD\r\n');
  fs.writeFileSync(path.join(dir, '00000002-Broken.vcf'), 'not a vcard');
  const wa = parseChat('[01.01.26, 10:00:00] Anna: Hi\n[01.01.26, 10:00:05] Me: <Anhang: 00000001-Work.vcf>\n[01.01.26, 10:00:06] Me: <Anhang: 00000002-Broken.vcf>');
  const b = fakeBackup();
  const target = { chatId: 2n, selfId: 1n, contactId: 3n };
  const media = createAttachmentFactory(dir);
  const r = buildFrames(b.frames, target, wa.messages, media.body);
  assert.deepEqual([r.stats.contact, r.stats.attachment], [1, 1]); // the unreadable card stays a normal file
  const card = parse(get(parse(parse(r.frames[1])[0].v), 12));
  const c = parse(get(card, 1));
  const name = parse(get(c, 1)), phone = parse(get(c, 3));
  assert.equal(get(name, 1).toString(), 'Jane'); assert.equal(get(name, 2).toString(), 'Doe');
  assert.equal(get(phone, 1).toString(), '+15555550123'); assert.equal(get(phone, 2), 2n); // mobile
  assert.ok(media.warnings.some((w) => w.includes('Broken.vcf')));
  const again = buildFrames([...b.frames, ...r.frames], target, wa.messages, createAttachmentFactory(dir).body);
  assert.equal(again.frames.length, 0); assert.equal(again.stats.skippedExisting, 3); // nothing is imported twice, not even the unreadable card
  fs.rmSync(dir, { recursive: true });
});

test('a .vcf with several cards becomes one contact message per card (Signal restores only one card per message)', async () => {
  const { createAttachmentFactory } = await import('../src/media.js');
  const dir = mkTmp('vcf2-');
  const card = (given, tel) => `BEGIN:VCARD\r\nVERSION:3.0\r\nN:X;${given};;;\r\nFN:${given} X\r\nTEL:${tel}\r\nEND:VCARD\r\n`;
  fs.writeFileSync(path.join(dir, '00000001-Two.vcf'), card('Eins', '+49 155 5000 0004') + card('Drei', '+49 155 5000 0005'));
  // a normal message in the same second is bumped to +1 ms by the parser: the second card must not land on it
  const wa = parseChat('[01.01.26, 10:00:05] Me: <Anhang: 00000001-Two.vcf>\n[01.01.26, 10:00:05] Me: next');
  const b = fakeBackup();
  const target = { chatId: 2n, selfId: 1n, contactId: 3n };
  const r = buildFrames(b.frames, target, wa.messages, createAttachmentFactory(dir).body);
  assert.equal(r.stats.contact, 2); assert.equal(r.frames.length, 3);
  const items = r.frames.map((f) => parse(parse(f)[0].v));
  const times = items.map((i) => get(i, 3));
  assert.equal(new Set(times).size, 3, 'every message has its own time');
  const names = items.filter((i) => get(i, 12)).map((i) => get(parse(get(parse(get(parse(get(i, 12)), 1)), 1)), 1).toString());
  assert.deepEqual(names, ['Eins', 'Drei']);
  for (const i of items.filter((x) => get(x, 12))) assert.equal(parse(get(i, 12)).filter((x) => x.f === 1).length, 1, 'one card per message');
  const again = buildFrames([...b.frames, ...r.frames], target, wa.messages, createAttachmentFactory(dir).body);
  assert.equal(again.frames.length, 0, 'importing it again adds nothing');
  fs.rmSync(dir, { recursive: true });
});

test('NUL characters are removed (Signal cuts a text at the first NUL)', () => {
  const wa = parseChat('[01.01.26, 10:00:00] Anna: before\u0000 after');
  assert.equal(wa.messages[0].text, 'before after');
});

test('formatting: markup becomes Signal style ranges; the same message is not imported twice (literal or styled)', async () => {
  const { formatWhatsApp, STYLE } = await import('../src/format.js');
  const f = formatWhatsApp('*Fett*\n_Kursiv_\n~Durchgestrichen~\n```Monospace```\nTest');
  // Same layout as the message with every style that Signal itself produced (minus its spoiler line)
  assert.equal(f.text, 'Fett\nKursiv\nDurchgestrichen\nMonospace\nTest');
  assert.deepEqual(f.ranges, [
    { start: 0, length: 4, style: STYLE.BOLD }, { start: 5, length: 6, style: STYLE.ITALIC },
    { start: 12, length: 15, style: STYLE.STRIKETHROUGH }, { start: 28, length: 9, style: STYLE.MONOSPACE },
  ]);
  // not formatting: inside words, arithmetic, bullet lists, unclosed marks
  for (const t of ['snake_case_name', '2*3*4', '* Punkt *', 'offen *fett', 'a_b _c']) assert.equal(formatWhatsApp(t).text, t, t);
  assert.deepEqual(formatWhatsApp('*a _b_ c*').ranges.map((r) => [r.style, r.start, r.length]), [[STYLE.BOLD, 0, 5], [STYLE.ITALIC, 2, 1]]);
  assert.equal(formatWhatsApp('\u{1F600} *x*').ranges[0].start, 3); // UTF-16 code units

  const wa = parseChat('[01.01.26, 10:00:00] Anna: Hi\n[01.01.26, 10:00:05] Me: *Wichtig* Text <‎Diese Nachricht wurde bearbeitet.>'.replace('<‎', '<'));
  assert.equal(wa.messages[1].edited, true); assert.equal(wa.messages[1].text, '*Wichtig* Text');
  const b = fakeBackup();
  const target = { chatId: 2n, selfId: 1n, contactId: 3n };
  const r = buildFrames(b.frames, target, wa.messages);
  const text = parse(get(parse(get(parse(parse(r.frames[1])[0].v), 11)), 2));
  assert.equal(get(text, 1).toString(), 'Wichtig Text');
  assert.deepEqual(parse(text.find((x) => x.f === 2).v).map((x) => [x.f, x.v]), [[2, 7n], [4, 1n]]); // start 0 is omitted, like Signal
  assert.equal(buildFrames([...b.frames, ...r.frames], target, wa.messages).frames.length, 0);
  // an earlier import stored the markup literally: still recognized as the same message
  const old = parseChat('[01.01.26, 10:00:00] Anna: Hi\n[01.01.26, 10:00:05] Me: *Wichtig* Text');
  const literal = buildFrames(b.frames, target, old.messages.map((m) => ({ ...m, text: m.text.replace(/\*/g, '') })));
  assert.equal(buildFrames([...b.frames, ...literal.frames], target, wa.messages).frames.length, 0);
});

test('group chat: incoming messages belong to the mapped member, outgoing ones have a delivery status for every other member', () => {
  const wa = parseChat([
    '[01.01.26, 10:00:00] Testgruppe: Du hast die Gruppe „Testgruppe“ erstellt.',
    '[01.01.26, 10:00:00] Testgruppe: Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.',
    '[01.01.26, 10:01:00] Me: Hallo zusammen',
    '[01.01.26, 10:02:00] Anna: Hi',
    '[01.01.26, 10:03:00] Bob: Hallo',
    '[01.01.26, 10:04:00] Carl: Wer bin ich?',
    '[01.01.26, 10:05:00] Me: Sprachanruf. Keine Antwort',
  ].join('\n'), { me: 'Me' });
  assert.equal(wa.isGroup, true); assert.equal(wa.groupName, 'Testgruppe');
  assert.deepEqual(wa.senders.sort(), ['Anna', 'Bob', 'Carl', 'Me']); // the group name is no sender
  assert.equal(wa.messages.filter((m) => m.kind === 'system').length, 2);
  const b = fakeBackup();
  const group = { members: [3n, 4n], authors: new Map([['Anna', 3n], ['Bob', 4n]]) }; // Carl is not mapped
  const r = buildFrames(b.frames, { chatId: 2n, selfId: 1n, contactId: 99n, group }, wa.messages);
  assert.equal(r.stats.text, 4); assert.equal(r.stats.unmappedSender, 1); // the call line stays text in a group
  const items = r.frames.map((f) => parse(parse(f)[0].v));
  assert.deepEqual(items.map((i) => get(i, 2)), [1n, 3n, 4n, 1n]);
  const statusFor = (i) => parse(get(i, 9)).filter((x) => x.f === 1).map((x) => get(parse(x.v), 1));
  assert.deepEqual(statusFor(items[0]), [3n, 4n]);
  assert.equal(get(items[1], 9), undefined); // incoming: no delivery status
});

test('a one-to-one export is not mistaken for a group', () => {
  const wa = parseChat('[01.01.26, 10:00:00] Anna: Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.\n[01.01.26, 10:00:05] Anna: Hi\n[01.01.26, 10:00:09] Me: Du hast diese Nachricht gelöscht.');
  assert.ok(!wa.isGroup); assert.equal(wa.me, 'Me');
});

// A minimal Ogg/Opus file made by hand (no ffmpeg needed): n packets of 20 ms each, in one page per packet group.
function fakeOpus(n, preSkip = 312) {
  const page = (packets, seq, header) => {
    const segs = [];
    for (const p of packets) { let l = p.length; while (l >= 255) { segs.push(255); l -= 255; } segs.push(l); }
    const h = Buffer.alloc(27 + segs.length);
    h.write('OggS', 0, 'latin1'); h[5] = header; h.writeUInt32LE(7, 14); h.writeUInt32LE(seq, 18); h[26] = segs.length;
    Buffer.from(segs).copy(h, 27);
    return Buffer.concat([h, ...packets]);
  };
  const head = Buffer.alloc(19); head.write('OpusHead', 0, 'latin1'); head[8] = 1; head[9] = 1; head.writeUInt16LE(preSkip, 10); head.writeUInt32LE(48000, 12);
  const tags = Buffer.concat([Buffer.from('OpusTags', 'latin1'), Buffer.alloc(8)]);
  const frame = Buffer.from([0x08, 1, 2, 3]); // TOC byte: SILK, 20 ms, one frame
  return Buffer.concat([page([head], 0, 2), page([tags], 1, 0), page(Array.from({ length: n }, () => frame), 2, 4)]);
}

test('voice note: the length goes into the file pointer (field 15, a float), so Signal shows it before playing', async () => {
  const { createAttachmentFactory } = await import('../src/media.js');
  const { oggOpusSeconds } = await import('../src/ogg.js');
  const bytes = fakeOpus(150, 960); // 150 x 20 ms = 3.0 s, minus 20 ms the decoder skips
  assert.ok(Math.abs(oggOpusSeconds(bytes) - 2.98) < 0.001, `seconds ${oggOpusSeconds(bytes)}`);
  assert.equal(oggOpusSeconds(Buffer.from('plain text')), null);
  const dir = mkTmp('w2s-voice-len-');
  const f = '00000001-AUDIO-2026-01-01-10-00-00.opus';
  fs.writeFileSync(path.join(dir, f), bytes);
  const factory = createAttachmentFactory(dir, { convertVoice: false });
  const att = parse(get(parse(get(parse(factory.body({ kind: 'attachment', file: f, text: '' })), 11)), 3));
  const ptr = parse(get(att, 1));
  const len = ptr.find((x) => x.f === 15);
  assert.equal(len.w, 5);
  assert.ok(Math.abs(len.v.readFloatLE(0) - 2.98) < 0.001);
  assert.equal(get(att, 2), 1n);
  // a photo gets no length
  fs.writeFileSync(path.join(dir, 'a.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const pic = parse(get(parse(get(parse(factory.body({ kind: 'attachment', file: 'a.jpg', text: '' })), 11)), 3));
  assert.equal(parse(get(pic, 1)).find((x) => x.f === 15), undefined);
});

test('voice note: a converted file brings its loudness curve into the file pointer (field 14, one byte per bar)', async () => {
  const { createAttachmentFactory } = await import('../src/media.js');
  const { withWaveform } = await import('../src/waveform.js');
  const dir = mkTmp('w2s-voice-bars-');
  const f = '00000001-AUDIO-2026-01-01-10-00-00.opus';
  fs.writeFileSync(path.join(dir, f), fakeOpus(150, 960));
  const bars = Buffer.from([0, 10, 128, 255]);
  const voiceCache = new Map([[f, withWaveform(Buffer.from('fake m4a'), bars)]]);
  const factory = createAttachmentFactory(dir, { voiceCache });
  const ptr = parse(get(parse(get(parse(get(parse(factory.body({ kind: 'attachment', file: f, text: '' })), 11)), 3)), 1));
  assert.deepEqual([...get(ptr, 14)], [0, 10, 128, 255]);
  assert.ok(Math.abs(get(ptr, 15).readFloatLE(0) - 2.98) < 0.001, 'the length comes from the Ogg file, not from the converted one');
  assert.equal(get(ptr, 4).toString(), 'audio/aac');
});

test('animation: a video that is a GIF gets the GIF flag (it plays in a loop); a normal video, a photo and a voice message do not', async () => {
  const { createAttachmentFactory } = await import('../src/media.js');
  const dir = mkTmp('w2s-gif-');
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(40)]);
  for (const f of ['anim.mp4', 'plain.mp4', '00000002-GIF-2026-01-01-10-00-00.mp4']) fs.writeFileSync(path.join(dir, f), mp4);
  fs.writeFileSync(path.join(dir, 'a.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const factory = createAttachmentFactory(dir, { convertVoice: false });
  const flagOf = (m) => get(parse(get(parse(get(parse(factory.body({ kind: 'attachment', text: '', ...m })), 11)), 3)), 2);
  assert.equal(flagOf({ file: 'anim.mp4', gif: true }), 3n);
  assert.equal(flagOf({ file: '00000002-GIF-2026-01-01-10-00-00.mp4' }), 3n); // by name
  assert.equal(flagOf({ file: 'plain.mp4' }), undefined);
  assert.equal(flagOf({ file: 'a.jpg', gif: true }), undefined, 'a photo is never flagged as a loop');
});
