import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDateTitle, parsePages, richText, telegram } from '../src/sources/telegram.js';
import { parseHtml, findFirst, hasClass } from '../src/html.js';
import { detectSource } from '../src/sources/index.js';
import { prepareExport } from '../src/pipeline.js';
import { STYLE } from '../src/format.js';
import { createServer } from '../src/server.js';
import { mkTmp } from './helpers/tmp.js';

// ---- invented chat page in the layout of a Telegram export ----
const msg = (id, date, inner, { from, joined = false } = {}) => `<div class="message default clearfix${joined ? ' joined' : ''}" id="message${id}">
<div class="body">
<div class="pull_right date details" title="${date}">${date.slice(-8, -3)}</div>
${from ? `<div class="from_name">\n${from}\n</div>` : ''}
${inner}
</div>
</div>`;
const page = (title, body) => `<!DOCTYPE html><html><body><div class="page_wrap"><div class="page_header chat_header"><div class="content bubble"><div class="body"><div class="name bold">${title}</div></div></div></div>
<div class="page_body chat_page"><div class="history">
<div class="message service"><div class="body details">
16 Dezember 2026
</div></div>
${body}
</div></div></div></body></html>`;
const txt = (h) => `<div class="text">\n${h}\n</div>`;
const SAMPLE = page('Robin', [
  msg(1, '16 Dezember 2026, 10:00:00', txt('Hallo &amp; <strong>willkommen</strong>, *kein Stern*'), { from: 'Alex' }),
  msg(2, '16 Dezember 2026, 10:00:05', txt('<em>kursiv</em> und <code>code</code><br>zweite Zeile'), { joined: true }),
  msg(3, '16 Dezember 2026, 10:01:00', txt('Antwort mit <a href="https://example.org/x?a=1">Link</a>'), { from: 'Robin' }),
  msg(4, '16 Dezember 2026, 10:01:30', `<div class="media_wrap clearfix"><a class="media clearfix pull_left block_link media_voice_message" href="voice_messages/a.ogg"><div class="body"><div class="title bold">Voice message</div></div></a></div>`, { from: 'Alex' }),
  msg(5, '16 Dezember 2026, 10:01:40', `<a class="sticker_wrap clearfix pull_left" href="stickers/s.webp"><img class="sticker" src="stickers/s.webp"></a>`, { joined: true }),
  msg(6, '16 Dezember 2026, 10:01:50', `<a class="sticker_wrap clearfix pull_left" href="stickers/anim.tgs"><img class="sticker" src="stickers/anim.tgs"></a>`, { joined: true }),
  msg(7, '16 Dezember 2026, 10:02:00', `<a class="photo_wrap clearfix pull_left" href="photos/p.jpg"><img class="photo" src="photos/p_thumb.jpg"></a>${txt('Bildunterschrift')}`, { joined: true }),
  msg(8, '16 Dezember 2026, 10:02:10', `<div class="media_wrap clearfix"><a class="media clearfix pull_left block_link media_location" href="https://maps.google.com/?q=1.5,2.5"><div class="body"><div class="title bold">Location</div><div class="status details">1.5, 2.5</div></div></a></div>`, { joined: true }),
  msg(9, '16 Dezember 2026, 10:02:20', `<div class="media_wrap clearfix"><div class="media_poll"><div class="question bold">Frage?</div><div class="details">Poll</div><div class="answer">- Ja</div><div class="answer">- Nein</div></div></div>`, { joined: true }),
  msg(10, '16 Dezember 2026, 10:02:30', `<div class="media_wrap clearfix"><div class="media_poll"><div class="question bold">Mit Text</div><div class="answer">- A</div><div class="answer">- B</div></div></div>${txt('Erklärung')}`, { joined: true }),
  msg(11, '16 Dezember 2026, 10:02:40', `<div class="media_wrap clearfix"><a class="media clearfix pull_left block_link media_file" href="files/d.pdf"><div class="body"><div class="title bold">d.pdf</div></div></a></div>`, { joined: true }),
].join('\n'));
const files = new Set(['voice_messages/a.ogg', 'stickers/s.webp', 'stickers/anim.tgs', 'photos/p.jpg', 'files/d.pdf']);
const parse = (html = SAMPLE, o = {}) => parsePages([html], { readable: (n) => files.has(n), ...o });

test('telegram: dates in the languages seen, the numeric layout, ISO and an explicit UTC offset', () => {
  assert.deepEqual(parseDateTitle('16 Dezember 2026, 20:22:45'), { y: 2026, mo: 12, d: 16, h: 20, mi: 22, s: 45, offsetMin: null });
  assert.equal(parseDateTitle('27 November 2025, 19:46:47').mo, 11);
  assert.equal(parseDateTitle('3 March 2026, 01:02:03').mo, 3);
  assert.equal(parseDateTitle('3 März 2026, 01:02:03').mo, 3);
  assert.deepEqual(parseDateTitle('16.12.2026 20:22:45'), { y: 2026, mo: 12, d: 16, h: 20, mi: 22, s: 45, offsetMin: null });
  assert.equal(parseDateTitle('16.12.2026 20:22:45 UTC+01:00').offsetMin, 60);
  assert.equal(parseDateTitle('16.12.2026 20:22:45 UTC-05:30').offsetMin, -330);
  assert.equal(parseDateTitle('2026-12-16 20:22:45').h, 20);
  assert.equal(parseDateTitle('16 Foo 2026, 20:22:45'), null, 'an unknown month name is not guessed');
  assert.equal(parseDateTitle('nonsense'), null);
});

test('telegram: messages, senders (joined lines keep the sender), me, time zone and unique times', () => {
  const r = parse();
  assert.deepEqual(r.senders, ['Alex', 'Robin']);
  assert.equal(r.me, 'Alex', 'the page title is the other person');
  assert.deepEqual(r.messages.map((m) => m.outgoing), [true, true, false, true, true, true, true, true, true, true, true]);
  // 10:00:00 Berlin (UTC+1 in December) = 09:00:00 UTC
  assert.equal(new Date(r.messages[0].ts).toISOString(), '2026-12-16T09:00:00.000Z');
  assert.equal(new Date(parse(SAMPLE, { timeZone: 'America/New_York' }).messages[0].ts).toISOString(), '2026-12-16T15:00:00.000Z');
  assert.equal(new Set(r.messages.map((m) => m.ts)).size, r.messages.length);
  assert.ok(r.messages.every((m, i) => i === 0 || m.ts > r.messages[i - 1].ts));
  assert.equal(parse(SAMPLE, { me: 'Robin' }).messages[2].outgoing, true);
});

test('telegram: text keeps its styles as ready-made ranges and literal asterisks stay as typed', () => {
  const [a, b, c] = parse().messages;
  assert.equal(a.text, 'Hallo & willkommen, *kein Stern*');
  assert.deepEqual(a.rich.ranges, [{ start: 8, length: 10, style: STYLE.BOLD }]);
  assert.equal(b.text, 'kursiv und code\nzweite Zeile');
  assert.deepEqual(b.rich.ranges, [{ start: 0, length: 6, style: STYLE.ITALIC }, { start: 11, length: 4, style: STYLE.MONOSPACE }]);
  assert.equal(c.text, 'Antwort mit Link (https://example.org/x?a=1)', 'the address of a link stays visible');
  const n = parseHtml('<div class="text">a <b>😀x</b> <s>y</s></div>');
  const r = richText(findFirst(n, (x) => hasClass(x, 'text')));
  assert.deepEqual(r.ranges, [{ start: 2, length: 3, style: STYLE.BOLD }, { start: 6, length: 1, style: STYLE.STRIKETHROUGH }], 'offsets count UTF-16 units (an emoji is 2)');
});

test('telegram: voice messages, stickers, photos with caption, locations, polls, files', () => {
  const m = parse().messages;
  assert.deepEqual([m[3].kind, m[3].file, m[3].voice], ['attachment', 'voice_messages/a.ogg', true]);
  assert.deepEqual([m[4].kind, m[4].file, m[4].sticker], ['attachment', 'stickers/s.webp', true]);
  assert.deepEqual([m[5].kind, m[5].file, m[5].sticker], ['attachment', 'stickers/anim.tgs', undefined], 'an animated sticker cannot be a Signal sticker: it stays a file');
  assert.deepEqual([m[6].kind, m[6].file, m[6].text], ['attachment', 'photos/p.jpg', 'Bildunterschrift']);
  assert.deepEqual([m[7].kind, m[7].text], ['text', '📍 Location 1.5, 2.5\nhttps://maps.google.com/?q=1.5,2.5']);
  assert.equal(m[8].kind, 'poll'); assert.deepEqual(m[8].poll, { question: 'Frage?', options: [{ text: 'Ja', votes: 0 }, { text: 'Nein', votes: 0 }] });
  assert.equal(m[9].kind, 'text'); assert.equal(m[9].text, '📊 Mit Text\n- A\n- B\n\nErklärung', 'a poll with an explanation stays readable text');
  assert.deepEqual([m[10].kind, m[10].file], ['attachment', 'files/d.pdf']);
  const missing = parsePages([SAMPLE], { readable: () => false });
  assert.ok(missing.warnings.some((w) => w.includes('Attachment missing')));
});

test('telegram: a page without messages or with unreadable dates is reported, not imported blindly', () => {
  assert.throws(() => parsePages([page('X', '')]), (e) => e.code === 'noMessages');
  const bad = parsePages([page('X', msg(1, '16 Foo 2026, 10:00:00', txt('a'), { from: 'A' }) + msg(2, '16 Dezember 2026, 10:00:00', txt('b'), { from: 'B' }))]);
  assert.equal(bad.messages.length, 1);
  assert.ok(bad.warnings.some((w) => w.includes('date could not be read')));
});

// ---- the password-protected container ----
/** Encrypts files the way Telegram's viewer script expects (scheme read from that script). */
export function protect(dir, password, fileMap, { iterations = 1000, chunkSize = 64, tamper = false } = {}) {
  const salt = crypto.randomBytes(16), exportId = crypto.randomBytes(16);
  const master = crypto.pbkdf2Sync(Buffer.from(password.normalize('NFC')), salt, iterations, 32, 'sha256');
  const expand = (l) => crypto.createHmac('sha256', master).update(Buffer.concat([Buffer.from(l), Buffer.from([1])])).digest();
  const encKey = expand('TGX1 encryption key'), macKey = expand('TGX1 authentication key');
  const write = (id, plain) => {
    const chunks = Math.max(1, Math.ceil(plain.length / chunkSize));
    for (let n = 0; n < chunks; n++) {
      const counter = Buffer.concat([crypto.randomBytes(8), Buffer.alloc(8)]);
      const c = crypto.createCipheriv('aes-256-ctr', encKey, counter);
      const ct = Buffer.concat([c.update(plain.subarray(n * chunkSize, (n + 1) * chunkSize)), c.final()]);
      const num = Buffer.alloc(4); num.writeUInt32BE(n);
      const body = Buffer.concat([counter, ct]);
      const tag = crypto.createHmac('sha256', macKey).update(Buffer.concat([Buffer.from('TGX1'), exportId, Buffer.from(id, 'hex'), num, Buffer.from([n === chunks - 1 ? 1 : 0]), body])).digest();
      const f = path.join(dir, 'data', id.slice(0, 2), `${id}.${n}.js`);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, `tgx("${id}",${n},"${Buffer.concat([body, tamper && n === 0 ? Buffer.alloc(32) : tag]).toString('base64')}");\n`);
    }
    return chunks;
  };
  const rows = Object.entries(fileMap).map(([name, data]) => { const id = crypto.randomBytes(8).toString('hex'); const buf = Buffer.from(data); return [name, id, buf.length, write(id, buf)]; });
  const indexId = crypto.randomBytes(8).toString('hex');
  const indexChunks = write(indexId, Buffer.from(JSON.stringify({ v: 1, entry: 'messages.html', files: rows })));
  const check = crypto.createHmac('sha256', macKey).update(Buffer.concat([Buffer.from('TGX1 password check'), exportId])).digest('hex');
  const config = { chunk: chunkSize, cipher: 'AES-256-CTR+HMAC-SHA256', export: exportId.toString('hex'), format: 1, index: { chunks: indexChunks, id: indexId }, kdf: { check, iterations, name: 'PBKDF2-HMAC-SHA256+HKDF-Expand', salt: salt.toString('base64') } };
  fs.writeFileSync(path.join(dir, 'Telegram Export.html'), `<!DOCTYPE html><html><body><script type="application/json" id="tgx-config">${JSON.stringify(config)}</script></body></html>`);
}
const tmp = () => mkTmp('sci-tg-');

test('protected export: right password opens it in memory, wrong password and damage are reported, nothing is written', async () => {
  const dir = tmp(), priv = tmp(), oldTmp = process.env.TMPDIR;
  try {
    process.env.TMPDIR = priv; // the program's temp folder is private to this test (test files run in parallel)
    protect(dir, 'pässwörd 1!', { 'messages.html': SAMPLE, 'photos/p.jpg': crypto.randomBytes(300) });
    // plaintext must not be visible anywhere in the folder
    for (const f of fs.readdirSync(path.join(dir, 'data'), { recursive: true }).filter((x) => x.endsWith('.js'))) assert.ok(!fs.readFileSync(path.join(dir, 'data', f), 'latin1').includes('willkommen'));
    const prep = await prepareExport(dir);
    assert.equal(prep.source.id, 'telegram'); assert.equal(prep.dir.encrypted, true); assert.equal(prep.dir.unlocked, false);
    assert.throws(() => prep.source.load(prep.dir, {}), (e) => e.code === 'exportPassword');
    assert.throws(() => prep.source.load(prep.dir, { password: 'wrong' }), (e) => e.code === 'exportPasswordWrong');
    assert.equal(prep.dir.unlocked, false, 'a wrong password does not unlock anything');
    const r = prep.source.load(prep.dir, { password: '  pässwörd 1!  ', readable: undefined });
    assert.equal(r.messages.length, 11);
    assert.equal(prep.dir.read('photos/p.jpg').length, 300, 'files are decrypted on demand, multi-chunk');
    assert.deepEqual(prep.dir.names().sort(), ['messages.html', 'photos/p.jpg']);
    assert.equal(prep.dir.unlocked, true);
    prep.cleanup(); assert.equal(prep.dir.unlocked, false, 'cleanup forgets the keys');
    assert.throws(() => prep.dir.read('photos/p.jpg'), 'nothing can be read after cleanup');
    assert.deepEqual(fs.readdirSync(priv), [], 'no files appeared in the temp folder');
  } finally { if (oldTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmp; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('protected export: a changed or missing part is detected', async () => {
  const dir = tmp(), dir2 = tmp();
  try {
    protect(dir, 'pw', { 'messages.html': SAMPLE }, { tamper: true });
    const prep = await prepareExport(dir);
    assert.throws(() => prep.source.load(prep.dir, { password: 'pw' }), (e) => e.code === 'exportDamaged');
    prep.cleanup();
    protect(dir2, 'pw', { 'messages.html': SAMPLE });
    const some = fs.readdirSync(path.join(dir2, 'data'), { recursive: true }).filter((x) => x.endsWith('.js'))[1];
    fs.rmSync(path.join(dir2, 'data', some));
    const prep2 = await prepareExport(dir2);
    assert.throws(() => prep2.source.load(prep2.dir, { password: 'pw' }), (e) => e.code === 'exportDamaged');
    prep2.cleanup();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir2, { recursive: true, force: true }); }
});

test('telegram: the plain layout (page and media side by side) is read too, several pages in order', async () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'messages.html'), page('Robin', msg(1, '16 Dezember 2026, 10:00:00', txt('eins'), { from: 'Alex' })));
    fs.writeFileSync(path.join(dir, 'messages2.html'), page('Robin', msg(2, '16 Dezember 2026, 10:00:01', txt('zwei'), { from: 'Robin' })));
    const { source, dir: d } = detectSource(dir);
    assert.equal(source.id, 'telegram');
    const r = source.load(d, {});
    assert.deepEqual(r.messages.map((m) => m.text), ['eins', 'zwei']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('server: a protected export waits for its password in the list, a wrong password keeps it locked', async () => {
  const dir = tmp();
  const srv = createServer({});
  try {
    protect(dir, 'geheim', { 'messages.html': SAMPLE });
    const url = await srv.start(); const base = new URL(url).origin;
    const first = await fetch(url, { redirect: 'manual' });
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0];
    const post = (p, body) => fetch(base + p, { method: 'POST', headers: { cookie, 'x-requested-with': 'sci', 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    const add = await (await post('/api/exports/add', { paths: [dir], tz: 'Europe/Berlin' })).json();
    assert.equal(add.failed.length, 0); assert.equal(add.added[0].needsPassword, true); assert.equal(add.added[0].title, undefined, 'nothing is shown before unlocking');
    const id = add.added[0].id;
    assert.equal((await post('/api/exports/settings', { id })).status, 400, 'a locked export cannot be used');
    const bad = await post('/api/exports/unlock', { id, password: 'falsch', tz: 'Europe/Berlin' });
    assert.equal(bad.status, 400); assert.equal((await bad.json()).code, 'exportPasswordWrong');
    const ok = await (await post('/api/exports/unlock', { id, password: 'geheim', tz: 'Europe/Berlin' })).json();
    assert.equal(ok.title, 'Robin'); assert.equal(ok.me, 'Alex'); assert.equal(ok.counts.text >= 3, true);
    assert.equal((await post('/api/exports/settings', { id, me: 'Alex', tz: 'Europe/Berlin' })).status, 200);
  } finally { srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('telegram: reactions are counted and reported, not guessed onto a sender; the message itself is kept', () => {
  const react = '<div class="reactions"><span class="reaction"><span class="emoji">❤</span><span class="count">1</span></span><span class="reaction"><span class="emoji">👍</span><span class="count">2</span></span></div>';
  const html = page('Robin', msg(1, '16 Dezember 2026, 10:00:00', txt('Hallo') + react, { from: 'Alex' }) + msg(2, '16 Dezember 2026, 10:01:00', txt('Zweite'), { from: 'Robin' }));
  const r = parse(html);
  assert.deepEqual(r.messages.map((m) => m.text), ['Hallo', 'Zweite']);
  assert.ok(r.warnings.some((w) => w.startsWith('3 reaction(s)')), r.warnings.join(' | '));
  assert.ok(!parse().warnings.some((w) => /reaction/.test(w)), 'no warning without reactions');
});

test('telegram: a page header with a member line marks a group, even with only one or two senders', () => {
  const body = msg(1, '16 Dezember 2026, 10:00:00', txt('Hallo'), { from: 'Alex' });
  const group = page('Testgruppe', body).replace('<div class="name bold">Testgruppe</div>', '<div class="name bold">Testgruppe</div><div class="subtitle details">2 members</div>');
  const g = parse(group);
  assert.equal(g.isGroup, true); assert.equal(g.groupName, 'Testgruppe'); assert.equal(g.me, null, 'who "me" is cannot be told in a group: the user chooses');
  assert.ok(g.warnings.some((w) => /please choose/.test(w)));
  const one = parse(page('Robin', body + msg(2, '16 Dezember 2026, 10:01:00', txt('Hi'), { from: 'Robin' })));
  assert.equal(one.isGroup, undefined, 'a chat without a member line is not a group'); assert.equal(one.groupName, null);
});
