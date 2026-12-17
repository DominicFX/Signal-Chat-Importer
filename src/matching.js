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

/**
 * Pairs of one-to-one chats that probably belong to the same person: same phone number, or the same name.
 * The chat with a Signal account (the one the person writes in) is the one to keep; otherwise the one with more messages.
 * @param {object[]} chats  summarize().chats (a recipient with `aciHex` has a Signal account)
 * @returns {{into: bigint, from: bigint, reason: 'number'|'name'}[]}
 */
export function suggestMerges(chats) {
  const people = chats.filter((c) => c.recipient?.type === 'contact');
  const pairs = [];
  const taken = new Set();
  const consider = (a, b, reason) => {
    const id = [a.chatId, b.chatId].sort().join('|');
    if (taken.has(id)) return;
    taken.add(id);
    const account = (c) => (c.recipient.aciHex ? 1 : 0);
    const keepA = account(a) !== account(b) ? account(a) > account(b) : a.messageCount !== b.messageCount ? a.messageCount > b.messageCount : a.chatId < b.chatId;
    pairs.push(keepA ? { into: a.chatId, from: b.chatId, reason } : { into: b.chatId, from: a.chatId, reason });
  };
  for (let i = 0; i < people.length; i++) for (let j = i + 1; j < people.length; j++) {
    const a = people[i], b = people[j];
    if (a.recipient.e164 && a.recipient.e164 === b.recipient.e164) consider(a, b, 'number');
  }
  for (let i = 0; i < people.length; i++) for (let j = i + 1; j < people.length; j++) {
    const a = people[i], b = people[j];
    const ta = nameTokens(a.recipient.name).join(' '), tb = nameTokens(b.recipient.name).join(' ');
    if (ta && ta === tb) consider(a, b, 'name');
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
  const base = fileName.replace(/\.zip$/i, '').replace(/[_]+/g, ' ');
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
