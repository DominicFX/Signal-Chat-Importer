// `node:path` (POSIX flavour) for the browser build; the virtual file system uses "/" paths only.
const norm = (p) => {
  const abs = p.startsWith('/'); const out = [];
  for (const seg of p.split('/')) { if (!seg || seg === '.') continue; if (seg === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!abs) out.push('..'); } else out.push(seg); }
  return (abs ? '/' : '') + out.join('/') || (abs ? '/' : '.');
};
export const sep = '/';
export const normalize = (p) => norm(String(p));
export const join = (...a) => norm(a.filter((x) => x !== '').join('/') || '.');
export const resolve = (...a) => { let r = ''; for (let i = a.length - 1; i >= 0 && !r.startsWith('/'); i--) if (a[i]) r = a[i] + (r ? '/' + r : ''); return norm(r.startsWith('/') ? r : '/' + r); };
export const isAbsolute = (p) => String(p).startsWith('/');
export const dirname = (p) => { const n = norm(String(p)); if (n === '/') return '/'; const i = n.lastIndexOf('/'); return i < 0 ? '.' : i === 0 ? '/' : n.slice(0, i); };
export const basename = (p, ext) => { const s = String(p).replace(/\/+$/, ''); let b = s.slice(s.lastIndexOf('/') + 1); if (ext && b.endsWith(ext) && b !== ext) b = b.slice(0, -ext.length); return b; };
export const extname = (p) => { const b = basename(p); const i = b.lastIndexOf('.'); return i <= 0 ? '' : b.slice(i); };
export const relative = (from, to) => {
  const a = resolve(from).split('/').filter(Boolean), b = resolve(to).split('/').filter(Boolean);
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
};
const path = { sep, normalize, join, resolve, isAbsolute, dirname, basename, extname, relative };
path.posix = path;
export const posix = path;
export default path;
