// Overall flow: read backup -> insert chat from any source -> write new snapshot -> verify.
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.js';
import { deriveKeys, newKeys, readFrames, summarize, writeSnapshot } from './backup.js';
import { buildFrames, createContactChat, existingItems, phoneDigits, sortChatItems } from './importer.js';
import { mergeChats } from './merge.js';
import { removeChats } from './remove.js';
import { mergeTwins } from './twins.js';
import { isLeftOut } from './content.js';
import { createAttachmentFactory, createDryRunFactory, indexEntry } from './media.js';
import { verifySnapshot } from './verify.js';
import { checkOutFolder } from './outfolder.js';
import { loadValidator } from './validate.js';
import { convertVoices } from './voice.js';
import { ZipFS, openExport, openSourceExport } from './zipfs.js';
import { kindCounts, messageKinds, lineShapes, makeTally, monthCounts, mediaChecks, makeCompare, dayGaps, orderInfo, fileChecks, mediaShapes, twinMedia, indexInfo } from './debugInfo.js';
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
  const root = exportPath?.zipSource ? openSourceExport(exportPath.zipSource) : exportPath?.buffer ? ZipFS.fromBuffer(exportPath.buffer) : openExport(exportPath);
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
 * @param {Function|null} [o.validate]  checks the written `main` file (default: the validator named in SCI_VALIDATOR, if any; see validate.js)
 *                                 null = do not validate (the browser version)
 * @param {Function|null} [o.stashStream]  browser version: returns a writer for one big new attachment (encrypted piece by piece), or null
 * @param {Function|null} [o.stash]  browser version: takes the encrypted bytes of a new attachment and returns a stand-in that lives outside the memory
 * @param {boolean} [o.verifyNewOnly]  only decrypt the NEW attachments again (default: all of them, old ones included)
 */
export async function runJobs(o) {
  const dryRun = !o.outDir;
  if (o.outDir && o.snapshotDir) checkOutFolder(o.snapshotDir, o.outDir); // before any work: the original is never written to
  const log = (text) => { try { o.log?.(text); } catch { /* logging never breaks an import */ } }; // counts and stages only, never names or message text
  log(`${dryRun ? 'preview' : 'import'}: ${o.jobs.length} export(s), ${(o.merges ?? []).length} merge(s), ${(o.removals ?? []).length} removal(s)${o.rekey ? ', new key' : ''}`);
  // Debug page only (o.debug): more detail in the log - counts, the shape of lines that are not messages, times. Never a name or a text.
  const dbg = o.debug ? { shapes: o.debug.shapes !== false, samples: !!o.debug.samples } : null;
  const clock = () => globalThis.performance?.now?.() ?? Date.now();
  const tStart = clock(), laps = new Map(); // time per step, summed over the jobs: the debug report ends with the list
  const addLap = (label, ms) => laps.set(label.replace(/^job \d+: /, ''), (laps.get(label.replace(/^job \d+: /, '')) ?? 0) + ms);
  // What a step read from the chosen file (the browser counts it, see web/worker.js); null where nothing counts (the programs on a computer).
  const readMark = () => { const s = globalThis.__readStats; return s ? { b: s.bytes, c: s.calls } : null; };
  const readNote = (m0) => { const m1 = readMark(); return m0 && m1 && m1.b > m0.b ? `, read ${((m1.b - m0.b) / 1048576).toFixed(0)} MB from the chosen file in ${m1.c - m0.c} reads` : ''; };
  const lap = (label, t0, m0 = null) => { const ms = clock() - t0; addLap(label, ms); if (dbg) log(`debug: ${label} took ${Math.round(ms)} ms${readNote(m0)}`); };
  const timeSummary = () => { // the steps by time, the biggest first: shows where a run spends its time
    const T = clock() - tStart, sum = [...laps.values()].reduce((x, y) => x + y, 0);
    const parts = [...laps].sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${Math.round(v)} ms (${Math.round(100 * v / T)} %)`);
    log(`debug: time per step: ${parts.join('; ')}; the rest ${Math.round(Math.max(0, T - sum))} ms; total ${Math.round(T)} ms`);
  };
  const touched = new Set();
  let tStep = clock();
  const { k, frames } = o.session ?? inspectBackup(o.snapshotDir, o.key);
  lap('reading the backup', tStep);
  const working = [...frames];
  let summary = summarize(working);
  const blobs = [], warnings = [], results = [];
  const total = {};
  const createdByPhone = new Map(); // phone digits -> chat created earlier in this run (several exports of one chat)

  for (const job of o.jobs) {
    const res = { label: job.label, ok: false };
    results.push(res);
    try {
      const tLoad = clock(), mLoad = readMark();
      const loaded = job.loaded ?? job.source.load(job.exportDir, { timeZone: job.timeZone ?? 'Europe/Berlin', me: job.me ?? null, password: job.password ?? null, fileName: job.fileName });
      lap(`job ${results.length}: reading the export`, tLoad, mLoad);
      log(`job ${results.length}/${o.jobs.length}: export read, ${loaded.messages.length} messages`);
      if (dbg) {
        const at = `debug: job ${results.length}`;
        log(`${at}: messages by kind as read ${JSON.stringify(messageKinds(loaded.messages))}, senders ${loaded.senders?.length ?? '?'}, ${loaded.isGroup ? 'group' : '1:1'}, source ${job.source?.id}`);
        if (dbg.shapes) {
          const ls = lineShapes(loaded.messages, [...(loaded.senders ?? []), loaded.groupName].filter(Boolean), { samples: dbg.samples });
          for (const [shape, n] of ls.shapes) log(`${at}: line shape x${n}: ${shape}`);
          if (ls.others) log(`${at}: ${ls.others} more line shapes not listed`);
          for (const [shape, text] of ls.samples) log(`${at}: sample of "${shape}": ${text}`);
        }
      }
      if (dbg) { // texts that still hold a placeholder word of an export without media (a count only, never the text)
        const n = loaded.messages.filter((x) => x.kind === 'text' && /weggelassen|ausgeschlossen|omitted/i.test(x.text ?? '')).length, c = loaded.messages.filter((x) => x.captionOfOmitted).length;
        log(`debug: job ${results.length}: captions with the placeholder cut off ${c}, texts that still contain a placeholder word ${n}`);
      }
      if (dbg) { const g = dayGaps(loaded.messages.map((x) => x.ts)); log(`${`debug: job ${results.length}`}: stretches of 3+ days without a message in the export: ${g.total ? g.list.join(', ') + (g.total > g.list.length ? ` and ${g.total - g.list.length} more` : '') : 'none'}`); }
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
      // Voice messages: the browser converts them with its own audio codecs, which is asynchronous, so it is done before the messages are built.
      let voiceCache = null;
      if (!dryRun && o.voiceConverter && (job.convertVoice ?? o.convertVoice ?? true)) {
        const tVoice = clock(), mVoice = readMark();
        const v = await convertVoices(job.exportDir, loaded.messages, o.voiceConverter, { content: job.content, log, detail: !!dbg, concurrency: o.voiceConcurrency ?? 3 });
        lap(`job ${results.length}: converting the voice messages`, tVoice, mVoice);
        voiceCache = v.done;
        if (v.failed) warnings.push(`${v.failed} voice message(s) could not be converted to AAC (this browser may have no AAC encoder) - they stay Ogg/Opus and may not play on iOS.`);
      }
      const media = dryRun ? createDryRunFactory(job.exportDir) : createAttachmentFactory(job.exportDir, { voiceCache, stickers: job.stickers ?? 'sticker', convertVoice: job.convertVoice ?? o.convertVoice ?? true, scratchDir: o.scratchDir ?? null, stash: o.stash ?? null, stashStream: o.stashStream ?? null, log });
      // WhatsApp's HD pictures and videos are two files and two messages in the export (the normal version and the HD version): keep the bigger one.
      let twinsMerged = 0, twinsDropped = [];
      if (job.source?.id === 'whatsapp' && media.body.probe) {
        // A preview and the import that follows it share the export (`loaded`): what the preview joined is kept on it, and if the same
        // content filter applies the search is not done a second time.
        const twinKey = JSON.stringify(job.content ?? null);
        if (loaded.hdTwinsKey === twinKey) {
          if (dbg) log(`debug: job ${results.length}: the two versions of HD pictures were looked for before (the preview), ${loaded.hdTwins ?? 0} joined, not searched again`);
        } else {
          const t0 = clock(), mTwins = readMark(), st0 = { ...media.body.probe.stats };
          const r = await mergeTwins(loaded.messages, (m) => (isLeftOut(job.content, m) ? null : media.body.probe(m)), { turnedCheck: !!dbg });
          if (r.merged) { loaded.messages = r.messages; loaded.hdTwins = (loaded.hdTwins ?? 0) + r.merged; loaded.hdTwinsDropped = [...(loaded.hdTwinsDropped ?? []), ...r.dropped]; }
          loaded.hdTwinsKey = twinKey;
          addLap('looking for the two versions of HD pictures', clock() - t0);
          if (dbg) {
            // numbers only: how many pairs were compared and not joined, and why; the closest misses of the picture content check
            // (mean and 90th percentile of the grey differences, the sizes of both pictures, the time between them)
            const why = Object.entries(r.rejected ?? {}).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
            const kb = (n) => `${Math.round(n / 1024)} KB`;
            const near = (r.near ?? []).map((d) => `${d.mean.toFixed(1)}/${d.p90} (${d.dims?.[0]}x${d.dims?.[1]} ${kb(d.bytes?.[0] ?? 0)} vs ${d.dims?.[2]}x${d.dims?.[3]} ${kb(d.bytes?.[1] ?? 0)}, ${d.gap} s apart)`).join(' ');
            if (r.nearVideo?.length) log(`debug: job ${results.length}: videos of one sender close in time that were not joined: ${r.nearVideo.map((v) => `${v.why} (${v.dims ? `${v.dims[0]}x${v.dims[1]} vs ${v.dims[2]}x${v.dims[3]}, ` : ''}${v.seconds ? `${(v.seconds[0] ?? 0).toFixed(1)} s vs ${(v.seconds[1] ?? 0).toFixed(1)} s, ` : ''}${kb(v.bytes?.[0] ?? 0)} vs ${kb(v.bytes?.[1] ?? 0)}, ${v.gap} s apart)`).join('; ')}`);
            const st = media.body.probe.stats, d = (k) => st[k] - (st0[k] ?? 0);
            log(`debug: job ${results.length}: looking for the two versions of HD pictures took ${Math.round(clock() - t0)} ms${readNote(mTwins)}, ${r.merged} joined, not joined: ${why}${near ? `; closest misses ${near}` : ''}`);
            log(`debug: job ${results.length}: HD twin search: ${d('images')} pictures opened for their shape (${Math.round(d('imageMs'))} ms; ${d('imageRanged')} from the start of the file, ${d('imageFull')} whole), ${d('thumbs')} thumbnails (${Math.round(d('thumbMs'))} ms; ${d('thumbPrefix')} from the start of the file, ${d('thumbFull')} whole), ${d('videos')} videos looked into (${Math.round(d('videoMs'))} ms: ${d('ranged')} by range, ${d('streamed')} streamed, ${(d('streamBytes') / 1048576).toFixed(0)} MB streamed)`);
          }
        }
        twinsMerged = loaded.hdTwins ?? 0; twinsDropped = loaded.hdTwinsDropped ?? [];
      }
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
      const before = dbg ? kindCounts(working, chat.chatId) : null;
      tStep = clock(); const mBuild = readMark();
      const mt = dbg ? makeTally() : null, cmp = dbg ? makeCompare() : null;
      const { frames: added, stats, replace } = buildFrames(working, target, loaded.messages, media.body, { content: job.content, update: !!job.update, tally: mt?.tally, diag: cmp?.compare });
      if (twinsMerged) { stats.hdTwins = twinsMerged; for (const d of twinsDropped) mt?.tally('skipped', d.ts); }
      if (replace.size) for (let i = 0; i < working.length; i++) { const r = replace.get(working[i]); if (r) working[i] = r; } // updated messages take the place of the old ones
      working.push(...added);
      blobs.push(...media.blobs);
      touched.add(chat.chatId);
      if (dbg) {
        lap(`job ${results.length}: building the messages and media`, tStep, mBuild);
        log(`debug: job ${results.length}: chat #${chat.chatId} (${chat.recipient?.type ?? '?'}) before ${JSON.stringify(before)} after ${JSON.stringify(kindCounts(working, chat.chatId))}; matched exactly ${stats.matchedExact}, within 2 s ${stats.matchedNear ?? 0}, paired by second ${stats.matchedPaired}, new frames ${added.length}, replaced ${replace.size}, mode ${job.target.mode}${res.mergedIntoNewChat ? ' (into the chat an earlier export made)' : ''}`);
      }
      if (cmp && cmp.counts().length) log(`debug: job ${results.length}: new messages written next to old ones of the chat, by how they relate to what is at that time: ${JSON.stringify(Object.fromEntries(cmp.counts()))}`);
      if (mt) for (const [month, row] of mt.months()) log(`debug: job ${results.length}: month ${month} of the export: ${JSON.stringify(row)}`);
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
  { // messages in time order inside every chat that was written to
    const alive = new Set(summarize(working).chats.map((c) => c.chatId));
    const ids = [...touched].filter((id) => alive.has(id));
    if (dbg) for (const id of ids) log(`debug: order before sorting: chat #${id} ${JSON.stringify(orderInfo(working, id))}`);
    const moved = sortChatItems(working, ids);
    if (dbg) for (const [id, n] of moved) log(`debug: order: chat #${id} ${n} message(s) moved into time order`);
  }
  if (dbg) { // what each chat that was written to holds at the end (after merges and removals), as counts
    const alive = new Set(summarize(working).chats.map((c) => c.chatId));
    for (const id of touched) log(`debug: end result: chat #${id} ${alive.has(id) ? JSON.stringify(kindCounts(working, id)) : 'no longer exists (merged away or removed)'}`);
    for (const id of touched) if (alive.has(id)) {
      log(`debug: end result: chat #${id} media checks ${JSON.stringify(mediaChecks(working, id))}`);
      const g = dayGaps(existingItems(working, id).map((x) => x.dateSent));
      log(`debug: end result: chat #${id} stretches of 3+ days without a message: ${g.total ? g.list.join(', ') + (g.total > g.list.length ? ` and ${g.total - g.list.length} more` : '') : 'none'}`);
      for (const [month, row] of monthCounts(working, id)) log(`debug: end result: chat #${id} month ${month}: ${JSON.stringify(row)}`);
    }
  }
  if (dryRun) { if (dbg) timeSummary(); return out; }
  if (results.some((r) => !r.ok) || merges.some((r) => !r.ok) || (removal && !removal.ok)) return { ...out, aborted: true }; // one failure: nothing is written
  if (!results.some((r) => r.ok) && !merges.some((r) => r.ok) && !removal && !newKey) return out;

  log(`write: ${working.length} frames, ${blobs.length} new media files`);
  tStep = clock();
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
  lap('copying the media files', tStep); tStep = clock();
  const oldIndex = fs.existsSync(path.join(o.snapshotDir, 'files')) ? fs.readFileSync(path.join(o.snapshotDir, 'files')) : Buffer.alloc(0);
  const keptIndex = !dropMedia?.size ? oldIndex : Buffer.concat(Array.from({ length: Math.floor(oldIndex.length / 67) }, (_, i) => oldIndex.subarray(i * 67, i * 67 + 67)).filter((e) => !dropMedia.has(e.subarray(3).toString('ascii'))));
  const filesIndex = Buffer.concat([keptIndex, ...blobs.map((b) => indexEntry(b.name))]);
  const kOut = newKey ?? k; // under a new recovery key the keys of the new backup differ
  const written = writeSnapshot(outParent, working, { mbk: kOut.mbk, metaKey: kOut.metaKey, backupId: kOut.backupId, filesIndex });
  log('write: snapshot written');
  if (dbg) { // read the written file back: what is really in it (not what was held in memory)
    try {
      const back = readFrames(written.dir, kOut.mbk), alive = new Set(summarize(back).chats.map((c) => c.chatId));
      log(`debug: written file read back: ${back.length} frames`);
      for (const id of touched) if (alive.has(id)) {
        log(`debug: written file: chat #${id} ${JSON.stringify(orderInfo(back, id))}`);
        log(`debug: written file: chat #${id} file checks ${JSON.stringify(fileChecks(back, id))}`);
        log(`debug: written file: chat #${id} twin media ${JSON.stringify(twinMedia(back, id))}`);
        for (const [month, row] of monthCounts(back, id)) log(`debug: written file: chat #${id} month ${month}: ${JSON.stringify(row)}`);
      }
      log(`debug: written file: list of media files ${JSON.stringify(indexInfo(back, fs.readFileSync(path.join(written.dir, 'files'))))}`);
      for (const line of mediaShapes(back, touched)) log(`debug: written file: structure of a picture message, ${line}`);
    } catch (e) { log(`debug: reading the written file back failed: ${e.message}`); }
  }
  lap('encrypting and writing the snapshot', tStep); tStep = clock();
  const validate = o.validate === undefined ? await loadValidator() : o.validate;
  out.validation = validate ? await validate(written.main, kOut) : { ok: null, skipped: true, error: null, unknownFields: [] };
  lap('checking the snapshot with Signal\'s validator', tStep); tStep = clock();
  log('verify: start');
  out.verification = verifySnapshot(written.dir, kOut, { only: o.verifyNewOnly ? new Set(blobs.map((b) => b.name)) : null });
  lap('verifying the written files', tStep);
  log(`verify: checked ${out.verification.checkedAttachments}, not stored ${out.verification.notStored}, problems ${out.verification.problems.length}`);
  if (dbg) log(`debug: verify decrypted ${out.verification.decrypted} new files, ${((out.verification.decryptedBytes ?? 0) / 1048576).toFixed(0)} MB`);
  if (dbg) timeSummary();
  out.outSnapshot = written.dir;
  out.newMedia = blobs.length;
  return out;
}

/** Single-chat import (used by the command line). */
export async function importChat(o) {
  const r = await runJobs({
    snapshotDir: o.snapshotDir, key: o.key, outDir: o.outDir, convertVoice: o.convertVoice, scratchDir: o.scratchDir,
    jobs: [{ label: 'chat', fileName: o.fileName, exportDir: o.exportDir, source: o.source, me: o.me, timeZone: o.timeZone, stickers: o.stickers, content: o.content, update: o.update, password: o.password, target: { mode: 'existing', chatId: o.chatId } }],
  });
  if (r.results[0].error) throw new Error(r.results[0].error);
  return { source: o.source.id, stats: r.results[0].stats, validation: r.validation, verification: r.verification, warnings: r.warnings, outSnapshot: r.outSnapshot, linkedMedia: r.linkedMedia, newMedia: r.newMedia };
}
