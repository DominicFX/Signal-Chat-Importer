// Texts in many scripts must arrive unchanged: parse -> Signal frames -> encrypted backup -> read back (and Signal's own validator).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { AccountEntropyPool } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { writeSnapshot, readFrames, deriveKeys } from '../src/backup.js';
import { buildFrames } from '../src/importer.js';
import { enc, parse, get, getAll } from '../src/protobuf.js';
import { parseChat } from '../src/sources/whatsapp.js';
import { formatWhatsApp } from '../src/format.js';
import { nameTokens, findPhones, suggestTarget } from '../src/matching.js';
import { phoneDigits } from '../src/importer.js';
import { asciiDigits, safeFileName } from '../src/text.js';
import { openExport } from '../src/zipfs.js';
import { decodeZipName } from '../src/zip.js';
import { mkTmp } from './helpers/tmp.js';

// All invented sample texts. (Signal's own validator needs a complete account, so it is run on real backups, see the README.)
//  Escapes keep invisible characters visible in the source.
const SAMPLES = {
  russian: 'Привет, как дела? Ёжик, щука, Ъ — «кавычки»',
  ukrainian: 'Їжак, ґанок, є, і',
  greek: 'Γειά σου Κόσμε, ά έ ή',
  chinese: '你好，世界！今天天气很好。',
  traditional: '你好，世界！繁體中文測試。',
  japanese: 'こんにちは、世界。カタカナと漢字：日本語',
  korean: '안녕하세요, 세계',
  arabic: 'مرحبا بالعالم! الرقم ١٢٣٤٥ و 2026',
  arabicMarks: 'مُحَمَّدٌ كَتَبَ',
  hebrew: 'שלום עולם',
  persianZwnj: 'می‌خواهم',            // zero-width non-joiner
  urdu: 'یہ ایک ٹیسٹ ہے۔',
  hindi: 'नमस्ते दुनिया, क्षत्रिय, श्रीमान्, क्‍ष',   // conjuncts, zero-width joiner
  bengali: 'ওহে বিশ্ব, আমি বাংলা বলি',
  thai: 'สวัสดีชาวโลก',
  emoji: 'Hi 👋🏽 👨‍👩‍👧‍👦 🇩🇪 1️⃣ ❤️',
  astral: '𠮷野家 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 😀',
  decomposed: 'Café über',
  colon: 'Liste: Привет: 你好: مرحبا',
  multiline: 'Zeile 1 Привет\nسطر ٢\n第三行\n  नमस्ते',
};
const names = ['Анна', '王小明', 'أحمد', 'प्रिया', 'Jörg Schröder'];

function exportText(sender) {
  return Object.values(SAMPLES).map((t, i) => `[01.01.26, 10:${String(i).padStart(2, '0')}:00] ${i % 2 ? sender : 'Me'}: ${t}`).join('\n');
}
function fakeBackup() {
  const aep = AccountEntropyPool.generate();
  const dir = mkTmp('sci-scripts-');
  const backupKey = AccountEntropyPool.deriveBackupKey(aep);
  const backupId = crypto.randomBytes(16);
  const mbk = new MessageBackupKey({ backupKey, backupId: new Uint8Array(backupId) });
  const metaKey = Buffer.from(backupKey.deriveLocalBackupMetadataKey());
  const frames = [enc.uint(1, 1), enc.msg(3, [enc.uint(1, 2), enc.uint(2, 3)]), enc.msg(2, [enc.uint(1, 1), enc.msg(5, [])])];
  return { aep, dir, mbk, metaKey, backupId, frames };
}
const textOf = (raw) => {
  const item = parse(parse(raw)[0].v);
  const std = get(item, 11);
  const t = parse(get(parse(std), 2));
  return get(t, 1)?.toString('utf8') ?? '';
};

test('texts in Cyrillic, Chinese, Japanese, Korean, Arabic, Hebrew, Urdu, Hindi, Bengali, Thai, emoji ... survive import and encryption unchanged', () => {
  for (const sender of names) {
    const wa = parseChat(exportText(sender));
    assert.equal(wa.messages.length, Object.keys(SAMPLES).length);
    assert.deepEqual(wa.senders.sort(), ['Me', sender].sort());
    const b = fakeBackup();
    const r = buildFrames(b.frames, { chatId: 2n, selfId: 1n, contactId: 3n }, wa.messages);
    assert.equal(r.stats.text, wa.messages.length);
    // whole way: encrypt the backup and read it back with the key text
    const { dir } = writeSnapshot(b.dir, [...b.frames, ...r.frames], { mbk: b.mbk, metaKey: b.metaKey, backupId: b.backupId });
    const k = deriveKeys(dir, b.aep);
    const back = readFrames(dir, k.mbk).slice(b.frames.length);
    assert.equal(back.length, wa.messages.length);
    back.forEach((raw, i) => assert.equal(textOf(raw), Object.values(SAMPLES)[i], Object.keys(SAMPLES)[i]));
    // importing the same export again finds every message as a duplicate (normalization and direction marks do not matter)
    assert.equal(buildFrames([...b.frames, ...r.frames], { chatId: 2n, selfId: 1n, contactId: 3n }, parseChat(exportText(sender)).messages).frames.length, 0);
  }
});

test('texts with direction marks, a BOM and Windows line breaks are read the same', () => {
  const lrm = '‎', rlm = '‏';
  const text = '﻿' + [`${lrm}[01.01.26, 10:00:00] Анна: ${rlm}مرحبا${lrm}`, `${lrm}[01.01.26, 10:00:05] Me: 你好`].join('\r\n');
  const wa = parseChat(text);
  assert.deepEqual(wa.messages.map((m) => m.text), ['مرحبا', '你好']);
  assert.equal(wa.messages[0].sender, 'Анна');
});

test('formatting works around non-Latin words; positions count UTF-16 units, emoji and rare characters included', () => {
  const f1 = formatWhatsApp('Привет *жирный* и _курсив_ и ~зачёркнутый~');
  assert.equal(f1.text, 'Привет жирный и курсив и зачёркнутый');
  assert.deepEqual(f1.ranges.map((r) => [r.start, r.length]), [[7, 6], [16, 6], [25, 11]]);
  const f2 = formatWhatsApp('مرحبا *عالم* جميل');
  assert.equal(f2.text, 'مرحبا عالم جميل'); assert.deepEqual(f2.ranges.map((r) => [r.start, r.length]), [[6, 4]]);
  const f3 = formatWhatsApp('नमस्ते *दुनिया* ठीक');
  assert.equal(f3.text, 'नमस्ते दुनिया ठीक');
  assert.equal(formatWhatsApp('你好 *世界* 朋友').ranges.length, 1);
  // after an emoji (2 UTF-16 units) and an astral Han character (2 units)
  assert.equal(formatWhatsApp('😀 *x*').ranges[0].start, 3);
  assert.equal(formatWhatsApp('𠮷 *x*').ranges[0].start, 3);
  // inside a word nothing is formatted, whatever the script
  for (const t of ['слово_слово_слово', '你好*世界*你好', 'abc*дефолт*abc']) assert.equal(formatWhatsApp(t).text, t, t);
});

test('names in every script are recognized as the same chat partner', () => {
  assert.deepEqual(nameTokens('Jörg  Schröder²'), ['jorg', 'schroder']);
  assert.deepEqual(nameTokens('Иван Петров'), ['иван', 'петров']);
  assert.deepEqual(nameTokens('王小明'), ['王小明']);
  assert.deepEqual(nameTokens('مُحَمَّد'), nameTokens('محمد'));
  assert.deepEqual(nameTokens('ـمحمدـ'), ['محمد']);          // tatweel
  assert.deepEqual(nameTokens('प्रिया शर्मा'), ['प्रिया', 'शर्मा']); // vowel signs are kept
  assert.deepEqual(nameTokens('ইয়াসমিন'), ['ইয়াসমিন']);
  assert.deepEqual(nameTokens('Anna 💚'), ['anna']);
  assert.deepEqual(nameTokens('☎ 12345'), []);
  const chats = [
    { chatId: 2n, recipient: { type: 'contact', name: 'Иван Петров', e164: null } },
    { chatId: 3n, recipient: { type: 'contact', name: '王小明', e164: null } },
    { chatId: 4n, recipient: { type: 'contact', name: 'أحمد علي', e164: null } },
    { chatId: 5n, recipient: { type: 'contact', name: 'प्रिया शर्मा', e164: null } },
  ];
  const pick = (n) => suggestTarget({ phones: [], names: [n] }, chats);
  assert.equal(pick('Петров Иван').chatId, 2n);
  assert.equal(pick('王小明').chatId, 3n);
  assert.equal(pick('أحمد   علي').chatId, 4n);
  assert.equal(pick('शर्मा प्रिया').chatId, 5n);
  assert.equal(pick('李小红'), null);
  assert.equal(pick('☎ 12345'), null); // a name without letters matches nothing
});

test('phone numbers written with Arabic-Indic, Persian, Devanagari, Bengali or fullwidth digits are understood', () => {
  assert.equal(asciiDigits('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹०१२३४५६७८९০১২৩৪৫৬৭৮৯０１２３４５６７８９'), '0123456789'.repeat(5));
  assert.deepEqual(findPhones('+٩٦٦ ٥٠ ١٢٣ ٤٥٦٧'), ['+966501234567']);
  assert.equal(phoneDigits('+९१ ९८७६५ ४३२१०'), '919876543210');
  assert.equal(phoneDigits('+৮৮ ০১৭১১ ২৩৪৫৬৭'), '8801711234567');
  assert.equal(phoneDigits('0170 1234567'), null);
});

test('attachment file names: other Unicode normalization and path tricks', () => {
  const dir = mkTmp('sci-names-');
  const decomposed = 'Фото-é.jpg', composed = 'Фото-é.jpg';
  fs.writeFileSync(path.join(dir, decomposed), 'x'); fs.writeFileSync(path.join(dir, '文件-ملف-फाइल.txt'), 'x');
  const fsx = openExport(dir);
  // macOS (APFS) finds a file under either spelling and the name it hands back may be the one that was asked for: compare the letters, not the bytes
  const same = (x, y) => x !== null && x.normalize('NFC') === y.normalize('NFC');
  assert.ok(same(fsx.resolve(composed), decomposed));
  assert.ok(fs.existsSync(path.join(dir, fsx.resolve(composed))), 'and the name it gives opens the file');
  assert.equal(fsx.resolve('文件-ملف-फाइल.txt'), '文件-ملف-फाइल.txt');
  assert.equal(fsx.resolve('missing.jpg'), null);
  assert.equal(fsx.resolve('../../etc/passwd'), null);
  assert.ok(same(fsx.resolve(path.join('..', path.basename(dir), decomposed)), decomposed)); // stays inside after resolving
});

test('uploaded ZIP names keep their letters in every script, unsafe characters go', () => {
  assert.equal(safeFileName('WhatsApp Chat - Иван.zip'), 'WhatsApp Chat - Иван.zip');
  assert.equal(safeFileName('WhatsApp Chat - 王小明.zip'), 'WhatsApp Chat - 王小明.zip');
  assert.equal(safeFileName('محادثة واتساب - أحمد.zip'), 'محادثة واتساب - أحمد.zip');
  assert.equal(safeFileName('a/b\\c:d*e?.zip'), 'c_d_e_.zip');
  assert.equal(safeFileName('..'), 'export.zip');
  assert.equal(safeFileName(''), 'export.zip');
  assert.equal(safeFileName('Café.zip'), 'Café.zip');
});

test('ZIP entry names: UTF-8 without the flag (iPhone) is read correctly for every script', () => {
  for (const n of ['Фото.jpg', '照片.jpg', 'صورة.jpg', 'फोटो.jpg', '写真-😀.jpg']) assert.equal(decodeZipName(Buffer.from(n, 'utf8'), 0), n);
});

test('time zone: names are checked, and the same wall-clock time gives different instants in different zones', () => {
  const t = '[15.06.26, 12:00:00] Anna: Hi\n[15.06.26, 12:00:01] Me: Yo';
  const berlin = parseChat(t, { timeZone: 'Europe/Berlin' }).messages[0].ts;
  const tokyo = parseChat(t, { timeZone: 'Asia/Tokyo' }).messages[0].ts;
  const utc = parseChat(t, { timeZone: 'UTC' }).messages[0].ts;
  assert.equal(utc - berlin, 2 * 3600_000);      // CEST = UTC+2 in June
  assert.equal(utc - tokyo, 9 * 3600_000);
  assert.equal(parseChat(t.replace('15.06', '15.01'), { timeZone: 'Europe/Berlin' }).messages[0].ts, Date.UTC(2026, 0, 15, 11, 0, 0)); // CET = UTC+1 in January
  assert.throws(() => parseChat(t, { timeZone: 'Mars/Olympus' }), /Unknown time zone/);
  // half-hour and quarter-hour zones
  assert.equal(Date.UTC(2026, 5, 15, 12) - parseChat(t, { timeZone: 'Asia/Kolkata' }).messages[0].ts, 5.5 * 3600_000);
  assert.equal(Date.UTC(2026, 5, 15, 12) - parseChat(t, { timeZone: 'Asia/Kathmandu' }).messages[0].ts, 5.75 * 3600_000);
});

test('the encryption notice at the top of a one-to-one export is not imported as a message of the other person', () => {
  const t = ['[01.01.26, 09:00:00] Анна: ‎Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt. Niemand außerhalb dieses Chats kann sie lesen.',
    '[01.01.26, 09:00:05] Me: Привет', '[01.01.26, 09:00:10] Анна: Привет!'].join('\n');
  const wa = parseChat(t);
  assert.deepEqual(wa.messages.map((m) => m.kind), ['system', 'text', 'text']);
  assert.equal(wa.me, 'Me'); assert.deepEqual(wa.senders.sort(), ['Me', 'Анна']);
  // a person who really writes such a sentence later in the chat is not affected
  const later = parseChat(['[01.01.26, 09:00:00] Анна: Hi', '[01.01.26, 09:00:05] Me: Hi', '[01.01.26, 09:00:09] Анна: Ende-zu-Ende-verschlüsselt, oder?'].join('\n'));
  assert.deepEqual(later.messages.map((m) => m.kind), ['text', 'text', 'text']);
});
