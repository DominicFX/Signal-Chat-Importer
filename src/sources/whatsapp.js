// Source: WhatsApp chat export from the iPhone ("Export Chat" -> ZIP containing _chat.txt).
//
// Line format (German export): [DD.MM.YY, HH:MM:SS] Sender: text
// The export contains invisible Unicode direction marks, mixed line endings and multi-line
// messages. Attachments appear as a tag such as <Anhang: filename>.
//
// WhatsApp localizes the export, so all language-dependent strings live in LOCALES.
// German is verified against real exports. English is a best-effort guess from memory and
// UNTESTED - please send a (anonymized) sample if yours does not work.
import { UserError, checkTimeZone } from '../errors.js';
import { openExport } from '../zipfs.js';

const INVISIBLE = /[\u0000\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff]/g;
const HEADER = /^\[(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4}), (\d{1,2}):(\d{2})(?::(\d{2}))?\] ([\s\S]*)$/;

// What an export "without media" writes instead of a file ("image omitted", "Bild weggelassen", "<Medien ausgeschlossen>").
// These strings are from memory and **not verified** against real exports; the line is only skipped when it is nothing but this phrase.
const OMITTED_WORDS = '(?:bild|foto|video|videonachricht|audio|sprachnachricht|sticker|gif|animiertes gif|dokument|datei|kontaktkarte|kontakt|standort|medien|image|photo|document|contact card|media|voice message|location)\\s+(?:weggelassen|ausgeschlossen|omitted)>?';
const OMITTED_MEDIA = new RegExp(`^<?${OMITTED_WORDS}$`, 'i');
// In an export with media the caption stands before the file on the same line ("Caption <Anhang: ...>"), so without media it is "Caption Bild weggelassen".
const OMITTED_TAIL = new RegExp(`(?:^|\\s)<?${OMITTED_WORDS}\\s*$`, 'i');

export const LOCALES = {
  de: {
    verified: true,
    attachment: /<Anhang: ([^>]+)>/,
    // "Stummgeschalteter Videoanruf. Fokusstatus": a call that a Focus mode silenced (the wording is from one report, other Focus texts may exist)
    // "Verpasster Videoanruf. Zum Zurückrufen tippen" (a missed call) and "Abgelehnter ..." are calls too; the first word says what became of it
    call: /^(?:(?:Stummgeschaltete|Verpasste|Abgelehnte)[rn]?\s+)?(Sprachanruf|Videoanruf)\.\s*(.*)$/,
    video: 'Videoanruf',
    deletedSelf: /^Du hast diese Nachricht gelöscht\.?$/,
    deletedOther: /^Diese Nachricht wurde gelöscht\.?$/,
    edited: /\s*<Diese Nachricht wurde bearbeitet\.>\s*$/,
    // In a group export the system lines ("You created the group ...") are written in the name of the group itself.
    // Verified: "Du hast die Gruppe ... erstellt", "... das Gruppenbild geändert", "... die Gruppenbeschreibung geändert". The rest is a guess.
    groupSystem: /^Du (hast die Gruppe|hast das Gruppenbild|hast die Gruppenbeschreibung|hast den Gruppennamen|wurdest (zur|der) Gruppe|hast .+ (hinzugefügt|entfernt))/,
    encryptionNotice: /Ende-zu-Ende-verschlüsselt/,
    poll: { header: /^ABSTIMMUNG:\s*$/, option: /^OPTION: (.*) \((\d+)\s+Stimmen?\)\s*$/ },
    // "Beendet" = a call that was connected and then ended (an assumption: the export names no duration).
    accepted: /entgegengenommen|angenommen|beendet|dauer|\d+:\d{2}|\bstd\b|\bmin\b|\bsek\b/, // "1 Std.", "5 Min.", "30 Sek.": a call with a duration was connected
    missed: /keine antwort|verpasst|nicht beantwortet|fokus|zurückrufen/,
    focus: /fokus/, // silenced by a Focus mode ("Stummgeschalteter Videoanruf. Fokusstatus")
    rejected: /abgelehnt|besetzt|nicht erreichbar|fehlgeschlagen/,
  },
  en: {
    verified: false,
    attachment: /<attached: ([^>]+)>/,
    call: /^(?:(?:Missed|Declined)\s+)?(Voice call|Video call)\.\s*(.*)$/i,
    video: 'video call',
    deletedSelf: /^You deleted this message\.?$/,
    deletedOther: /^This message was deleted\.?$/,
    edited: /\s*<This message was edited\.?>\s*$/,
    groupSystem: /^You (created group|changed (this group's icon|the group description|the subject)|were added|added .+|removed .+)/,
    encryptionNotice: /end-to-end encrypted/i,
    poll: { header: /^POLL:\s*$/, option: /^OPTION: (.*) \((\d+)\s+votes?\)\s*$/ },
    accepted: /answered|duration|\d+:\d{2}|\bhrs?\b|\bhours?\b|\bmin\b|\bsec\b/,
    missed: /no answer|missed|unanswered|call back/,
    focus: /focus|do not disturb/,
    rejected: /declined|busy|unavailable|failed/,
  },
};

export const clean = (s) => s.replace(INVISIBLE, '');

// Making a formatter is expensive (measured: it was half of the computing time of a large import when one was made per time), and
// a chat asks for the same days again and again. So there is one formatter per time zone, and an offset is remembered for its
// quarter of an hour: clocks are only ever changed on a quarter hour.
const formatters = new Map(), offsets = new Map();

/** Offset (ms) of time zone `tz` relative to UTC at a given UTC instant. */
function tzOffsetMs(utcMs, tz) {
  const key = `${tz} ${Math.floor(utcMs / 900_000)}`;
  let off = offsets.get(key);
  if (off !== undefined) return off;
  let format = formatters.get(tz);
  if (!format) formatters.set(tz, format = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }));
  const parts = format.formatToParts(new Date(utcMs));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  off = asUtc - Math.floor(utcMs / 1000) * 1000;
  if (offsets.size > 100_000) offsets.clear();
  offsets.set(key, off);
  return off;
}

/** Local wall-clock time in `tz` -> Unix milliseconds. */
export function zonedToEpochMs(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = guess - tzOffsetMs(guess, tz);
  t = guess - tzOffsetMs(t, tz); // second pass for daylight-saving boundaries
  return t;
}

/**
 * Every instant at which the wall clock of `tz` showed this local time, oldest first.
 * Two instants when the clock was turned back (the hour repeats), one normally, and a single shifted instant when
 * the time does not exist (the clock was turned forward).
 */
export function zonedCandidates(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const found = new Set();
  for (const probe of [guess - 36e5 * 26, guess + 36e5 * 26]) {
    const c = guess - tzOffsetMs(probe, tz);
    if (c + tzOffsetMs(c, tz) === guess) found.add(c);
  }
  return found.size ? [...found].sort((a, b) => a - b) : [zonedToEpochMs(y, mo, d, h, mi, s, tz)];
}

/**
 * Map the call status text to Signal's model.
 * @returns {{ state: 'ACCEPTED'|'NOT_ACCEPTED'|'MISSED'|'MISSED_NOTIFICATION_PROFILE', known: boolean }}
 */
export function classifyCall(statusText, incoming, locale = LOCALES.de) {
  const t = statusText.toLowerCase();
  if (locale.accepted.test(t)) return { state: 'ACCEPTED', known: true };
  // Signal stores an unanswered call as MISSED in both directions (seen in a real Signal backup; it even
  // turned an imported outgoing NOT_ACCEPTED call into MISSED when restoring).
  // A call that a Focus mode silenced gets Signal's own state for that (iOS shows "missed because of Do Not Disturb"); it only exists for incoming calls.
  if (incoming && locale.focus?.test(t)) return { state: 'MISSED_NOTIFICATION_PROFILE', known: true };
  if (locale.missed.test(t)) return { state: 'MISSED', known: true };
  if (locale.rejected.test(t)) return { state: 'NOT_ACCEPTED', known: true };
  return { state: 'MISSED', known: false };
}

/**
 * WhatsApp writes a poll as text: "ABSTIMMUNG:", the question, then one "OPTION: text (N Stimmen)" line per option.
 * Returns null if the text does not have that shape.
 */
export function parsePoll(content, locale = LOCALES.de) {
  const lines = content.split('\n').map((l) => l.trimEnd());
  if (!locale.poll.header.test(lines[0] ?? '')) return null;
  const firstOption = lines.findIndex((l, i) => i > 0 && locale.poll.option.test(l));
  if (firstOption < 2) return null;
  const options = [];
  for (const l of lines.slice(firstOption)) {
    const m = locale.poll.option.exec(l);
    if (!m) return null;
    options.push({ text: m[1].trim(), votes: Number(m[2]) });
  }
  return { question: lines.slice(1, firstOption).join('\n').trim(), options };
}

/** Pick the locale whose attachment tags / notices match the text best. */
function detectLocale(text) {
  let best = 'de', bestScore = -1;
  for (const [id, l] of Object.entries(LOCALES)) {
    const score = (text.match(new RegExp(l.attachment.source, 'g')) ?? []).length + (l.encryptionNotice.test(text) ? 1 : 0)
      + (text.match(new RegExp(l.call.source, 'gim')) ?? []).length;
    if (score > bestScore) { best = id; bestScore = score; }
  }
  return best;
}

/** A header whose date and time exist (31.02.26 or 25:00 would be moved to another day by the date arithmetic without a word). */
function possibleDate(m) {
  const day = Number(m[1]), month = Number(m[2]);
  let year = Number(m[3]); if (m[3].length === 2) year += 2000;
  const hour = Number(m[4]), minute = Number(m[5]), second = Number(m[6] ?? 0);
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate(); // the last day of that month
}

/**
 * @param {string} text contents of _chat.txt
 * @param {{timeZone?: string, me?: string|null, locale?: string}} opts
 * @returns {{messages: object[], senders: string[], me: string|null, warnings: string[]}}
 */
export function parseChat(text, { timeZone = 'Europe/Berlin', me = null, locale = null } = {}) {
  checkTimeZone(timeZone);
  const localeId = locale ?? detectLocale(text);
  const L = LOCALES[localeId];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const raw = []; // { m: header match, lines: string[] }
  let impossible = 0; // lines that look like a header but hold a date or time that does not exist
  for (const line of lines) {
    const m = HEADER.exec(clean(line));
    if (m && !possibleDate(m)) { impossible++; if (raw.length) raw[raw.length - 1].lines.push(line); continue; } // part of the previous message, not a message of its own
    if (m) raw.push({ m, lines: [m[7]] });
    else if (raw.length) raw[raw.length - 1].lines.push(line); // continuation line
    // lines before the first message are ignored
  }

  const warnings = [];
  let omittedMedia = 0;
  if (!raw.length) throw new UserError('noMessages');
  if (impossible) warnings.push(`${impossible} line(s) look like the start of a message but hold a date or time that does not exist (for example 31.02.26) - they were taken as part of the message before.`);
  if (!L.verified) warnings.push(`The "${localeId}" export language is untested - please check the result carefully.`);

  const messages = [];
  let prevTs = -Infinity;
  for (const { m, lines: body } of raw) {
    let yy = Number(m[3]);
    if (m[3].length === 2) yy += 2000;
    // The export has no time zone. If the clock was turned back, the same local time
    // exists twice: take the first one unless that would put the message before the previous one.
    const cands = zonedCandidates(yy, Number(m[2]), Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0), timeZone);
    const ts = cands.find((c) => c >= prevTs) ?? cands[cands.length - 1];
    prevTs = ts;
    const joined = body.join('\n');
    // The sender ends at the first ": " or at a ":" at the end of the line (empty message).
    const first = joined.split('\n', 1)[0];
    let sep = first.indexOf(': ');
    let skip = 2;
    if (sep < 0 && first.endsWith(':')) { sep = first.length - 1; skip = 1; }
    if (sep < 0) { messages.push({ ts, sender: null, kind: 'system', text: clean(joined).trim() }); continue; }
    const sender = clean(joined.slice(0, sep)).trim();
    let content = clean(joined.slice(sep + skip)).replace(/^\n/, '').replace(/\n+$/, '');
    // WhatsApp appends "<This message was edited.>" to edited messages; it is not part of the text.
    const wasEdited = L.edited.test(content);
    if (wasEdited) content = content.replace(L.edited, '');
    const msg = { ts, sender, kind: 'text', text: content, ...(wasEdited ? { edited: true } : {}) };
    if (content.trim() === '') { msg.kind = 'empty'; warnings.push(`Skipped an empty message from "${sender}" (content not included in the export?).`); }
    else if (OMITTED_MEDIA.test(content.trim())) { msg.kind = 'empty'; omittedMedia++; } // an export "without media" names the file kind instead of attaching it
    else if (content.includes('\n')) {
      // A picture with a caption in an export without media: the line "Bild weggelassen" and the caption. Only the caption is text.
      const lines2 = content.split('\n'), kept = lines2.filter((l) => !OMITTED_MEDIA.test(l.trim()));
      if (kept.length && kept.length < lines2.length) { content = kept.join('\n').replace(/^\n+|\n+$/g, ''); msg.text = content; msg.captionOfOmitted = true; omittedMedia++; }
    }
    if (!msg.captionOfOmitted && msg.kind === 'text') { // the placeholder at the end of the caption line
      const tail = OMITTED_TAIL.exec(content);
      if (tail && tail.index > 0) { content = content.slice(0, tail.index).trimEnd(); msg.text = content; msg.captionOfOmitted = true; omittedMedia++; }
    }

    const att = L.attachment.exec(content);
    const call = L.call.exec(content.trim());
    if (att) {
      msg.kind = 'attachment';
      msg.file = att[1].trim();
      const caption = content.replace(L.attachment, '').trim();
      msg.text = caption && caption !== msg.file ? caption : '';
    } else if (call) {
      msg.kind = 'call';
      msg.video = call[1].toLowerCase().startsWith(L.video.toLowerCase());
      // the word before "Videoanruf" (Verpasster, Abgelehnter) says what became of the call; keep it in the status text
      const lead = /^(Verpasste|Abgelehnte|Missed|Declined)/i.exec(content.trim());
      msg.callStatusText = ((lead ? lead[1] + ' ' : '') + call[2]).trim();
    } else if (L.deletedSelf.test(content.trim()) || L.deletedOther.test(content.trim())) {
      msg.kind = 'deleted';
      msg.selfDeleted = L.deletedSelf.test(content.trim());
    } else {
      const poll = parsePoll(content, L);
      if (poll) { msg.kind = 'poll'; msg.poll = poll; } // msg.text keeps the original text as a fallback
    }
    messages.push(msg);
  }

  // Group export? Then the encryption notice and all system lines come from a "sender" that is the group's name.
  let groupName = null;
  const notice = messages.find((x) => x.sender && L.encryptionNotice.test(x.text));
  if (notice && messages.some((x) => x.sender === notice.sender && L.groupSystem.test(x.text.trim()))) {
    groupName = notice.sender;
    for (const msg of messages) if (msg.sender === groupName) { msg.kind = 'system'; msg.sender = null; }
  }

  const senders = [...new Set(messages.filter((x) => x.sender).map((x) => x.sender))];

  // Detect "me": whoever "deleted this message" in the first person is the exporting user.
  let detectedMe = me;
  if (!detectedMe) {
    const self = messages.find((x) => x.kind === 'deleted' && x.selfDeleted);
    if (self) detectedMe = self.sender;
  }
  // In a 1:1 chat WhatsApp writes the encryption notice in the other person's name.
  if (!detectedMe && !groupName && senders.length === 2) {
    const n = messages.find((x) => x.sender && L.encryptionNotice.test(x.text));
    if (n) detectedMe = senders.find((s2) => s2 !== n.sender) ?? null;
  }
  // Last resort: a sender whose name is only invisible characters is the exporting user (own name is blank in the exports seen so far).
  if (!detectedMe) {
    const blank = senders.filter((n) => !n.replace(/[\s\u2800]/g, ''));
    if (blank.length === 1) detectedMe = blank[0];
  }
  // In a one-to-one chat the encryption notice at the top is written in the other person's name; it is not a message of theirs.
  if (!groupName) for (const x of messages.slice(0, 2)) if (x.sender && x.kind === 'text' && L.encryptionNotice.test(x.text)) x.kind = 'system';
  for (const msg of messages) {
    msg.outgoing = msg.sender != null && msg.sender === detectedMe;
    if (msg.kind === 'call') {
      const c = classifyCall(msg.callStatusText, !msg.outgoing, L);
      msg.callState = c.state;
      if (!c.known) warnings.push(`Unknown call status: "${msg.callStatusText}"`);
    }
  }
  if (!detectedMe) warnings.push('Could not tell which sender is "me" - please choose.');
  if (me && !senders.includes(me)) warnings.push('The name given for "me" is not a sender of this export - every message counts as received. Use the name of one of the senders.');

  // Unique, ascending send times (Signal identifies messages by author + time). Sorting is stable, so messages with
  // the same time keep their file order. (A repeated hour after a clock change was already resolved above.)
  messages.sort((a, b) => a.ts - b.ts);
  let last = 0;
  for (const msg of messages) {
    if (msg.ts <= last) msg.ts = last + 1;
    last = msg.ts;
  }
  if (omittedMedia) warnings.push(`Skipped ${omittedMedia} placeholder line(s) of media that the export left out ("image omitted" and the like). Import an export with media to add them.`);
  return { messages, senders, me: detectedMe, warnings, isGroup: groupName !== null || undefined, groupName };
}

export const whatsapp = {
  id: 'whatsapp',
  label: 'WhatsApp (iPhone export, ZIP or folder)',
  marker: '_chat.txt',
  load(dir, opts = {}) {
    return parseChat(openExport(dir).readText('_chat.txt'), opts);
  },
};
