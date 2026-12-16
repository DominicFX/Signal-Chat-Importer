// Safely extract an export ZIP into an empty folder (protects against "Zip Slip").
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';

/**
 * ZIP file names have no reliable encoding. Chat exports from iPhones store UTF-8 names without setting the UTF-8
 * flag, and reading those as the old DOS code page garbles every non-ASCII name (the chat then points to files
 * that "do not exist"). So: flag set -> UTF-8; otherwise UTF-8 if the bytes are valid UTF-8; otherwise Latin-1.
 */
export function decodeZipName(raw, flags = 0) {
  if (flags & 0x800) return raw.toString('utf8');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return raw.toString('latin1'); }
}

export function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const root = path.resolve(destDir) + path.sep;
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, decodeStrings: false }, (err, zip) => {
      if (err) return reject(err);
      zip.on('error', reject);
      zip.on('end', () => resolve(destDir));
      zip.readEntry();
      zip.on('entry', (entry) => {
        const name = decodeZipName(entry.fileName, entry.generalPurposeBitFlag);
        const target = path.resolve(destDir, name);
        if (!target.startsWith(root)) return reject(new Error(`Unsafe path in ZIP: ${name}`));
        if (name.endsWith('/')) { fs.mkdirSync(target, { recursive: true }); return zip.readEntry(); }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        zip.openReadStream(entry, (e, rs) => {
          if (e) return reject(e);
          pipeline(rs, fs.createWriteStream(target)).then(() => zip.readEntry(), reject);
        });
      });
    });
  });
}

/** All snapshot folders (signal-backup-…) below a chosen folder, newest last. */
export function findSnapshots(dir) {
  const isSnap = (p) => fs.existsSync(path.join(p, 'main')) && fs.existsSync(path.join(p, 'metadata'));
  if (isSnap(dir)) return [dir];
  const out = [];
  const scan = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(d, e.name);
      if (isSnap(p)) out.push(p); else if (e.name !== 'files') scan(p);
    }
  };
  scan(dir);
  return out.sort();
}
