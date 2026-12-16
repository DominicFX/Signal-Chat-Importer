// Source: WhatsApp chat export from the iPhone ("Export Chat" -> ZIP containing _chat.txt).
//
// Line format (German export): [DD.MM.YY, HH:MM:SS] Sender: text
// The export contains invisible Unicode direction marks, mixed line endings and multi-line
// messages. Attachments appear as a tag such as <Anhang: filename>.
//
// WhatsApp localizes the export, so all language-dependent strings live in LOCALES.
// German is verified against real exports. English is a best-effort guess from memory and
// UNTESTED - please send a (anonymized) sample if yours does not work.
import fs from 'node:fs';
import path from 'node:path';

const INVISIBLE = /[‎‏‪-‮⁦-⁩﻿]/g;
const HEADER = /^\[(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4}), (\d{1,2}):(\d{2})(?::(\d{2}))?\] ([\s\S]*)$/;

export const LOCALES = {
  de: {
    verified: true,
    attachment: /<Anhang: ([^>]+)>/,
    call: /^(Sprachanruf|Videoanruf)\.\s*(.*)$/,
    video: 'Videoanruf',
    deletedSelf: /^Du hast diese Nachricht gelöscht\.?$/,
    deletedOther: /^Diese Nachricht wurde gelöscht\.?$/,
    encryptionNotice: /Ende-zu-Ende-verschlüsselt/,
    accepted: /entgegengenommen|angenommen|dauer|\d+:\d{2}|\bmin\b|\bsek\b/,
    missed: /keine antwort|verpasst|nicht beantwortet/,
    rejected: /abgelehnt|besetzt|nicht erreichbar|fehlgeschlagen/,
  },
  en: {
    verified: false,
    attachment: /<attached: ([^>]+)>/,
    call: /^(Voice call|Video call)\.\s*(.*)$/i,
    video: 'video call',
    deletedSelf: /^You deleted this message\.?$/,
    deletedOther: /^This message was deleted\.?$/,
    encryptionNotice: /end-to-end encrypted/i,
    accepted: /answered|duration|\d+:\d{2}|\bmin\b|\bsec\b/,
    missed: /no answer|missed|unanswered/,
    rejected: /declined|busy|unavailable|failed/,
  },
};

export const clean = (s) => s.replace(INVISIBLE, '');

/** Offset (ms) of time zone `tz` relative to UTC at a given UTC instant. */
function tzOffsetMs(utcMs, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Local wall-clock time in `tz` -> Unix milliseconds. */
export function zonedToEpochMs(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = guess - tzOffsetMs(guess, tz);
  t = guess - tzOffsetMs(t, tz); // second pass for daylight-saving boundaries
  return t;
}

/**
 * Map the call status text to Signal's model.
 * @returns {{ state: 'ACCEPTED'|'NOT_ACCEPTED'|'MISSED', known: boolean }}
 */
export function classifyCall(statusText, incoming, locale = LOCALES.de) {
  const t = statusText.toLowerCase();
  if (locale.accepted.test(t)) return { state: 'ACCEPTED', known: true };
  if (locale.missed.test(t)) return { state: incoming ? 'MISSED' : 'NOT_ACCEPTED', known: true };
  if (locale.rejected.test(t)) return { state: 'NOT_ACCEPTED', known: true };
  return { state: incoming ? 'MISSED' : 'NOT_ACCEPTED', known: false };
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

/**
 * @param {string} text contents of _chat.txt
 * @param {{timeZone?: string, me?: string|null, locale?: string}} opts
 * @returns {{messages: object[], senders: string[], me: string|null, warnings: string[]}}
 */
export function parseChat(text, { timeZone = 'Europe/Berlin', me = null, locale = null } = {}) {
  const localeId = locale ?? detectLocale(text);
  const L = LOCALES[localeId];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const raw = []; // { m: header match, lines: string[] }
  for (const line of lines) {
    const m = HEADER.exec(clean(line));
    if (m) raw.push({ m, lines: [m[7]] });
    else if (raw.length) raw[raw.length - 1].lines.push(line); // continuation line
    // lines before the first message are ignored
  }

  const warnings = [];
  if (!raw.length) throw new Error('No messages recognized - this does not look like a supported WhatsApp iPhone export (expected lines like "[16.12.26, 14:39:17] Name: text").');
  if (!L.verified) warnings.push(`The "${localeId}" export language is untested - please check the result carefully.`);

  const messages = [];
  for (const { m, lines: body } of raw) {
    let yy = Number(m[3]);
    if (m[3].length === 2) yy += 2000;
    const ts = zonedToEpochMs(yy, Number(m[2]), Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0), timeZone);
    const joined = body.join('\n');
    // The sender ends at the first ": " or at a ":" at the end of the line (empty message).
    const first = joined.split('\n', 1)[0];
    let sep = first.indexOf(': ');
    let skip = 2;
    if (sep < 0 && first.endsWith(':')) { sep = first.length - 1; skip = 1; }
    if (sep < 0) { messages.push({ ts, sender: null, kind: 'system', text: clean(joined).trim() }); continue; }
    const sender = clean(joined.slice(0, sep)).trim();
    const content = clean(joined.slice(sep + skip)).replace(/^\n/, '').replace(/\n+$/, '');
    const msg = { ts, sender, kind: 'text', text: content };
    if (content.trim() === '') { msg.kind = 'empty'; warnings.push(`Skipped an empty message from "${sender}" (content not included in the export?).`); }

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
      msg.callStatusText = call[2].trim();
    } else if (L.deletedSelf.test(content.trim()) || L.deletedOther.test(content.trim())) {
      msg.kind = 'deleted';
      msg.selfDeleted = L.deletedSelf.test(content.trim());
    }
    messages.push(msg);
  }

  const senders = [...new Set(messages.filter((x) => x.sender).map((x) => x.sender))];

  // Detect "me": whoever "deleted this message" in the first person is the exporting user.
  let detectedMe = me;
  if (!detectedMe) {
    const self = messages.find((x) => x.kind === 'deleted' && x.selfDeleted);
    if (self) detectedMe = self.sender;
  }
  // In a 1:1 chat WhatsApp writes the encryption notice in the other person's name.
  if (!detectedMe && senders.length === 2) {
    const notice = messages.find((x) => x.sender && L.encryptionNotice.test(x.text));
    if (notice) detectedMe = senders.find((n) => n !== notice.sender) ?? null;
  }
  for (const msg of messages) {
    msg.outgoing = msg.sender != null && msg.sender === detectedMe;
    if (msg.kind === 'call') {
      const c = classifyCall(msg.callStatusText, !msg.outgoing, L);
      msg.callState = c.state;
      if (!c.known) warnings.push(`Unknown call status: "${msg.callStatusText}"`);
    }
  }
  if (!detectedMe) warnings.push('Could not tell which sender is "me" - please choose.');

  // Unique, ascending send times (Signal identifies messages by author + time).
  messages.sort((a, b) => a.ts - b.ts);
  let last = 0;
  for (const msg of messages) {
    if (msg.ts <= last) msg.ts = last + 1;
    last = msg.ts;
  }
  return { messages, senders, me: detectedMe, warnings };
}

export const whatsapp = {
  id: 'whatsapp',
  label: 'WhatsApp (iPhone export, ZIP or folder)',
  marker: '_chat.txt',
  load(dir, opts = {}) {
    return parseChat(fs.readFileSync(path.join(dir, '_chat.txt'), 'utf8'), opts);
  },
};
