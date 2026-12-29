// The program's logic behind the user interface, independent of how it is reached: the local server (server.js) calls it
// over HTTP, the browser version calls it directly. It holds the opened backup, the loaded exports and the settings.
import { VOICE_TOOL, voiceToolFile, voiceToolPath, installVoiceTool } from './voice-tool.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findSnapshots, extractZip } from './zip.js';
import { ScratchStore } from './scratch.js';
import { workDirKind, findFfmpeg, setFfmpegTool } from './media.js';
import { ZipFS } from './zipfs.js';
import { inspectBackup, runJobs, prepareExport } from './pipeline.js';
import { describeExport } from './exports.js';
import { describeForReport } from './report.js';
import { suggestTarget, suggestGroup, suggestMembers, suggestMerges } from './matching.js';
import { SOURCES } from './sources/index.js';
import { UserError, checkTimeZone } from './errors.js';
import { safeFileName } from './text.js';
import { cleanContent } from './content.js';

const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true });
const readPrefs = (p) => { try { return p ? JSON.parse(fs.readFileSync(p, 'utf8')) : {}; } catch { return {}; } };
const HEAVY = new Set(['/api/plan', '/api/import', '/api/backup']);

/**
 * @param {object} [o]
 * @param {Function|null} [o.pickPath]  opens a file or folder dialog (desktop); null where there is none
 * @param {string|null} [o.prefsPath]   where interface language, time zone and privacy settings are remembered
 * @param {Function} [o.voiceConverter]    async (bytes) => Buffer|null: converts one Ogg/Opus voice message to .m4a (the browser version, see src/voice.js)
 * @param {boolean} [o.convertVoice]    default for voice-message conversion (the browser version cannot convert)
 * @param {boolean} [o.light]           browser version: no external validation, and only the new attachments
 *                                      are decrypted again (the old media files are copied unchanged and are never loaded into memory)
 * @param {Function|null} [o.onLock]    called after everything was wiped from memory (the browser version also wipes its file system)
 */
export function createApi({ pickPath = null, prefsPath = null, idleMinutes = null, idleCheckMs = 5_000, maxUploadBytes = 8 * 1024 ** 3, convertVoice = null, voiceConverter = null, voiceSupport = null, voiceTool = null, light = false, onLock = null, log = null, stash = null, stashStream = null } = {}) {
  const note = (text) => { try { log?.(text); } catch { /* a broken logger must never break an import */ } };
  let tmpRoot = null;               // only for an unpacked (still encrypted) Signal backup; created when needed
  let session = null;               // the opened Signal backup: { snapshotDir, k (derived keys), frames, summary } - memory only, the key text is not kept
  const exports = new Map();        // id -> { id, fileName, prep, info, loaded: Map(settings -> loaded) }
  const uploads = new Map();        // upload handle -> original file name
  let nextId = 1, busy = 0, lastActive = Date.now(), lockedWhy = null;

  // Privacy settings (not secret, remembered with the other preferences in the desktop app)
  const saved = readPrefs(prefsPath).privacy ?? {};
  const privacy = {
    idleMinutes: idleMinutes ?? (Number.isFinite(saved.idleMinutes) ? saved.idleMinutes : 15),
    scratchMode: saved.scratchMode === 'encrypted' && saved.scratchDir ? 'encrypted' : 'memory',
    scratchDir: saved.scratchDir ?? null,
    convertVoice: convertVoice ?? saved.convertVoice !== false,
  };
  const makeScratch = () => { try { return new ScratchStore({ mode: privacy.scratchMode, dir: privacy.scratchDir, maxBytes: maxUploadBytes }); } catch { return new ScratchStore({ mode: 'memory', maxBytes: maxUploadBytes }); } };
  let scratch = makeScratch();
  const oldScratch = [];            // stores that still back running exports after the setting changed
  const writePrefs = (prefs) => { fs.mkdirSync(path.dirname(prefsPath), { recursive: true, mode: 0o700 }); fs.writeFileSync(prefsPath, JSON.stringify(prefs), { mode: 0o600 }); };
  const getTmp = () => (tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), 'signal-chat-importer-ui-')));

  /** Wipes everything that came from the user's data from memory: backup, key, loaded chats, uploads. */
  const lock = (why) => {
    if (session) {
      session.k.metaKey?.fill?.(0); session.k.backupId?.fill?.(0);
      for (const f of session.frames) f.fill(0);
    }
    session = null;
    for (const e of exports.values()) e.prep.cleanup();
    exports.clear(); uploads.clear();
    scratch.destroy(); for (const s of oldScratch.splice(0)) s.destroy();
    scratch = makeScratch();
    if (tmpRoot) { rmrf(tmpRoot); tmpRoot = null; }
    lockedWhy = why;
    onLock?.(why);
  };
  const idleTimer = setInterval(() => {
    if (session && privacy.idleMinutes > 0 && !busy && Date.now() - lastActive > privacy.idleMinutes * 60_000) lock('idle');
  }, idleCheckMs);
  idleTimer.unref?.();

  const chatList = () => session.summary.chats.map((c) => ({
    chatId: c.chatId, type: c.recipient?.type ?? 'other', name: c.recipient?.name ?? '?', e164: c.recipient?.e164 ?? null, messageCount: c.messageCount,
    hasAccount: !!c.recipient?.aciHex, // a contact with a Signal account (the person has written in Signal)
    unnamed: !!c.recipient?.unnamed, // no name, number or username: the picker hides these until you search
    members: c.recipient?.members?.map((m) => ({ id: m.id, name: m.name, e164: m.e164 })),
  }));

  /** What the card needs besides the counts: the suggested Signal chat for what the export says about its chat partner, and the starting values of a new chat. */
  const targetOf = (info) => {
    const sug = !session ? null : info.isGroup ? suggestGroup(info.groupName ?? info.title, session.summary.chats)
      : suggestTarget({ phones: info.phones, names: info.names }, session.summary.chats);
    return {
      suggestion: sug ? { chatId: sug.chatId, reason: sug.reason, label: sug.label, detail: sug.detail ?? null } : null,
      defaults: { name: info.title, phone: info.phones[0] ?? '' },
    };
  };
  if (voiceTool && fs.existsSync(voiceToolPath(voiceTool.dir))) setFfmpegTool(voiceToolPath(voiceTool.dir)); // installed earlier

  const view = (e) => {
    if (!e.info) return { id: e.id, fileName: e.fileName, needsPassword: true }; // a password-protected export that is not unlocked yet
    return { id: e.id, fileName: e.fileName, ...e.info, ...targetOf(e.info) };
  };

  /** Load (and cache) an export with the user's current "who am I" and time-zone settings. */
  const loadFor = (e, me, tz) => {
    const k = `${me ?? ''}|${tz ?? ''}`;
    if (!e.loaded.has(k)) e.loaded.set(k, e.prep.source.load(e.prep.dir, { me: me || null, timeZone: checkTimeZone(tz || 'Europe/Berlin'), fileName: e.fileName }));
    return e.loaded.get(k);
  };

  /** Read the export and describe it. The password is only used here to derive keys; it is not kept. */
  const describe = (e, tz, password) => {
    const zone = checkTimeZone(tz || 'Europe/Berlin');
    const { info, loaded } = describeExport(e.prep.source, e.prep.dir, e.fileName, { timeZone: zone, password });
    e.info = info; e.loaded = new Map([[`|${tz || ''}`, loaded]]);
  };
  const addExport = async (p, tz) => {
    const fileName = p.startsWith('upload:') ? (uploads.get(p) ?? 'export.zip') : path.basename(p);
    const prep = await prepareExport(p.startsWith('upload:') ? { zipSource: scratch.source(p.slice(7)) } : p, 'auto');
    const e = { id: String(nextId++), fileName, prep, info: null, loaded: new Map() };
    try { describe(e, tz, null); } catch (err) {
      if (err.code !== 'exportPassword') { prep.cleanup(); throw err; } // a protected export waits for its password in the list
    }
    exports.set(e.id, e);
    return e;
  };
  const unlocked = (e) => { if (!e?.info) throw new UserError(e ? 'exportPassword' : 'exportNotFound'); return e; };

  /**
   * A path typed or pasted into a field. Quotes around it (a path dragged into a terminal), spaces at the ends and a leading ~ are understood;
   * a relative path is refused: it would depend on where the program was started (the Finder starts it in "/").
   */
  const fullPath = (p) => {
    let v = String(p ?? '').trim();
    const quoted = v.match(/^(["'\u201c\u2018])(.*)(["'\u201d\u2019])$/);
    if (quoted) v = quoted[2].trim();
    if (v === '~' || v.startsWith('~/')) v = path.join(globalThis.process?.env?.HOME || globalThis.process?.env?.USERPROFILE || '', v.slice(1));
    if (!path.isAbsolute(v)) throw new UserError('pathNotAbsolute');
    return path.resolve(v);
  };

  /** A dropped path may be an export (ZIP or folder) or a folder that contains several export ZIPs. */
  const expandPath = (p) => {
    if (typeof p === 'string' && p.startsWith('upload:')) { if (!uploads.has(p)) throw new UserError('exportRemoved'); return [p]; }
    const abs = fullPath(p);
    if (!fs.existsSync(abs)) throw new UserError('notFound', { path: abs });
    if (fs.statSync(abs).isDirectory() && !SOURCES.some((s) => (s.markers ?? [s.marker]).some((m) => fs.existsSync(path.join(abs, m))))) {
      const zips = fs.readdirSync(abs).filter((f) => f.toLowerCase().endsWith('.zip')).map((f) => path.join(abs, f));
      if (zips.length) return zips;
    }
    return [abs];
  };

  /** The debug page asks for more detail in the log; no other page sends this. */
  const debugOf = (d) => (d && typeof d === 'object' ? { shapes: d.shapes !== false, samples: d.samples === true } : null);
  const toJobs = (jobs) => jobs.filter((j) => j.include !== false).map((j) => {
    const e = exports.get(String(j.id));
    if (!e) throw new UserError('exportRemoved');
    unlocked(e);
    const me = j.me || e.info.me || null;
    return {
      label: e.info.title, exportDir: e.prep.dir, source: e.prep.source, me, timeZone: j.tz || undefined, stickers: j.stickers || undefined, content: cleanContent(j.content), update: !!j.update,
      loaded: loadFor(e, me, j.tz), target: j.target.mode === 'existing' ? { mode: 'existing', chatId: BigInt(j.target.chatId), mapping: j.target.mapping } : j.target,
    };
  });

  /** toJobs, and on the debug page the time it took: it reads the chat files of the exports that were not read with these settings yet. */
  const timedJobs = (jobs, debug) => {
    const t0 = globalThis.performance?.now?.() ?? Date.now();
    const r = toJobs(jobs ?? []);
    if (debug) note(`debug: reading the chat files for ${r.length} export(s) took ${Math.round((globalThis.performance?.now?.() ?? Date.now()) - t0)} ms`);
    return r;
  };

  const toMerges = (merges) => (merges ?? []).map((m) => {
    if (!/^\d+$/.test(String(m?.from)) || !/^\d+$/.test(String(m?.into))) throw new UserError('mergeChatMissing');
    return { from: BigInt(m.from), into: BigInt(m.into) };
  });

  /** Debug options: chats to remove and a new recovery key for the written backup. */
  const toEdits = ({ removals, rekey }) => ({
    removals: (removals ?? []).map((id) => { if (!/^\d+$/.test(String(id))) throw new UserError('removeChatMissing'); return BigInt(id); }),
    rekey: rekey ? String(rekey) : undefined,
  });

  const handlers = {
    async '/api/pick'({ kind }) {
      if (!pickPath) throw new UserError('pickerUnavailable');
      return { path: await pickPath(kind) };
    },
    async '/api/backup'({ path: p, key }) {
      if (!p || !key) throw new UserError('needBackupAndKey');
      const upload = typeof p === 'string' && p.startsWith('upload:');
      let root = upload ? p : fullPath(p);
      if (upload || root.toLowerCase().endsWith('.zip')) { // a zipped backup (still encrypted): unpack once into a private temp folder
        const dest = path.join(getTmp(), 'backup'); rmrf(dest); fs.mkdirSync(dest);
        if (upload) { const z = ZipFS.fromSource(scratch.source(p.slice(7))); await extractZip(z, dest); } else await extractZip(root, dest);
        root = dest;
      }
      const snaps = findSnapshots(root);
      if (!snaps.length) throw new UserError('noBackupFound');
      const snapshotDir = snaps[snaps.length - 1];
      note(`backup: snapshot found (${snaps.length}), reading`);
      const { k, frames, summary } = inspectBackup(snapshotDir, key);
      session = { snapshotDir, k, frames, summary }; lockedWhy = null;
      note(`backup: read, ${frames.length} frames, ${summary.chats.length} chats`);
      return { snapshot: path.basename(snapshotDir), snapshots: snaps.length, chats: chatList(), mergeSuggestions: suggestMerges(session.summary.chats), exports: [...exports.values()].map(view) };
    },
    async '/api/exports/add'({ paths, tz }) {
      const added = [], failed = [];
      for (const p of paths ?? []) {
        let list; try { list = expandPath(p); } catch (e) { failed.push({ path: path.basename(p), error: e.message, code: e.code, params: e.params }); continue; }
        for (const q of list) {
          try { added.push(view(await addExport(q, tz))); } catch (e) { failed.push({ path: path.basename(q), error: e.message, code: e.code, params: e.params }); }
        }
      }
      return { added, failed };
    },
    /** The developer report: how the chosen files are built, without their content (see report.js). */
    async '/api/devreport'({ paths }) {
      const lines = [];
      for (const p of (Array.isArray(paths) ? paths : []).slice(0, 10)) {
        try {
          const upload = typeof p === 'string' && p.startsWith('upload:');
          if (upload && !uploads.has(p)) throw new UserError('exportRemoved');
          lines.push(...await describeForReport(upload ? uploads.get(p) : path.basename(fullPath(p)), upload ? { zipSource: scratch.source(p.slice(7)) } : fullPath(p)), '');
        } catch (e) { lines.push(`export: could not be described (${e.code ?? e.name})`, ''); }
      }
      return { lines };
    },
    async '/api/exports/remove'({ id }) {
      const e = exports.get(String(id));
      if (e) { e.prep.cleanup(); exports.delete(e.id); }
      return {};
    },
    async '/api/exports/unlock'({ id, password, tz }) {
      const e = exports.get(String(id));
      if (!e) throw new UserError('exportNotFound');
      if (!e.info) describe(e, tz, password); // wrong password: stays locked, the card asks again
      return view(e);
    },
    async '/api/exports/settings'({ id, me, tz }) {
      const e = unlocked(exports.get(String(id)));
      const { info } = describeExport(e.prep.source, e.prep.dir, e.fileName, { me: me || null, timeZone: checkTimeZone(tz || 'Europe/Berlin') });
      // Who "me" is decides who the partners are, so also whether this is a group: a card whose "me" could not be told starts as a group
      // and must turn into a one-to-one chat once the user says who they are (a real test: the card stayed "group chat" and the import was blocked).
      return {
        counts: info.counts, firstTs: info.firstTs, lastTs: info.lastTs, me: info.me, warnings: info.warnings,
        title: info.title, isGroup: info.isGroup, groupName: info.groupName, partners: info.partners, names: info.names, phones: info.phones, ...targetOf(info),
      };
    },
    async '/api/exports/members'({ id, chatId, me }) {
      const e = exports.get(String(id));
      const chat = session?.summary.chats.find((c) => c.chatId === BigInt(chatId));
      if (!e || !chat) throw new UserError('groupNotFound');
      unlocked(e);
      const senders = e.info.senders.filter((n) => n !== (me || e.info.me));
      return { suggestions: suggestMembers(senders, chat.recipient?.members ?? []) };
    },
    // Interface language and time zone are remembered between runs (desktop app only; the browser version starts from the computer's settings).
    async '/api/prefs'() {
      const { lang, tz } = readPrefs(prefsPath);
      return { ...(lang ? { lang } : {}), ...(tz ? { tz } : {}) };
    },
    async '/api/prefs/set'({ lang, tz }) {
      if (!prefsPath) return {};
      const prefs = readPrefs(prefsPath);
      if (typeof lang === 'string' && /^[a-z]{2,3}$/.test(lang)) prefs.lang = lang;
      if (tz) prefs.tz = checkTimeZone(tz);
      writePrefs(prefs);
      return {};
    },
    // Privacy: what is kept where, and when the program forgets. Nothing here is secret.
    async '/api/privacy'() {
      return { ...privacy, voiceTemp: voiceConverter ? 'none' : workDirKind(privacy.scratchMode === 'encrypted' ? privacy.scratchDir : null), open: !!session, locked: lockedWhy };
    },
    async '/api/privacy/set'(b) {
      if (b.idleMinutes !== undefined) { const n = Number(b.idleMinutes); if (Number.isFinite(n) && n >= 0 && n <= 24 * 60) privacy.idleMinutes = n; }
      if (typeof b.convertVoice === 'boolean') privacy.convertVoice = b.convertVoice;
      if (b.scratchMode === 'memory' || b.scratchMode === 'encrypted') {
        const dir = b.scratchMode === 'encrypted' ? path.resolve(String(b.scratchDir ?? privacy.scratchDir ?? '')) : privacy.scratchDir;
        if (b.scratchMode === 'encrypted' && !(b.scratchDir || privacy.scratchDir)) throw new UserError('needScratchFolder');
        if (b.scratchMode !== privacy.scratchMode || (b.scratchMode === 'encrypted' && dir !== privacy.scratchDir)) {
          const next = new ScratchStore({ mode: b.scratchMode, dir: b.scratchMode === 'encrypted' ? dir : null, maxBytes: maxUploadBytes }); // throws on a bad folder
          oldScratch.push(scratch); scratch = next;
          privacy.scratchMode = b.scratchMode; privacy.scratchDir = b.scratchMode === 'encrypted' ? dir : privacy.scratchDir;
        }
      }
      if (prefsPath) { const prefs = readPrefs(prefsPath); prefs.privacy = { ...privacy }; writePrefs(prefs); }
      return { ...privacy };
    },
    /** Wipes the opened backup, the key and everything loaded from memory right now. */
    /** Can voice messages be converted here, and if not: can the missing program be fetched? */
    async '/api/voice'() {
      const can = voiceConverter ? (voiceSupport ? await voiceSupport() : true) : !!findFfmpeg();
      const file = !can && voiceTool ? voiceTool.file ?? voiceToolFile() : null;
      return { canConvert: can, builtin: !!voiceConverter && can, install: file ? { name: VOICE_TOOL.name, license: VOICE_TOOL.license, source: VOICE_TOOL.source, mb: Math.round(file.size / 1048576) } : null };
    },
    async '/api/voice/install'() { // only ever on the user's click; the one time this program fetches something from the internet
      if (!voiceTool) throw new UserError('voiceToolNone');
      setFfmpegTool(await installVoiceTool(voiceTool));
      if (!findFfmpeg()) throw new UserError('voiceToolBroken');
      return { canConvert: true };
    },
    async '/api/lock'() { lock('manual'); return {}; },
    async '/api/ping'() { return {}; },
    async '/api/status'() { return { open: !!session, locked: lockedWhy, idleMinutes: privacy.idleMinutes }; },
    async '/api/plan'({ jobs, merges, removals, rekey, debug }) {
      if (!session) throw new UserError('openBackupFirst');
      return runJobs({ snapshotDir: session.snapshotDir, session, jobs: timedJobs(jobs, debug), merges: toMerges(merges), ...toEdits({ removals, rekey }), outDir: null, log: note, debug: debugOf(debug) });
    },
    async '/api/import'({ jobs, merges, removals, rekey, outPath, debug }) {
      if (!session) throw new UserError('openBackupFirst');
      if (!outPath) throw new UserError('needOutputFolder');
      return runJobs({ snapshotDir: session.snapshotDir, session, jobs: timedJobs(jobs, debug), merges: toMerges(merges), ...toEdits({ removals, rekey }), outDir: fullPath(outPath), log: note, debug: debugOf(debug), stash, stashStream, voiceConverter, convertVoice: privacy.convertVoice, scratchDir: privacy.scratchMode === 'encrypted' ? privacy.scratchDir : null, ...(light ? { validate: null, verifyNewOnly: true } : {}) });
    },
  };

  return {
    /** Runs one API call by its path ("/api/backup", ...). Unknown paths throw `{ notFound: true }`. */
    async call(pathname, body) {
      const handler = handlers[pathname];
      if (!handler) throw Object.assign(new Error('Not found'), { notFound: true });
      if (pathname !== '/api/status') lastActive = Date.now(); // the status poll must not keep the session alive
      const heavy = HEAVY.has(pathname);
      if (heavy) busy++;
      try { return await handler(body ?? {}); } finally { if (heavy) { busy--; lastActive = Date.now(); } }
    },
    /** Stores an uploaded file (a stream of bytes) in the scratch store; returns its handle. */
    async upload(name, stream) {
      lastActive = Date.now();
      const id = await scratch.put(stream);
      const handle = `upload:${id}`;
      uploads.set(handle, safeFileName(name));
      return handle;
    },
    /** Like upload(), but the bytes stay where they are: `src` is a random-access reader ({ size, read(off, len), close() }). */
    uploadSource(name, src) {
      lastActive = Date.now();
      const handle = `upload:${scratch.putSource(src)}`;
      uploads.set(handle, safeFileName(name));
      return handle;
    },
    has: (pathname) => Object.hasOwn(handlers, pathname),
    pickerAvailable: !!pickPath,
    lock,
    destroy() { clearInterval(idleTimer); lock(null); scratch.destroy(); },
  };
}
