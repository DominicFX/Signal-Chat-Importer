// Builds the browser version into ./dist-web (the folder to serve).
//
//   node scripts/build-web.mjs
//
// What it does:
//   1. Bundles web/worker.js (the engine: the very same code as the desktop version) and web/main.js (page glue),
//      replacing the Node modules (fs, crypto, zlib, ...) by the browser versions in web/shims/.
//   2. Cuts ui/index.html into index.html + ui.css + ui.js (a strict Content-Security-Policy forbids inline scripts).
//   3. Copies the files of web/site/ (the security headers) and writes BUILD-HASHES.txt (SHA-256 of every file) so that anyone can
//      check that the files they were served are the files that were built from the published source.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.env.WEB_OUT ?? path.join(root, 'dist-web')); // WEB_OUT is used by the tests
const shim = (name) => path.join(root, 'web', 'shims', name);
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

// node:* module -> browser replacement. validate.js (Signal's native validator) is not available in a browser.
const REPLACE = {
  'node:fs': shim('fs.js'), 'node:path': shim('path.js'), 'node:crypto': shim('crypto.js'), 'node:zlib': shim('zlib.js'), 'node:buffer': shim('buffer.js'),
  'node:os': shim('stubs.js'), 'node:child_process': shim('stubs.js'), 'node:module': shim('stubs.js'), 'node:url': shim('stubs.js'),
};
const plugin = {
  name: 'browser-replacements',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (a) => {
      if (REPLACE[a.path]) return { path: REPLACE[a.path] };
      return { errors: [{ text: `${a.path} is not available in the browser version (imported from ${path.relative(root, a.importer)})` }] };
    });
    b.onResolve({ filter: /(^|\/)validate\.js$/ }, (a) => (a.importer.startsWith(path.join(root, 'src')) ? { path: shim('validate.js') } : null));
  },
};

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'importer'), { recursive: true });

await build({
  entryPoints: { app: path.join(root, 'web', 'main.js'), worker: path.join(root, 'web', 'worker.js') },
  outdir: path.join(out, 'importer'),
  bundle: true, format: 'iife', target: ['es2022', 'chrome110', 'safari16', 'firefox115'],
  platform: 'browser', minify: false, legalComments: 'none', logLevel: 'warning',
  inject: [shim('inject.js')],
  define: { 'import.meta.url': '"file:///browser/"', __SCI_VERSION__: JSON.stringify(JSON.parse(read('package.json')).version) },
  plugins: [plugin],
});

// ---- the importer page: the same markup as the desktop version, with external files ----
const html = read('ui', 'index.html');
const style = html.match(/<style>([\s\S]*?)<\/style>/);
const body = html.match(/<body>([\s\S]*?)<script>\/\*__FLAGS__\*\/<\/script>/);
const script = html.match(/<script>\s*(const WEB = [\s\S]*?)<\/script>\s*<\/body>/);
if (!style || !body || !script) throw new Error('ui/index.html has a new layout: update scripts/build-web.mjs');
fs.writeFileSync(path.join(out, 'importer', 'ui.css'), style[1].trim() + '\n');
fs.writeFileSync(path.join(out, 'importer', 'ui.js'), script[1].replace('__VERSION__', () => JSON.parse(read('package.json')).version).trim() + '\n');
fs.writeFileSync(path.join(out, 'importer', 'flags.js'), read('ui', 'flags.js'));
fs.writeFileSync(path.join(out, 'importer', 'i18n.js'), read('ui', 'i18n.js'));
// Search engines: a telling title and description. The page's own address is only written where the site has a sitemap that names it.
const sitemap = path.join(root, 'web', 'site', 'sitemap.xml');
const origin = fs.existsSync(sitemap) ? new URL(fs.readFileSync(sitemap, 'utf8').match(/<loc>([^<]+)<\/loc>/)[1]).origin : null;
const TITLE = 'Signal Chat Importer - import chats from WhatsApp and Telegram into Signal';
const ABOUT = 'Import chats from WhatsApp, Telegram and other messengers into a local Signal backup. Everything runs in your browser; nothing is uploaded.';
const seo = [
  '<meta name="referrer" content="no-referrer">',
  `<meta name="description" content="${ABOUT}">`,
  ...(origin ? [`<link rel="canonical" href="${origin}/importer/">`, `<meta property="og:url" content="${origin}/importer/">`] : []),
  '<meta property="og:type" content="website">',
  `<meta property="og:title" content="${TITLE}">`,
  `<meta property="og:description" content="${ABOUT}">`,
].join('\n');
const head = html.slice(0, html.indexOf('<style>')).replace('<title>Signal Chat Importer</title>', () => `${seo}\n<title>${TITLE}</title>`);
fs.writeFileSync(path.join(out, 'importer', 'index.html'),
  `${head}<link rel="stylesheet" href="ui.css">\n</head>\n<body>${body[1]}` +
  '<script src="app.js"></script>\n<script src="flags.js"></script>\n<script src="i18n.js"></script>\n<script src="ui.js"></script>\n</body>\n</html>\n');

// ---- the debug page: the same importer, with its debug report always visible (served at /importer/debug/, files shared with /importer/) ----
fs.mkdirSync(path.join(out, 'importer', 'debug'), { recursive: true });
fs.writeFileSync(path.join(out, 'importer', 'debug', 'index.html'),
  fs.readFileSync(path.join(out, 'importer', 'index.html'), 'utf8')
    .replace('<meta name="referrer"', '<meta name="robots" content="noindex">\n<meta name="referrer"')
    .replace(/<title>[^<]*<\/title>/, '<title>Signal Chat Importer - debug</title>')
    .replace(/<(link rel="canonical"|meta property="og:)[^>]*>\n/g, '')
    .replace('href="ui.css"', 'href="/importer/ui.css"')
    .replace(/<script src="([\w.]+\.js)">/g, '<script src="/importer/$1">'));

// ---- hub pages and headers ----
for (const f of fs.readdirSync(path.join(root, 'web', 'site'))) fs.copyFileSync(path.join(root, 'web', 'site', f), path.join(out, f));

// ---- hashes of everything that is served ----
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } })(out);
const lines = files.filter((f) => !f.endsWith('BUILD-HASHES.txt')).sort().map((f) => `${createHash('sha256').update(fs.readFileSync(f)).digest('hex')}  ${path.relative(out, f).split(path.sep).join('/')}`);
const pkg = JSON.parse(read('package.json'));
fs.writeFileSync(path.join(out, 'BUILD-HASHES.txt'), `Signal Chat Importer ${pkg.version} (browser version)\nSHA-256 of every file served by this site. Compare with a build of the published source: npm ci && npm run build:web\n\n${lines.join('\n')}\n`);
console.log(`Built ${lines.length} files into ${path.relative(process.cwd(), out) || '.'}`);
