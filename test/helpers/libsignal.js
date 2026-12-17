// Test helper: validation with libsignal's own validator (the same code the Signal app uses).
// libsignal is a development dependency only (it is AGPL-3.0 and not part of the program). The tests load this file
// through the SCI_VALIDATOR variable (see test/setup.mjs); the shipped program never imports libsignal.
import { BackupKey } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey, validate, Purpose } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { InputStream } from '@signalapp/libsignal-client/dist/io.js';

class BufferStream extends InputStream {
  constructor(buf) { super(); this.buf = buf; this.pos = 0; }
  async read(n) { const s = this.buf.subarray(this.pos, this.pos + n); this.pos += s.length; return new Uint8Array(s); }
  async skip(n) { if (this.pos + n > this.buf.length) throw new Error('skip past end of file'); this.pos += n; }
}

/** @param {Buffer} mainBuf the encrypted `main` file  @param {{backupKey: Buffer, backupId: Buffer}} k keys from deriveKeys() */
export async function validateMain(mainBuf, k) {
  const key = new MessageBackupKey({ backupKey: new BackupKey(new Uint8Array(k.backupKey)), backupId: new Uint8Array(k.backupId) });
  const out = await validate(key, Purpose.RemoteBackup, () => new BufferStream(mainBuf), BigInt(mainBuf.length));
  return { ok: out.ok, error: out.errorMessage, unknownFields: out.unknownFieldMessages };
}
