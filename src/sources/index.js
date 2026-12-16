// Registry of chat sources (where the messages come from).
//
// A source is an object  { id, label, marker, load(dir, opts) }:
//   marker  file name that identifies an extracted export of this source
//   load    reads the extracted export folder and returns
//           { messages, senders, me, warnings }
//
// Every message is normalized to:
//   { ts: unix ms (unique, ascending), sender: string|null, outgoing: boolean,
//     kind: 'text' | 'attachment' | 'call' | 'deleted' | 'poll' | 'empty' | 'system',
//     text: string,
//     file?: string              (attachment: path relative to the export folder)
//     video?: boolean, callState?: 'ACCEPTED'|'NOT_ACCEPTED'|'MISSED', callStatusText?: string   (call)
//     poll?: { question: string, options: { text: string, votes: number }[] }   (poll; `text` keeps the original text as fallback)
//     selfDeleted?: boolean      (deleted) }
//   A shared contact is a normal 'attachment' whose file is a .vcf; the importer turns it into a contact card.
// Anything that produces this shape can be imported - the rest of the program does not care
// where the messages came from. See CONTRIBUTING.md for how to add a source.
import { UserError } from '../errors.js';
import fs from 'node:fs';
import path from 'node:path';
import { whatsapp } from './whatsapp.js';

export const SOURCES = [whatsapp];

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
  const roots = [dir, ...fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name))];
  for (const root of roots) {
    for (const source of candidates) if (fs.existsSync(path.join(root, source.marker))) return { source, dir: root };
  }
  throw new UserError('noExportFound', { markers: candidates.map((s) => s.marker).join(', ') });
}
