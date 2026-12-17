import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { prepareExport } from '../src/pipeline.js';
import { describeExport } from '../src/exports.js';
import { TextFS, openSourceExport, ZipFS } from '../src/zipfs.js';
import { titleFromFileName } from '../src/matching.js';
import { zipSync } from 'fflate';
import { mkTmp } from './helpers/tmp.js';

// Everything is invented. A chat that was exported "without media" is a single .txt file, not a ZIP.
const LINES = ['[01.02.26, 10:00:00] Anna: Hallo', '[01.02.26, 10:01:00] ⠀: Hi Anna', '[01.02.26, 10:02:00] Anna: Wie geht es dir?'].join('\n') + '\n';
const sourceOf = (buf) => ({ size: buf.length, read: (off, len) => buf.subarray(off, off + len), close() {} });

test('a single chat .txt file is an export (any file name), and the title comes from the file name', async () => {
  const dir = mkTmp('txt-');
  const file = path.join(dir, 'WhatsApp Chat mit Anna Meier.txt');
  fs.writeFileSync(file, LINES);
  const prep = await prepareExport(file);
  try {
    assert.equal(prep.source.id, 'whatsapp');
    const { info } = describeExport(prep.source, prep.dir, path.basename(file), { timeZone: 'UTC' });
    assert.equal(info.title, 'Anna');   // the partner of the 1:1 chat, as for a ZIP
    assert.equal(info.counts.text, 3);
  } finally { prep.cleanup(); }
  assert.equal(titleFromFileName('WhatsApp Chat mit Anna Meier.txt'), 'Anna Meier');
});

test('a chosen file is told apart by its first bytes: a ZIP is a ZIP, anything else is a chat text', () => {
  const zip = Buffer.from(zipSync({ '_chat.txt': Buffer.from(LINES) }));
  assert.ok(openSourceExport(sourceOf(zip)) instanceof ZipFS);
  const text = openSourceExport(sourceOf(Buffer.from(LINES)));
  assert.ok(text instanceof TextFS);
  assert.deepEqual(text.names(), ['_chat.txt']); assert.equal(text.has('_chat.txt'), true); assert.equal(text.has('other.jpg'), false);
  assert.equal(text.readText('_chat.txt'), LINES); assert.equal(text.sizeOf('_chat.txt'), Buffer.byteLength(LINES));
  const pieces = []; text.stream('_chat.txt', (p) => pieces.push(Buffer.from(p)), 16);
  assert.equal(Buffer.concat(pieces).toString('utf8'), LINES);
  assert.ok(openSourceExport(sourceOf(Buffer.alloc(0))) instanceof TextFS); // an empty file is not a crash here (the source finds no chat)
});

test('a text file that is no chat is refused with an error, not guessed', async () => {
  const dir = mkTmp('txt-');
  const file = path.join(dir, 'notes.txt'); fs.writeFileSync(file, 'just some words\n');
  await assert.rejects(() => prepareExport(file).then((p) => describeExport(p.source, p.dir, 'notes.txt', {})), /./);
});
