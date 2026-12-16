// Overall flow: read backup -> insert chat from any source -> write new snapshot -> verify.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deriveKeys, readFrames, summarize, writeSnapshot, validateMain } from './backup.js';
import { buildFrames } from './importer.js';
import { createAttachmentFactory, indexEntry } from './media.js';
import { verifySnapshot } from './verify.js';
import { extractZip } from './zip.js';
import { detectSource } from './sources/index.js';

/** Hard-link media files (files/) into the output, copy if linking is not possible. */
function mirrorFiles(srcFilesDir, dstFilesDir) {
  if (!fs.existsSync(srcFilesDir)) return 0;
  let n = 0;
  for (const d of fs.readdirSync(srcFilesDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    fs.mkdirSync(path.join(dstFilesDir, d.name), { recursive: true });
    for (const f of fs.readdirSync(path.join(srcFilesDir, d.name))) {
      const src = path.join(srcFilesDir, d.name, f), dst = path.join(dstFilesDir, d.name, f);
      if (fs.existsSync(dst)) continue;
      try { fs.linkSync(src, dst); } catch { fs.copyFileSync(src, dst); }
      n++;
    }
  }
  return n;
}

/**
 * Turn a chosen export (ZIP or folder) into a readable folder and detect its source.
 * Call `cleanup()` when done - it removes the temporary extraction folder, if any.
 */
export async function prepareExport(exportPath, sourceId = 'auto') {
  const abs = path.resolve(exportPath);
  let tmp = null, root = abs;
  if (abs.toLowerCase().endsWith('.zip')) {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-chat-importer-'));
    await extractZip(abs, tmp);
    root = tmp;
  }
  try {
    const { source, dir } = detectSource(root, sourceId);
    return { source, dir, cleanup: () => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); } };
  } catch (e) {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

export function inspectBackup(snapshotDir, shownKey) {
  const k = deriveKeys(snapshotDir, shownKey);
  const frames = readFrames(snapshotDir, k.mbk);
  return { k, frames, summary: summarize(frames) };
}

/**
 * @param {{snapshotDir: string, key: string, exportDir: string, source: object, outDir: string,
 *          chatId: bigint, me?: string, timeZone?: string, stickers?: 'sticker'|'image'}} o
 */
export async function importChat(o) {
  const { k, frames, summary } = inspectBackup(o.snapshotDir, o.key);
  const chat = summary.chats.find((c) => c.chatId === o.chatId);
  if (!chat) throw new Error(`Chat ${o.chatId} not found in the backup`);
  if (chat.recipient?.type === 'group') throw new Error('Group chats are not supported yet.');

  const loaded = o.source.load(o.exportDir, { timeZone: o.timeZone ?? 'Europe/Berlin', me: o.me ?? null });
  if (!loaded.me) throw new Error('Could not tell which sender is "me" (pass `me`).');
  const media = createAttachmentFactory(o.exportDir, { stickers: o.stickers ?? 'sticker' });
  const target = { chatId: chat.chatId, selfId: summary.selfId, contactId: chat.recipientId };
  const { frames: added, stats } = buildFrames(frames, target, loaded.messages, media.body);

  // Output goes to its own folder; the originals stay untouched.
  const parent = path.dirname(o.snapshotDir);
  const outParent = path.join(o.outDir, 'SignalBackups');
  fs.mkdirSync(outParent, { recursive: true });
  const linked = mirrorFiles(path.join(parent, 'files'), path.join(outParent, 'files'));
  for (const { name, blob } of media.blobs) {
    const d = path.join(outParent, 'files', name.slice(0, 2));
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, name), blob);
  }
  const oldIndex = fs.existsSync(path.join(o.snapshotDir, 'files')) ? fs.readFileSync(path.join(o.snapshotDir, 'files')) : Buffer.alloc(0);
  const filesIndex = Buffer.concat([oldIndex, ...media.blobs.map((b) => indexEntry(b.name))]);
  const out = writeSnapshot(outParent, [...frames, ...added], { mbk: k.mbk, metaKey: k.metaKey, backupId: k.backupId, filesIndex });
  const validation = await validateMain(out.main, k.mbk);
  const verification = verifySnapshot(out.dir, o.key);
  return { source: o.source.id, stats, validation, verification, warnings: [...loaded.warnings, ...media.warnings], outSnapshot: out.dir, linkedMedia: linked, newMedia: media.blobs.length };
}
