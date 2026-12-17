// Minimal protobuf reader/writer (only what Signal backups need).

export function readVarint(b, p) {
  let r = 0n, s = 0n;
  for (;;) {
    if (p >= b.length) throw new Error('Varint truncated at end of data');
    const x = b[p++];
    r |= BigInt(x & 0x7f) << s;
    if (!(x & 0x80)) break;
    s += 7n;
  }
  return [r, p];
}

export function varint(v) {
  let n = BigInt(v);
  if (n < 0n) throw new Error('negative varints are not supported');
  const out = [];
  while (n > 0x7fn) { out.push(Number(n & 0x7fn) | 0x80); n >>= 7n; }
  out.push(Number(n));
  return Buffer.from(out);
}

/** Splits a message into [{ f, w, v }]. w=0: BigInt, w=2: Buffer, w=1/5: Buffer. */
export function parse(b) {
  const out = [];
  let p = 0;
  while (p < b.length) {
    let tag;
    [tag, p] = readVarint(b, p);
    const f = Number(tag >> 3n), w = Number(tag & 7n);
    if (w === 0) { let v; [v, p] = readVarint(b, p); out.push({ f, w, v }); }
    else if (w === 1) { out.push({ f, w, v: b.subarray(p, p + 8) }); p += 8; }
    else if (w === 5) { out.push({ f, w, v: b.subarray(p, p + 4) }); p += 4; }
    else if (w === 2) { let l; [l, p] = readVarint(b, p); out.push({ f, w, v: b.subarray(p, p + Number(l)) }); p += Number(l); }
    else throw new Error(`Unknown wire type ${w}`);
  }
  return out;
}

export const get = (fields, f) => fields.find((x) => x.f === f)?.v;
export const getAll = (fields, f) => fields.filter((x) => x.f === f).map((x) => x.v);

const tag = (f, w) => varint((BigInt(f) << 3n) | BigInt(w));

/** Field encoders. Empty/undefined values produce nothing unless `always` is set. */
export const enc = {
  uint(f, v, always = false) { return v === undefined || v === null || (!always && BigInt(v) === 0n) ? Buffer.alloc(0) : Buffer.concat([tag(f, 0), varint(v)]); },
  /** A 32-bit float (wire type 5). */
  float32(f, v) { if (!(v > 0)) return Buffer.alloc(0); const b = Buffer.alloc(4); b.writeFloatLE(v); return Buffer.concat([tag(f, 5), b]); },
  bool(f, v) { return v ? Buffer.concat([tag(f, 0), Buffer.from([1])]) : Buffer.alloc(0); },
  bytes(f, v, always = false) { if (v === undefined || v === null) return Buffer.alloc(0); const b = Buffer.from(v); return !always && b.length === 0 ? Buffer.alloc(0) : Buffer.concat([tag(f, 2), varint(b.length), b]); },
  str(f, v, always = false) { return v === undefined || v === null ? Buffer.alloc(0) : enc.bytes(f, Buffer.from(String(v), 'utf8'), always); },
  /** Embedded message (also when empty and `always`, e.g. for oneof variants without fields). */
  msg(f, parts, always = true) { const body = Buffer.concat(parts.filter(Boolean)); return !always && body.length === 0 ? Buffer.alloc(0) : Buffer.concat([tag(f, 2), varint(body.length), body]); },
};

/** Re-encodes a message that was split with parse() (the reverse of it; field order is kept). */
export function build(fields) {
  return Buffer.concat(fields.map((x) => (x.w === 0 ? Buffer.concat([tag(x.f, 0), varint(x.v)]) : x.w === 2 ? Buffer.concat([tag(x.f, 2), varint(x.v.length), x.v]) : Buffer.concat([tag(x.f, x.w), x.v]))));
}

export const cat = (...parts) => Buffer.concat(parts.filter(Boolean));
