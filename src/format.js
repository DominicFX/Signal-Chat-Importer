// WhatsApp text formatting -> Signal text styles.
//
// WhatsApp exports keep the markup as typed: *bold*  _italic_  ~strikethrough~  `code`  ```monospace```.
// Signal stores plain text plus style ranges: Text { body = 1, bodyRanges = 2 [ { start = 1, length = 2, style = 4 } ] }.
// The style numbers and the range layout were read from a real Signal backup that contains one message with every
// style (1 bold, 2 italic, 3 spoiler, 4 strikethrough, 5 monospace). Offsets count UTF-16 code units (JS string indexes);
// that part is an assumption - the sample contains only ASCII.
import { enc } from './protobuf.js';

export const STYLE = { BOLD: 1, ITALIC: 2, SPOILER: 3, STRIKETHROUGH: 4, MONOSPACE: 5 };
const MARKS = { '*': STYLE.BOLD, _: STYLE.ITALIC, '~': STYLE.STRIKETHROUGH, '`': STYLE.MONOSPACE };

const isSpace = (c) => c === undefined || /\s/u.test(c);
const isWord = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/**
 * Same rules as WhatsApp: a mark opens at the start, after whitespace or after punctuation (never inside a word such as
 * snake_case or 2*3*4), must be followed by a non-space, and closes after a non-space and before a non-word character.
 * Marks never span a line break (except ``` blocks). Unclosed marks stay as typed.
 * @returns {{ text: string, ranges: {start: number, length: number, style: number}[] }}
 */
export function formatWhatsApp(input) {
  const s = input ?? '';
  let out = '';
  const ranges = [];

  const closerFor = (mark, from, to) => {
    for (let k = from; k < to; k++) {
      if (s[k] === '\n') return -1;
      if (s[k] === mark && k > from && !isSpace(s[k - 1]) && !isWord(s[k + 1])) return k;
    }
    return -1;
  };

  const walk = (from, to) => {
    let i = from;
    while (i < to) {
      const ch = s[i];
      if (ch === '`' && s.startsWith('```', i)) {
        const j = s.indexOf('```', i + 3);
        if (j > i + 3 && j + 3 <= to) {
          const start = out.length;
          out += s.slice(i + 3, j).replace(/^\n|\n$/g, '');
          ranges.push({ start, length: out.length - start, style: STYLE.MONOSPACE });
          i = j + 3; continue;
        }
      }
      const style = MARKS[ch];
      if (style && !isWord(s[i - 1]) && !isSpace(s[i + 1]) && s[i + 1] !== ch) {
        const j = closerFor(ch, i + 1, to);
        if (j > i + 1) {
          const start = out.length;
          if (ch === '`') out += s.slice(i + 1, j); else walk(i + 1, j);
          if (out.length > start) ranges.push({ start, length: out.length - start, style });
          i = j + 1; continue;
        }
      }
      out += ch; i++;
    }
  };
  walk(0, s.length);
  ranges.sort((a, b) => a.start - b.start || b.length - a.length);
  return { text: out, ranges };
}

/** The visible text of a message without WhatsApp markup (used to recognize duplicates). */
export const plainText = (t) => formatWhatsApp(t).text;

/** Signal `Text` message (body + style ranges) for a WhatsApp text. */
export function textBody(text, { always = false } = {}) {
  // `text` is either WhatsApp-style text (markup is converted) or { text, ranges } that already carries Signal styles
  const { text: body, ranges } = typeof text === 'object' && text !== null ? text : formatWhatsApp(text);
  return enc.msg(2, [
    enc.str(1, body, always),
    ...ranges.map((r) => enc.msg(2, [enc.uint(1, r.start), enc.uint(2, r.length), enc.uint(4, r.style)])),
  ]);
}
