// The developer report: what a chat export is BUILT like, without what it says. It works for exports the program does not know yet
// (another phone, another language, another messenger), which is what support for them is made from.
//
// Kept: file types, sizes and counts; the shape of file names and lines (every unknown word becomes `a`, every digit `9`, names become
// <S>); invisible control characters by their code; tag and class names of HTML, key names and value types of JSON; the words of the
// system markers a messenger writes in angle brackets or at the end of a line ("<Media omitted>"), if the same marker repeats.
// Never kept: message text, names, phone numbers, links, file contents.
import { openExport, openSourceExport } from './zipfs.js';
import { prepareExport } from './pipeline.js';
import { describeExport } from './exports.js';
import { shapeOf, lineShapes } from './debugInfo.js';

const MAX_TEXT = 8 * 1048576;   // how much of one text file is looked at
const MAX_LINES = 40_000;
const NAME_WORDS = new Set(('img vid ptt aud stk doc wa whatsapp chat chats with mit photo photos audio video videos sticker stickers voice ' +
  'message messages result files css js signal telegram desktop export image images documents contacts media thumb _chat').split(' '));
const TEXT_EXT = new Set(['txt', 'html', 'htm', 'json', 'xml', 'csv', '']);
const extOf = (name) => { const base = name.split('/').pop(); const m = /\.([A-Za-z0-9]{1,6})$/.exec(base); return m ? m[1].toLowerCase() : ''; };
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const top = (map, limit) => [...map].sort((a, b) => b[1] - a[1]).slice(0, limit);
const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);

/** A file or folder name with everything personal replaced: "WhatsApp Chat with Max.txt" -> "WhatsApp Chat with a.txt". */
export function nameShape(name) {
  return String(name).normalize('NFC').split('/').map((part) => {
    const m = /^(.*?)(\.[A-Za-z0-9]{1,6})?$/.exec(part), stem = m[1], ext = m[2] ?? '';
    const shaped = stem.replace(/[\p{L}\p{M}]+/gu, (w) => (NAME_WORDS.has(w.toLowerCase()) ? w : 'a')).replace(/\p{Nd}/gu, '9')
      .replace(/\p{Extended_Pictographic}/gu, 'e').replace(/(a[ _.-]){3,}a/g, 'a…a').slice(0, 60);
    return shaped + ext.toLowerCase();
  }).join('/');
}

/** Invisible characters matter for reading a format and say nothing about anyone: written out by their code. */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202f\u2066-\u2069\ufeff\u00a0\u2800]/g;
const codeOf = (c) => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`;

// The start of a line that looks like a message: date, time and the separator, in the ways messengers write it.
const STAMP = /^([\u200e\u200f\ufeff]*\[?\p{Nd}{1,4}[./-]\p{Nd}{1,2}[./-]\p{Nd}{1,4},?\s+(?:(?:um|at|à|a las)\s+)?\p{Nd}{1,2}[:.h]\p{Nd}{2}(?:[:.]\p{Nd}{2})?(?:[\s\u202f]*[AaPp]\.?\s?[Mm]\.?)?(?:\]|\s+[-–])?\s*)/u;
const stampShape = (s) => s.replace(INVISIBLE, codeOf).replace(/(?<!<U\+[0-9A-F]{0,3})\p{Nd}/gu, '9').replace(/(?<![<+0-9A-Z])\b(?!um\b|at\b|am\b|pm\b)\p{Ll}{3,}/gu, 'a');
const lineShape = (s) => shapeOf(s).replace(/\p{Extended_Pictographic}(?:[\ufe0f\u200d]|\p{Extended_Pictographic})*/gu, 'e');

/** Lines of a chat text: how messages start, what comes after the sender, and lines without a sender (system lines). */
function textShapes(text) {
  const out = [], starts = new Map(), bodies = new Map(), system = new Map(), plain = new Map(), markers = new Map(), attached = new Map(), invisible = new Map(), senders = new Set();
  const lines = text.split(/\r\n|\n|\r/);
  let messages = 0, continuation = 0;
  for (const line of lines.slice(0, MAX_LINES)) {
    for (const c of line.match(INVISIBLE) ?? []) bump(invisible, codeOf(c));
    const bare = line.replace(INVISIBLE, ' ');
    for (const f of bare.match(/[^\s:<>()"\/]{1,80}\.(?:jpe?g|png|webp|gif|mp4|mov|3gp|opus|ogg|m4a|mp3|aac|amr|pdf|vcf|docx?|xlsx?|zip)\b/gi) ?? []) bump(attached, nameShape(f));
    for (const mk of [...bare.matchAll(/<[^<>\n\d@]{3,40}>/g), ...bare.matchAll(/\([^()\n\d@]{3,30}\)\s*$/g)]) bump(markers, mk[0].trim());
    const m = STAMP.exec(line);
    if (!m) {
      if (messages) continuation++;
      else if (line.trim()) bump(plain, lineShape(line.replace(INVISIBLE, '')));
      continue;
    }
    messages++;
    bump(starts, stampShape(m[1]));
    const rest = line.slice(m[1].length);
    const sep = rest.indexOf(': ');
    if (sep >= 0 && sep <= 60) {
      senders.add(rest.slice(0, sep));
      const body = rest.slice(sep + 2);
      bump(bodies, lineShape(body.replace(INVISIBLE, '')) || '(empty)');
    } else bump(system, lineShape(rest.replace(INVISIBLE, '')) || '(empty)');
  }
  out.push(`  lines: ${lines.length}${lines.length > MAX_LINES ? ` (the first ${MAX_LINES} read)` : ''}; look like a message start: ${messages}; continuation lines: ${continuation}; different senders: ${senders.size}`);
  const list = (title, map, limit) => { if (map.size) out.push(`  ${title} (${map.size} shapes, most frequent first):`, ...top(map, limit).map(([k, n]) => `    ${n} x  ${k}`)); };
  list('message start (date, time, separator)', starts, 8);
  list('after the sender', bodies, 25);
  list('lines with a date but no sender', system, 25);
  list('lines without a date (before the first message)', plain, 15);
  list('repeated markers', new Map([...markers].filter(([, n]) => n >= 3)), 15);
  list('names of attached files', attached, 15);
  list('invisible characters', invisible, 8);
  return out;
}

/** An HTML or XML file: which tags and classes it is built of. */
function markupShapes(text) {
  const tags = new Map();
  for (const m of text.matchAll(/<([A-Za-z][\w:-]{0,30})\b([^<>]{0,400})>/g)) {
    const cls = /\bclass\s*=\s*"([^"]{0,200})"/.exec(m[2])?.[1].split(/\s+/).filter((c) => /^[A-Za-z][\w-]{0,30}$/.test(c)).sort().join('.');
    const attrs = [...m[2].replace(/"[^"]*"|'[^']*'/g, '""').matchAll(/([A-Za-z_:][\w:.-]{0,30})=/g)].map((a) => a[1]).filter((a) => a !== 'class');
    bump(tags, `${m[1].toLowerCase()}${cls ? '.' + cls : ''}${attrs.length ? `[${[...new Set(attrs)].sort().join(',')}]` : ''}`);
  }
  return ['  tags and classes (most frequent first):', ...top(tags, 50).map(([k, n]) => `    ${n} x  ${k}`)];
}

/** A JSON file: key names and the type of their values. Keys that could be names are replaced. */
function jsonShapes(text) {
  let data;
  try { data = JSON.parse(text); } catch { return ['  not readable as JSON (or cut off)']; }
  const paths = new Map();
  let seen = 0;
  const walk = (v, at, depth) => {
    if (seen++ > 200_000 || depth > 8) return;
    if (Array.isArray(v)) { bump(paths, `${at}: array`); for (const x of v) walk(x, `${at}[]`, depth + 1); return; }
    if (v && typeof v === 'object') {
      const keys = Object.keys(v), many = keys.length > 40; // an object used as a list: its keys are data
      for (const k of keys) walk(v[k], `${at}.${!many && /^[a-z][a-z0-9_]{0,30}$/i.test(k) && !/^[A-Z][a-z]+$/.test(k) ? k : '<key>'}`, depth + 1);
      return;
    }
    const last = at.split('.').pop();
    const word = typeof v === 'string' && /^(type|action|media_type|mime_type|kind)$/i.test(last) && /^[a-z][a-z0-9_/.+-]{0,40}$/i.test(v) ? ` = "${v}"` : '';
    bump(paths, `${at}: ${v === null ? 'null' : typeof v}${word}`);
  };
  walk(data, '$', 0);
  return ['  keys and value types:', ...top(paths, 80).map(([k, n]) => `    ${n} x  ${k}`)];
}

function textSection(name, buf) {
  const text = buf.toString('utf8'), head = text.slice(0, 2000).trimStart(), ext = extOf(name);
  if (buf.subarray(0, 4000).includes(0)) return [`  not a text file (starts like: ${magicOf(buf)})`];
  if (ext === 'json' || /^[[{]\s*["[{]/.test(head)) return jsonShapes(text);
  if (ext === 'html' || ext === 'htm' || ext === 'xml' || head.startsWith('<')) return markupShapes(text);
  return textShapes(text);
}
const magicOf = (buf) => (buf.subarray(0, 15).toString('latin1') === 'SQLite format 3' ? 'an SQLite database' : buf.subarray(0, 4).toString('latin1') === '%PDF' ? 'a PDF' : 'unknown binary data');

/** The files of an export: how many of which kind, what their names look like, and the shape of the text files. */
function contents(root, fileName, single) {
  const out = [], kinds = new Map(), names = new Map(), texts = [];
  const all = root.names();
  let total = 0;
  for (const n of all) {
    const real = single ? fileName : n, ext = extOf(real), bytes = root.sizeOf(n);
    total += bytes;
    const k = kinds.get(ext) ?? { count: 0, bytes: 0 }; k.count++; k.bytes += bytes; kinds.set(ext, k);
    bump(names, nameShape(real));
    if (TEXT_EXT.has(ext) || single) texts.push({ n, real, ext, bytes });
  }
  out.push(`  files inside: ${all.length}, ${size(total)}`);
  out.push(...[...kinds].sort((a, b) => b[1].count - a[1].count).slice(0, 20).map(([e, k]) => `    .${e || '(none)'}: ${k.count} files, ${size(k.bytes)}`));
  out.push(`  name shapes:`, ...top(names, 25).map(([k, n]) => `    ${n} x  ${k}`));
  const left = new Map(); // a few files of each text kind are enough
  for (const f of texts.sort((a, b) => b.bytes - a.bytes)) {
    const n = left.get(f.ext) ?? 0;
    if (n >= 2) continue;
    left.set(f.ext, n + 1);
    out.push(`  --- ${nameShape(f.real)} (${size(f.bytes)})`);
    if (f.bytes > MAX_TEXT) { out.push('  too big to look into'); continue; }
    try { out.push(...textSection(f.real, root.read(f.n))); } catch (e) { out.push(`  could not be read: ${e.code ?? e.name}`); }
  }
  return out;
}

/** What the program itself makes of the export: recognized or not, counts, warnings, lines it could not turn into messages. */
async function recognition(input, fileName, single) {
  if (single && !['txt', ''].includes(extOf(fileName))) return ['  recognized by the program: no (a single file of this type is not an export it reads)'];
  let prep;
  try { prep = await prepareExport(input, 'auto'); } catch (e) { return [`  recognized by the program: no (${e.code ?? e.name})`]; }
  try {
    const { info, loaded } = describeExport(prep.source, prep.dir, fileName, {});
    const shapes = lineShapes(loaded.messages, loaded.senders);
    return [
      `  recognized by the program: yes, as ${info.source}; ${info.isGroup ? 'group' : '1:1'}; senders: ${info.senders.length}; "me" ${info.me ? 'found' : 'not found'}`,
      `  messages by kind: ${Object.entries(info.counts).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}`,
      ...info.warnings.map((w) => `  warning: ${w}`),
      ...(shapes.shapes.length ? ['  lines that did not become a normal message:', ...shapes.shapes.map(([s, n]) => `    ${n} x  ${s}`)] : []),
    ];
  } catch (e) {
    if (e.code) return [`  recognized by the program: no (${prep.source.id}: ${e.code})`]; // an expected refusal: the code says it all
    return [`  recognized by the program: as ${prep.source.id}, but reading it failed (${e.name}: ${e.message})`, ...String(e.stack ?? '').split('\n').slice(1, 6).map((l) => '    ' + l.trim())];
  } finally { prep.cleanup(); }
}

/**
 * The description of one chosen export, as lines of the report.
 * @param {string} fileName the name of the chosen file or folder
 * @param {string | {zipSource: {size:number, read:Function, close:Function}}} input a path, or an uploaded file
 */
export async function describeForReport(fileName, input) {
  const out = [`export: ${nameShape(fileName)}`];
  let root = null;
  try {
    root = input?.zipSource ? openSourceExport(input.zipSource) : openExport(input);
    const single = root.label === '(text file)';
    out[0] += input?.zipSource ? ` (${size(input.zipSource.size)}, ${single ? 'one file' : 'ZIP'})` : single ? ' (one file)' : ' (ZIP or folder)';
    const inside = contents(root, fileName, single); // first: reading it as an export below closes the source when it is done
    out.push(...await recognition(input, fileName, single), ...inside);
  } catch (e) { out.push(`  could not be opened: ${e.code ?? e.name}: ${e.message}`); } finally { root?.close(); }
  // a message of an error or a warning may name a file or a folder
  return out.map((l) => l.replace(/[^\s:"'(),]+\.(zip|txt|html?|json|jpe?g|png|webp|gif|mp4|mov|opus|ogg|m4a|mp3|aac|pdf|vcf|docx?)\b/gi, (f) => (l.includes('name shapes') || /^\s+(\d+ x|---)|^export:/.test(l) ? f : `<file>.${f.split('.').pop()}`))
    .replace(/(\/(Users|home)\/|[A-Za-z]:\\Users\\)[^\s/\\:]+/g, '<home>'));
}
