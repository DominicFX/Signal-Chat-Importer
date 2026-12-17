// Extra facts for the debug page (never used otherwise). Nothing here returns a name, a number or the text of a message:
// counts, and the *shape* of lines the program does not turn into a message. A shape keeps WhatsApp's own words (a fixed list) and
// replaces everything else: a word by `a`, digits by `9`, names of senders, numbers and links by <S>, <N> and <URL>.
import { existingItems } from './importer.js';
import crypto from 'node:crypto';
import { parse, get, readVarint } from './protobuf.js';

/** Messages of a chat by kind, for before/after comparisons ({ text: 12, media: 3, call: 1 }). */
export function kindCounts(frames, chatId) {
  const out = {};
  for (const o of existingItems(frames, chatId)) out[o.kind] = (out[o.kind] ?? 0) + 1;
  return out;
}

const monthOf = (ts) => new Date(Number(ts)).toISOString().slice(0, 7); // 2026-02 (UTC: the debug report only needs the month)

/** A counter for buildFrames' `tally` option: per month how many messages of an export were added, were already there, were skipped... */
export function makeTally() {
  const months = new Map();
  return {
    tally: (what, ts) => {
      const k = monthOf(ts), row = months.get(k) ?? {};
      row[what] = (row[what] ?? 0) + 1; months.set(k, row);
    },
    /** [[month, { added, existing, skipped, ... }], ...] oldest first */
    months: () => [...months].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  };
}

/** Messages of a chat per month: all of them and those with a file ([[month, { all, media }], ...]). */
export function monthCounts(frames, chatId) {
  const months = new Map();
  for (const o of existingItems(frames, chatId)) {
    const k = monthOf(o.dateSent), row = months.get(k) ?? { all: 0, media: 0 };
    row.all++; if (o.kind === 'media') row.media++;
    months.set(k, row);
  }
  return [...months].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/**
 * Looks for pictures and videos that are in a chat twice, and for files that the backup does not hold (Signal shows those as a grey card).
 *  - sameFileTwice: messages that point to a file with the same content as another message (hash of the file; nothing else is read)
 *  - noLocalFile: attachments without a file in this backup (never downloaded to the phone)
 *  - sameSecondMedia: groups of 2+ media messages of the same sender in the same second (an album, or a message that was written twice)
 */
export function mediaChecks(frames, chatId) {
  const byHash = new Map(), bySecond = new Map();
  let media = 0, noLocalFile = 0;
  for (const o of existingItems(frames, chatId)) {
    if (o.kind !== 'media') continue;
    media++;
    const std = get(o.item, 11);
    if (!std) continue;
    const sk = `${o.authorId}|${Math.floor(Number(o.dateSent) / 1000)}`;
    bySecond.set(sk, (bySecond.get(sk) ?? 0) + 1);
    for (const a of parse(std).filter((x) => x.f === 3)) {
      const ptr = get(parse(a.v), 1), loc = ptr ? get(parse(ptr), 13) : null;
      const li = loc ? parse(loc) : null, hash = li ? get(li, 10) : null, key = li ? get(li, 9) : null;
      if (!hash || !key) { noLocalFile++; continue; }
      const h = Buffer.from(hash).toString('hex');
      byHash.set(h, (byHash.get(h) ?? 0) + 1);
    }
  }
  const twice = [...byHash.values()].filter((n) => n > 1);
  return {
    media, noLocalFile,
    sameFileTwice: twice.length, sameFileExtra: twice.reduce((a, n) => a + n - 1, 0),
    sameSecondMedia: [...bySecond.values()].filter((n) => n > 1).length,
  };
}

const plainText = (t) => String(t ?? '').normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
const secOf = (t) => Math.floor(Number(t) / 1000);

/**
 * For the debug page: a new message that is written next to old messages of the same chat (another export of it, or Signal's own messages)
 * is compared with what is at its time. Only the kind of relation is counted, never a text: it tells whether two exports of one chat meet
 * (same message, written a little differently: a caption, a different invisible character...) or really differ.
 */
export function makeCompare() {
  const counts = {};
  let bySec = null, forOlds = null;
  const bump = (label) => { counts[label] = (counts[label] ?? 0) + 1; };
  return {
    compare: (e, olds) => {
      if (!olds.length) return;
      if (forOlds !== olds) { forOlds = olds; bySec = new Map(); for (const o of olds) { const k = secOf(o.dateSent); if (!bySec.has(k)) bySec.set(k, []); bySec.get(k).push(o); } }
      const sec = secOf(e.dateSent), kind = e.isContact ? 'contact' : e.kind === 'attachment' ? 'media' : e.kind, text = plainText(e.m.text);
      const same = bySec.get(sec) ?? [], mine = same.filter((o) => o.authorId === e.authorId);
      let label;
      if (mine.length) {
        const texts = mine.filter((o) => o.kind === 'text'), media = mine.filter((o) => o.kind === 'media');
        if (kind === 'text' && texts.length) {
          const olds2 = texts.map((o) => plainText(o.text));
          label = olds2.includes(text) ? 'same second and sender, text equal but for invisible characters or punctuation'
            : olds2.some((o) => o && text && (o.includes(text) || text.includes(o))) ? 'same second and sender, one text contains the other'
              : 'same second and sender, a different text';
        } else if (kind === 'text' && media.length) {
          label = media.some((o) => plainText(o.text) && (plainText(o.text) === text || plainText(o.text).includes(text) || text.includes(plainText(o.text))))
            ? 'the text is the caption of a media message at that second' : 'a media message at that second (its caption is another text)';
        } else if (kind === 'call') label = mine.some((o) => o.kind === 'call') ? 'a call at that second with another status' : `a ${mine[0].kind} at that second`;
        else label = `a ${mine[0].kind} message of the same sender at that second`;
      } else if (same.length) {
        label = same.some((o) => o.kind === kind && plainText(o.text) === text) ? 'the same text at that second, but from the other sender' : 'only a message of the other sender at that second';
      } else {
        let shifted = false;
        for (let d = -2; d <= 2 && !shifted; d++) shifted = d !== 0 && (bySec.get(sec + d) ?? []).some((o) => o.authorId === e.authorId && o.kind === kind && plainText(o.text) === text);
        label = shifted ? 'the same text 1-2 seconds off' : 'nothing at that time (the other export does not have it)';
      }
      bump(`${kind}: ${label}`);
    },
    counts: () => Object.entries(counts).sort((a, b) => b[1] - a[1]),
  };
}

/** Stretches of `minDays` or more days in a row without a single message (times in ms): the biggest ones, oldest first. */
export function dayGaps(times, minDays = 3, limit = 12) {
  const days = [...new Set([...times].map((t) => Math.floor(Number(t) / 86400000)))].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < days.length; i++) { const n = days[i] - days[i - 1] - 1; if (n >= minDays) gaps.push([days[i - 1] + 1, days[i] - 1, n]); }
  const iso = (d) => new Date(d * 86400000).toISOString().slice(0, 10);
  return { total: gaps.length, list: gaps.sort((a, b) => b[2] - a[2]).slice(0, limit).sort((a, b) => a[0] - b[0]).map(([a, b, n]) => `${iso(a)}..${iso(b)} (${n} days)`) };
}

/** Messages of an export by kind (as the source reads them). */
export function messageKinds(messages) {
  const out = {};
  for (const m of messages) out[m.kind] = (out[m.kind] ?? 0) + 1;
  return out;
}

// Words that WhatsApp writes itself (generic words, no personal data). Anything else is masked.
const KNOWN = new Set(`
 du hast hat die der das den dem wurde wurdest wurden diese dieser nachricht nachrichten anruf anrufe sprachanruf videoanruf gruppe gruppenbild gruppenbeschreibung
 gruppennamen betreff erstellt hinzugefügt entfernt verlassen geändert beigetreten gelöscht bearbeitet weggelassen ausgelassen bild video audio sticker gif dokument
 kontakt kontaktkarte standort umfrage abstimmung option stimmen stimme keine antwort beendet verpasst abgelehnt besetzt entgegengenommen angenommen fokusstatus
 stummgeschalteter stummgeschaltete auf einem anderen gerät min std sek mit und oder nicht in an von zu zur zum ende-zu-ende-verschlüsselt personen chat können sie lesen
 anhören teilen mehr infos nur sind unter
 you the this that message messages call calls voice created group added removed left changed subject description icon joined deleted edited omitted image audio
 document contact card location poll votes vote no answer missed declined busy answered duration hr hrs hour hours min mins sec secs
`.split(/\s+/).filter(Boolean));

const WORD = /[\p{L}\p{M}][\p{L}\p{M}\p{N}'’-]*/gu;

/** Replaces what could be personal. `names`: sender names of the export. */
export function anonymize(text, names = []) {
  let t = String(text ?? '').normalize('NFC');
  for (const n of [...names].filter((x) => x && x.length >= 2).sort((a, b) => b.length - a.length)) t = t.split(n).join('<S>');
  return t.replace(/https?:\/\/\S+/gi, '<URL>').replace(/\+?\d[\d\s().-]{5,}\d/g, '<N>').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u2800]/g, '');
}

/** The shape of a line: known words stay, other words become `a`, digit runs become `9`. */
export function shapeOf(text, names = []) {
  const keep = { '<S>': '\uE001', '<N>': '\uE002', '<URL>': '\uE003' }, back = { '\uE001': '<S>', '\uE002': '<N>', '\uE003': '<URL>' };
  return anonymize(text, names)
    .replace(/<S>|<N>|<URL>/g, (m) => keep[m])
    .replace(WORD, (w) => (KNOWN.has(w.toLowerCase()) ? w : 'a'))
    .replace(/\d+/g, '9')
    .replace(/[\uE001-\uE003]/g, (c) => back[c])
    .replace(/(a\s+){3,}a/g, 'a …a').slice(0, 120);
}

/**
 * Lines that do not become a message (system lines, empty messages, placeholders of left-out media) and calls with a status text:
 * a list of `[shape, count]`, most frequent first. With `samples`, also a few real lines with the names replaced (opt-in).
 */
export function lineShapes(messages, names = [], { samples = false, limit = 25 } = {}) {
  const counts = new Map(), sample = new Map();
  for (const m of messages) {
    let text;
    if (m.kind === 'system' || m.kind === 'empty') text = m.text ?? '';
    else if (m.kind === 'call' && m.callStatusText !== undefined) text = `${m.video ? 'Videoanruf' : 'Sprachanruf'}. ${m.callStatusText}`;
    else continue;
    const s = `${m.kind}: ${shapeOf(text, names) || '(empty)'}`;
    counts.set(s, (counts.get(s) ?? 0) + 1);
    if (samples && !sample.has(s) && sample.size < 30) sample.set(s, anonymize(text, names).replace(/\s+/g, ' ').trim().slice(0, 100));
  }
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit);
  return { shapes: top, others: Math.max(0, counts.size - top.length), samples: samples ? [...sample].map(([s, v]) => [s, v]) : [] };
}

/** How a chat's messages sit in a list of frames: how many, first and last time, and how often a message is older than the one before it. */
export function orderInfo(frames, chatId) {
  let count = 0, inversions = 0, first = null, last = null, prev = null;
  frames.forEach((raw, i) => {
    if (i === 0) return;
    const top = parse(raw)[0];
    if (top.f !== 4) return;
    const item = parse(top.v);
    if (get(item, 1) !== chatId) return;
    const t = get(item, 3) ?? 0n;
    count++;
    if (prev !== null && t < prev) inversions++;
    if (first === null || t < first) first = t;
    if (last === null || t > last) last = t;
    prev = t;
  });
  const day = (t) => (t === null ? '-' : new Date(Number(t)).toISOString().slice(0, 10));
  return { count, first: day(first), last: day(last), inversions };
}

/**
 * Checks of what the written file holds for one chat, to tell a duplicate in the file from a duplicate that only Signal shows (counts only):
 *  - sameSenderAndTime: messages that share sender and sent time to the millisecond (Signal confuses those)
 *  - messagesWithSeveralFiles: messages that carry more than one attachment
 *  - mediaMessages / distinctFiles: media messages, and how many different files (by hash) they point to
 *  - filesInSeveralMessages: files that more than one message points to
 *  - fileKeyTwice: messages whose attachment key (the random 64 bytes of the locator) is the same as another message's
 */
export function fileChecks(frames, chatId) {
  const times = new Set(), hashes = new Map(), keys = new Set();
  let sameSenderAndTime = 0, several = 0, media = 0, keyTwice = 0;
  frames.forEach((raw, i) => {
    if (i === 0) return;
    const top = parse(raw)[0];
    if (top.f !== 4) return;
    const item = parse(top.v);
    if (get(item, 1) !== chatId) return;
    const t = `${get(item, 2)}|${get(item, 3)}`;
    if (times.has(t)) sameSenderAndTime++; else times.add(t);
    const std = get(item, 11);
    if (!std) return;
    const atts = parse(std).filter((x) => x.f === 3);
    if (!atts.length) return;
    media++;
    if (atts.length > 1) several++;
    for (const a of atts) {
      const pointer = get(parse(a.v), 1), locator = pointer ? get(parse(pointer), 13) : null;
      if (!locator) continue;
      const loc = parse(locator), hash = get(loc, 10), key = get(loc, 1);
      if (hash) { const h = hash.toString('hex'); hashes.set(h, (hashes.get(h) ?? 0) + 1); }
      if (key) { const k = key.toString('hex'); if (keys.has(k)) keyTwice++; else keys.add(k); }
    }
  });
  return { sameSenderAndTime, mediaMessages: media, messagesWithSeveralFiles: several, distinctFiles: hashes.size, filesInSeveralMessages: [...hashes.values()].filter((n) => n > 1).length, fileKeyTwice: keyTwice };
}

/** Reads protobuf strictly: null when the bytes are not exactly one well-formed message (so text and raw bytes are not taken for a message). */
function strictParse(b) {
  const out = [];
  let p = 0;
  try {
    while (p < b.length) {
      let tag, v;
      [tag, p] = readVarint(b, p);
      const f = Number(tag >> 3n), w = Number(tag & 7n);
      if (f < 1 || f > 40) return null;
      if (w === 0) { [v, p] = readVarint(b, p); out.push({ f, w, v }); }
      else if (w === 2) { let l; [l, p] = readVarint(b, p); if (p + Number(l) > b.length) return null; out.push({ f, w, v: b.subarray(p, p + Number(l)) }); p += Number(l); }
      else if (w === 1 || w === 5) { const n = w === 1 ? 8 : 4; if (p + n > b.length) return null; out.push({ f, w, v: b.subarray(p, p + n) }); p += n; }
      else return null;
    }
  } catch { return null; }
  return out.length ? out : null;
}

/** The structure of one message without any content: field numbers, small numbers, lengths of bytes, mime types. Example: {2:3,11:{3:[{1:{4:"image/jpeg",7:b30}}]}} */
export function skeleton(buf, depth = 0) {
  const fields = strictParse(buf);
  if (!fields) return `b${buf.length}`;
  const seen = new Map(), more = new Map();
  const parts = fields.filter((x) => { const n = (seen.get(x.f) ?? 0) + 1; seen.set(x.f, n); if (n > 2) { more.set(x.f, (more.get(x.f) ?? 0) + 1); return false; } return true; }).map((x) => {
    if (x.w === 0) return `${x.f}:${x.v < 100000n ? x.v : 'n'}`;
    if (x.w !== 2) return `${x.f}:fixed${x.v.length * 8}`;
    const asText = x.v.toString('utf8');
    if (/^[a-z]+\/[a-z0-9.+-]+$/.test(asText)) return `${x.f}:"${asText}"`;
    if (depth < 6 && x.v.length > 1) { const sub = strictParse(x.v); if (sub && !/^[\x20-\x7e]+$/.test(asText)) return `${x.f}:${skeleton(x.v, depth + 1)}`; }
    return `${x.f}:b${x.v.length}`;
  });
  for (const [f, n] of more) parts.push(`${f}:...+${n}`); // the same field again and again (an album): only the first two are shown
  return `{${parts.join(',')}}`;
}

/**
 * The structure of one picture message of each kind in the backup: what this program wrote (ours) next to what Signal wrote itself
 * (in chats this run did not touch), by direction and by whether the file is in the backup. Only numbers and lengths, no content.
 */
export function mediaShapes(frames, touchedIds) {
  const mine = new Set([...touchedIds].map(Number)), want = new Map();
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f !== 4) continue;
    const item = parse(top.v), std = get(item, 11);
    if (!std) continue;
    const atts = parse(std).filter((x) => x.f === 3);
    if (!atts.length) continue;
    const pointer = get(parse(atts[0].v), 1), locator = pointer ? get(parse(pointer), 13) : null;
    const hasFile = locator ? !!get(parse(locator), 9) : false;
    const dir = get(item, 8) !== undefined ? 'incoming' : get(item, 9) !== undefined ? 'outgoing' : 'other';
    const who = mine.has(Number(get(item, 1))) ? 'ours' : 'Signal own';
    const label = `${who}, ${dir}, ${hasFile ? 'file in backup' : 'no file in backup'}, ${atts.length > 1 ? 'several attachments' : 'one attachment'}`;
    if (!want.has(label)) want.set(label, skeleton(top.v));
  }
  const rank = (l) => (l.startsWith('ours') ? 0 : 2) + (l.includes(', file in backup') ? 0 : 1);
  return [...want].sort((a, b) => rank(a[0]) - rank(b[0])).map(([label, shape]) => `${label}: ${shape}`);
}

/**
 * Picture messages in a row that look like one picture twice: same sender, close in time, same pixel size and nearly the same file size.
 * Numbers only. gapUnder* count the pairs by the distance in time.
 */
export function twinMedia(frames, chatId) {
  const list = [];
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f !== 4) continue;
    const item = parse(top.v);
    if (Number(get(item, 1)) !== Number(chatId)) continue;
    const std = get(item, 11);
    if (!std) continue;
    const att = parse(std).find((x) => x.f === 3);
    if (!att) continue;
    const pointer = get(parse(att.v), 1);
    if (!pointer) continue;
    const ptr = parse(pointer), locator = get(ptr, 13), loc = locator ? parse(locator) : [];
    list.push({ author: Number(get(item, 2)), t: Number(get(item, 3)), w: Number(get(ptr, 8) ?? 0), h: Number(get(ptr, 9) ?? 0), size: Number(get(loc, 3) ?? 0), hash: get(loc, 10)?.toString('hex'), out: get(item, 9) !== undefined });
  }
  list.sort((a, b) => a.t - b.t);
  const r = { ofMedia: list.length, twinPairs: 0, sameFile: 0, outgoing: 0, gapUnder1s: 0, gapUnder10s: 0, gapUnder120s: 0 };
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i], gap = b.t - a.t;
    if (a.author !== b.author || gap > 120000 || !a.w || a.w !== b.w || a.h !== b.h || !a.size || Math.abs(a.size - b.size) > a.size * 0.02) continue;
    r.twinPairs++;
    if (a.hash && a.hash === b.hash) r.sameFile++;
    if (b.out) r.outgoing++;
    if (gap < 1000) r.gapUnder1s++; else if (gap < 10000) r.gapUnder10s++; else r.gapUnder120s++;
  }
  return r;
}

/**
 * The list of media files (`files`) against what the messages point to, numbers only: entries, how many are different, how many files the
 * messages point to (a message of any chat), entries that no message points to, files a message needs that are not in the list.
 */
export function indexInfo(frames, idx) {
  const entries = [];
  for (let p = 0; p + 67 <= idx.length; p += 67) entries.push(idx.subarray(p + 3, p + 67).toString('ascii'));
  const listed = new Set(entries), used = new Map();
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f !== 4) continue;
    const std = get(parse(top.v), 11);
    if (!std) continue;
    for (const a of parse(std).filter((x) => x.f === 3)) {
      const pointer = get(parse(a.v), 1), locator = pointer ? get(parse(pointer), 13) : null;
      if (!locator) continue;
      const loc = parse(locator), hash = get(loc, 10), key = get(loc, 9);
      if (!hash || !key) continue;
      const name = crypto.createHash('sha256').update(Buffer.concat([hash, key])).digest('hex');
      used.set(name, (used.get(name) ?? 0) + 1);
    }
  }
  return {
    entries: entries.length, different: listed.size, filesUsed: used.size,
    usedMoreThanOnce: [...used.values()].filter((n) => n > 1).length,
    listedButUnused: [...listed].filter((n) => !used.has(n)).length,
    usedButNotListed: [...used.keys()].filter((n) => !listed.has(n)).length,
  };
}
