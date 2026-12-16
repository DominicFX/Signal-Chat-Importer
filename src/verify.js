// Cross-check after writing: decrypt every attachment in the new snapshot again, compare it with the
// hashes stored in the message, and check index and files for consistency.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deriveKeys, readFrames } from './backup.js';
import { parse, get } from './protobuf.js';
import { decryptBlob } from './media.js';

/** @param {string|object} shownKeyOrKeys the recovery key as shown in Signal, or the keys already derived from it */
/** @param {{only?: Set<string>|null}} [opt] only decrypt these files again (the browser version checks just the new attachments, the old ones are copied unchanged) */
export function verifySnapshot(snapshotDir, shownKeyOrKeys, { only = null } = {}) {
  const k = typeof shownKeyOrKeys === 'string' ? deriveKeys(snapshotDir, shownKeyOrKeys) : shownKeyOrKeys;
  const frames = readFrames(snapshotDir, k.mbk);
  const filesDir = path.join(path.dirname(snapshotDir), 'files');
  const idx = fs.readFileSync(path.join(snapshotDir, 'files'));
  const indexed = new Set();
  for (let p = 0; p + 67 <= idx.length; p += 67) indexed.add(idx.subarray(p + 3, p + 67).toString('ascii'));
  const problems = [];
  let checked = 0;
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f !== 4) continue;
    const item = parse(top.v);
    const pointers = [];
    const std = get(item, 11);
    if (std) for (const a of parse(std).filter((x) => x.f === 3)) pointers.push(get(parse(a.v), 1));
    const sticker = get(item, 13);
    if (sticker) { const data = get(parse(get(parse(sticker), 1)), 5); if (data) pointers.push(data); }
    for (const rawPtr of pointers) {
      const ptr = parse(rawPtr);
      const li = parse(get(ptr, 13));
      const localKey = get(li, 9), hash = get(li, 10), size = Number(get(li, 3));
      const name = crypto.createHash('sha256').update(Buffer.concat([hash, localKey])).digest('hex');
      const file = path.join(filesDir, name.slice(0, 2), name);
      if (!indexed.has(name)) problems.push(`not in index: ${name.slice(0, 12)}`);
      if (!fs.existsSync(file)) { problems.push(`file missing: ${name.slice(0, 12)}`); continue; }
      if (only && !only.has(name)) { checked++; continue; }
      try {
        const plain = decryptBlob(fs.readFileSync(file), localKey, size);
        if (!crypto.createHash('sha256').update(plain).digest().equals(hash)) problems.push(`wrong hash: ${name.slice(0, 12)}`);
      } catch (e) { problems.push(`${name.slice(0, 12)}: ${e.message}`); }
      checked++;
    }
  }
  return { checkedAttachments: checked, problems };
}
