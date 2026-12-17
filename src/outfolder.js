// The new backup must never be written into the original. The output goes to <outDir>/SignalBackups; that folder must not be the
// original SignalBackups folder, nor lie inside it, nor contain it (a real test: --out pointing at the backup folder or at its parent
// wrote a second snapshot and new media files into the original).
import fs from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.js';

/** The path with symlinks resolved as far as it exists (the output folder may not exist yet); the rest is appended as written. */
function resolved(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); } catch { /* not there (yet), or no real file system (the browser version) */ }
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = up;
  }
}

const fold = (p) => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p); // these file systems ignore case
const within = (child, parent) => {
  const rel = path.relative(fold(parent), fold(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * @param {string} snapshotDir the snapshot folder of the original (signal-backup-...); its parent is the original SignalBackups folder
 * @param {string} outDir the folder the user chose for the result
 * @throws {UserError} outFolderInsideBackup
 */
export function checkOutFolder(snapshotDir, outDir) {
  const original = resolved(path.dirname(snapshotDir));
  const written = resolved(path.join(outDir, 'SignalBackups'));
  if (within(written, original) || within(original, written)) throw new UserError('outFolderInsideBackup');
}
