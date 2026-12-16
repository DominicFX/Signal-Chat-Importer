// Reading, writing and validating Signal's local backups (format since Signal 8.30:
// a folder with `main`, `metadata`, `files` and a shared media folder).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { AccountEntropyPool } from '@signalapp/libsignal-client/dist/AccountKeys.js';
import { MessageBackupKey, validate, Purpose } from '@signalapp/libsignal-client/dist/MessageBackup.js';
import { InputStream } from '@signalapp/libsignal-client/dist/io.js';
import { UserError } from './errors.js';
import { readVarint, varint, parse, get, getAll } from './protobuf.js';

/**
 * The Signal app renders the key so that some characters look like others:
 * "=" stands for 0 and "#" for o (confirmed in tests against the backup's HMAC).
 */
export function normalizeKey(shown) {
  return shown.trim().replace(/\s+/g, '').toLowerCase().replaceAll('=', '0').replaceAll('#', 'o');
}

export function deriveKeys(snapshotDir, shownKey) {
  const aep = normalizeKey(shownKey);
  if (aep.length !== 64 || !AccountEntropyPool.isValid(aep)) {
    throw new UserError('keyInvalid');
  }
  const backupKey = AccountEntropyPool.deriveBackupKey(aep);
  const meta = fs.readFileSync(path.join(snapshotDir, 'metadata'));
  const { iv, ct } = parseMetadata(meta);
  const metaKey = Buffer.from(backupKey.deriveLocalBackupMetadataKey());
  const backupId = aesCtr(metaKey, iv, ct);
  const mbk = new MessageBackupKey({ backupKey, backupId: new Uint8Array(backupId) });
  return { backupKey, backupId, metaKey, mbk };
}

const aesCtr = (key, iv12, data) => {
  const c = crypto.createDecipheriv('aes-256-ctr', key, Buffer.concat([iv12, Buffer.alloc(4)]));
  return Buffer.concat([c.update(data), c.final()]);
};

export function parseMetadata(meta) {
  const top = parse(meta);
  const enc = parse(get(top, 2) ?? Buffer.alloc(0));
  const iv = get(enc, 1), ct = get(enc, 2);
  if (get(top, 1) !== 1n || iv?.length !== 12 || ct?.length !== 16) throw new Error('Unknown metadata format');
  return { iv, ct };
}

export function buildMetadata(metaKey, backupId) {
  const iv = crypto.randomBytes(12);
  const ct = aesCtr(metaKey, iv, backupId);
  const inner = Buffer.concat([Buffer.from([0x0a, 12]), iv, Buffer.from([0x12, 16]), ct]);
  return Buffer.concat([Buffer.from([0x08, 0x01, 0x12, inner.length]), inner]);
}

/** Decrypts `main` and returns the individual frames (index 0 = BackupInfo). */
export function readFrames(snapshotDir, mbk) {
  const buf = fs.readFileSync(path.join(snapshotDir, 'main'));
  const mac = buf.subarray(buf.length - 32);
  const calc = crypto.createHmac('sha256', Buffer.from(mbk.hmacKey)).update(buf.subarray(0, buf.length - 32)).digest();
  if (!crypto.timingSafeEqual(calc, mac)) throw new UserError('keyWrong');
  const d = crypto.createDecipheriv('aes-256-cbc', Buffer.from(mbk.aesKey), buf.subarray(0, 16));
  const plain = zlib.gunzipSync(Buffer.concat([d.update(buf.subarray(16, buf.length - 32)), d.final()]));
  const frames = [];
  for (let p = 0; p < plain.length;) {
    const [len, q] = readVarint(plain, p);
    frames.push(plain.subarray(q, q + Number(len)));
    p = q + Number(len);
  }
  return frames;
}

/** Encrypts frames into a `main` file: gzip, zero padding, AES-CBC, HMAC. */
export function buildMain(frames, mbk) {
  const raw = Buffer.concat(frames.flatMap((f) => [varint(f.length), f]));
  const gz = zlib.gzipSync(raw);
  const padded = Buffer.alloc(paddedLength(gz.length));
  gz.copy(padded);
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-cbc', Buffer.from(mbk.aesKey), iv);
  const body = Buffer.concat([iv, c.update(padded), c.final()]);
  const mac = crypto.createHmac('sha256', Buffer.from(mbk.hmacKey)).update(body).digest();
  return Buffer.concat([body, mac]);
}

/** Pad to size classes (min. 64 KiB, then 5% steps) so the exact size does not reveal how much is inside. */
export function paddedLength(n) {
  let size = 65536;
  while (size < n) size = Math.ceil(size * 1.05);
  return Math.ceil(size / 16) * 16;
}

class BufferStream extends InputStream {
  constructor(buf) { super(); this.buf = buf; this.pos = 0; }
  async read(n) { const s = this.buf.subarray(this.pos, this.pos + n); this.pos += s.length; return new Uint8Array(s); }
  async skip(n) { if (this.pos + n > this.buf.length) throw new Error('skip past end of file'); this.pos += n; }
}

/** Validates a `main` file with libsignal's validator (the same code Signal itself uses). */
export async function validateMain(mainBuf, mbk) {
  const out = await validate(mbk, Purpose.RemoteBackup, () => new BufferStream(mainBuf), BigInt(mainBuf.length));
  return { ok: out.ok, error: out.errorMessage, unknownFields: out.unknownFieldMessages };
}

/** Overview of recipients and chats so the user can pick a target chat. */
export function summarize(frames) {
  const recipients = new Map();
  const chats = [];
  let selfId = null;
  const str = (b) => (b ? b.toString('utf8') : '');
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f === 2) {
      const r = parse(top.v);
      const id = get(r, 1);
      const contact = get(r, 2), group = get(r, 3), self = get(r, 5);
      if (self) selfId = id;
      if (contact) {
        const c = parse(contact);
        const name = [str(get(c, 11)), str(get(c, 12))].filter(Boolean).join(' ');
        const e164 = get(c, 4);
        const given = str(get(c, 11)), family = str(get(c, 12)), username = str(get(c, 3));
        const aci = get(c, 1);
        recipients.set(id, {
          id, type: 'contact', name: name || (e164 ? `+${e164}` : username || `Contact ${id}`), e164: e164 ? `+${e164}` : null,
          aciHex: aci ? aci.toString('hex') : null,
          aliases: [name, given, family, username.replace(/\.\d+$/, '')].filter(Boolean),
        });
      } else if (group) {
        // Group { masterKey = 1, whitelisted = 2, snapshot = 5 { title = 2 { text = 1 }, members = 7 { userId(ACI) = 1, role = 2 } } }
        const snapshot = parse(get(parse(group), 5) ?? Buffer.alloc(0));
        const title = get(parse(get(snapshot, 2) ?? Buffer.alloc(0)), 1);
        const memberAcis = snapshot.filter((x) => x.f === 7).map((x) => get(parse(x.v), 1)?.toString('hex')).filter(Boolean);
        recipients.set(id, { id, type: 'group', name: title ? str(title) : `Group ${id}`, memberAcis });
      } else if (self) recipients.set(id, { id, type: 'self', name: 'You (Note to Self)' });
      else recipients.set(id, { id, type: 'other', name: `Recipient ${id}` });
    } else if (top.f === 3) {
      const c = parse(top.v);
      chats.push({ chatId: get(c, 1), recipientId: get(c, 2) });
    }
  }
  let items = new Map();
  for (const raw of frames.slice(1)) {
    const top = parse(raw)[0];
    if (top.f === 4) { const id = get(parse(top.v), 1); items.set(id, (items.get(id) ?? 0) + 1); }
  }
  // Members of a group = the contacts of the backup whose account id (ACI) is in the group (you yourself have no contact entry).
  const byAci = new Map([...recipients.values()].filter((r) => r.aciHex).map((r) => [r.aciHex, r]));
  for (const r of recipients.values()) {
    if (r.type !== 'group') continue;
    r.members = r.memberAcis.map((a) => byAci.get(a)).filter(Boolean).map((m) => ({ id: m.id, name: m.name, e164: m.e164, aliases: m.aliases }));
  }
  return {
    selfId,
    chats: chats.map((c) => ({ ...c, recipient: recipients.get(c.recipientId), messageCount: items.get(c.chatId) ?? 0 })),
    nextRecipientId: [...recipients.keys()].reduce((a, b) => (b > a ? b : a), 0n) + 1n,
    nextChatId: chats.reduce((a, c) => (c.chatId > a ? c.chatId : a), 0n) + 1n,
  };
}

/** Writes a new snapshot folder (main + metadata + files). */
export function writeSnapshot(outParent, frames, { mbk, metaKey, backupId, filesIndex }) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, (c) => (c === 'T' ? '-' : c === '-' ? '-' : '-')).slice(0, 19);
  const dir = path.join(outParent, `signal-backup-${stamp}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const main = buildMain(frames, mbk);
  const own = { mode: 0o600 }; // the output is encrypted, but only its owner needs to read it
  fs.writeFileSync(path.join(dir, 'main'), main, own);
  fs.writeFileSync(path.join(dir, 'metadata'), buildMetadata(metaKey, backupId), own);
  fs.writeFileSync(path.join(dir, 'files'), filesIndex ?? Buffer.alloc(0), own);
  return { dir, main };
}

export { getAll };
