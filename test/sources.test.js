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
  assert.equal(detectSource(b).dir, path.join(b, 'inner'));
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
