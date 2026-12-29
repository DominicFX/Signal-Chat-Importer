// Registry of chat sources (where the messages come from).
//
// A source is an object  { id, label, marker, load(dir, opts) }:
//   marker  file name that identifies an export of this source
//   detect  optional: detect(root) returns the export file system to read from (or null) - for containers like an encrypted export
//   load    reads the export (see zipfs.js: a ZIP or folder, nothing is extracted) and returns
//           (opts: me, timeZone, password, fileName)
//           { messages, senders, me, warnings }
//
// Every message is normalized to:
//   { ts: unix ms (unique, ascending), sender: string|null, outgoing: boolean,
//     kind: 'text' | 'attachment' | 'call' | 'deleted' | 'poll' | 'empty' | 'system',
//     text: string,
//     file?: string              (attachment: file name inside the export)
//     video?: boolean, callState?: 'ACCEPTED'|'NOT_ACCEPTED'|'MISSED'|'MISSED_NOTIFICATION_PROFILE', callStatusText?: string   (call)
//     poll?: { question: string, options: { text: string, votes: number }[] }   (poll; `text` keeps the original text as fallback)
//     selfDeleted?: boolean      (deleted)
//     rich?: { text, ranges: {start, length, style}[] }   (text with ready-made Signal text styles, instead of WhatsApp markup in `text`)
//     voice?: boolean, sticker?: boolean, gif?: boolean   (attachment: a voice message / a sticker / a looping animation, when the file name does not say so) }
//     tgId?: string, replyTo?: string, bare?: { text, rich }   (a reply: this message's id, the id of the message it answers, and its text without the "↩ ..." line;
//                                  the importer makes a real Signal reply of it when the answered message is part of the import)
//   A shared contact is a normal 'attachment' whose file is a .vcf; the importer turns it into a contact card.
// Anything that produces this shape can be imported - the rest of the program does not care
// where the messages came from. See CONTRIBUTING.md for how to add a source.
import { UserError } from '../errors.js';
import { openExport } from '../zipfs.js';
import { whatsapp } from './whatsapp.js';
import { telegram } from './telegram.js';
import { threema } from './threema.js';

export const SOURCES = [whatsapp, telegram, threema];

export const getSource = (id) => {
  const s = SOURCES.find((x) => x.id === id);
  if (!s) throw new Error(`Unknown source "${id}". Available: ${SOURCES.map((x) => x.id).join(', ')}`);
  return s;
};

/**
 * Find the export inside `dir` (directly or one folder deeper) and tell which source it is.
 * @returns {{ source: object, dir: string }}
 */
export function detectSource(dir, sourceId = 'auto') {
  const candidates = sourceId === 'auto' ? SOURCES : [getSource(sourceId)];
  const top = openExport(dir);
  const roots = [top, ...top.subdirs().map((d) => top.sub(d))];
  for (const root of roots) {
    for (const source of candidates) {
      // a source may unpack the container itself (an encrypted export); otherwise the marker file identifies it
      const found = source.detect ? source.detect(root) : root.has(source.marker) ? root : null;
      if (found) return { source, dir: found };
    }
  }
  throw new UserError('noExportFound', { markers: candidates.map((s) => s.marker).join(', ') });
}
