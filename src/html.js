// A small, forgiving HTML reader - just enough for the pages that chat exports consist of (no scripts are run, nothing
// is fetched). It builds a tree of { tag, attrs, children } and text nodes ({ text }).

const VOID = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'source', 'wbr', 'area', 'base', 'col', 'embed', 'param', 'track']);
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', hellip: '…', ndash: '–', mdash: '—' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** @returns {{tag: string, attrs: Record<string,string>, children: object[]}} a root node holding the whole document */
export function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<!doctype[^>]*>|([^<]+|<)/gi;
  let m;
  while ((m = TOKEN.exec(html))) {
    if (m[0].startsWith('<!')) continue;
    if (m[4] !== undefined) { top().children.push({ text: decodeEntities(m[4]) }); continue; }
    const close = m[1] === '/', tag = m[2].toLowerCase();
    if (close) {
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === tag) { stack.length = i; break; }
      continue;
    }
    if (tag === 'script' || tag === 'style') { // skip the content, never interpret it
      const end = html.toLowerCase().indexOf(`</${tag}`, TOKEN.lastIndex);
      TOKEN.lastIndex = end < 0 ? html.length : html.indexOf('>', end) + 1 || html.length;
      continue;
    }
    const attrs = {};
    for (const a of m[3].matchAll(/([^\s=\/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[a[1].toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
    const node = { tag, attrs, children: [] };
    top().children.push(node);
    if (!VOID.has(tag) && !/\/\s*$/.test(m[3])) stack.push(node);
  }
  return root;
}

export const hasClass = (n, c) => !!n.attrs?.class && n.attrs.class.split(/\s+/).includes(c);

/** All descendant elements (depth first) that satisfy `test`. */
export function findAll(node, test, out = []) {
  for (const ch of node.children ?? []) {
    if (!ch.tag) continue;
    if (test(ch)) out.push(ch);
    findAll(ch, test, out);
  }
  return out;
}
export const findFirst = (node, test) => findAll(node, test)[0] ?? null;

/** Visible text of a node (line breaks for <br>). */
export function textOf(node) {
  if (node.text !== undefined) return node.text;
  if (node.tag === 'br') return '\n';
  return (node.children ?? []).map(textOf).join('');
}

/** Visible text with a space between block elements (so "<div>Location</div><div>1.5</div>" reads "Location 1.5"), whitespace collapsed. */
export function flatText(node) {
  const walk = (n) => (n.text !== undefined ? n.text : n.tag === 'br' ? ' ' : n.tag === 'div' || n.tag === 'p' ? ` ${(n.children ?? []).map(walk).join('')} ` : (n.children ?? []).map(walk).join(''));
  return walk(node).replace(/\s+/g, ' ').trim();
}
