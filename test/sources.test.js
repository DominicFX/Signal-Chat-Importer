import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectSource, getSource, SOURCES } from '../src/sources/index.js';
import { parseChat } from '../src/sources/whatsapp.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sci-src-'));

test('registry: detects an export directly in the folder and one level deeper', () => {
  const a = tmp(); fs.writeFileSync(path.join(a, '_chat.txt'), 'x');
  assert.equal(detectSource(a).source.id, 'whatsapp');
  const b = tmp(); fs.mkdirSync(path.join(b, 'inner')); fs.writeFileSync(path.join(b, 'inner', '_chat.txt'), 'x');
  assert.equal(detectSource(b).dir.root, path.join(b, 'inner'));
});

test('registry: clear errors for unknown source and unrecognized folder', () => {
  assert.throws(() => getSource('nope'), /Unknown source/);
  assert.throws(() => detectSource(tmp()), /No supported chat export/);
  assert.ok(SOURCES.every((s) => s.id && s.label && s.marker && typeof s.load === 'function'));
});

test('whatsapp: unsupported text gives a helpful error instead of an empty import', () => {
  assert.throws(() => parseChat('just some text\nwithout any message header'), /No messages recognized/);
});

test('whatsapp: English locale is detected, parsed and flagged as untested', () => {
  const t = ['[01.01.26, 10:00:00] Anna: <attached: 00000001-PHOTO.jpg>', '[01.01.26, 10:00:05] Me: You deleted this message.', '[01.01.26, 10:01:00] Anna: Voice call. No answer'].join('\n');
  const r = parseChat(t);
  assert.equal(r.messages[0].kind, 'attachment');
  assert.equal(r.messages[1].selfDeleted, true);
  assert.deepEqual([r.messages[2].kind, r.messages[2].callState, r.messages[2].video], ['call', 'MISSED', false]);
  assert.ok(r.warnings.some((w) => w.includes('untested')));
});

import { findPhones, nameTokens, suggestTarget, titleFromFileName } from '../src/matching.js';

test('findPhones: international numbers only, never merged across lines', () => {
  assert.deepEqual(findPhones('+49 170 1234567'), ['+491701234567']);
  assert.deepEqual(findPhones('‪+1 (555) 555-0123‬'), ['+15555550123']);
  assert.deepEqual(findPhones('+15555550123\n074dc9e9-chat 12345678'), ['+15555550123']);
  assert.deepEqual(findPhones('0170 1234567'), []);
  assert.deepEqual(findPhones('call me at +12'), []);
});

test('suggestTarget: number beats name, similar names are only a weak hint, groups and self are never suggested', () => {
  const chats = [
    { chatId: 1n, recipient: { type: 'self', name: 'You' } },
    { chatId: 2n, recipient: { type: 'contact', name: 'Anna Berg', aliases: ['Anna Berg', 'Anna'], e164: null } },
    { chatId: 3n, recipient: { type: 'contact', name: 'Bob', aliases: ['Bob'], e164: '+15555550123' } },
    { chatId: 4n, recipient: { type: 'group', name: 'Anna Berg' } },
  ];
  assert.equal(suggestTarget({ phones: ['+15555550123'], names: ['Anna Berg'] }, chats).chatId, 3n);
  const byName = suggestTarget({ phones: [], names: ['Anna Berg³'] }, chats);
  assert.equal(byName.chatId, 2n); assert.equal(byName.reason, 'name');
  assert.equal(suggestTarget({ phones: [], names: ['Anna'] }, chats).reason, 'name');
  assert.equal(suggestTarget({ phones: [], names: ['Anna Schmidt'] }, chats).reason, 'partial');
  assert.equal(suggestTarget({ phones: [], names: ['Zoe'] }, chats), null);
  assert.deepEqual(nameTokens('Jos\u00e9 \u200eSchr\u00f6der 2'), ['jose', 'schroder']);
  assert.equal(titleFromFileName('WhatsApp Chat - Anna Berg.zip'), 'Anna Berg');
});

import { extractZip, decodeZipName } from '../src/zip.js';

/** A tiny ZIP writer (stored entries) so the test can control the name bytes and flags exactly. */
function makeZip(entries) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const locals = [], centrals = []; let offset = 0;
  for (const { name, data, flags = 0 } of entries) {
    const n = Buffer.from(name, 'utf8'), d = Buffer.from(data), crc = crc32(d);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, d); centrals.push(ch, n); offset += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('ZIP names: UTF-8 without the UTF-8 flag (as written by iPhone exports) are not garbled', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  const zip = path.join(dir, 'x.zip');
  fs.writeFileSync(zip, makeZip([{ name: '00000001-Müller ⠀.vcf', data: 'a' }, { name: 'Rechnung_März 😀.pdf', data: 'b', flags: 0x800 }, { name: 'plain.txt', data: 'c' }]));
  const out = path.join(dir, 'out');
  await extractZip(zip, out);
  assert.deepEqual(fs.readdirSync(out).sort(), ['00000001-Müller ⠀.vcf', 'Rechnung_März 😀.pdf', 'plain.txt']);
  assert.equal(decodeZipName(Buffer.from([0x4d, 0xfc, 0x6c]), 0), 'Mül'); // not UTF-8 at all -> Latin-1
  fs.rmSync(dir, { recursive: true });
});
