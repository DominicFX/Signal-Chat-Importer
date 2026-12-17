import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePages } from '../src/sources/telegram.js';
import { buildFrames, existingItems } from '../src/importer.js';
import { parse, get } from '../src/protobuf.js';
import { makeBackup, say, T } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';
import fs from 'node:fs';
import path from 'node:path';
import { deriveKeys, readFrames } from '../src/backup.js';
import { findSnapshots } from '../src/zip.js';
import { prepareExport, runJobs } from '../src/pipeline.js';

// Everything is invented. Chat 2 of the fixture is the chat that Signal made (it holds "Hallo", "Hi", "gleich" at minutes 1, 2, 5).
const CHAT = 2n, A_ID = 2n;
const target = { chatId: CHAT, selfId: 1n, contactId: A_ID };
const run = (frames, msgs, update = false) => buildFrames(frames, target, msgs, null, { update });

const msg = (id, date, inner, from) => `<div class="message default clearfix" id="message${id}"><div class="body"><div class="pull_right date details" title="${date}">x</div>${from ? `<div class="from_name">${from}</div>` : ''}${inner}</div></div>`;
const html = (body) => `<!DOCTYPE html><html><body><div class="page_wrap"><div class="page_header chat_header"><div class="content bubble"><div class="body"><div class="name bold">Robin</div></div></div></div><div class="page_body chat_page"><div class="history">${body}</div></div></div></body></html>`;
const reply = (to, label) => `<div class="reply_to details"><a href="#go_to_message${to}" onclick="return GoToMessage(${to})">${label}</a></div>`;

test('telegram: a reply knows its own id and the id of the message it answers, and keeps the text without the reply line', () => {
  const r = parsePages([html([
    msg(10, '16 Dezember 2026, 10:00:00', '<div class="text">Wann treffen wir uns?</div>', 'Robin'),
    msg(11, '16 Dezember 2026, 10:01:00', `${reply(10, 'In reply to this message')}<div class="text">Um <strong>acht</strong></div>`, 'Alex'),
  ].join(''))], { readable: () => true, me: 'Alex' });
  const [a, b] = r.messages;
  assert.equal(a.tgId, '10'); assert.equal(a.replyTo, undefined);
  assert.equal(b.tgId, '11'); assert.equal(b.replyTo, '10');
  assert.match(b.text, /^↩ .*\nUm acht$/); // as before: the reply line stays in the text
  assert.equal(b.bare.text, 'Um acht');
  assert.ok(b.bare.rich.ranges.length > 0 && b.bare.rich.ranges[0].start === 3, 'the style moved with the text'); // "Um " then "acht" in bold
});

const asked = { kind: 'text', text: 'Treffen wir uns?', ts: T(10), outgoing: false, sender: 'Anna', tgId: '1' };
const answer = (to) => ({ kind: 'text', text: '↩ In reply to this message\nJa, um acht', bare: { text: 'Ja, um acht', rich: { text: 'Ja, um acht', ranges: [] } }, replyTo: to, ts: T(11), outgoing: true, sender: 'Me', tgId: '2' });
const stdOf = (raw) => parse(get(parse(get(parse(raw), 4)), 11));

test('reply: becomes a real Signal reply (quote of the answered message), and the reply line is gone from the text', () => {
  const { frames } = makeBackup(mkTmp('rep-'));
  const r = run(frames, [asked, answer('1')]);
  assert.equal(r.frames.length, 2);
  const [q, a] = r.frames.map(stdOf);
  assert.equal(get(q, 1), undefined, 'the first message has no quote');
  const quote = parse(get(a, 1));
  const firstSent = get(parse(get(parse(r.frames[0]), 4)), 3);
  assert.equal(get(quote, 1), firstSent, 'the quote points at the sent time of the answered message');
  assert.equal(get(quote, 2), A_ID, 'and at its author');
  assert.equal(get(parse(get(quote, 3)), 1).toString(), 'Treffen wir uns?');
  assert.equal(get(quote, 5), 1n);
  assert.equal(get(parse(get(a, 2)), 1).toString(), 'Ja, um acht');
});

test('reply: if the answered message is not in the import, the text keeps its reply line and there is no quote', () => {
  const { frames } = makeBackup(mkTmp('rep-'));
  const r = run(frames, [answer('999')]);
  const a = stdOf(r.frames[0]);
  assert.equal(get(a, 1), undefined);
  assert.equal(get(parse(get(a, 2)), 1).toString(), '↩ In reply to this message\nJa, um acht');
});

test('reply: an answered message that is already in the chat can still be quoted, and importing again changes nothing', () => {
  const { frames } = makeBackup(mkTmp('rep-'));
  const first = run(frames, [asked, answer('1')]);
  const withBoth = [...frames, ...first.frames];
  const again = run(withBoth, [asked, answer('1')]);
  assert.equal(again.frames.length, 0); assert.equal(again.stats.skippedExisting, 2);
  // an older import that kept the line in the text: found again as the same message, and with "update" it becomes a real reply
  const old = [...frames, ...run(frames, [asked, answer('999')]).frames];
  assert.equal(run(old, [asked, answer('1')]).frames.length, 0);
  const upd = run(old, [asked, answer('1')], true);
  assert.equal(upd.stats.updated, 1);
  const [, fresh] = [...upd.replace][0];
  assert.ok(get(stdOf(fresh), 1), 'now with a quote');
  assert.equal(get(parse(get(stdOf(fresh), 2)), 1).toString(), 'Ja, um acht');
});

test('reply: an answered photo without text is quoted by its file type and name, and a reply with a photo keeps its caption', async () => {
  const fs = await import('node:fs'), path = await import('node:path');
  const { createAttachmentFactory } = await import('../src/media.js');
  const dir = mkTmp('rep-media-');
  fs.mkdirSync(path.join(dir, 'photos'));
  fs.writeFileSync(path.join(dir, 'photos', 'p.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  fs.writeFileSync(path.join(dir, 'photos', 'q.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0]));
  const { frames } = makeBackup(mkTmp('rep-'));
  const photo = { kind: 'attachment', file: 'photos/p.jpg', text: '', ts: T(10), outgoing: false, sender: 'Anna', tgId: '1' };
  const second = { kind: 'attachment', file: 'photos/q.jpg', text: '↩ In reply to this message\nDas Bild', bare: { text: 'Das Bild', rich: { text: 'Das Bild', ranges: [] } }, replyTo: '1', ts: T(11), outgoing: true, sender: 'Me', tgId: '2' };
  const f = createAttachmentFactory(dir, { convertVoice: false });
  const r = buildFrames(frames, target, [photo, second], f.body, {});
  assert.equal(r.frames.length, 2);
  const quote = parse(get(stdOf(r.frames[1]), 1));
  assert.equal(get(quote, 3), undefined, 'no text to quote');
  const qa = parse(get(quote, 4));
  assert.equal(get(qa, 1).toString(), 'image/jpeg'); assert.equal(get(qa, 2).toString(), 'p.jpg');
  assert.equal(get(parse(get(stdOf(r.frames[1]), 2)), 1).toString(), 'Das Bild', 'the caption has no reply line');
  assert.ok(get(stdOf(r.frames[1]), 3), 'and the photo is still attached');
});

test('reply through the pipeline: a Telegram export with a reply is written with a quote, and Signal\'s validator accepts the backup', async () => {
  const root = mkTmp('rep-e2e-');
  const { aep, dir } = makeBackup(root);
  const exp = path.join(root, 'exp'); fs.mkdirSync(exp);
  fs.writeFileSync(path.join(exp, 'messages.html'), html([
    msg(10, '16 Dezember 2026, 10:00:00', '<div class="text">Wann treffen wir uns?</div>', 'Robin'),
    msg(11, '16 Dezember 2026, 10:01:00', `${reply(10, 'In reply to this message')}<div class="text">Um acht</div>`, 'Alex'),
  ].join('')));
  const prep = await prepareExport(exp);
  assert.equal(prep.source.id, 'telegram');
  const out = path.join(root, 'out');
  const r = await runJobs({ snapshotDir: dir, key: aep, outDir: out, jobs: [{ label: 'c', exportDir: prep.dir, source: prep.source, timeZone: 'UTC', me: 'Alex', update: false, target: { mode: 'existing', chatId: CHAT } }] });
  assert.equal(r.results[0].ok, true, JSON.stringify(r.results[0]));
  assert.equal(r.validation.ok, true, JSON.stringify(r.validation));
  const snap = findSnapshots(out).at(-1), k = deriveKeys(snap, aep);
  const frames = readFrames(snap, k.mbk);
  const mine = existingItems(frames, CHAT).filter((o) => o.text === 'Um acht');
  assert.equal(mine.length, 1, 'the reply is there once, without its reply line');
  const quote = parse(get(parse(get(mine[0].item, 11)), 1));
  assert.equal(get(parse(get(quote, 3)), 1).toString(), 'Wann treffen wir uns?');
  prep.cleanup?.();
});

test('telegram: an animation is a GIF, with a preview (animated_wrap) and without one (a plain video titled "Animation")', () => {
  const anim = '<a class="animated_wrap clearfix pull_left" href="video_files/a.mp4"><div class="gif_play">GIF</div></a>';
  const generic = '<div class="media_wrap clearfix"><a class="media clearfix pull_left block_link media_video" href="video_files/b.mp4"><div class="body"><div class="title bold">Animation</div><div class="status details">1.2 MB</div></div></a></div>';
  const video = '<div class="media_wrap clearfix"><a class="media clearfix pull_left block_link media_video" href="video_files/c.mp4"><div class="body"><div class="title bold">Video file</div></div></a></div>';
  const r = parsePages([html([
    msg(1, '16 Dezember 2026, 10:00:00', anim, 'Robin'), msg(2, '16 Dezember 2026, 10:01:00', generic, 'Robin'), msg(3, '16 Dezember 2026, 10:02:00', video, 'Robin'),
  ].join(''))], { readable: () => true, me: 'Alex' });
  assert.deepEqual(r.messages.map((m) => [m.kind, m.gif === true]), [['attachment', true], ['attachment', true], ['attachment', false]]);
});
