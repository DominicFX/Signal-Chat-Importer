// Overall flow: read backup -> insert chat from any source -> write new snapshot -> verify.
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.js';
import { deriveKeys, newKeys, readFrames, summarize, writeSnapshot } from './backup.js';
import { buildFrames, createContactChat, phoneDigits } from './importer.js';
import { mergeChats } from './merge.js';
import { removeChats } from './remove.js';
import { createAttachmentFactory, createDryRunFactory, indexEntry } from './media.js';
import { verifySnapshot } from './verify.js';
import { ZipFS, openExport } from './zipfs.js';
import { detectSource } from './sources/index.js';

/**
 * Carry the media files (files/) of the existing backup over into the output as private copies (mode 0600).
 * Hard links are not used: they would share the permissions of the original files and tie the output to them.
 */
function mirrorFiles(srcFilesDir, dstFilesDir, skip = null) {
  if (!fs.existsSync(srcFilesDir)) return 0;
  let n = 0;
  for (const d of fs.readdirSync(srcFilesDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    fs.mkdirSync(path.join(dstFilesDir, d.name), { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(path.join(srcFilesDir, d.name))) {
      if (skip?.has(f)) continue; // media of removed chats stays out of the new backup
      const src = path.join(srcFilesDir, d.name, f), dst = path.join(dstFilesDir, d.name, f);
      if (fs.existsSync(dst)) continue;
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE);
      fs.chmodSync(dst, 0o600);
      n++;
    }
  }
  return n;
}

/**
 * Open a chosen export (ZIP, ZIP held in memory, or folder) and detect its source. Nothing is extracted to disk:
 * the chat and its attachments are read in place (see zipfs.js). `dir` is the export file system to pass on.
 * Call `cleanup()` when done - it closes the file and forgets any export password keys.
 * @param {string|{buffer: Buffer}|{zipSource: object}} exportPath a path, `{ buffer }` for a ZIP held in memory, or `{ zipSource }` for any random-access byte source
 */
export async function prepareExport(exportPath, sourceId = 'auto') {
  const root = exportPath?.zipSource ? ZipFS.fromSource(exportPath.zipSource) : exportPath?.buffer ? ZipFS.fromBuffer(exportPath.buffer) : openExport(exportPath);
  try {
    const { source, dir } = detectSource(root, sourceId);
    // `dir` may be a wrapper around the ZIP (a protected export holding its keys): lock it too, so no key outlives the export
    return { source, dir, cleanup: () => { if (dir && dir !== root) dir.close?.(); root.close(); } };
  } catch (e) {
    root.close();
    throw e;
  }
}

export function inspectBackup(snapshotDir, shownKey) {
  const k = deriveKeys(snapshotDir, shownKey);
  const frames = readFrames(snapshotDir, k.mbk);
  return { k, frames, summary: summarize(frames) };
}

const sumStats = (a, b) => { for (const k of Object.keys(b)) a[k] = (a[k] ?? 0) + b[k]; return a; };

/**
 * Import one or more chats in one go. All chats end up in ONE new snapshot; the original backup stays untouched.
 *
 * @param {object} o
 * @param {string} o.snapshotDir  newest snapshot of the original backup
 * @param {string} o.key          recovery key as shown in Signal
 * @param {{k: object, frames: Buffer[]}} [o.session]  already-read backup (skips reading it again)
 * @param {object[]} o.jobs       { label, exportDir, source, me?, timeZone?, stickers?, content? (kinds to leave out, see content.js), loaded?,
 *                                  target: {mode:'existing', chatId} | {mode:'new', name, phone} }
 * @param {{from: bigint, into: bigint}[]} [o.merges]  one-to-one chats to merge after the imports: the messages of `from` move into `into`
 * @param {bigint[]} [o.removals]  chats to remove after the imports and merges (with their messages and media; used by the debug page)
 * @param {string} [o.rekey]  write the new backup under this NEW recovery key (the original keeps its key)
 * @param {string|null} o.outDir  where to write; null = preview only (nothing is written or encrypted)
 * @param {Function|null} [o.validate]  checks the written `main` file (default: libsignal's validator, which needs Node);
 *                                 null = do not validate (the browser version, which has no native libsignal)
 * @param {Function|null} [o.stashStream]  browser version: returns a writer for one big new attachment (encrypted piece by piece), or null
 * @param {Function|null} [o.stash]  browser version: takes the encrypted bytes of a new attachment and returns a stand-in that lives outside the memory
 * @param {boolean} [o.verifyNewOnly]  only decrypt the NEW attachments again (default: all of them, old ones included)
 */
export async function runJobs(o) {
  const dryRun = !o.outDir;
  const log = (text) => { try { o.log?.(text); } catch { /* logging never breaks an import */ } }; // counts and stages only, never names or message text
  log(`${dryRun ? 'preview' : 'import'}: ${o.jobs.length} export(s), ${(o.merges ?? []).length} merge(s), ${(o.removals ?? []).length} removal(s)${o.rekey ? ', new key' : ''}`);
  const { k, frames } = o.session ?? inspectBackup(o.snapshotDir, o.key);
  const working = [...frames];
  let summary = summarize(working);
  const blobs = [], warnings = [], results = [];
  const total = {};
  const createdByPhone = new Map(); // phone digits -> chat created earlier in this run (several exports of one chat)

  for (const job of o.jobs) {
    const res = { label: job.label, ok: false };
    results.push(res);
    try {
      const loaded = job.loaded ?? job.source.load(job.exportDir, { timeZone: job.timeZone ?? 'Europe/Berlin', me: job.me ?? null, password: job.password ?? null });
      log(`job ${results.length}/${o.jobs.length}: export read, ${loaded.messages.length} messages`);
      if (!loaded.me) throw new UserError('noMe');
      let chat;
      if (loaded.isGroup && job.target.mode !== 'existing') throw new UserError('newGroup');
      if (job.target.mode === 'existing') {
        chat = summary.chats.find((c) => c.chatId === BigInt(job.target.chatId));
        if (!chat) throw new UserError('chatMissing');
        if (chat.recipient?.type === 'group' && !loaded.isGroup) throw new UserError('groupForOneToOne');
        if (chat.recipient?.type !== 'group' && loaded.isGroup) throw new UserError('oneToOneForGroup');
      } else {
        const digits = phoneDigits(job.target.phone);
        const earlier = digits && createdByPhone.get(digits);
        if (earlier) { // another export of the same chat already created it: merge into that chat
          chat = summary.chats.find((c) => c.chatId === earlier);
          res.mergedIntoNewChat = true;
        } else {
          const dup = digits && summary.chats.find((c) => c.recipient?.e164 === `+${digits}`);
          if (dup) throw new UserError('numberExists', { digits, name: dup.recipient.name });
          const made = createContactChat(working, { name: job.target.name, phone: job.target.phone });
          summary = summarize(working);
          chat = summary.chats.find((c) => c.chatId === made.chatId);
          createdByPhone.set(digits, made.chatId);
          res.createdChat = { name: job.target.name, phone: `+${digits}` };
        }
      }
      const media = dryRun ? createDryRunFactory(job.exportDir) : createAttachmentFactory(job.exportDir, { stickers: job.stickers ?? 'sticker', convertVoice: job.convertVoice ?? o.convertVoice ?? true, scratchDir: o.scratchDir ?? null, stash: o.stash ?? null, stashStream: o.stashStream ?? null, log });
      const target = { chatId: chat.chatId, selfId: summary.selfId, contactId: chat.recipientId };
      if (chat.recipient?.type === 'group') {
        // Every sender of the export (except you) must be matched with a member of the Signal group.
        const mapping = job.target.mapping ?? {};
        const members = chat.recipient.members ?? [];
        const authors = new Map();
        for (const sender of loaded.senders.filter((n) => n !== loaded.me)) {
          const id = mapping[sender] ? BigInt(mapping[sender]) : null;
          if (id === null || !members.some((m) => m.id === id)) throw new UserError('chooseMember', { sender: sender.replace(/[\u200e\u200f\u2800]/g, '') || '(no name)' });
          authors.set(sender, id);
        }
        if (!members.length) throw new UserError('noMembers');
        target.group = { members: members.map((m) => m.id), authors };
      }
      const { frames: added, stats } = buildFrames(working, target, loaded.messages, media.body, { content: job.content });
      working.push(...added);
      blobs.push(...media.blobs);
      log(`job ${results.length}/${o.jobs.length}: ${added.length} frames built, ${media.blobs.length} media files, stats ${JSON.stringify(stats)}`);
      warnings.push(...loaded.warnings, ...media.warnings);
      Object.assign(res, { ok: true, stats, targetName: chat.recipient?.name });
      sumStats(total, stats);
    } catch (e) {
      res.error = e.message; res.code = e.code; res.params = e.params;
      if (!(e instanceof UserError)) res.stack = e.stack; // an unexpected error: keep where it happened (shown in the debug report)
      log(`job ${results.length}/${o.jobs.length}: FAILED ${e.code ?? e.name}`);
    }
  }
  // Merging two chats of one person (after the imports, so a chat that was just filled can be merged too)
  const merges = [];
  for (const m of o.merges ?? []) {
    const r = { from: m.from, into: m.into, ok: false };
    merges.push(r);
    try {
      const done = mergeChats(working, summarize(working), m);
      working.splice(0, working.length, ...done.frames);
      Object.assign(r, { ok: true, moved: done.moved, duplicates: done.duplicates, fromName: done.fromName, intoName: done.intoName });
    } catch (e) { r.error = e.message; r.code = e.code; r.params = e.params; }
  }
  // Removing whole chats (last, so what was imported or merged into a chat that is removed goes with it)
  let removal = null, dropMedia = null;
  if (o.removals?.length) {
    removal = { ok: false, chats: o.removals.length };
    try {
      const targets = new Set(o.jobs.filter((j) => j.target.mode === 'existing').map((j) => j.target.chatId));
      const intoOrFrom = new Set([...targets, ...(o.merges ?? []).map((m) => m.into)]);
      if (o.removals.some((id) => intoOrFrom.has(id))) throw new UserError('removeTargetUsed');
      const done = removeChats(working, summarize(working), o.removals);
      working.splice(0, working.length, ...done.frames); dropMedia = done.dropMedia;
      Object.assign(removal, { ok: true, chats: done.chats, messages: done.messages, media: done.dropMedia.size });
    } catch (e) { removal.error = e.message; removal.code = e.code; removal.params = e.params; }
  }
  let newKey = null;
  if (o.rekey) { try { newKey = newKeys(o.rekey); } catch (e) { removal = removal ?? { ok: true }; Object.assign(removal, { ok: false, error: e.message, code: e.code, params: e.params }); } }
  const out = { results, merges, removal, rekeyed: !!newKey, total, warnings: [...new Set(warnings)] };
  if (dryRun) return out;
  if (results.some((r) => !r.ok) || merges.some((r) => !r.ok) || (removal && !removal.ok)) return { ...out, aborted: true }; // one failure: nothing is written
  if (!results.some((r) => r.ok) && !merges.some((r) => r.ok) && !removal && !newKey) return out;

  log(`write: ${working.length} frames, ${blobs.length} new media files`);
  // Output goes to its own folder; the originals stay untouched.
  const parent = path.dirname(o.snapshotDir);
  const outParent = path.join(o.outDir, 'SignalBackups');
  fs.mkdirSync(outParent, { recursive: true, mode: 0o700 });
  out.linkedMedia = mirrorFiles(path.join(parent, 'files'), path.join(outParent, 'files'), dropMedia);
  for (const { name, blob } of blobs) {
    const d = path.join(outParent, 'files', name.slice(0, 2));
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(d, name), blob, { mode: 0o600 });
  }
  log('write: media files copied, writing the snapshot');
  const oldIndex = fs.existsSync(path.join(o.snapshotDir, 'files')) ? fs.readFileSync(path.join(o.snapshotDir, 'files')) : Buffer.alloc(0);
  const keptIndex = !dropMedia?.size ? oldIndex : Buffer.concat(Array.from({ length: Math.floor(oldIndex.length / 67) }, (_, i) => oldIndex.subarray(i * 67, i * 67 + 67)).filter((e) => !dropMedia.has(e.subarray(3).toString('ascii'))));
  const filesIndex = Buffer.concat([keptIndex, ...blobs.map((b) => indexEntry(b.name))]);
  const kOut = newKey ?? k; // under a new recovery key the keys of the new backup differ
  const written = writeSnapshot(outParent, working, { mbk: kOut.mbk, metaKey: kOut.metaKey, backupId: kOut.backupId, filesIndex });
  log('write: snapshot written');
  const validate = o.validate === undefined ? (await import('./validate.js')).validateMain : o.validate;
  out.validation = validate ? await validate(written.main, kOut) : { ok: null, skipped: true, error: null, unknownFields: [] };
  log('verify: start');
  out.verification = verifySnapshot(written.dir, kOut, { only: o.verifyNewOnly ? new Set(blobs.map((b) => b.name)) : null });
  log(`verify: checked ${out.verification.checkedAttachments}, not stored ${out.verification.notStored}, problems ${out.verification.problems.length}`);
  out.outSnapshot = written.dir;
  out.newMedia = blobs.length;
  return out;
}

/** Single-chat import (used by the command line). */
export async function importChat(o) {
  const r = await runJobs({
    snapshotDir: o.snapshotDir, key: o.key, outDir: o.outDir, convertVoice: o.convertVoice, scratchDir: o.scratchDir,
    jobs: [{ label: 'chat', exportDir: o.exportDir, source: o.source, me: o.me, timeZone: o.timeZone, stickers: o.stickers, content: o.content, password: o.password, target: { mode: 'existing', chatId: o.chatId } }],
  });
  if (r.results[0].error) throw new Error(r.results[0].error);
  return { source: o.source.id, stats: r.results[0].stats, validation: r.validation, verification: r.verification, warnings: r.warnings, outSnapshot: r.outSnapshot, linkedMedia: r.linkedMedia, newMedia: r.newMedia };
}
