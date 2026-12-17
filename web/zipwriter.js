// Writes the finished backup as a ZIP (stored, no compression: the files are encrypted already) or into a folder.
// Files that were only *referenced* (the old media of the backup) are never read into memory: a Blob made of
// parts just points at the user's own files, and the browser streams them out when the download is saved.
//
// ZIP64 is used when needed (more than 65,535 files or an archive over 4 GiB). A single file must stay below 4 GiB.

const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crcUpdate(crc, bytes) { let c = crc; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return c; }

/** CRC-32 of a Uint8Array or of a Blob (read in pieces, so a huge file does not fill the memory). */
export async function crc32Of(data) {
  let c = -1;
  if (data instanceof Uint8Array) c = crcUpdate(c, data);
  else { const r = data.stream().getReader(); for (;;) { const { done, value } = await r.read(); if (done) break; c = crcUpdate(c, value); } }
  return ~c >>> 0;
}

const enc = new TextEncoder();
const u16 = (v) => [v & 0xff, (v >>> 8) & 0xff];
const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const u64 = (v) => { const b = BigInt(v); return [...u32(Number(b & 0xffffffffn)), ...u32(Number(b >> 32n))]; };
const dosTime = (d) => ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
const dosDate = (d) => ((((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff);

/**
 * @param {{path: string, size: number, data: Uint8Array|null, blob: Blob|null}[]} files
 * @param {{prefix?: string, onProgress?: (done: number, total: number) => void}} [opt]
 * @returns {Promise<Blob>}
 */
export async function zipBlob(files, { prefix = '', onProgress } = {}) {
  const now = new Date(), time = dosTime(now), date = dosDate(now);
  const parts = [], central = [];
  let offset = 0n, done = 0;
  const total = files.reduce((a, f) => a + f.size, 0);
  const push = (u8) => { parts.push(u8); offset += BigInt(u8.length); };
  for (const f of files) {
    if (f.size >= 0xffffffff) throw new Error(`A file is larger than 4 GiB and cannot be put into a ZIP: ${f.path}`);
    const content = f.data ?? f.blob;
    const crc = await crc32Of(content);
    const name = enc.encode(prefix + f.path);
    const big = offset >= 0xffffffffn;
    const local = new Uint8Array([...u32(0x04034b50), ...u16(big ? 45 : 20), ...u16(0x0800), ...u16(0), ...u16(time), ...u16(date), ...u32(crc), ...u32(f.size), ...u32(f.size), ...u16(name.length), ...u16(0)]);
    const at = offset;
    push(local); push(name); parts.push(content); offset += BigInt(f.size);
    const extra = at >= 0xffffffffn ? new Uint8Array([...u16(1), ...u16(8), ...u64(at)]) : new Uint8Array(0);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(45), ...u16(extra.length ? 45 : 20), ...u16(0x0800), ...u16(0), ...u16(time), ...u16(date), ...u32(crc), ...u32(f.size), ...u32(f.size), ...u16(name.length), ...u16(extra.length), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(at >= 0xffffffffn ? 0xffffffff : Number(at))]), name, extra);
    done += f.size; onProgress?.(done, total);
  }
  const cdStart = offset;
  for (const c of central) push(c);
  const cdSize = offset - cdStart, count = files.length;
  const zip64 = count >= 0xffff || cdStart >= 0xffffffffn || cdSize >= 0xffffffffn;
  if (zip64) {
    const eocd64At = offset;
    push(new Uint8Array([...u32(0x06064b50), ...u64(44), ...u16(45), ...u16(45), ...u32(0), ...u32(0), ...u64(count), ...u64(count), ...u64(cdSize), ...u64(cdStart)]));
    push(new Uint8Array([...u32(0x07064b50), ...u32(0), ...u64(eocd64At), ...u32(1)]));
  }
  push(new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(zip64 ? 0xffff : count), ...u16(zip64 ? 0xffff : count), ...u32(zip64 ? 0xffffffff : Number(cdSize)), ...u32(zip64 ? 0xffffffff : Number(cdStart)), ...u16(0)]));
  return new Blob(parts, { type: 'application/zip' });
}

/**
 * The same backup as several ZIP files of about `partBytes` each (all of them are unzipped into one folder). The small snapshot files
 * (main, metadata, files) go into the first part; a file bigger than a part gets a part of its own. `partBytes` 0 = one ZIP.
 * @returns {Promise<Blob[]>}
 */
export async function zipParts(files, { partBytes = 0, prefix = '', onProgress } = {}) {
  const total = files.reduce((a, f) => a + f.size, 0);
  if (!partBytes || total <= partBytes) return [await zipBlob(files, { prefix, onProgress })];
  const head = files.filter((f) => f.path.startsWith('signal-backup-')), rest = files.filter((f) => !f.path.startsWith('signal-backup-'));
  const groups = [[]]; let used = 0;
  for (const f of [...head, ...rest]) {
    if (used > 0 && used + f.size > partBytes) { groups.push([]); used = 0; }
    groups.at(-1).push(f); used += f.size;
  }
  const blobs = []; let before = 0;
  for (const g of groups) {
    const base = before;
    blobs.push(await zipBlob(g, { prefix, onProgress: onProgress && ((d) => onProgress(base + d, total)) }));
    before += g.reduce((a, f) => a + f.size, 0);
  }
  return blobs;
}

/** Writes the files below `prefix` into a folder the user chose (File System Access API: Chrome, Edge). */
export async function writeToDirectory(dirHandle, files, { prefix = '', onProgress } = {}) {
  const cache = new Map([['', dirHandle]]);
  const dirFor = async (parts) => {
    let key = '', h = dirHandle;
    for (const p of parts) { key += '/' + p; if (!cache.has(key)) cache.set(key, await h.getDirectoryHandle(p, { create: true })); h = cache.get(key); }
    return h;
  };
  let done = 0; const total = files.reduce((a, f) => a + f.size, 0);
  for (const f of files) {
    const parts = (prefix + f.path).split('/'); const name = parts.pop();
    const fh = await (await dirFor(parts)).getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(f.data ?? f.blob); await w.close();
    done += f.size; onProgress?.(done, total);
  }
}
