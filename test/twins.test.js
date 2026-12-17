import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js'; // the tests make their own pictures with the encoder
import { zipSync } from 'fflate';
import { deriveKeys, readFrames, summarize } from '../src/backup.js';
import { findSnapshots } from '../src/zip.js';
import { prepareExport, runJobs } from '../src/pipeline.js';
import { jpegThumb, mp4Info, moovScanner, moovByRanges, areTwins, judgeTwins, mergeTwins } from '../src/twins.js';
import { ZipFS } from '../src/zipfs.js';
import { createAttachmentFactory } from '../src/media.js';
import { convertVoices } from '../src/voice.js';
import { makeBackup } from './helpers/mergeFixture.js';
import { mkTmp } from './helpers/tmp.js';

// Everything is invented. WhatsApp sends a picture in HD as two files (normal and HD); the export lists both.

/** A picture made of a few shapes; every seed is a different picture. Returns RGBA pixels. */
function picture(w, h, seed) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / w, v = y / h, p = (y * w + x) * 4;
    let r = 40 + 180 * (seed % 2 ? u : v), g = 60 + 120 * (seed % 3 === 0 ? v : 1 - u), b = 90 + 100 * ((u + v) / 2);
    const cx = 0.25 + 0.5 * ((seed * 37) % 10) / 10, cy = 0.3 + 0.4 * ((seed * 53) % 10) / 10;
    if ((u - cx) ** 2 + (v - cy) ** 2 < 0.04) { r = 250; g = 240 - seed * 20; b = 30 + seed * 25; }
    if (u > 0.6 && v > 0.55 + 0.05 * seed) { r = 20; g = 20 + seed * 15; b = 20; }
    data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
  }
  return data;
}
const shrink = (src, w, h) => { // half the size: average of 2 x 2 pixels
  const out = Buffer.alloc((w / 2) * (h / 2) * 4);
  for (let y = 0; y < h / 2; y++) for (let x = 0; x < w / 2; x++) for (let c = 0; c < 4; c++) {
    const at = (xx, yy) => src[(yy * w + xx) * 4 + c];
    out[(y * (w / 2) + x) * 4 + c] = (at(2 * x, 2 * y) + at(2 * x + 1, 2 * y) + at(2 * x, 2 * y + 1) + at(2 * x + 1, 2 * y + 1)) / 4;
  }
  return out;
};
/** The HD version (full size, good quality) and the normal version (half size, poor quality) of one invented picture. */
function twinFiles(seed) {
  const W = 320, H = 240, big = picture(W, H, seed);
  return { hd: Buffer.from(jpeg.encode({ data: big, width: W, height: H }, 95).data), normal: Buffer.from(jpeg.encode({ data: shrink(big, W, H), width: W / 2, height: H / 2 }, 35).data) };
}
const probeOf = (buf) => { const t = jpegThumb(buf); return { type: 'image', bytes: buf.length, info: async () => ({ w: t.w, h: t.h }), thumb: async () => t.grey }; };

test('two versions of one picture are twins, two different pictures are not, and the same picture twice is not', async () => {
  const a = twinFiles(1), b = twinFiles(2);
  assert.ok(a.hd.length > a.normal.length * 1.5, 'the HD file is clearly bigger');
  assert.ok(await areTwins(probeOf(a.normal), probeOf(a.hd)), 'normal + HD of one picture');
  assert.ok(!await areTwins(probeOf(a.normal), probeOf(b.hd)), 'another picture');
  assert.ok(!await areTwins(probeOf(a.hd), probeOf(b.hd)), 'two different pictures of the same size');
  assert.ok(!await areTwins(probeOf(a.hd), probeOf(a.hd)), 'the same file twice (sent twice) stays two messages');
});

test('mergeTwins: an album sent in HD (normal versions first, HD versions after) keeps one file per picture, at the place of the first', async () => {
  const a = twinFiles(1), b = twinFiles(2), files = { 'a-n.jpg': a.normal, 'b-n.jpg': b.normal, 'a-h.jpg': a.hd, 'b-h.jpg': b.hd };
  const msg = (file, ts, text = '') => ({ kind: 'attachment', file, ts, sender: 'Anna', outgoing: false, text });
  const list = [{ kind: 'text', text: 'hi', ts: 1000, sender: 'Anna' }, msg('a-n.jpg', 5000), msg('b-n.jpg', 5000), msg('a-h.jpg', 6000, 'schau'), msg('b-h.jpg', 7000), { kind: 'text', text: 'ok', ts: 9000, sender: 'Anna' }];
  const r = await mergeTwins(list, (m) => probeOf(files[m.file]));
  assert.equal(r.merged, 2);
  assert.deepEqual(r.messages.map((m) => [m.kind === 'attachment' ? m.file : m.text, m.ts]), [['hi', 1000], ['a-h.jpg', 5000], ['b-h.jpg', 5000], ['ok', 9000]]);
  assert.equal(r.messages[1].text, 'schau', 'the caption of the HD message is kept');
});

test('mergeTwins leaves different senders, far apart times and different captions alone', async () => {
  const a = twinFiles(1), files = { n: a.normal, h: a.hd };
  const probe = (m) => probeOf(files[m.file]);
  const base = { kind: 'attachment', sender: 'Anna', outgoing: false, text: '' };
  assert.equal((await mergeTwins([{ ...base, file: 'n', ts: 1000 }, { ...base, file: 'h', ts: 1000, sender: 'Ich', outgoing: true }], probe)).merged, 0, 'another sender');
  assert.equal((await mergeTwins([{ ...base, file: 'n', ts: 1000 }, { ...base, file: 'h', ts: 600000 }], probe)).merged, 0, 'ten minutes apart');
  assert.equal((await mergeTwins([{ ...base, file: 'n', ts: 1000, text: 'eins' }, { ...base, file: 'h', ts: 1000, text: 'zwei' }], probe)).merged, 0, 'two captions');
  assert.equal((await mergeTwins([{ ...base, file: 'n', ts: 1000 }, { ...base, file: 'h', ts: 2000 }], probe)).merged, 1, 'the control case merges');
});

// ---- videos: length and shape from the moov box, wherever it sits and however the file is cut into pieces
const box = (type, ...parts) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length, 0); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
const u32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32BE(x >>> 0, 4 * i)); return b; };
function mp4(seconds, w, h, { moovFirst = false, mdat = 5000, turn = false } = {}) {
  const mvhd = box('mvhd', u32(0, 0, 0, 1000, Math.round(seconds * 1000)), Buffer.alloc(80));
  const fill = Buffer.alloc(52);
  if (turn) { fill.writeInt32BE(0, 16); fill.writeInt32BE(65536, 20); fill.writeInt32BE(-65536, 28); } // matrix of a clip turned by 90 degrees: a = 0, b = 1, c = -1, d = 0
  const tkhd = box('tkhd', u32(0, 0, 0, 1, 0, 0), fill, u32(w * 65536, h * 65536)); // version, times, track id, duration, then layer, matrix, size
  const moov = box('moov', mvhd, box('trak', tkhd));
  const ftyp = box('ftyp', Buffer.from('isom0000isom', 'latin1'));
  const data = box('mdat', Buffer.alloc(mdat, 7));
  return Buffer.concat(moovFirst ? [ftyp, moov, data] : [ftyp, data, moov]);
}
test('mp4Info and moovScanner read length and shape, with moov at the end, at the start and in tiny pieces', () => {
  for (const moovFirst of [true, false]) for (const piece of [1, 7, 4096, 1 << 20]) {
    const file = mp4(12.5, 720, 1280, { moovFirst }), sc = moovScanner();
    for (let o = 0; o < file.length; o += piece) sc.feed(file.subarray(o, o + piece));
    const info = mp4Info(sc.result());
    assert.deepEqual([info.seconds, info.w, info.h], [12.5, 720, 1280], `moovFirst ${moovFirst}, pieces of ${piece}`);
  }
  assert.equal(moovScanner().result(), null);
  const sc = moovScanner(); sc.feed(Buffer.from('not a video at all, just text')); assert.equal(sc.result(), null);
});
test('two versions of one video are twins; another length is not', async () => {
  const v = (buf) => { const sc = moovScanner(); sc.feed(buf); const i = mp4Info(sc.result()); return { type: 'video', bytes: buf.length, info: async () => i, thumb: async () => null }; };
  const normal = v(mp4(10, 480, 848, { mdat: 2000 })), hd = v(mp4(10.1, 720, 1280, { mdat: 9000 }));
  assert.ok(await areTwins(normal, hd));
  assert.ok(!await areTwins(normal, v(mp4(25, 720, 1280, { mdat: 9000 }))), 'another length');
  assert.ok(!await areTwins(normal, v(mp4(10, 1280, 720, { mdat: 9000 }))), 'another shape');
  assert.ok(!await areTwins(v(mp4(10, 720, 1280, { mdat: 9000 })), v(mp4(10, 720, 1280, { mdat: 9000 }))), 'the same size: sent twice');
  // one version is turned by a flag (the file is landscape, the clip is shown upright), the other has the turn baked in
  const turned = v(mp4(10, 1280, 720, { mdat: 9000, turn: true }));
  assert.ok(await areTwins(normal, turned), 'the rotation flag counts');
  const sc = moovScanner(); sc.feed(mp4(10, 1280, 720, { turn: true })); const i = mp4Info(sc.result());
  assert.deepEqual([i.w, i.h], [720, 1280], 'width and height are swapped for a turned clip');
});

test('judgeTwins says why a pair was not joined', async () => {
  const a = twinFiles(1), b = twinFiles(2);
  assert.equal((await judgeTwins(probeOf(a.hd), probeOf(a.hd))).why, 'size');
  const miss = await judgeTwins(probeOf(a.normal), probeOf(b.hd));
  assert.equal(miss.why, 'content');
  assert.ok(miss.diff.mean > 4, 'the difference is part of the answer');
  assert.equal((await judgeTwins(probeOf(a.hd), { type: 'video', bytes: 1 })).why, 'kind');
  assert.equal((await judgeTwins(probeOf(a.normal), { ...probeOf(a.hd), info: async () => null })).why, 'unreadable');
});

test('mergeTwins: HD versions that arrive half a minute later, photos and a video mixed, still find their normal version', async () => {
  const a = twinFiles(1), b = twinFiles(2);
  const vn = mp4(10, 480, 848, { mdat: 2000 }), vh = mp4(10.1, 720, 1280, { mdat: 9000 });
  const files = { 'a-n.jpg': a.normal, 'b-n.jpg': b.normal, 'a-h.jpg': a.hd, 'b-h.jpg': b.hd, 'v-n.mp4': vn, 'v-h.mp4': vh };
  const info = (buf) => { const sc = moovScanner(); sc.feed(buf); return mp4Info(sc.result()); };
  const probe = (m) => (m.file.endsWith('.mp4') ? { type: 'video', bytes: files[m.file].length, info: async () => info(files[m.file]), thumb: async () => null } : probeOf(files[m.file]));
  const msg = (file, ts) => ({ kind: 'attachment', file, ts, sender: 'Anna', outgoing: false, text: '' });
  const list = [msg('a-n.jpg', 1000), msg('b-n.jpg', 1000), msg('v-n.mp4', 2000), msg('a-h.jpg', 31000), msg('v-h.mp4', 40000), msg('b-h.jpg', 41000)];
  const r = await mergeTwins(list, probe);
  assert.equal(r.merged, 3);
  assert.deepEqual(r.messages.map((m) => [m.file, m.ts]), [['a-h.jpg', 1000], ['b-h.jpg', 1000], ['v-h.mp4', 2000]]);
  assert.deepEqual(r.rejected, { size: 1 }, 'the two normal pictures were compared once: the same size, so two pictures');
  assert.deepEqual(r.near, []);
});

// A real chat: the two versions of a short video are only 8 and 14 percent apart in size (1.2 and 1.3 MB, 1.4 and 1.6 MB), sent 5 and 13 s apart.
test('mergeTwins: two versions of a short video a few percent apart in size are joined when they follow each other closely', async () => {
  const files = {
    'a1.mp4': mp4(6, 720, 1280, { mdat: 1200 }), 'a2.mp4': mp4(6.1, 720, 1280, { mdat: 1300 }),
    'b1.mp4': mp4(9, 720, 1280, { mdat: 1400 }), 'b2.mp4': mp4(9, 722, 1280, { mdat: 1600 }),
  };
  const info = (buf) => { const sc = moovScanner(); sc.feed(buf); return mp4Info(sc.result()); };
  const probe = (m) => ({ type: 'video', bytes: files[m.file].length, info: async () => info(files[m.file]), thumb: async () => null });
  const msg = (file, ts) => ({ kind: 'attachment', file, ts, sender: 'Ich', outgoing: true, text: '' });
  const r = await mergeTwins([msg('a1.mp4', 1000), msg('a2.mp4', 6000), msg('b1.mp4', 100000), msg('b2.mp4', 113000)], probe);
  assert.equal(r.merged, 2);
  assert.deepEqual(r.messages.map((m) => [m.file, m.ts]), [['a2.mp4', 1000], ['b2.mp4', 100000]], 'the bigger file, at the time of the first message');
  // the same two files far apart in time (but inside the window) need to be a fifth bigger: two videos
  const far = await mergeTwins([msg('a1.mp4', 1000), msg('a2.mp4', 181000)], probe);
  assert.equal(far.merged, 0);
  assert.equal(far.rejected.size, 1);
  assert.equal(far.nearVideo.length, 1, 'the debug report hears of the pair');
  assert.equal(far.nearVideo[0].why, 'size');
  assert.equal(far.nearVideo[0].gap, 180);
  // without the time between them (areTwins) the old rule holds
  assert.ok(!await areTwins(probe({ file: 'a1.mp4' }), probe({ file: 'a2.mp4' })));
  // two clips of another length are two videos however close they are
  const other = await mergeTwins([msg('a1.mp4', 1000), msg('b2.mp4', 3000)], probe, { turnedCheck: true });
  assert.equal(other.merged, 0);
  assert.equal(other.nearVideo[0].why, 'length');
  assert.deepEqual(other.nearVideo[0].seconds, [6, 9]);
});

// ---- the whole way: a WhatsApp export as a ZIP
const at = (hms) => `[01.02.26, ${hms}]`;
async function importChat(files, lines, extra = {}) {
  const root = mkTmp('hd-');
  const { aep, dir } = makeBackup(root);
  const zip = path.join(root, 'WhatsApp Chat - Anna.zip');
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from(lines.join('\n') + '\n'), ...files }));
  const prep = await prepareExport(zip);
  const out = path.join(root, 'out');
  const r = await runJobs({ snapshotDir: dir, key: aep, outDir: out, validate: null, ...extra, jobs: [{ label: 'x', exportDir: prep.dir, source: prep.source, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Anna Beispiel', phone: '+49 155 50199 01' } }] });
  assert.ok(r.results.every((x) => x.ok));
  const snap = findSnapshots(out).at(-1), k = deriveKeys(snap, aep);
  const chat = summarize(readFrames(snap, k.mbk)).chats.find((c) => c.recipient?.e164 === '+4915550199' + '01');
  return { chat, r };
}
test('a WhatsApp export with two HD pictures (four files) becomes two picture messages', async () => {
  const a = twinFiles(1), b = twinFiles(2);
  const { chat, r } = await importChat(
    { 'A-n.jpg': a.normal, 'B-n.jpg': b.normal, 'A-h.jpg': a.hd, 'B-h.jpg': b.hd },
    [`${at('10:00:00')} Anna: Hallo`, `${at('10:00:05')} Anna: <Anhang: A-n.jpg>`, `${at('10:00:05')} Anna: <Anhang: B-n.jpg>`, `${at('10:00:06')} Anna: <Anhang: A-h.jpg>`, `${at('10:00:07')} Anna: <Anhang: B-h.jpg>`, `${at('10:01:00')} Anna: ok`]);
  assert.equal(chat.messageCount, 4, 'Hallo, picture A, picture B, ok');
  assert.equal(r.newMedia, 2, 'only the two HD files are stored');
  assert.equal(r.results[0].stats.hdTwins, 2);
});
test('two different pictures sent together and one picture sent twice stay what they are', async () => {
  const a = twinFiles(1), b = twinFiles(2);
  const { chat, r } = await importChat(
    { 'A.jpg': a.hd, 'B.jpg': b.hd, 'A2.jpg': Buffer.concat([a.hd]) },
    [`${at('10:00:05')} Anna: <Anhang: A.jpg>`, `${at('10:00:05')} Anna: <Anhang: B.jpg>`, `${at('10:00:06')} Anna: <Anhang: A2.jpg>`]);
  assert.equal(chat.messageCount, 3);
  assert.equal(r.results[0].stats.hdTwins ?? 0, 0);
});

// ---- jpegdc.js: the thumbnail of a progressive JPEG from the averages of its blocks, without decoding it
import { JPEGS } from './helpers/jpegs.js';
import { dcThumb } from '../src/jpegdc.js';
import { jpegThumbDecoded } from '../src/twins.js';
const diff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
test('the thumbnail of a progressive JPEG (4:2:0, 4:4:4, grey, odd sizes) matches the decoded picture', () => {
  for (const name of ['prog420', 'prog444', 'progGray']) {
    const fast = dcThumb(JPEGS[name], 24), full = jpegThumbDecoded(JPEGS[name]);
    assert.ok(fast, `${name} is read`);
    assert.deepEqual([fast.w, fast.h], [full.w, full.h]);
    assert.ok(diff(fast.grey, full.grey) <= 3, `${name}: mean difference ${diff(fast.grey, full.grey).toFixed(2)}`);
  }
});
test('jpegdc leaves everything it cannot read to the decoder: baseline, damaged, cut off, not a JPEG', () => {
  assert.equal(dcThumb(JPEGS.baseline, 24), null, 'baseline');
  const p = JPEGS.prog420;
  assert.equal(dcThumb(p.subarray(0, 400), 24), null, 'cut off inside the headers');
  assert.equal(dcThumb(p.subarray(0, Math.floor(p.length / 40)), 24), null, 'cut off inside the first scan');
  assert.equal(dcThumb(Buffer.from('not a picture at all'), 24), null);
  assert.equal(dcThumb(Buffer.alloc(0), 24), null);
  for (let i = 0; i < 200; i++) { // damaged bytes never throw
    const c = Buffer.from(p); c[Math.floor(Math.random() * c.length)] ^= 0xff;
    assert.doesNotThrow(() => dcThumb(c, 24));
  }
  // the whole chain still works for a baseline file: jpegThumb falls back to decoding
  assert.ok(jpegThumb(JPEGS.baseline)?.grey.length === 576);
});


// ---- performance: a stored video is looked into by range, a compressed one is read only as far as its moov box
test('moovByRanges finds the moov box like the scanner does, wherever it sits, and says when a file cannot be read by range', () => {
  for (const moovFirst of [true, false]) {
    const file = mp4(12.5, 720, 1280, { moovFirst, mdat: 100000 });
    const calls = [];
    const read = (o, l) => { calls.push(l); return o + l <= file.length ? file.subarray(o, o + l) : null; };
    const info = mp4Info(moovByRanges(file.length, read));
    assert.deepEqual([info.seconds, info.w, info.h], [12.5, 720, 1280], `moovFirst ${moovFirst}`);
    assert.ok(calls.reduce((a, b) => a + b, 0) < 1000, 'only headers and the moov box are read, not the 100 KB of media data');
  }
  assert.equal(moovByRanges(1000, () => null), undefined, 'a source that cannot be read by range');
  assert.equal(moovByRanges(8, (o, l) => Buffer.from('\0\0\0\x08free', 'latin1').subarray(o, o + l)), null, 'no moov box');
  assert.equal(moovByRanges(20, () => Buffer.alloc(16)), null, 'a box of size 0 that is not moov runs to the end');
});

function zipOf(files, level) {
  const buf = Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [v, { level }]]))));
  const counter = { bytes: 0, calls: 0 };
  const fs0 = ZipFS.fromSource({ size: buf.length, read: (o, n) => { counter.bytes += n; counter.calls++; return buf.subarray(o, o + n); }, close() {} });
  return { fs: fs0, counter };
}
test('ZipFS.readRange reads a piece of a stored file and nothing of a compressed one', () => {
  const data = Buffer.from('0123456789'.repeat(100));
  const stored = zipOf({ 'a.bin': data }, 0).fs, packed = zipOf({ 'a.bin': data }, 6).fs;
  assert.equal(stored.readRange('a.bin', 10, 5).toString(), '01234');
  assert.equal(stored.readRange('a.bin', 995, 10), null, 'beyond the end');
  assert.equal(stored.readRange('missing.bin', 0, 1), null);
  assert.equal(packed.readRange('a.bin', 10, 5), null, 'a compressed file can only be read from its start');
});

test('the video probe reads a stored file by range (a few KB), and a compressed one only up to its moov box', async () => {
  const big = mp4(10, 480, 848, { mdat: 3_000_000 }), early = mp4(10, 480, 848, { mdat: 17_000_000, moovFirst: true }); // 17 MB: files from 16 MB on are read in pieces
  // a stored file whose moov is at the end: found by jumping over the media data
  const st = zipOf({ 'v.mp4': big }, 0);
  const probe = createAttachmentFactory(st.fs, { convertVoice: false }).body.probe;
  const before = st.counter.bytes, p = probe({ file: 'v.mp4' });
  const i = await p.info();
  assert.deepEqual([i.seconds, i.w, i.h], [10, 480, 848]);
  assert.ok(st.counter.bytes - before < 4096, `read ${st.counter.bytes - before} bytes of ${big.length}`);
  assert.deepEqual([probe.stats.videos, probe.stats.ranged, probe.stats.streamed], [1, 1, 0]);
  // a compressed file with moov at the start: streamed and stopped early (otherwise all 17 MB would be unpacked)
  const zp = zipOf({ 'v.mp4': early }, 6);
  const probe2 = createAttachmentFactory(zp.fs, { convertVoice: false }).body.probe;
  const j = await probe2({ file: 'v.mp4' }).info();
  assert.deepEqual([j.seconds, j.w, j.h], [10, 480, 848]);
  assert.deepEqual([probe2.stats.ranged, probe2.stats.streamed], [0, 1]);
  assert.ok(probe2.stats.streamBytes < early.length, 'stopped before the end of the file');
});

test('convertVoices tells what the conversion cost, in numbers only', async () => {
  const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(60)]);
  const dir = zipOf({ 'a-AUDIO-1.opus': ogg, 'a-AUDIO-2.opus': ogg }, 0).fs;
  const lines = [];
  const r = await convertVoices(dir, [{ kind: 'attachment', file: 'a-AUDIO-1.opus', voice: true }, { kind: 'attachment', file: 'a-AUDIO-2.opus', voice: true }], async () => Buffer.alloc(10), { log: (t) => lines.push(t), detail: true });
  assert.equal(r.done.size, 2);
  const line = lines.find((l) => l.startsWith('debug: voice messages:'));
  assert.match(line, /^debug: voice messages: \d+ ms for 2, 2 at a time, 0 tried again alone \(mean \d+ ms, slowest \d+ ms\); \d+ s of audio, [\d.]+x real time; decoding \d+ ms, encoding after it \d+ ms \(summed over the messages\); \d+ KB in, \d+ KB out$/);
  assert.equal((await convertVoices(dir, [], async () => null, { log: (t) => lines.push(t), detail: true })).done.size, 0);
});

test('the debug report names the time of every step, what the twin search opened and what the verification decrypted', async () => {
  const a = twinFiles(1);
  const lines = [];
  await importChat({ 'A-n.jpg': a.normal, 'A-h.jpg': a.hd }, [`${at('10:00:05')} Anna: <Anhang: A-n.jpg>`, `${at('10:00:06')} Anna: <Anhang: A-h.jpg>`], { debug: {}, log: (t) => lines.push(t) });
  const has = (re) => lines.find((l) => re.test(l));
  assert.match(has(/time per step/), /^debug: time per step: .*building the messages and media \d+ ms \(\d+ %\).*; the rest \d+ ms; total \d+ ms$/);
  assert.match(has(/HD twin search:/), /HD twin search: 2 pictures opened for their shape \(\d+ ms; \d+ from the start of the file, \d+ whole\), 2 thumbnails \(\d+ ms; \d+ from the start of the file, \d+ whole\), 0 videos looked into/);
  assert.match(has(/verify decrypted/), /^debug: verify decrypted 1 new files, \d+ MB$/);
  assert.match(has(/looking for the two versions of HD pictures/), /, 1 joined, not joined: none$/);
});

test('convertVoices converts several messages at a time, tries a failed one again alone, and counts a failure once', async () => {
  const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(60)]);
  const names = Array.from({ length: 8 }, (_, i) => `v${i}-AUDIO.opus`);
  const dir = zipOf(Object.fromEntries(names.map((n) => [n, ogg])), 0).fs;
  const msgs = names.map((file) => ({ kind: 'attachment', file, voice: true }));
  let running = 0, peak = 0;
  const slow = async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 5)); running--; return Buffer.alloc(4); };
  assert.equal((await convertVoices(dir, msgs, slow, { concurrency: 3 })).done.size, 8);
  assert.equal(peak, 3, 'three at a time');
  // the first try of every message fails while others run; the second try, alone, works
  const tries = new Map(), flaky = async (b) => { const n = (tries.get(b) ?? 0); tries.set(b, n + 1); running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 1)); running--; return tries.get(b) > 1 ? Buffer.alloc(4) : null; };
  let calls = 0; const once = new Set();
  const first = async (b) => { calls++; running++; await new Promise((r) => setTimeout(r, 1)); running--; if (calls <= 8) return null; return Buffer.alloc(4); };
  const lines = [];
  const r = await convertVoices(dir, msgs, first, { concurrency: 3, log: (t) => lines.push(t), detail: true });
  assert.equal(r.done.size, 8); assert.equal(r.failed, 0, 'a retry that works is no failure');
  assert.match(lines.find((l) => l.startsWith('debug: voice messages:')), /, 3 at a time, 8 tried again alone/);
  // a message that fails alone as well counts once
  const never = await convertVoices(dir, msgs.slice(0, 2), async () => null, { concurrency: 3 });
  assert.deepEqual([never.done.size, never.failed], [0, 2]);
  // concurrency 1 is the old way: one after the other, a failure counts at once
  running = 0; peak = 0;
  assert.equal((await convertVoices(dir, msgs, slow, { concurrency: 1 })).done.size, 8); assert.equal(peak, 1);
});

test('the first scan of a progressive JPEG is enough for the thumbnail: a prefix gives the same thumbnail or none, never a wrong one', () => {
  for (const [name, buf] of Object.entries(JPEGS)) {
    const whole = dcThumb(buf, 24);
    if (!whole) continue; // baseline: not handled by this path at all
    let hits = 0;
    for (const frac of [0.02, 0.1, 0.25, 0.5, 0.9, 1]) {
      const part = dcThumb(buf.subarray(0, Math.floor(buf.length * frac)), 24);
      if (part) { hits++; assert.deepEqual(Array.from(part.grey), Array.from(whole.grey), `${name} at ${frac}`); }
    }
    assert.ok(hits >= 1, `${name}: the whole file always works`);
  }
});

test('a picture in a stored ZIP is probed from the start of the file; a compressed one is read whole', async () => {
  const a = twinFiles(1);
  const big = Buffer.concat([a.hd, Buffer.alloc(0)]); // a progressive-or-baseline invented picture
  for (const [level, label] of [[0, 'stored'], [6, 'compressed']]) {
    const z = zipOf({ 'p.jpg': big }, level);
    const probe = createAttachmentFactory(z.fs, { convertVoice: false }).body.probe;
    const p = probe({ file: 'p.jpg' });
    const i = await p.info(); await p.thumb();
    assert.deepEqual([i.w, i.h], [320, 240]);
    assert.equal(probe.stats.imageRanged + probe.stats.imageFull, 1, label);
    if (level === 6) assert.deepEqual([probe.stats.imageRanged, probe.stats.thumbPrefix], [0, 0], 'a compressed file cannot be read by range');
  }
});

test('a preview and the import that follows it search for HD twins once', async () => {
  const a = twinFiles(1), root = mkTmp('hd-');
  const { aep, dir } = makeBackup(root);
  const zip = path.join(root, 'WhatsApp Chat - Anna.zip');
  fs.writeFileSync(zip, zipSync({ '_chat.txt': Buffer.from([`${at('10:00:05')} Anna: <Anhang: A-n.jpg>`, `${at('10:00:06')} Anna: <Anhang: A-h.jpg>`].join('\n') + '\n'), 'A-n.jpg': a.normal, 'A-h.jpg': a.hd }));
  const prep = await prepareExport(zip), lines = [];
  const loaded = prep.source.load(prep.dir, { timeZone: 'UTC', me: 'Ich' });
  const job = { label: 'x', exportDir: prep.dir, source: prep.source, loaded, me: 'Ich', timeZone: 'UTC', target: { mode: 'new', name: 'Anna Beispiel', phone: '+49 155 50199 01' } };
  const base = { snapshotDir: dir, key: aep, validate: null, debug: {}, log: (t) => lines.push(t), jobs: [job] };
  const preview = await runJobs(base);
  assert.equal(preview.results[0].stats.hdTwins, 1);
  const real = await runJobs({ ...base, outDir: path.join(root, 'out') });
  assert.equal(real.results[0].stats.hdTwins, 1, 'the import counts what the preview joined');
  assert.equal(real.newMedia, 1);
  assert.equal(lines.filter((l) => /looking for the two versions of HD pictures took/.test(l)).length, 1, 'searched once');
  assert.ok(lines.some((l) => /were looked for before \(the preview\), 1 joined, not searched again/.test(l)));
});

test('a picture that lies on its side is counted as "turned", and with the debug check as "turnedTwin" when it is the same picture', async () => {
  const W = 320, H = 240, big = picture(W, H, 1);
  const turn90 = (rgba, w, h) => { const out = Buffer.alloc(rgba.length); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.copy(out, (x * h + (h - 1 - y)) * 4, (y * w + x) * 4, (y * w + x) * 4 + 4); return out; };
  const hd = Buffer.from(jpeg.encode({ data: big, width: W, height: H }, 95).data);
  const turned = turn90(big, W, H); // H wide and W high
  const normalTurned = Buffer.from(jpeg.encode({ data: shrink(turned, H, W), width: H / 2, height: W / 2 }, 35).data);
  const other = twinFiles(2).normal;
  assert.ok(hd.length > normalTurned.length * 2, 'the HD file is much bigger');
  assert.equal((await judgeTwins(probeOf(hd), probeOf(normalTurned))).why, 'turned', 'without the check it is only counted');
  assert.equal((await judgeTwins(probeOf(hd), probeOf(normalTurned), { turnedCheck: true })).why, 'turnedTwin');
  const otherTurned = Buffer.from(jpeg.encode({ data: shrink(turn90(picture(W, H, 3), W, H), H, W), width: H / 2, height: W / 2 }, 35).data);
  assert.equal((await judgeTwins(probeOf(hd), probeOf(otherTurned), { turnedCheck: true })).why, 'turned', 'another picture on its side is no twin');
  void other;
});

test('ZipFS.stream tells where the time went when it is asked to', () => {
  const data = Buffer.alloc(3_000_000, 5);
  for (const level of [0, 6]) {
    const z = zipOf({ 'a.bin': data }, level).fs, timing = { readMs: 0, crcMs: 0, inflateMs: 0 };
    let got = 0;
    z.stream('a.bin', (p) => { got += p.length; }, undefined, timing);
    assert.equal(got, data.length);
    assert.ok(timing.readMs >= 0 && timing.crcMs >= 0);
    assert.equal(level === 0 ? timing.inflateMs : 1, level === 0 ? 0 : 1);
    if (level === 6) assert.ok(timing.inflateMs >= 0);
  }
  const plain = zipOf({ 'a.bin': data }, 0).fs; let n = 0;
  plain.stream('a.bin', (p) => { n += p.length; });
  assert.equal(n, data.length, 'without the timing object it works as before');
});
