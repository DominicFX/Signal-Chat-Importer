// Helpers for ZIP files and for finding Signal backup folders.
import fs from 'node:fs';
import path from 'node:path';
import { ZipFS, decodeZipName } from './zipfs.js';

export { decodeZipName };

/**
 * Unpacks a ZIP into an empty folder (only used for a zipped Signal backup, which is encrypted anyway).
 * Chat exports are never extracted; they are read in place (see zipfs.js). Names that would leave the folder are
 * never offered by the reader, so a "Zip Slip" archive cannot write outside of `destDir`.
 */
export async function extractZip(zipPath, destDir) {
  const zip = typeof zipPath === 'string' ? ZipFS.open(zipPath) : zipPath; // a path, or an opened ZipFS
  fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  try {
    const root = path.resolve(destDir) + path.sep;
    for (const name of zip.names()) {
      const target = path.resolve(destDir, name);
      if (!target.startsWith(root)) throw new Error(`Unsafe path in ZIP: ${name}`);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.writeFileSync(target, zip.read(name), { mode: 0o600 });
    }
  } finally { if (typeof zipPath === 'string') zip.close(); }
  return destDir;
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
