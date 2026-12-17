// Source: Telegram chat export ("Export chat history" of the Telegram apps, an HTML page per chat plus media folders).
//
// Two layouts are read:
//   - the page and its media next to each other (messages.html, messages2.html ..., photos/, voice_messages/ ...)
//   - the same inside a password-protected container ("Telegram Export.html" + data/, see tgx.js)
// What was verified: ONE real export of a bot chat in the protected container (German, messages.html with text,
// formatting, links, a voice message, an animated sticker, a GIF, a location, a poll and a file). Everything else
// (photos, videos, albums, replies, forwarded messages, calls, groups, other languages, more than one page, the
// JSON export) follows what the layout of those exports is expected to look like and is UNTESTED.
import { UserError, checkTimeZone } from '../errors.js';
import { openExport } from '../zipfs.js';
import { readTgxConfig, TgxFS } from '../tgx.js';
import { parseHtml, findAll, findFirst, hasClass, textOf, flatText } from '../html.js';
import { zonedCandidates } from './whatsapp.js';
import { STYLE } from '../format.js';

const MONTHS = {
  // verified: German ("Dezember"); English is the same layout with English names (a guess)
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

/**
 * "16 Dezember 2026, 20:22:45" | "16.12.2026 20:22:45" | "2026-12-16 20:22:45", optionally followed by "UTC+01:00".
 * @returns {{y,mo,d,h,mi,s,offsetMin: number|null}|null}
 */
export function parseDateTitle(title) {
  const t = String(title).replace(/[\u00a0\u202f]/g, ' ').trim();
  const off = /UTC\s*([+-])(\d{1,2})(?::?(\d{2}))?\s*$/.exec(t);
  const offsetMin = off ? (off[1] === '-' ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3] ?? 0)) : null;
  const body = off ? t.slice(0, off.index).trim() : t;
  let m;
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(body))) return { y: +m[3], mo: +m[2], d: +m[1], h: +m[4], mi: +m[5], s: +(m[6] ?? 0), offsetMin };
  if ((m = /^(\d{4})-(\d{2})-(\d{2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(body))) return { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5], s: +(m[6] ?? 0), offsetMin };
  if ((m = /^(\d{1,2})\.?\s+(\p{L}+)\.?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/u.exec(body))) {
    const mo = monthNumber(m[2]);
    return mo ? { y: +m[3], mo, d: +m[1], h: +m[4], mi: +m[5], s: +(m[6] ?? 0), offsetMin } : null;
  }
  return null;
}

const isLocal = (href) => !!href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('#') && !href.startsWith('//');

/** Text with style ranges from the HTML of a message text. Offsets count UTF-16 code units (JS string indexes). */
export function richText(node) {
  let out = '';
  const ranges = [];
  const walk = (n, styles) => {
    if (n.text !== undefined) { out += n.text; return; }
    if (n.tag === 'br') { out += '\n'; return; }
    const cls = n.attrs?.class ?? '';
    let style = 0;
    if (n.tag === 'strong' || n.tag === 'b') style = STYLE.BOLD;
    else if (n.tag === 'em' || n.tag === 'i') style = STYLE.ITALIC;
    else if (n.tag === 'code' || n.tag === 'pre') style = STYLE.MONOSPACE;
    else if (n.tag === 's' || n.tag === 'del' || n.tag === 'strike') style = STYLE.STRIKETHROUGH;
    else if (/\bspoiler\b/.test(cls)) style = STYLE.SPOILER;
    const start = out.length;
    for (const ch of n.children ?? []) walk(ch, styles);
    // A link whose text is not the address itself keeps the address visible (Signal cannot store link targets here).
    if (n.tag === 'a' && /^https?:\/\//i.test(n.attrs.href ?? '')) {
      const shown = out.slice(start).trim();
      if (shown && shown !== n.attrs.href && !shown.startsWith(n.attrs.href)) out += ` (${n.attrs.href})`;
    }
    if (style && out.length > start && out.slice(start).trim()) ranges.push({ start, length: out.length - start, style });
  };
  for (const ch of node.children ?? []) walk(ch, []);
  // trim, keeping the ranges in place
  const lead = out.length - out.trimStart().length;
  let text = out.trim();
  const fixed = ranges.map((r) => ({ ...r, start: r.start - lead })).filter((r) => r.start + r.length > 0 && r.start < text.length)
    .map((r) => { const start = Math.max(0, r.start); return { ...r, start, length: Math.min(r.length - (start - r.start), text.length - start) }; })
    .filter((r) => r.length > 0).sort((a, b) => a.start - b.start || a.style - b.style);
  return { text, ranges: fixed };
}

const READABLE_POLL = (question, answers, extra) => ['📊 ' + question, ...answers, ...(extra ? ['', extra] : [])].join('\n');

/** Parse the pages of an export. `pages` are the HTML texts in order. */
export function parsePages(pages, { timeZone = 'Europe/Berlin', me = null, readable = () => true } = {}) {
  checkTimeZone(timeZone);
  const warnings = [];
  const messages = [];
  let title = null, sender = null, prevTs = -Infinity;
  let unknownDates = 0, sawCall = false, reactions = 0, groupHeader = false;

  for (const html of pages) {
    const doc = parseHtml(html);
    title ??= (() => { const n = findFirst(doc, (x) => hasClass(x, 'page_header')); const nm = n && findFirst(n, (x) => hasClass(x, 'name')); return nm ? textOf(nm).trim() : null; })();
    // A group's page header carries a line like "2 members" (a one-to-one chat has none): this tells a group of two apart from a chat of two
    const header = findFirst(doc, (x) => hasClass(x, 'page_header'));
    if (header && findFirst(header, (x) => hasClass(x, 'subtitle'))) groupHeader = true;
    const history = findFirst(doc, (x) => hasClass(x, 'history')) ?? doc;
    for (const node of history.children.filter((c) => c.tag === 'div' && hasClass(c, 'message'))) {
      if (hasClass(node, 'service')) { // date separators and service lines ("X pinned a message", ...): not messages
        const body = textOf(node).replace(/\s+/g, ' ').trim();
        const isDate = /^\d{1,2}\.?\s+\p{L}+\.?\s+\d{4}$/u.test(body) || /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(body) || /^\d{4}-\d{2}-\d{2}$/.test(body);
        if (!isDate && body) messages.push({ ts: prevTs > 0 ? prevTs : 0, sender: null, kind: 'system', text: body });
        continue;
      }
      const body = findFirst(node, (x) => hasClass(x, 'body'));
      if (!body) continue;
      const fromNode = body.children.find((c) => c.tag === 'div' && hasClass(c, 'from_name'));
      if (fromNode) sender = textOf(fromNode).replace(/\s+/g, ' ').trim();
      const dateNode = body.children.find((c) => c.tag === 'div' && hasClass(c, 'date'));
      const parts = dateNode ? parseDateTitle(dateNode.attrs.title ?? '') : null;
      if (!parts) { unknownDates++; continue; }
      // Reactions list only the emoji and a count, not who reacted: they cannot be attributed, so they are counted and reported
      for (const r of findAll(body, (x) => hasClass(x, 'reaction'))) reactions += Number(textOf(findFirst(r, (x) => hasClass(x, 'count')) ?? { children: [] }).trim()) || 1;
      let ts;
      if (parts.offsetMin !== null) ts = Date.UTC(parts.y, parts.mo - 1, parts.d, parts.h, parts.mi, parts.s) - parts.offsetMin * 60000;
      else {
        // The export has no time zone: take the first matching time unless that would put the message before the previous one.
        const cands = zonedCandidates(parts.y, parts.mo, parts.d, parts.h, parts.mi, parts.s, timeZone);
        ts = cands.find((c) => c >= prevTs) ?? cands[cands.length - 1];
      }
      prevTs = ts;
      const who = sender ?? title;
      const tgId = /^message(-?\d+)$/.exec(node.attrs?.id ?? '')?.[1]; // the id that a reply of another message points to
      const base = { ts, sender: who, ...(tgId ? { tgId } : {}) };

      // text of the message
      const textNode = body.children.find((c) => c.tag === 'div' && hasClass(c, 'text'));
      const rich = textNode ? richText(textNode) : { text: '', ranges: [] };
      const withText = (m) => (rich.text ? { ...m, text: rich.text, ...(rich.ranges.length ? { rich } : {}) } : { ...m, text: '' });

      // reply / forward: the export names them, but Signal needs the original message to show a reply, so they stay readable text
      const forwarded = findFirst(body, (x) => hasClass(x, 'forwarded'));
      const prefix = [];
      const reply = body.children.find((c) => c.tag === 'div' && hasClass(c, 'reply_to'));
      const replyLine = reply ? '↩ ' + textOf(reply).replace(/\s+/g, ' ').trim() : null;
      if (replyLine) prefix.push(replyLine);
      // Which message is answered: the link in the reply box ("#go_to_message123"). If that message is in the import, the importer makes a real
      // Signal reply of it; otherwise the line above stays as text.
      const replyAnchor = reply && findFirst(reply, (x) => x.tag === 'a');
      const replyTo = replyAnchor ? (/go_to_message(-?\d+)/i.exec(replyAnchor.attrs?.href ?? '') ?? /GoToMessage\((-?\d+)\)/i.exec(replyAnchor.attrs?.onclick ?? ''))?.[1] : undefined;

      // media
      const media = findFirst(body, (x) => x.tag === 'div' && hasClass(x, 'media_wrap'));
      const stickerLink = findFirst(body, (x) => x.tag === 'a' && hasClass(x, 'sticker_wrap'));
      const animatedLink = findFirst(body, (x) => x.tag === 'a' && hasClass(x, 'animated_wrap'));
      const photoLink = findFirst(body, (x) => x.tag === 'a' && hasClass(x, 'photo_wrap'));
      const mediaLink = media && findFirst(media, (x) => x.tag === 'a' && hasClass(x, 'media'));
      let msg = null;
      const attach = (href, extra = {}) => {
        if (!isLocal(href)) return null;
        if (!readable(href)) { warnings.push(`Attachment missing from export: ${href}`); return null; }
        return withText({ ...base, kind: 'attachment', file: decodeURIComponent(href), ...extra });
      };
      if (stickerLink) {
        const href = stickerLink.attrs.href;
        const animated = /\.(tgs|webm)$/i.test(href);
        msg = attach(href, animated ? {} : { sticker: true });
      } else if (animatedLink) msg = attach(animatedLink.attrs.href, { gif: true });
      else if (photoLink) msg = attach(photoLink.attrs.href);
      else if (mediaLink && hasClass(mediaLink, 'media_location')) {
        const place = flatText(mediaLink);
        msg = withText({ ...base, kind: 'text', text: '' });
        msg.text = [`📍 ${place}`, mediaLink.attrs.href, rich.text].filter(Boolean).join('\n');
        delete msg.rich;
      } else if (mediaLink && isLocal(mediaLink.attrs.href)) {
        const voice = hasClass(mediaLink, 'media_voice_message') || /^voice_messages\//.test(mediaLink.attrs.href);
        // Telegram Desktop writes an animation whose preview was not exported as a plain video titled "Animation" (its export labels are always English)
        const titleNode = findFirst(mediaLink, (x) => hasClass(x, 'title'));
        const animation = hasClass(mediaLink, 'media_video') && titleNode && textOf(titleNode).trim() === 'Animation';
        msg = attach(mediaLink.attrs.href, voice ? { voice: true } : animation ? { gif: true } : {});
      } else if (mediaLink && hasClass(mediaLink, 'media_call')) {
        sawCall = true;
        const status = flatText(findFirst(mediaLink, (x) => hasClass(x, 'status')) ?? { children: [] });
        const missed = hasClass(mediaLink, 'missed') || /missed|verpasst|cancel|abgebrochen|declin|abgelehnt|busy|besetzt/i.test(status);
        msg = { ...base, kind: 'call', video: /video/i.test(textOf(mediaLink)), callState: missed ? 'MISSED' : 'ACCEPTED', callStatusText: status, text: '' };
      } else if (media && findFirst(media, (x) => hasClass(x, 'media_poll'))) {
        const poll = findFirst(media, (x) => hasClass(x, 'media_poll'));
        const question = textOf(findFirst(poll, (x) => hasClass(x, 'question')) ?? { children: [] }).trim();
        const answers = findAll(poll, (x) => hasClass(x, 'answer')).map((a) => flatText(a));
        const options = answers.map((a) => ({ text: a.replace(/^[-•–]\s*/, ''), votes: 0 }));
        // the description (explanation) of a poll cannot go into a native Signal poll: keep everything readable then
        msg = { ...base, kind: rich.text ? 'text' : 'poll', text: READABLE_POLL(question, answers, rich.text) };
        if (!rich.text) msg.poll = { question, options };
      } else if (media) {
        const contact = findFirst(media, (x) => hasClass(x, 'media_contact'));
        const fallback = flatText(media);
        msg = { ...base, kind: 'text', text: [contact ? `👤 ${fallback}` : fallback, rich.text].filter(Boolean).join('\n') };
        warnings.push(`A message with unsupported media was imported as text: "${fallback.slice(0, 60)}"`);
      } else if (rich.text) msg = withText({ ...base, kind: 'text' });
      else { warnings.push('Skipped an empty message.'); msg = { ...base, kind: 'empty', text: '' }; }

      if (!msg) { msg = { ...base, kind: 'empty', text: '' }; }
      if (forwarded) {
        const from = findFirst(forwarded, (x) => hasClass(x, 'from_name'));
        prefix.push('↪ ' + (from ? textOf(from).replace(/\s+/g, ' ').trim() : 'Forwarded'));
      }
      if (prefix.length && (msg.kind === 'text' || msg.kind === 'attachment')) {
        // the prefix changes the text, so the style ranges (relative to the old text) move by its length
        const orig = { text: msg.text, rich: msg.rich };
        const head = prefix.join('\n') + '\n';
        if (msg.rich) msg.rich = { text: head + msg.rich.text, ranges: msg.rich.ranges.map((r) => ({ ...r, start: r.start + head.length })) };
        msg.text = msg.text ? head + msg.text : head.trimEnd();
        if (replyTo && replyLine) { // the same message without the reply line, for when the importer can make a real reply of it
          const rest = prefix.filter((x) => x !== replyLine), bh = rest.length ? rest.join('\n') + '\n' : '';
          const text0 = orig.text ? bh + orig.text : bh.trimEnd();
          msg.replyTo = replyTo;
          msg.bare = { text: text0, rich: orig.rich ? { text: bh + orig.rich.text, ranges: orig.rich.ranges.map((r) => ({ ...r, start: r.start + bh.length })) } : { text: text0, ranges: [] } };
        }
      }
      // Telegram text has no WhatsApp markup: literal asterisks etc. must stay as typed, styles come from `rich`
      if (['text', 'attachment', 'poll'].includes(msg.kind) && msg.text && !msg.rich) msg.rich = { text: msg.text, ranges: [] };
      messages.push(msg);
    }
  }
  if (!messages.some((m) => m.kind !== 'system')) throw new UserError('noMessages');
  if (unknownDates) warnings.push(`${unknownDates} message(s) were skipped because their date could not be read (the date format of this export language is not known).`);
  if (reactions) warnings.push(`${reactions} reaction(s) are not imported (the export does not say who reacted).`);
  if (sawCall) warnings.push('Call entries of Telegram exports are untested - please check them.');

  const senders = [...new Set(messages.filter((x) => x.sender).map((x) => x.sender))];
  // Who is "me"? In a one-to-one chat the page title is the other person; in a group it is the group's name.
  let detectedMe = me;
  if (!detectedMe && senders.length === 2 && title && senders.includes(title)) detectedMe = senders.find((s) => s !== title);
  for (const m of messages) m.outgoing = m.sender != null && m.sender === detectedMe;
  if (!detectedMe) warnings.push('Could not tell which sender is "me" - please choose.');

  // Unique, ascending send times (Signal identifies messages by author + time); stable sort keeps the order of the page.
  for (const m of messages) if (m.kind === 'system' && m.ts === 0) m.ts = messages.find((x) => x.ts > 0)?.ts ?? 0;
  messages.sort((a, b) => a.ts - b.ts);
  let last = 0;
  for (const m of messages) { if (m.ts <= last) m.ts = last + 1; last = m.ts; }
  const others = senders.filter((s) => s !== detectedMe);
  const isGroup = groupHeader || others.length >= 2 || undefined;
  return { messages, senders, me: detectedMe, warnings, isGroup, groupName: isGroup ? title : null, title };
}

const pageNames = (fsx) => {
  const names = ['messages.html'];
  for (let i = 2; fsx.has(`messages${i}.html`); i++) names.push(`messages${i}.html`);
  return names;
};

export const telegram = {
  id: 'telegram',
  label: 'Telegram (HTML export, ZIP or folder; password-protected exports too)',
  marker: 'messages.html',
  markers: ['messages.html', 'Telegram Export.html'],
  /** @returns the export file system to read from, or null if `root` is not a Telegram export */
  detect(root) {
    if (root.has('messages.html')) return root;
    const cfg = readTgxConfig(root);
    return cfg ? new TgxFS(root, cfg) : null;
  },
  load(dir, opts = {}) {
    const fsx = openExport(dir);
    if (fsx.encrypted) fsx.unlock(opts.password);
    if (!fsx.has('messages.html')) throw new UserError('noMessages');
    return parsePages(pageNames(fsx).map((n) => fsx.readText(n)), { ...opts, readable: (name) => fsx.has(decodeURIComponent(name)) });
  },
};
