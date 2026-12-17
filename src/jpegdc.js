// A very fast grey thumbnail of a PROGRESSIVE JPEG, without decoding the picture.
//
// The first scan of a progressive JPEG holds the DC coefficient of every 8 x 8 block: the average of the block. For the luminance
// (Y) component that is a picture at one eighth of the size, which is all a 24 x 24 thumbnail needs. Reading only these numbers (the
// Huffman-coded differences of the first scan) takes a few milliseconds for a photo that needs seconds to decode in JavaScript.
// WhatsApp's HD pictures are progressive JPEGs. Anything else (baseline, arithmetic coding, restart intervals, CMYK, RGB-coded JPEG,
// a damaged file) is not handled here: the function returns null and the caller decodes the picture the slow way.

function huffTable(counts, vals) {
  const maxcode = new Int32Array(17).fill(-1), valptr = new Int32Array(17), mincode = new Int32Array(17);
  let code = 0, k = 0;
  for (let l = 1; l <= 16; l++) {
    const n = counts[l - 1];
    valptr[l] = k; mincode[l] = code; code += n; k += n;
    maxcode[l] = n ? code - 1 : -1;
    code <<= 1;
  }
  return { maxcode, valptr, mincode, vals };
}

/** For every 8-pixel block along an axis of `len` pixels: the thumbnail cells it covers, with the number of pixels in each. */
function spread(len, blocks, grid) {
  const out = [];
  for (let i = 0; i < blocks; i++) {
    const x0 = i * 8, x1 = Math.min(len, x0 + 8), list = [];
    if (x1 > x0) {
      for (let k = Math.floor((x0 * grid) / len); k <= Math.floor(((x1 - 1) * grid) / len); k++) {
        const o = Math.min(x1, ((k + 1) * len) / grid) - Math.max(x0, (k * len) / grid);
        if (o > 0 && k < grid) list.push([k, o]);
      }
    }
    out.push(list);
  }
  return out;
}

/**
 * @param {Uint8Array} b a JPEG file
 * @param {number} grid size of the (square) thumbnail
 * @returns {{ w: number, h: number, grey: Uint8Array } | null}
 */
export function dcThumb(b, grid) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const q0 = [], dcTables = [];
  let sof = null, adobeTransform = null, p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) { p++; continue; }
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }
    if (m === 0x00 || m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { p += 2; continue; }
    if (m === 0xd9) return null;
    const len = (b[p + 2] << 8) | b[p + 3], seg = p + 4, end = p + 2 + len;
    if (len < 2 || end > b.length) return null;
    if (m === 0xdb) { // quantization tables: only the first number of each (the DC quantizer) is needed
      for (let q = seg; q < end;) { const pq = b[q] >> 4, tq = b[q] & 15; q++; q0[tq] = pq ? (b[q] << 8) | b[q + 1] : b[q]; q += pq ? 128 : 64; }
    } else if (m === 0xc4) { // Huffman tables: only the DC tables are needed
      for (let q = seg; q < end;) {
        const tc = b[q] >> 4, th = b[q] & 15; q++;
        const counts = b.subarray(q, q + 16); q += 16;
        let n = 0; for (const c of counts) n += c;
        if (tc === 0) dcTables[th] = huffTable(counts, b.subarray(q, q + n));
        q += n;
      }
    } else if (m === 0xc2) { // progressive, Huffman coded
      if (b[seg] !== 8) return null;
      const nf = b[seg + 5];
      if (nf !== 1 && nf !== 3) return null;
      sof = { h: (b[seg + 1] << 8) | b[seg + 2], w: (b[seg + 3] << 8) | b[seg + 4], comps: [] };
      for (let i = 0; i < nf; i++) { const o = seg + 6 + 3 * i; sof.comps.push({ id: b[o], hs: b[o + 1] >> 4, vs: b[o + 1] & 15, tq: b[o + 2] }); }
      if (!sof.w || !sof.h || sof.comps.some((c) => !c.hs || !c.vs)) return null;
    } else if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return null; // baseline, extended, lossless, arithmetic: not handled here
    } else if (m === 0xdd) {
      if (((b[seg] << 8) | b[seg + 1]) !== 0) return null; // restart markers inside the scan: not handled here
    } else if (m === 0xee && len >= 14 && String.fromCharCode(b[seg], b[seg + 1], b[seg + 2], b[seg + 3], b[seg + 4]) === 'Adobe') {
      adobeTransform = b[seg + 11];
    } else if (m === 0xda) {
      if (!sof) return null;
      return firstScan(b, seg, end, sof, q0, dcTables, adobeTransform, grid);
    }
    p = end;
  }
  return null;
}

function firstScan(b, seg, scanStart, sof, q0, dcTables, adobeTransform, grid) {
  const { w, h, comps } = sof;
  if (comps.length === 3 && adobeTransform === 0) return null; // RGB, not YCbCr: the first component is not the luminance
  const ns = b[seg];
  if (ns < 1 || ns > comps.length) return null;
  const sc = [];
  for (let i = 0; i < ns; i++) {
    const comp = comps.findIndex((c) => c.id === b[seg + 1 + 2 * i]);
    if (comp < 0) return null;
    sc.push({ comp, table: dcTables[b[seg + 2 + 2 * i] >> 4], pred: 0 });
    if (!sc[i].table) return null;
  }
  const ss = b[seg + 1 + 2 * ns], se = b[seg + 2 + 2 * ns], ahal = b[seg + 3 + 2 * ns];
  if (ss !== 0 || se !== 0 || ahal >> 4 !== 0) return null; // the first scan of a progressive JPEG carries the DC coefficients
  const al = ahal & 15;
  if (!sc.some((s) => s.comp === 0)) return null; // the first scan has no luminance
  const hmax = Math.max(...comps.map((c) => c.hs)), vmax = Math.max(...comps.map((c) => c.vs));
  const y = comps[0], quant = q0[y.tq];
  if (!quant) return null;
  // the size of the luminance plane in pixels and in blocks (the blocks of a partly covered MCU at the edge are decoded but not used)
  const yw = Math.ceil((w * y.hs) / hmax), yh = Math.ceil((h * y.vs) / vmax);
  const interleaved = ns > 1;
  const mcusX = interleaved ? Math.ceil(w / (8 * hmax)) : Math.ceil(Math.ceil((w * comps[sc[0].comp].hs) / hmax) / 8);
  const mcusY = interleaved ? Math.ceil(h / (8 * vmax)) : Math.ceil(Math.ceil((h * comps[sc[0].comp].vs) / vmax) / 8);
  const yBlocksX = interleaved ? mcusX * y.hs : mcusX, yBlocksY = interleaved ? mcusY * y.vs : mcusY;
  const means = new Float32Array(yBlocksX * yBlocksY);

  // the bit reader: Huffman-coded data with stuffed zero bytes after 0xFF; a marker ends the data
  let pos = scanStart, bits = 0, cnt = 0, marker = false, starved = false;
  const bit = () => {
    if (cnt === 0) {
      if (marker || pos >= b.length) { marker = true; starved = true; return 0; }
      const v = b[pos++];
      if (v === 0xff) { if (b[pos] === 0) pos++; else { marker = true; pos--; starved = true; return 0; } }
      bits = v; cnt = 8;
    }
    cnt--;
    return (bits >> cnt) & 1;
  };
  const decode = (t) => {
    let code = 0;
    for (let l = 1; l <= 16; l++) {
      code = (code << 1) | bit();
      if (t.maxcode[l] >= 0 && code <= t.maxcode[l]) return t.vals[t.valptr[l] + code - t.mincode[l]];
    }
    return -1;
  };
  const dcDiff = (s) => {
    const t = decode(s.table);
    if (t < 0 || t > 16) return null;
    if (t === 0) return 0;
    let v = 0;
    for (let i = 0; i < t; i++) v = (v << 1) | bit();
    return v < 1 << (t - 1) ? v - (1 << t) + 1 : v;
  };
  const put = (bx, by, s) => {
    const d = dcDiff(s);
    if (d === null) return false;
    s.pred += d;
    if (s.comp === 0) means[by * yBlocksX + bx] = Math.min(255, Math.max(0, ((s.pred * (1 << al)) * quant) / 8 + 128));
    return true;
  };
  if (interleaved) {
    for (let my = 0; my < mcusY; my++) for (let mx = 0; mx < mcusX; mx++) {
      for (const s of sc) {
        const c = comps[s.comp];
        for (let v = 0; v < c.vs; v++) for (let hh = 0; hh < c.hs; hh++) if (!put(mx * c.hs + hh, my * c.vs + v, s)) return null;
      }
      if (starved) return null;
    }
  } else {
    for (let by = 0; by < mcusY; by++) for (let bx = 0; bx < mcusX; bx++) if (!put(bx, by, sc[0])) return null;
    if (starved) return null;
  }

  // area average of the block means into grid x grid cells
  const cols = spread(yw, yBlocksX, grid), rows = spread(yh, yBlocksY, grid);
  const sum = new Float64Array(grid * grid), wsum = new Float64Array(grid * grid);
  for (let by = 0; by < yBlocksY; by++) for (let bx = 0; bx < yBlocksX; bx++) {
    const v = means[by * yBlocksX + bx];
    for (const [cy, wy] of rows[by]) for (const [cx, wx] of cols[bx]) { sum[cy * grid + cx] += v * wx * wy; wsum[cy * grid + cx] += wx * wy; }
  }
  const out = new Uint8Array(grid * grid);
  for (let i = 0; i < out.length; i++) out[i] = wsum[i] ? Math.round(sum[i] / wsum[i]) : 0;
  return { w, h, grey: out };
}
