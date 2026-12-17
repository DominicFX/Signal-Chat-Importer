// Cross-check after writing: decrypt every attachment in the new snapshot again, compare it with the
// hashes stored in the message, and check index and files for consistency.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { deriveKeys, readFrames } from './backup.js';
import { parse, get } from './protobuf.js';
import { decryptBlob, checkBlobStreamed, STREAM_FROM } from './media.js';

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
  let checked = 0, notStored = 0, decrypted = 0, decryptedBytes = 0;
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
      const locator = rawPtr ? get(parse(rawPtr), 13) : null;
      if (!locator) { notStored++; continue; } // no pointer or no locator at all: nothing stored in this backup
      const li = parse(locator);
      const localKey = get(li, 9), hash = get(li, 10), size = Number(get(li, 3));
      // An attachment that was never downloaded to the phone (it only exists on Signal's servers) has no file key and no hash:
      // the backup holds no file for it, so there is nothing to check.
      if (!hash || !localKey) { notStored++; continue; }
      const name = crypto.createHash('sha256').update(Buffer.concat([hash, localKey])).digest('hex');
      const file = path.join(filesDir, name.slice(0, 2), name);
      if (!indexed.has(name)) problems.push(`not in index: ${name.slice(0, 12)}`);
      if (!fs.existsSync(file)) { problems.push(`file missing: ${name.slice(0, 12)}`); continue; }
      if (only && !only.has(name)) { checked++; continue; }
      try {
        const bytes = fs.statSync(file).size;
        decrypted++; decryptedBytes += bytes;
        if (bytes > STREAM_FROM) { // a big file is checked piece by piece, not read into memory whole
          const fd = fs.openSync(file, 'r');
          try {
            checkBlobStreamed((off, len) => {
              const b = Buffer.allocUnsafe(len); let got = 0;
              while (got < len) { const n = fs.readSync(fd, b, got, len - got, off + got); if (!n) throw new Error('file is shorter than expected'); got += n; }
              return b;
            }, bytes, localKey, size, hash);
          } finally { fs.closeSync(fd); }
        } else {
          const plain = decryptBlob(fs.readFileSync(file), localKey, size);
          if (!crypto.createHash('sha256').update(plain).digest().equals(hash)) problems.push(`wrong hash: ${name.slice(0, 12)}`);
        }
      } catch (e) { problems.push(e.message === 'wrong hash' ? `wrong hash: ${name.slice(0, 12)}` : `${name.slice(0, 12)}: ${e.message}`); }
      checked++;
    }
  }
  return { checkedAttachments: checked, notStored, problems, decrypted, decryptedBytes };
}
