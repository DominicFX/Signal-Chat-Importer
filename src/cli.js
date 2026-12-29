#!/usr/bin/env node
// Command line. The recovery key is never taken as an argument (it would end up in your shell history and in the
// process list). Give it by typing it when asked (not echoed), through the SIGNAL_KEY environment variable (removed
// from this process' environment right after reading), or with --key-file=<file> (keep that file private).
import fs from 'node:fs';
import path from 'node:path';
import { findSnapshots } from './zip.js';
import { inspectBackup, importChat, prepareExport } from './pipeline.js';
import { SOURCES } from './sources/index.js';
import { CONTENT_KINDS } from './content.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.join('=') || true]; }));
const usage = `Usage:
  node src/cli.js list   --backup=<folder>
  node src/cli.js import --backup=<folder> --export=<export.zip|folder> --chat=<chat id> --out=<output folder>
                         [--source=auto|${SOURCES.map((s) => s.id).join('|')}] [--me="Name"] [--tz=Europe/Berlin] [--stickers=sticker|image]
                         [--no-voice] [--work-dir=<folder>] [--skip=<kinds>] [--update]
The recovery key is asked for (not echoed). Instead: SIGNAL_KEY=... in the environment, or --key-file=<file>.
A password-protected Telegram export asks for its password the same way (EXPORT_PASSWORD=... or --export-password-file=<file>).
--skip          leave out kinds of content, e.g. --skip=video,audio (text, calls, image, video, audio, sticker, file); import them in a later run
--update        also correct messages that are already in the chat (older imports read differently now); keeps reactions and read state
--no-voice      keep voice messages as Ogg/Opus: then no plain working file is written at all
--work-dir      folder for the short-lived working file of the voice conversion (default: RAM disk if there is one, else the system temp folder)`;

/** Reads a secret without echoing it to the terminal. */
function askHidden(question, hint = 'No recovery key given (use SIGNAL_KEY or --key-file, or run in a terminal).') {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    if (!input.isTTY) return reject(new Error(hint));
    process.stdout.write(question);
    input.setRawMode(true); input.resume(); input.setEncoding('utf8');
    let value = '';
    const done = (fn, v) => { input.setRawMode(false); input.pause(); input.off('data', onData); process.stdout.write('\n'); fn(v); };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(resolve, value.trim());
        if (ch === '\u0003') return done(reject, new Error('Cancelled.'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1); else value += ch;
      }
    };
    input.on('data', onData);
  });
}
async function getKey() {
  const fromEnv = process.env.SIGNAL_KEY;
  delete process.env.SIGNAL_KEY; // no other program started from here should inherit it
  if (opt['key-file']) return fs.readFileSync(String(opt['key-file']), 'utf8').trim();
  return fromEnv || askHidden('Signal recovery key (not shown): ');
}

/** The password of a protected export: only asked for when the export needs one. */
async function getExportPassword() {
  const fromEnv = process.env.EXPORT_PASSWORD;
  delete process.env.EXPORT_PASSWORD;
  if (opt['export-password-file']) return fs.readFileSync(String(opt['export-password-file']), 'utf8').trim();
  return fromEnv || askHidden('Password of the export (not shown): ', 'This export is password protected (use EXPORT_PASSWORD or --export-password-file, or run in a terminal).');
}

/** Options that need a value (--chat=2). Without one the parser says `true`, which once became chat 1 (Note to Self) through BigInt(true). */
const VALUE_OPTIONS = ['backup', 'export', 'chat', 'out', 'source', 'me', 'tz', 'stickers', 'skip', 'work-dir', 'key-file', 'export-password-file'];
function checkArgs() {
  for (const k of VALUE_OPTIONS) if (opt[k] === true) throw new Error(`--${k} needs a value (--${k}=...).`);
  if (opt.chat !== undefined && !/^\d+$/.test(String(opt.chat))) throw new Error(`--chat must be a chat number as printed by "list" (got "${opt.chat}").`);
  if (opt.backup !== undefined) {
    const b = path.resolve(String(opt.backup));
    if (!fs.existsSync(b)) throw new Error(`Backup folder not found: ${b}`);
    if (!fs.statSync(b).isDirectory()) throw new Error(`Not a folder: ${b} (give the SignalBackups folder).`);
  }
  if (cmd === 'import' && opt.export !== undefined && !fs.existsSync(path.resolve(String(opt.export)))) throw new Error(`Export not found: ${path.resolve(String(opt.export))}`);
  for (const k of ['key-file', 'export-password-file']) if (opt[k] !== undefined && !fs.existsSync(path.resolve(String(opt[k])))) throw new Error(`File not found (--${k}): ${path.resolve(String(opt[k]))}`);
  if (opt['work-dir'] !== undefined && !fs.existsSync(path.resolve(String(opt['work-dir'])))) throw new Error(`Working folder not found (--work-dir): ${path.resolve(String(opt['work-dir']))}`);
}

async function main() {
  if (!opt.backup || !['list', 'import'].includes(cmd)) { console.log(usage); process.exit(1); }
  checkArgs();
  const key = await getKey();
  const snaps = findSnapshots(path.resolve(opt.backup));
  if (!snaps.length) throw new Error('No Signal backup (folder with main + metadata) found.');
  const snap = snaps[snaps.length - 1];
  if (cmd === 'list') {
    const { summary } = inspectBackup(snap, key);
    for (const c of summary.chats) console.log(`Chat ${c.chatId}: ${c.recipient?.name} (${c.recipient?.type}), ${c.messageCount} messages`);
    return;
  }
  if (!opt.export || !opt.chat || !opt.out) { console.log(usage); process.exit(1); }
  const prep = await prepareExport(opt.export, opt.source === true ? 'auto' : opt.source ?? 'auto');
  try {
    let password = null;
    if (prep.dir.encrypted) {
      for (let tries = 0; ; tries++) {
        password = await getExportPassword();
        try { prep.source.load(prep.dir, { password, fileName: path.basename(opt.export) }); break; } catch (e) {
          if (e.code !== 'exportPasswordWrong' || tries >= 2 || !process.stdin.isTTY || opt['export-password-file']) throw e;
          console.log(e.message);
        }
      }
    }
    const content = {};
    if (opt.skip !== undefined) {
      for (const k of String(opt.skip === true ? '' : opt.skip).split(',').map((x) => x.trim()).filter(Boolean)) {
        if (!CONTENT_KINDS.includes(k)) throw new Error(`--skip: unknown kind "${k}" (use: ${CONTENT_KINDS.join(', ')})`);
        content[k] = false;
      }
    }
    const r = await importChat({
      content, update: !!opt.update,
      snapshotDir: snap, key, exportDir: prep.dir, source: prep.source, fileName: path.basename(opt.export), outDir: path.resolve(opt.out), chatId: BigInt(opt.chat),
      me: opt.me === true ? undefined : opt.me, timeZone: opt.tz === true ? undefined : opt.tz, stickers: opt.stickers === true ? undefined : opt.stickers,
      password, convertVoice: !opt['no-voice'], scratchDir: opt['work-dir'] === undefined || opt['work-dir'] === true ? null : path.resolve(String(opt['work-dir'])),
    });
    console.log(JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
    if (r.validation.ok === false || r.verification.problems.length) process.exit(2);
  } finally { prep.cleanup(); }
}
main().catch((e) => { console.error('Error:', e.message); process.exit(1); });
