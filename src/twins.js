// WhatsApp sends a picture or a video in "HD" as two files: the normal version first and the HD version a moment later. The chat
// export lists both as messages of their own (one second apart, often in a different order for an album), so Signal showed every
// HD picture twice. This module finds such pairs: two attachments of the same sender within seconds, whose content is the same
// picture (or video) in two sizes. The bigger file is kept, the smaller one is not imported.
//
// A pair is only joined if the content really matches (a tiny grey thumbnail for pictures; length and shape for videos), never
// by time alone: two different pictures sent together stay two pictures.
import decode from 'jpeg-js/lib/decoder.js'; // only the decoder of jpeg-js (BSD-3-Clause), not its encoder
import { dcThumb } from './jpegdc.js';

const GRID = 24; // thumbnail of GRID x GRID grey values
// The HD version is uploaded after the normal one: usually seconds, for a big video minutes later. The content check, not the time,
// decides whether two files are one picture, so the windows can be generous.
const WINDOW_IMAGE_MS = 120000;
const WINDOW_VIDEO_MS = 300000;
// Two versions of a video that are only a few percent apart in size (a real chat: 1.2 and 1.3 MB, 1.4 and 1.6 MB, sent 5 and 13 s apart) count
// as twins when they follow each other this closely; further apart a video must be a fifth bigger.
const VIDEO_CLOSE_MS = 60000;

/**
 * The grey thumbnail from the START of a JPEG file only (a progressive file holds the whole first scan there), or null if the start
 * does not hold it all: the caller then reads the whole file. A cut-off file never gives a wrong thumbnail, it gives null.
 */
export const jpegThumbFromStart = (buf) => dcThumb(buf, GRID);

/** The GRID x GRID grey thumbnail (area average of the luminance) of RGBA pixels. */
function greyGrid(rgba, w, h) {
  const sum = new Float64Array(GRID * GRID), cnt = new Uint32Array(GRID * GRID);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(GRID - 1, Math.floor((y * GRID) / h)) * GRID;
    for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
      const c = gy + Math.min(GRID - 1, Math.floor((x * GRID) / w));
      sum[c] += 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      cnt[c]++;
    }
  }
  const grey = new Uint8Array(GRID * GRID);
  for (let i = 0; i < grey.length; i++) grey[i] = cnt[i] ? Math.round(sum[i] / cnt[i]) : 0;
  return grey;
}

/**
 * A GRID x GRID grey thumbnail (area average) of a JPEG, with its size in pixels; null if it cannot be read. A progressive JPEG (what
 * WhatsApp's HD pictures are) is read from the averages of its blocks without decoding it (jpegdc.js, milliseconds); any other JPEG is
 * decoded (about a second for a big photo).
 */
export function jpegThumb(buf) {
  return dcThumb(buf, GRID) ?? jpegThumbDecoded(buf);
}

/** The same thumbnail by decoding the whole picture (the slow way, for every kind of JPEG). */
export function jpegThumbDecoded(buf) {
  let img;
  try { img = decode(buf, { useTArray: true, maxResolutionInMP: 64, maxMemoryUsageInMB: 768 }); } catch { return null; }
  const { width: w, height: h, data } = img;
  if (!w || !h || data.length < w * h * 4) return null;
  return { w, h, grey: greyGrid(data, w, h) };
}

/**
 * Duration, size and shape of an MP4/MOV from its "moov" box (null if it holds none we can read).
 * @param {Uint8Array} moov the whole moov box, header included
 */
export function mp4Info(moov) {
  const b = Buffer.from(moov.buffer, moov.byteOffset, moov.byteLength);
  const children = (from, to) => {
    const out = [];
    for (let p = from; p + 8 <= to;) {
      let size = b.readUInt32BE(p), head = 8;
      const type = b.toString('latin1', p + 4, p + 8);
      if (size === 1) { if (p + 16 > to) break; size = Number(b.readBigUInt64BE(p + 8)); head = 16; } else if (size === 0) size = to - p;
      if (size < head || p + size > to) break;
      out.push({ type, start: p + head, end: p + size });
      p += size;
    }
    return out;
  };
  const top = children(0, b.length).find((x) => x.type === 'moov');
  if (!top) return null;
  const kids = children(top.start, top.end);
  const mvhd = kids.find((x) => x.type === 'mvhd');
  if (!mvhd) return null;
  const v = b[mvhd.start];
  const scale = b.readUInt32BE(mvhd.start + (v === 1 ? 20 : 12));
  const dur = v === 1 ? Number(b.readBigUInt64BE(mvhd.start + 24)) : b.readUInt32BE(mvhd.start + 16);
  if (!scale || !dur) return null;
  let w = 0, h = 0;
  for (const trak of kids.filter((x) => x.type === 'trak')) {
    const tkhd = children(trak.start, trak.end).find((x) => x.type === 'tkhd');
    if (!tkhd) continue;
    const o = tkhd.start + (b[tkhd.start] === 1 ? 88 : 76); // width and height as 16.16 numbers, after the matrix
    if (o + 8 > tkhd.end) continue;
    const tw = b.readUInt32BE(o) / 65536, th = b.readUInt32BE(o + 4) / 65536;
    if (tw > 0 && th > 0) {
      // A video that is turned by 90 or 270 degrees (matrix a = 0, b != 0) is shown with width and height swapped.
      const m = tkhd.start + (b[tkhd.start] === 1 ? 52 : 40);
      const turned = o - m >= 36 && b.readInt32BE(m) === 0 && b.readInt32BE(m + 4) !== 0;
      w = turned ? th : tw; h = turned ? tw : th;
      break; // the video track (a sound track has no size)
    }
  }
  return { seconds: dur / scale, w, h };
}

/**
 * Finds the "moov" box of an MP4/MOV that is handed over in pieces (it may sit before or after the media data, which is skipped).
 * Call `feed` with every piece; `result()` is the moov box as soon as it has been seen.
 */
export function moovScanner(limit = 64 * 1048576) {
  let head = Buffer.alloc(0), skip = 0, collect = null, found = null, dead = false;
  const feed = (piece) => {
    let p = 0;
    while (p < piece.length && !found && !dead) {
      if (collect) {
        const take = Math.min(collect.need, piece.length - p);
        collect.chunks.push(Buffer.from(piece.subarray(p, p + take))); collect.need -= take; p += take;
        if (!collect.need) found = Buffer.concat(collect.chunks);
      } else if (skip > 0) {
        const take = Math.min(skip, piece.length - p); skip -= take; p += take;
      } else {
        const want = head.length >= 8 && head.readUInt32BE(0) === 1 ? 16 : 8;
        const take = Math.min(want - head.length, piece.length - p);
        head = Buffer.concat([head, Buffer.from(piece.subarray(p, p + take))]); p += take;
        if (head.length < (head.length >= 8 && head.readUInt32BE(0) === 1 ? 16 : 8)) continue;
        let size = head.readUInt32BE(0);
        const type = head.toString('latin1', 4, 8), hl = head.length;
        if (size === 1) size = Number(head.readBigUInt64BE(8));
        if (size === 0 || size < hl) { dead = true; break; } // "to the end of the file" cannot be moov here, or the file is damaged
        if (type === 'moov') {
          if (size > limit) { dead = true; break; }
          collect = { need: size - hl, chunks: [Buffer.from(head)] };
          if (!collect.need) found = Buffer.concat(collect.chunks);
        } else skip = size - hl;
        head = Buffer.alloc(0);
      }
    }
  };
  return { feed, result: () => found, done: () => !!found || dead }; // done: nothing more can come out of the rest of the file
}

/**
 * The moov box of an MP4/MOV by reading only the headers of its top-level boxes and jumping over the media data in between, so a
 * stored file of hundreds of MB costs a few small reads. `read(offset, length)` gives the bytes or null where a file cannot be read that way.
 * @returns {Buffer|null|undefined} the moov box; null: there is none (or the file is damaged); undefined: the file cannot be read by range
 */
export function moovByRanges(size, read, limit = 64 * 1048576) {
  let p = 0;
  while (p + 8 <= size) {
    const head = read(p, Math.min(16, size - p));
    if (!head) return undefined;
    let box = head.readUInt32BE(0), hl = 8;
    const type = head.toString('latin1', 4, 8);
    if (box === 1) { if (head.length < 16) return null; box = Number(head.readBigUInt64BE(8)); hl = 16; }
    else if (box === 0) box = size - p; // the last box runs to the end of the file
    if (box < hl || p + box > size) return null; // damaged
    if (type === 'moov') { if (box > limit) return null; return read(p, box) ?? undefined; }
    p += box;
  }
  return null;
}

const ratio = (p) => p.w / p.h;
/** The same shape with width and height swapped (a picture that lies on its side). Only counted, never joined: the thumbnails would not match. */
const sameShapeTurned = (a, b) => a.w > 0 && a.h > 0 && b.w > 0 && b.h > 0 && Math.abs(ratio(a) * ratio(b) - 1) <= 0.03;
const sameShape = (a, b) => a.w > 0 && a.h > 0 && b.w > 0 && b.h > 0 && Math.abs(ratio(a) / ratio(b) - 1) <= 0.03;
/** A grey thumbnail turned by 90 degrees (clockwise or not). */
function turnGrid(g, cw) {
  const out = new Uint8Array(g.length);
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) out[cw ? x * GRID + (GRID - 1 - y) : (GRID - 1 - x) * GRID + y] = g[y * GRID + x];
  return out;
}

/** How different are two grey thumbnails: the mean of the differences and their 90th percentile. */
function thumbDiff(a, b) {
  const d = new Uint8Array(a.length);
  let sum = 0;
  for (let i = 0; i < a.length; i++) { d[i] = Math.abs(a[i] - b[i]); sum += d[i]; }
  d.sort();
  return { mean: sum / a.length, p90: d[Math.floor(d.length * 0.9)] };
}
const sameThumb = (d) => d.mean <= 4 && d.p90 <= 12;

/**
 * Are two probes the two versions of one picture or video? A probe (media.js) is `{ type, bytes, info(), thumb() }`; `info()` gives
 * `{ w, h, seconds }` and `thumb()` the grey thumbnail of a picture, both read from the file only when asked for and only once.
 * The cheap checks come first, the file is only opened for pairs that passed them, the thumbnail comes last.
 * @returns {Promise<{ twins: boolean, why?: 'kind'|'size'|'unreadable'|'shape'|'length'|'content', diff?: { mean: number, p90: number } }>}
 */
export async function judgeTwins(a, b, opts = {}) {
  if (!a || !b || a.type !== b.type) return { twins: false, why: 'kind' };
  const hi = Math.max(a.bytes, b.bytes), lo = Math.min(a.bytes, b.bytes);
  const video = a.type === 'video', closeVideos = video && (opts.gapMs ?? Infinity) <= VIDEO_CLOSE_MS;
  // what the debug report says about a pair of videos that was not joined (numbers only)
  const detail = async (why, ia, ib) => {
    if (!video) return { twins: false, why };
    if (!ia && opts.turnedCheck) [ia, ib] = await Promise.all([a.info(), b.info()]).catch(() => [null, null]);
    return { twins: false, why, bytes: [a.bytes, b.bytes], dims: ia && ib ? [ia.w, ia.h, ib.w, ib.h] : undefined, seconds: ia && ib ? [ia.seconds, ib.seconds] : undefined };
  };
  if (!lo || hi / lo < (video ? (closeVideos ? 1.05 : 1.2) : 1.1)) return detail('size'); // two files of one size are two pictures
  const [ia, ib] = await Promise.all([a.info(), b.info()]);
  if (!ia || !ib) return { twins: false, why: 'unreadable' };
  if (video) {
    if (!sameShape(ia, ib)) return detail('shape', ia, ib);
    if (!(ia.seconds > 0 && ib.seconds > 0 && Math.abs(ia.seconds - ib.seconds) <= 0.35)) return detail('length', ia, ib);
    return { twins: true };
  }
  if (!sameShape(ia, ib)) {
    if (!sameShapeTurned(ia, ib)) return { twins: false, why: 'shape' };
    // One lies on its side. Never joined (the file would have to be turned), but with `turnedCheck` (the debug report) the thumbnails are
    // compared turned by 90 degrees: 'turnedTwin' says that it is one picture and the export shows it twice in two orientations.
    if (opts.turnedCheck && hi / lo >= 2) {
      const [ga, gb] = await Promise.all([a.thumb(), b.thumb()]);
      if (ga && gb && [true, false].some((cw) => sameThumb(thumbDiff(ga, turnGrid(gb, cw))))) return { twins: false, why: 'turnedTwin' };
    }
    return { twins: false, why: 'turned' }; // 'turned': one is upright, the other lies on its side
  }
  const smaller = Math.min(ia.w * ia.h, ib.w * ib.h), bigger = Math.max(ia.w * ia.h, ib.w * ib.h);
  if (bigger / smaller < 1.2 && hi / lo < 1.5) return { twins: false, why: 'size' }; // the same size: for instance sent twice
  const [ga, gb] = await Promise.all([a.thumb(), b.thumb()]);
  if (!ga || !gb) return { twins: false, why: 'unreadable' };
  const diff = thumbDiff(ga, gb);
  return sameThumb(diff) ? { twins: true, diff } : { twins: false, why: 'content', diff, dims: [ia.w, ia.h, ib.w, ib.h], bytes: [a.bytes, b.bytes] };
}

export const areTwins = async (a, b) => (await judgeTwins(a, b)).twins;

/**
 * Takes the smaller version of every picture or video that was sent twice out of the messages.
 * @param {object[]} messages the messages of an export, in order
 * @param {(m: object) => object | null} probe what the file of an attachment message looks like (media.js), null if unknown
 * @returns {Promise<{ messages: object[], merged: number, dropped: object[], rejected: object, near: object[] }>}
 *   `rejected` counts the pairs that were compared and not joined, by reason; `near` are the closest misses (numbers only), for the debug report;
 *   `nearVideo` are the pairs of videos closest in time that were not joined (reason, sizes, shapes, lengths)
 */
export async function mergeTwins(messages, probe, opts = {}) {
  const idx = [];
  messages.forEach((m, i) => { if (m.kind === 'attachment' && m.file && !m.voice && !m.gif) idx.push(i); });
  const dropped = new Set(), kept = new Map(); // index -> message that replaces it
  const rejected = {}, near = [], nearVideo = [];
  for (let a = 0; a < idx.length; a++) {
    const i = idx[a];
    if (dropped.has(i)) continue;
    const mi = messages[i];
    const pi = probe(mi);
    if (!pi) continue;
    const window = pi.type === 'video' ? WINDOW_VIDEO_MS : WINDOW_IMAGE_MS;
    for (let b = a + 1; b < idx.length; b++) {
      const j = idx[b], mj = messages[j];
      if (mj.ts - mi.ts > window) break;
      if (dropped.has(j) || mj.sender !== mi.sender || !!mj.outgoing !== !!mi.outgoing) continue;
      const ti = (mi.text ?? '').trim(), tj = (mj.text ?? '').trim();
      if (ti && tj && ti !== tj) continue; // two captions: two messages
      const pj = probe(mj);
      if (!pj || pj.type !== pi.type) continue;
      const r = await judgeTwins(pi, pj, { ...opts, gapMs: mj.ts - mi.ts });
      if (!r.twins) {
        rejected[r.why] = (rejected[r.why] ?? 0) + 1;
        if (r.why === 'content' && r.diff) { near.push({ ...r.diff, dims: r.dims, bytes: r.bytes, gap: (mj.ts - mi.ts) / 1000 }); near.sort((x, y) => x.mean - y.mean); near.length = Math.min(near.length, 5); }
        if (pi.type === 'video') { nearVideo.push({ why: r.why, gap: (mj.ts - mi.ts) / 1000, bytes: r.bytes, dims: r.dims, seconds: r.seconds }); nearVideo.sort((x, y) => x.gap - y.gap); nearVideo.length = Math.min(nearVideo.length, 6); }
        continue;
      }
      const bigger = pj.bytes > pi.bytes ? mj : mi;
      // the pair keeps the place (time) of the first message, the file of the bigger one and the caption of whichever has one
      kept.set(i, { ...mi, file: bigger.file, text: ti ? mi.text : mj.text, rich: ti ? mi.rich : mj.rich });
      dropped.add(j);
      break;
    }
  }
  if (!dropped.size) return { messages, merged: 0, dropped: [], rejected, near, nearVideo };
  return { messages: messages.flatMap((m, i) => (dropped.has(i) ? [] : [kept.get(i) ?? m])), merged: dropped.size, dropped: [...dropped].map((i) => messages[i]), rejected, near, nearVideo };
}
