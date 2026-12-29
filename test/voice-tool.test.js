import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { installVoiceTool, voiceToolPath, voiceToolFile, VOICE_TOOL } from '../src/voice-tool.js';
import { createApi } from '../src/api.js';
import { mkTmp } from './helpers/tmp.js';

const program = Buffer.from('#!/bin/sh\nexit 0\n');
const gz = zlib.gzipSync(program);
const file = { sha256: crypto.createHash('sha256').update(gz).digest('hex'), size: gz.length };
const serve = (bytes, status = 200) => async () => new Response(bytes, { status });

test('voice add-on: every system the desktop app is built for has a pinned download', () => {
  for (const k of ['win32-x64', 'darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64']) assert.match(VOICE_TOOL.files[k].sha256, /^[0-9a-f]{64}$/);
  assert.strictEqual(voiceToolFile('sunos', 'x64'), null);
});

test('voice add-on: installs exactly the expected file', async () => {
  const dir = mkTmp('tool-');
  const got = await installVoiceTool({ dir, file, fetch: serve(gz) });
  assert.strictEqual(got, voiceToolPath(dir));
  assert.deepStrictEqual(fs.readFileSync(got), program);
  assert.deepStrictEqual(fs.readdirSync(dir), [path.basename(got)]);
});

test('voice add-on: a changed, too large or missing file is not installed', async () => {
  const dir = mkTmp('tool-');
  const other = zlib.gzipSync(Buffer.from('#!/bin/sh\nexit 1\n'));
  await assert.rejects(installVoiceTool({ dir, file: { ...file, size: other.length }, fetch: serve(other) }), { code: 'voiceToolChecksum' });
  await assert.rejects(installVoiceTool({ dir, file: { ...file, size: 4 }, fetch: serve(gz) }), { code: 'voiceToolDownload' });
  await assert.rejects(installVoiceTool({ dir, file, fetch: serve('no', 404) }), { code: 'voiceToolDownload' });
  await assert.rejects(installVoiceTool({ dir, file: null }), { code: 'voiceToolNone' });
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('voice add-on: offered only where nothing can convert', async () => {
  const dir = mkTmp('tool-');
  const builtin = createApi({ voiceConverter: async () => null, voiceTool: { dir, file } });
  assert.deepStrictEqual(await builtin.call('/api/voice', {}), { canConvert: true, builtin: true, install: null });
  const browser = createApi({ voiceConverter: async () => null, voiceSupport: async () => false });
  assert.deepStrictEqual(await browser.call('/api/voice', {}), { canConvert: false, builtin: false, install: null });
  await assert.rejects(browser.call('/api/voice/install', {}), { code: 'voiceToolNone' });
  builtin.destroy(); browser.destroy();
});
