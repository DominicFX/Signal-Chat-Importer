// Extra facts for the debug page (never used otherwise). Nothing here returns a name, a number or the text of a message:
// counts, and the *shape* of lines the program does not turn into a message. A shape keeps WhatsApp's own words (a fixed list) and
// replaces everything else: a word by `a`, digits by `9`, names of senders, numbers and links by <S>, <N> and <URL>.
import { existingItems } from './importer.js';
import { parse, get } from './protobuf.js';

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
