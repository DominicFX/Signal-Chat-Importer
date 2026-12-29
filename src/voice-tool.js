// The add-on for voice messages: where the system has no AAC encoder of its own, the desktop app can fetch ffmpeg when the
// user asks for it. ffmpeg is NOT part of this program (it is GPL-3.0-or-later software, run as a separate program); the user
// gets it from its publisher, and only the exact files listed here are accepted (SHA-256).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { UserError } from './errors.js';

export const VOICE_TOOL = {
  name: 'ffmpeg',
  source: 'https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1',
  license: 'GPL-3.0-or-later',
  base: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/',
  files: { // checksums of the downloaded .gz files
    'linux-x64': { sha256: 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa', size: 29354986 },
    'linux-arm64': { sha256: '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0', size: 25568691 },
    'win32-x64': { sha256: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77', size: 29581307 },
    'darwin-x64': { sha256: '929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106', size: 25296431 },
    'darwin-arm64': { sha256: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa', size: 19246198 },
  },
};

export const voiceToolFile = (platform = process.platform, arch = process.arch) => VOICE_TOOL.files[`${platform}-${arch}`] ?? null;
export const voiceToolPath = (dir, platform = process.platform) => path.join(dir, platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

/** Downloads, checks and unpacks ffmpeg into `dir`. Returns the path of the program; on any problem nothing is left behind. */
export async function installVoiceTool({ dir, fetch = globalThis.fetch, platform = process.platform, arch = process.arch, file = voiceToolFile(platform, arch) }) {
  if (!file) throw new UserError('voiceToolNone');
  let gz;
  try {
    const res = await fetch(`${VOICE_TOOL.base}ffmpeg-${platform}-${arch}.gz`, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parts = []; let n = 0;
    for await (const chunk of res.body) { n += chunk.length; if (n > file.size) throw new Error('too large'); parts.push(Buffer.from(chunk)); }
    gz = Buffer.concat(parts);
  } catch { throw new UserError('voiceToolDownload'); }
  if (crypto.createHash('sha256').update(gz).digest('hex') !== file.sha256) throw new UserError('voiceToolChecksum');
  fs.mkdirSync(dir, { recursive: true });
  const target = voiceToolPath(dir, platform), tmp = `${target}.part`;
  try {
    fs.writeFileSync(tmp, zlib.gunzipSync(gz), { mode: 0o755 });
    fs.renameSync(tmp, target);
  } finally { fs.rmSync(tmp, { force: true }); }
  return target;
}
