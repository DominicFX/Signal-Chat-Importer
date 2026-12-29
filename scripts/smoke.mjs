// Starts a packaged app once and checks it: node scripts/smoke.mjs [folder that electron-builder wrote to, default dist-app]
// The app is copied away from the project first: inside it, a library that was forgotten in the package would still be found.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';

const dist = path.resolve(process.argv[2] ?? 'dist-app');
const NAME = 'Signal Chat Importer';
const layout = {
  win32: { folder: 'win-unpacked', program: `${NAME}.exe` },
  darwin: { folder: process.arch === 'arm64' ? 'mac-arm64' : 'mac', program: `${NAME}.app/Contents/MacOS/${NAME}` },
  linux: { folder: process.arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked', program: 'signal-chat-importer' },
}[process.platform];
const away = fs.mkdtempSync(path.join(os.tmpdir(), 'sci-app-'));
fs.cpSync(path.join(dist, layout.folder), away, { recursive: true, verbatimSymlinks: true });
const program = path.join(away, layout.program);
const args = process.platform === 'linux' ? ['--no-sandbox'] : []; // build machines do not allow the sandbox of an unpacked app
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sci-check-')), out = path.join(tmp, 'result.json'), audio = path.join(tmp, 'voice.ogg');
let ff = 'ffmpeg'; try { const p = createRequire(import.meta.url)('ffmpeg-static'); if (fs.existsSync(p)) ff = p; } catch { /* use the one on the PATH */ }
const made = spawnSync(ff, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-ac', '1', '-c:a', 'libopus', audio], { stdio: 'inherit' }).status === 0;
const run = spawnSync(program, args, { stdio: 'inherit', timeout: 180_000, env: { ...process.env, SCI_SMOKE: out, SCI_SMOKE_INSTALL: '1', ...(made ? { SCI_SMOKE_AUDIO: audio } : {}) } });
const result = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
console.log('result:', JSON.stringify(result), 'exit:', run.status);
fs.rmSync(tmp, { recursive: true, force: true });
try { fs.rmSync(away, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
if (!result?.page || result.error || run.status !== 0) process.exit(1);
if (!result.builtinVoice) console.log('::notice::No built-in AAC encoder on this system: the app offers the add-on.');
else if (made && !result.converted?.m4a) { console.log('::error::The built-in encoder is there but the conversion failed.'); process.exit(1); }
if (!result.addon) { console.log('::error::The voice add-on does not start on this system.'); process.exit(1); }
