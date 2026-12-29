// Suggests which existing Signal chat an exported chat belongs to: by phone number first, then by name.
// These are hints only - the user always has the last word.

import { asciiDigits } from './text.js';

/**
 * Lowercase words without Latin accents, digits, symbols or invisible characters ("Jörg Schröder²" -> ["jorg", "schroder"]).
 * Works for every script. Marks that are part of a letter (Hindi vowel signs, Bengali, Thai ...) are kept; only accents
 * on Latin letters, Arabic vowel marks / tatweel and Hebrew points are dropped, so "مُحَمَّد" equals "محمد".
 * Chinese and Japanese have no spaces: such a name is one word, which is compared as a whole.
 */
export function nameTokens(s) {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u0640\u064b-\u065f\u0670\u05b0-\u05c7]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
}

/** A name for comparing two chats of one person: accents and case are ignored, but digits are kept ("Contact 62" is not "Contact 141"). */
const exactName = (s) => (s ?? '').normalize('NFKD')
  .replace(/[\u0300-\u036f\u0640\u064b-\u065f\u0670\u05b0-\u05c7]/g, '')
  .toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/**
 * Pairs of one-to-one chats that probably belong to the same person, for merging them. Deliberately strict, because a wrong
 * suggestion costs the user attention and a long list of them hides the real ones:
 *  - one chat is without a Signal account (typically an imported one: a name and a number) and the other has an account;
 *    two chats with accounts are two different people, even with the same name;
 *  - the same phone number, or the very same name (accents/case ignored, digits kept);
 *  - only when the match is unique on both sides: two chats with the same name that could both be meant are not suggested
 *    (the user can still pick them by hand).
 * @param {object[]} chats  summarize().chats (a recipient with `aciHex` has a Signal account)
 * @returns {{into: bigint, from: bigint, reason: 'number'|'name'}[]}  `into` is the chat with the account, `from` the one without
 */
export function suggestMerges(chats) {
  const people = chats.filter((c) => c.recipient?.type === 'contact');
  const withAccount = people.filter((c) => c.recipient.aciHex), without = people.filter((c) => !c.recipient.aciHex);
  const group = (list, keyOf) => { const m = new Map(); for (const c of list) { const k = keyOf(c); if (k) m.set(k, [...(m.get(k) ?? []), c]); } return m; };
  const pairs = [], used = new Set();
  for (const [reason, keyOf] of [['number', (c) => c.recipient.e164], ['name', (c) => exactName(c.recipient.name)]]) {
    const into = group(withAccount, keyOf), from = group(without, keyOf);
    for (const [k, f] of from) {
      const i = into.get(k);
      if (f.length !== 1 || i?.length !== 1 || used.has(f[0].chatId)) continue; // not unique: no suggestion
      used.add(f[0].chatId);
      pairs.push({ into: i[0].chatId, from: f[0].chatId, reason });
    }
  }
  return pairs;
}

/** Phone numbers in international format (+...) found in a text, normalized to "+digits". */
export function findPhones(text) {
  const out = new Set();
  // Only spaces/dots/dashes between digits - never a line break, so two names can not merge into one number.
  for (const m of asciiDigits(text ?? '').matchAll(/\+\d[\d ().\u00a0\u202f\u2011-]{6,18}\d/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 8 && digits.length <= 15) out.add(`+${digits}`);
  }
  return [...out];
}

/** Name of the chat partner from a typical export file name ("WhatsApp Chat - Name.zip"). */
export function titleFromFileName(fileName) {
  const base = fileName.replace(/\.(zip|txt)$/i, '').replace(/[_]+/g, ' ');
  const threema = /^threema[\s-]+(.+?)[\s-]+\d{8,14}(?:\s*\(\d+\))?$/i.exec(base.trim()); // "Threema_Name_202612291559.zip"
  if (threema) return threema[1].trim();
  const m = /^(?:whatsapp[\s-]*chat[\s-]*(?:with|mit|avec|con)?[\s-]*)(.+)$/i.exec(base.trim());
  return (m ? m[1] : base).replace(/^[\s-]+|[\s-]+$/g, '').trim();
}

/**
 * @param {{phones: string[], names: string[]}} exp   what the export tells about the chat partner
 * @param {object[]} chats                          summarize().chats
 * @returns {{chatId: bigint, reason: 'number'|'name'|'partial', confidence: number, label: string}|null}
 */
export function suggestTarget(exp, chats) {
  const expTokens = exp.names.map(nameTokens).filter((t) => t.length);
  let best = null;
  const consider = (cand) => { if (!best || cand.confidence > best.confidence) best = cand; };

  for (const c of chats) {
    const r = c.recipient;
    if (!r || r.type !== 'contact') continue;
    if (r.e164 && exp.phones.includes(r.e164)) {
      consider({ chatId: c.chatId, reason: 'number', confidence: 100, detail: r.e164, label: `same phone number (${r.e164})` });
      continue;
    }
    const aliases = (r.aliases ?? [r.name]).map(nameTokens).filter((t) => t.length);
    for (const a of aliases) for (const e of expTokens) {
      const same = a.length === e.length && a.every((w) => e.includes(w));
      if (same) { consider({ chatId: c.chatId, reason: 'name', confidence: 80, label: 'same name' }); continue; }
      const sub = (small, big) => small.every((w) => big.includes(w));
      if (sub(a, e) || sub(e, a) || a[0] === e[0]) consider({ chatId: c.chatId, reason: 'partial', confidence: 50, label: 'similar name - please check' });
    }
  }
  return best;
}

/** Suggest the Signal group with the same name as an exported group. */
export function suggestGroup(title, chats) {
  const t = nameTokens(title);
  if (!t.length) return null;
  for (const c of chats) {
    if (c.recipient?.type !== 'group') continue;
    const g = nameTokens(c.recipient.name);
    if (g.length === t.length && g.every((w) => t.includes(w))) return { chatId: c.chatId, reason: 'name', confidence: 80, label: 'same group name' };
  }
  return null;
}

/** For each sender of a group export: which member of the Signal group is it (by phone number, then name)? */
export function suggestMembers(senders, members) {
  const asChats = members.map((m) => ({ chatId: m.id, recipient: { type: 'contact', name: m.name, e164: m.e164, aliases: m.aliases ?? [m.name] } }));
  const out = {};
  for (const sender of senders) {
    const sug = suggestTarget({ phones: findPhones(sender), names: [sender] }, asChats);
    if (sug && sug.reason !== 'partial') out[sender] = { id: sug.chatId, label: sug.label, reason: sug.reason, detail: sug.detail };
  }
  // one sender and one member: the only possible match
  if (senders.length === 1 && members.length === 1 && !out[senders[0]]) out[senders[0]] = { id: members[0].id, label: 'only member', reason: 'only' };
  return out;
}
