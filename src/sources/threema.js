// Source: Threema chat export of the iPhone app ("Export chat": a password-protected ZIP with messages.txt and the media).
//
// Layout (read from the app's source code; only the file format was taken from it, no code):
//   >>> 29. Dezember 2026 um 15:43:00 MEZ: text                 own message
//   <<< (Name) 29. Dezember 2026 um 15:43:00 MEZ: text          someone else in a group
//   <<< 29. Dezember 2026 um 15:43:00 MEZ: text                 the other person of a one-to-one chat
// Every message ends with CR LF; the lines of one message are separated by a bare LF. A reply starts with
// [Name: "the answered text"]. A file is "Datei (name-in-the-zip)", calls and notices are sentences in the language of the phone.
//
// What was verified: ONE real export (German, a group with only its owner: text, a voice message, a picture, notices).
// Everything else (other people, replies, calls, polls, captions, locations, older message types, English) follows the
// source code of the app and is UNTESTED. The Android app writes a different file, which is not read yet.
import { UserError } from '../errors.js';
import { openExport } from '../zipfs.js';
import { titleFromFileName } from '../matching.js';
import { zonedCandidates } from './whatsapp.js';

const MONTHS = {
  de: ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'],
  en: ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'],
};
const monthNumber = (name) => {
  const n = name.toLowerCase().replace(/\.$/, '');
  for (const list of Object.values(MONTHS)) {
    const i = list.findIndex((x) => x === n || (n.length >= 3 && x.startsWith(n)));
    if (i >= 0) return i + 1;
  }
  return 0;
};

const TIME = String.raw`(\d{1,2}):(\d{2}):(\d{2})(?:[\s  ]*([AaPp])\.?[Mm]\.?)?(?:[\s  ]+((?:GMT|UTC)(?:[+\-−]\d{1,2}(?::\d{2})?)?|[A-Z]{2,5}))?`;
// day-month-year ("29. Dezember 2026 um …", "29 December 2026 at …") and month-day-year ("December 29, 2026 at …")
const DATE = String.raw`(?:(\d{1,2})\.?\s+(\p{L}+\.?)\s+(\d{4})|(\p{L}+\.?)\s+(\d{1,2}),\s+(\d{4}))(?:\s+(?:um|at))?,?\s+` + TIME;
const HEADER = new RegExp(String.raw`^(>>>|<<<) (?:\(([^\n]*?)\) )?` + DATE + ': ', 'u');

/** Minutes east of UTC for the zone written after the time, or null if it does not tell (then the chosen time zone is used). */
function zoneOffset(zone) {
  if (!zone) return null;
  if (zone === 'MEZ' || zone === 'CET') return 60;
  if (zone === 'MESZ' || zone === 'CEST') return 120;
  const m = /^(?:GMT|UTC)(?:([+\-−])(\d{1,2})(?::(\d{2}))?)?$/.exec(zone);
  if (!m) return null;
  return m[1] ? (m[1] === '+' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
}

// Calls are written as a sentence; the direction is that of the message.
const CALLS = [
  [/^(Eingehender Anruf|Incoming Call|Ausgehender Anruf|Outgoing Call)$/, () => 'ACCEPTED'],
  [/^(Verpasster Anruf|Missed Call)$/, (incoming) => (incoming ? 'MISSED' : 'NOT_ACCEPTED')],
  [/^(Anruf abgebrochen|Call Canceled|Anruf abgelehnt|Call Rejected|Anrufempfänger nicht verfügbar|Call recipient is unavailable)$/, () => 'NOT_ACCEPTED'],
  [/^[^\n]{1,30}-Anrufe sind auf dem Zielgerät deaktiviert$|^[^\n]{1,30} Calls disabled by recipient$/, () => 'NOT_ACCEPTED'],
];

// Notices of the app. They carry no sender name and are not messages; those in GROUP_NOTICES only occur in groups.
const GROUP_NOTICES = [
  /^\*(Sie sind alleine hier|Sie sind nicht mehr alleine in diesem Chat|Diese Gruppe ist verwaist|You’re alone in here|You’re no longer alone in this chat|This group is orphaned)\*\n/,
  /^(Gruppenbild aktualisiert|Group picture changed|Gruppenanruf hat geendet|Group call has ended)$/,
  /^(Sie haben einen Gruppenanruf gestartet|You started a group call|[^\n]{1,80} (hat einen Gruppenanruf gestartet|started a group call))$/,
  /^(Ein Gruppenanruf wurde gestartet|A group call was started)\. /,
  /^(Sie (wurden der Gruppe hinzugefügt|haben die Gruppe verlassen|wurden aus der Gruppe entfernt)|You (were added to|have left|were removed from) the group)\.$/,
  /^[^\n]{1,80} (wurde zur Gruppe hinzugefügt|wurde aus der Gruppe entfernt|hat die Gruppe verlassen|was added to the group|was removed from the group|left the group)$/,
];
const RENAMED = /^(?:Gruppe umbenannt in «([^\n]*)»|Group renamed to “([^\n]*)”)$/;
const NOTICES = [
  /^(Perfect Forward Secrecy |Die Perfect-Forward-Secrecy-Sitzung |The Perfect Forward Secrecy session )/,
  /^(Nachrichten mit diesem Kontakt sind nun durch|Nachrichten, die in diesem Chat empfangen werden, sind nun durch|Eine Nachricht ohne) Perfect Forward Secrecy /,
  /^(Messages with this chat partner are now protected|Messages received in this chat are now protected|A message without Perfect Forward Secrecy )/,
  /^(Eine Nachricht ist|\d+ Nachrichten sind) seit der letzten Nachricht verlorengegangen\.$|^(One message has|\d+ messages have) been lost since the last message\.$/,
  /^(Eine Nachricht wurde in falscher Reihenfolge empfangen|A message was received out of order) /,
  /^(Dieser Kontakt verwendet|This contact uses) [^\n]{1,60}\.$/,
  /^(«[^\n]*» hat in «[^\n]*» (abgestimmt|Änderungen vorgenommen)|“[^\n]*” (voted in|changed the vote in) “[^\n]*”)$/,
  /^(Stimme für unbekannte Umfrage erhalten\.|Received vote message for unknown Poll|Neue Stimme in «[^\n]*» erhalten|Received new vote in “[^\n]*”)$/,
];

// Names that the export gives to files: 20261229-154319-438-file-<name>, …-image.jpg, …-audio.m4a (the last two: old messages)
const EXPORT_NAME = /^\d{8}-\d{6}-\d{3}-(file-.+|image\.\w+|audio\.\w+)$/;
const NOT_DOWNLOADED = / (Datei wurde gelöscht oder nicht heruntergeladen\.|File has not been downloaded or has been deleted\.)$/;
const VOICE_NAME = /-file-voice[_ -]|-audio\.m4a$/i;

/** "Datei (name)", "Bild (name), Untertitel: …", "Video (1:05,name)": the file and its caption, or null if it is a normal text. */
function fileOf(body) {
  const open = /^(Datei|File|Bild|Image|Video|Sprachnachricht|Voice Message) \(/.exec(body);
  if (!open) return null;
  const rest = body.slice(open[0].length), timed = /^(Video|Sprachnachricht|Voice Message)$/.test(open[1]);
  // the name and the caption may hold brackets themselves: the caption starts at the first "), Untertitel: ", else the name ends the line
  const cap = /\), (?:Untertitel|Caption): /.exec(rest);
  if (!cap && !rest.endsWith(')')) return null;
  let name = cap ? rest.slice(0, cap.index) : rest.slice(0, -1);
  if (timed) { const t = /^\d+:\d+,/.exec(name); if (!t) return null; name = name.slice(t[0].length); }
  const missing = NOT_DOWNLOADED.test(name);
  name = name.replace(NOT_DOWNLOADED, '');
  if (!EXPORT_NAME.test(name)) return null;
  return { name, missing, caption: cap ? rest.slice(cap.index + cap[0].length) : '' };
}

/** "Umfrage: title- first\n- second\n" (the app writes no line break after the title) as readable text, or null. */
function pollText(body) {
  const m = /^(?:Umfrage|Poll): ([^\n]*?)- ([\s\S]*)\n$/.exec(body);
  return m ? `📊 ${m[1]}\n- ${m[2]}` : null;
}

export function parseThreema(text, { timeZone = 'Europe/Berlin', me = null, fileName = '', has = () => true } = {}) {
  const records = [];
  for (const chunk of text.replace(/^﻿/, '').split(/\r\n(?=(?:>>>|<<<) )/)) {
    const part = chunk.replace(/\r\n$/, '');
    const m = HEADER.exec(part);
    if (m) records.push({ m, body: part.slice(m[0].length) });
    else if (records.length) records[records.length - 1].body += `\n${part}`; // a line of the message that only looks like the start of one
  }
  if (!records.length) {
    if (/^\[[^\]\n]*\d[^\]\n]*\] /.test(text)) throw new UserError('threemaAndroid');
    throw new UserError('noMessages');
  }

  const german = records.some((r) => /^\d{1,2}\. /.test(r.m.input.slice(r.m.input.search(/\d/))));
  const myName = german ? 'Ich' : 'Me';
  const partnerName = titleFromFileName(fileName) || 'Threema';
  let groupName = null, groupSigns = false, notices = 0, omitted = 0, prevTs = -Infinity;
  const names = new Set(), messages = [];

  for (const { m, body } of records) {
    const [, arrow, name, d1, mo1, y1, mo2, d2, y2, h, mi, s, ampm, zone] = m;
    const y = Number(y1 ?? y2), mo = monthNumber(mo1 ?? mo2), d = Number(d1 ?? d2);
    let hour = Number(h);
    if (ampm) hour = (hour % 12) + (ampm.toLowerCase() === 'p' ? 12 : 0);
    if (!mo) throw new UserError('noMessages');
    const offset = zoneOffset(zone);
    let ts;
    if (offset !== null) ts = Date.UTC(y, mo - 1, d, hour, Number(mi), Number(s)) - offset * 60000;
    else {
      const cands = zonedCandidates(y, mo, d, hour, Number(mi), Number(s), timeZone);
      ts = cands.find((c) => c >= prevTs) ?? cands[cands.length - 1];
    }
    prevTs = ts;

    const outgoing = arrow === '>>>';
    const sender = outgoing ? myName : name ?? partnerName;
    if (!outgoing && name !== undefined) { names.add(name); groupSigns = true; }
    const msg = { ts, sender, outgoing, kind: 'text', text: body };

    if (name === undefined) { // the app's notices and calls have no sender name
      const renamed = RENAMED.exec(body);
      if (renamed) { groupName = renamed[1] ?? renamed[2]; groupSigns = true; notices++; continue; }
      if (GROUP_NOTICES.some((r) => r.test(body))) { groupSigns = true; notices++; continue; }
      if (NOTICES.some((r) => r.test(body))) { notices++; continue; }
      const call = CALLS.find(([r]) => r.test(body));
      if (call) { messages.push({ ...msg, kind: 'call', video: false, callState: call[1](!outgoing), callStatusText: body }); continue; }
    }

    let content = body;
    const quote = /^\[([^\n]*?): "([\s\S]*?)"\] /.exec(content);
    if (quote) content = content.slice(quote[0].length);
    const file = fileOf(content);
    if (file) {
      msg.text = file.caption;
      if (!file.missing && has(file.name)) {
        msg.kind = 'attachment';
        msg.file = file.name;
        if (VOICE_NAME.test(file.name)) msg.voice = true;
      } else {
        omitted++;
        if (!file.caption) msg.kind = 'empty'; else msg.captionOfOmitted = true;
      }
    } else msg.text = pollText(content) ?? content;

    if (quote && msg.kind !== 'empty') {
      const [, who, preview] = quote;
      const line = `↩ ${preview.replace(/\s+/g, ' ').trim()}`;
      const answered = findAnswered(messages, who === 'Ich' || who === 'Me', who, preview);
      if (answered) {
        answered.tgId ??= `threema-${messages.indexOf(answered)}`;
        msg.replyTo = answered.tgId;
        msg.bare = { text: msg.text };
      }
      msg.text = msg.text ? `${line}\n${msg.text}` : line;
    }
    messages.push(msg);
  }

  messages.sort((a, b) => a.ts - b.ts);
  let last = 0;
  for (const msg of messages) {
    if (msg.ts <= last) msg.ts = last + 1;
    last = msg.ts;
  }
  const warnings = ['Threema exports are new here: only one real export (iPhone, German) was checked. Please look through the result.'];
  if (omitted) warnings.push(`${omitted} file(s) named in the export are not in it (not downloaded, deleted, or exported without media).`);
  if (notices) warnings.push(`${notices} notice(s) of the app (group renamed, encryption and the like) are not messages and were left out.`);
  const detectedMe = me ?? myName;
  if (me && me !== myName) for (const msg of messages) msg.outgoing = msg.sender === me;
  const others = groupSigns ? [...names] : [partnerName];
  return {
    messages, senders: [myName, ...others], me: detectedMe, warnings,
    isGroup: groupSigns || undefined,
    groupName: groupSigns ? groupName ?? partnerName : null,
  };
}

/** The earlier message a quote refers to. The export names the author and repeats the text, so the newest match wins. */
function findAnswered(messages, own, who, preview) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind !== 'text' && m.kind !== 'attachment') continue;
    if (own ? !m.outgoing : m.outgoing || (m.sender !== who && who !== '')) continue;
    const text = m.bare?.text ?? m.text;
    if (text && (text === preview || (preview.length >= 15 && text.startsWith(preview)))) return m;
  }
  return null;
}

export const threema = {
  id: 'threema',
  label: 'Threema (iPhone "Export chat", password-protected ZIP)',
  marker: 'messages.txt',
  detect(root) {
    if (!root.has(this.marker)) return null;
    if (root.encrypted) return root; // the text can only be read with the password
    return /^﻿?(>>>|<<<) /.test(root.readText(this.marker).slice(0, 8)) ? root : null;
  },
  load(dir, opts = {}) {
    const fsx = openExport(dir);
    if (fsx.encrypted) fsx.unlock(opts.password);
    return parseThreema(fsx.readText(this.marker), { ...opts, has: (n) => fsx.has(n) });
  },
};
