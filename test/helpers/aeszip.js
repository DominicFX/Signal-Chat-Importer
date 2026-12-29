// Writes a password-protected ZIP the way Threema's export does (WinZip AES-256, stored files). Test data only.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export function aesZip(files, password, { version = 1 } = {}) {
  const parts = [], central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), salt = crypto.randomBytes(16);
    const dk = crypto.pbkdf2Sync(password, salt, 1000, 66, 'sha1');
    const ecb = crypto.createCipheriv('aes-256-ecb', dk.subarray(0, 32), null); ecb.setAutoPadding(false);
    const counters = Buffer.alloc(Math.ceil(data.length / 16) * 16);
    for (let i = 0; i < counters.length / 16; i++) counters.writeUInt32LE(i + 1, i * 16);
    const stream = ecb.update(counters), body = Buffer.from(data.map((b, i) => b ^ stream[i]));
    const mac = crypto.createHmac('sha1', dk.subarray(32, 64)).update(body).digest().subarray(0, 10);
    const payload = Buffer.concat([salt, dk.subarray(64, 66), body, mac]);
    const extra = Buffer.alloc(11);
    extra.writeUInt16LE(0x9901, 0); extra.writeUInt16LE(7, 2); extra.writeUInt16LE(version, 4); extra.write('AE', 6); extra[8] = 3; extra.writeUInt16LE(0, 9);
    const crc = version === 2 ? 0 : zlib.crc32(data) >>> 0, nameBytes = Buffer.from(name, 'utf8');
    const head = (size, fields) => { const b = Buffer.alloc(size); for (const [at, v, wide] of fields) b[wide ? 'writeUInt32LE' : 'writeUInt16LE'](v, at); return b; };
    const local = head(30, [[0, 0x04034b50, 1], [4, 51], [6, 0x801], [8, 99], [14, crc, 1], [18, payload.length, 1], [22, data.length, 1], [26, nameBytes.length], [28, extra.length]]);
    central.push(Buffer.concat([head(46, [[0, 0x02014b50, 1], [4, 0x0333], [6, 51], [8, 0x801], [10, 99], [16, crc, 1], [20, payload.length, 1], [24, data.length, 1],
      [28, nameBytes.length], [30, extra.length], [42, offset, 1]]), nameBytes, extra]));
    parts.push(local, nameBytes, extra, payload);
    offset += 30 + nameBytes.length + extra.length + payload.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}
