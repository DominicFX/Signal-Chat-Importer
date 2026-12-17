// `node:zlib` for the browser build (fflate, synchronous): gzip, gunzip, raw inflate and CRC-32.
import { gzipSync as gz, inflateSync as inflate, Inflate } from 'fflate';
import { Buffer } from 'buffer';

const wrap = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
export const gzipSync = (data) => wrap(gz(data, { level: 6 }));
/**
 * Signal pads `main` with zero bytes behind the gzip data. fflate would read the output size from the last four bytes
 * (zeros then), so the header is skipped here and the stream is inflated without a size hint. Integrity is
 * guaranteed by the HMAC over the whole file, checked before this is called.
 */
function headerLength(d) {
  if (d.length < 18 || d[0] !== 0x1f || d[1] !== 0x8b || d[2] !== 8) throw new Error('invalid gzip data');
  const flags = d[3]; let i = 10;
  if (flags & 4) i += 2 + (d[i] | (d[i + 1] << 8));
  if (flags & 8) while (d[i++]);
  if (flags & 16) while (d[i++]);
  if (flags & 2) i += 2;
  if (i > d.length) throw new Error('invalid gzip data');
  return i;
}
export const gunzipSync = (data) => wrap(inflate(data.subarray(headerLength(data))));
/** The output limit protects against ZIP bombs: the output buffer is fixed, anything beyond it is cut off and fails the size/CRC check. */
export const inflateRawSync = (data, opt = {}) => {
  const max = opt.maxOutputLength;
  const out = max ? inflate(data, { out: new Uint8Array(max) }) : inflate(data);
  return wrap(out);
};

/**
 * Raw inflate in pieces: push() the compressed data as it is read, `onData` gets the unpacked bytes (synchronously). Lets a big file be
 * unpacked without ever holding it whole. Not in Node's zlib; the code that uses it checks for it.
 */
export function inflateRawStream(onData) {
  const inf = new Inflate((chunk) => { if (chunk.length) onData(wrap(chunk)); });
  return { push(data, final = false) { inf.push(data, final); } };
}

const TABLE = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
export function crc32(data, start = 0) {
  let c = ~start;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export default { gzipSync, gunzipSync, inflateRawSync, inflateRawStream, crc32 };
