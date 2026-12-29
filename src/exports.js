// Describes a chat export for the UI: who is in it, how many messages, and what it tells us about the chat partner.
import path from 'node:path';
import { findPhones, titleFromFileName } from './matching.js';

/** Load an export with the given settings and summarize it. `loaded` is kept so it need not be parsed again. */
export function describeExport(source, dir, fileName, { me = null, timeZone = 'Europe/Berlin', password = null } = {}) {
  const loaded = source.load(dir, { me, timeZone, password, fileName: path.basename(fileName) });
  const counts = {};
  let first = Infinity, last = -Infinity;
  for (const m of loaded.messages) {
    counts[m.kind] = (counts[m.kind] ?? 0) + 1;
    if (m.kind !== 'system') { first = Math.min(first, m.ts); last = Math.max(last, m.ts); }
  }
  const partners = loaded.senders.filter((s) => s !== loaded.me);
  const isGroup = loaded.isGroup ?? partners.length >= 2;
  const fileTitle = titleFromFileName(path.basename(fileName));
  const names = [...new Set([...partners, fileTitle].filter(Boolean))];
  const phones = [...new Set(names.flatMap((n) => findPhones(n)))];
  const title = (loaded.groupName ?? (partners.length === 1 ? partners[0] : fileTitle)) || fileTitle || fileName;
  return {
    loaded,
    info: {
      source: source.id,
      title: title.replace(/[‎‏‪-‮⠀]/g, '').trim() || '(invisible name)',
      senders: loaded.senders,
      me: loaded.me,
      counts,
      voices: loaded.messages.filter((m) => m.kind === 'attachment' && m.file && (m.voice ?? /-AUDIO-/.test(m.file))).length,
      firstTs: Number.isFinite(first) ? first : null,
      lastTs: Number.isFinite(last) ? last : null,
      warnings: loaded.warnings,
      isGroup,
      groupName: loaded.groupName ?? null,
      partners,
      names,
      phones,
    },
  };
}
