#!/usr/bin/env node
// Command line. Pass the recovery key via the SIGNAL_KEY environment variable
// (not as an argument, otherwise it ends up in your shell history).
import path from 'node:path';
import { findSnapshots } from './zip.js';
import { inspectBackup, importChat, prepareExport } from './pipeline.js';
import { SOURCES } from './sources/index.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.join('=') || true]; }));
const key = process.env.SIGNAL_KEY;
const usage = `Usage:
  SIGNAL_KEY="..." node src/cli.js list   --backup=<folder>
  SIGNAL_KEY="..." node src/cli.js import --backup=<folder> --export=<export.zip|folder> --chat=<chat id> --out=<output folder>
                                          [--source=auto|${SOURCES.map((s) => s.id).join('|')}] [--me="Name"] [--tz=Europe/Berlin] [--stickers=sticker|image]`;

async function main() {
  if (!key || !opt.backup || !['list', 'import'].includes(cmd)) { console.log(usage); process.exit(1); }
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
    const r = await importChat({
      snapshotDir: snap, key, exportDir: prep.dir, source: prep.source, outDir: path.resolve(opt.out), chatId: BigInt(opt.chat),
      me: opt.me === true ? undefined : opt.me, timeZone: opt.tz === true ? undefined : opt.tz, stickers: opt.stickers === true ? undefined : opt.stickers,
    });
    console.log(JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
    if (!r.validation.ok || r.verification.problems.length) process.exit(2);
  } finally { prep.cleanup(); }
}
main().catch((e) => { console.error('Error:', e.message); process.exit(1); });
