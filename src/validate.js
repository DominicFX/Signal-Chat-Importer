// Optional validation of the finished backup. The program itself contains no validator: libsignal is not part of it.
// Anyone who has libsignal can plug a validator in: set SCI_VALIDATOR to a module that exports `validateMain(mainBuf, keys)`
// and returns `{ ok, error, unknownFields }` (test/helpers/libsignal.js is an example). Without it validation is skipped,
// and the written files are still decrypted again and compared (src/verify.js).
import { pathToFileURL } from 'node:url';
import path from 'node:path';

/** @returns {Promise<Function|null>} the validator function, or null if none is configured */
export async function loadValidator() {
  const p = globalThis.process?.env?.SCI_VALIDATOR;
  if (!p) return null;
  const mod = await import(pathToFileURL(path.resolve(p)).href);
  if (typeof mod.validateMain !== 'function') throw new Error('SCI_VALIDATOR must export validateMain(mainBuf, keys)');
  return mod.validateMain;
}
