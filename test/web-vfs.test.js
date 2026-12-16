import test from 'node:test';
import assert from 'node:assert/strict';
import * as vfs from '../web/shims/fs.js';

test('web virtual file system: the fs calls the core uses behave like Node', () => {
  const { __vfs: v } = vfs;
  v.wipe();
  vfs.mkdirSync('/out/SignalBackups/files/ab', { recursive: true });
  vfs.writeFileSync('/out/a.txt', 'héllo');
  assert.equal(vfs.readFileSync('/out/a.txt', 'utf8'), 'héllo');
  assert.ok(vfs.readFileSync('/out/a.txt').equals(Buffer.from('héllo')));
  assert.deepEqual(vfs.readdirSync('/out').sort(), ['SignalBackups', 'a.txt']);
  assert.deepEqual(vfs.readdirSync('/out', { withFileTypes: true }).map((e) => [e.name, e.isDirectory()]), [['SignalBackups', true], ['a.txt', false]]);
  assert.equal(vfs.statSync('/out/a.txt').size, 6); assert.equal(vfs.statSync('/out').isDirectory(), true);
  assert.equal(vfs.existsSync('/nope'), false);
  assert.throws(() => vfs.readFileSync('/nope'), (e) => e.code === 'ENOENT');
  assert.throws(() => vfs.writeFileSync('/missing/dir/x', 'a'), (e) => e.code === 'ENOENT');
  assert.throws(() => vfs.readdirSync('/out/a.txt'), (e) => e.code === 'ENOTDIR');
  // a referenced file (a File chosen by the user) is not read, but can be copied and sized
  v.putBlob('/backup/SignalBackups/files/cd/big', new Blob([new Uint8Array(1234)]));
  assert.equal(vfs.statSync('/backup/SignalBackups/files/cd/big').size, 1234);
  assert.throws(() => vfs.readFileSync('/backup/SignalBackups/files/cd/big'), (e) => e.code === 'EBUSY');
  vfs.copyFileSync('/backup/SignalBackups/files/cd/big', '/out/SignalBackups/files/ab/big');
  assert.deepEqual(v.walk('/out/SignalBackups').map((f) => [f.path, f.size, !!f.blob]), [['files/ab/big', 1234, true]]);
  // fd layer used by the ZIP reader
  v.putBytes('/x.bin', Uint8Array.from([1, 2, 3, 4, 5]));
  const fd = vfs.openSync('/x.bin'); const b = Buffer.alloc(3);
  assert.equal(vfs.readSync(fd, b, 0, 3, 2), 3); assert.deepEqual([...b], [3, 4, 5]); assert.equal(vfs.fstatSync(fd).size, 5); vfs.closeSync(fd);
  vfs.rmSync('/out', { recursive: true, force: true }); assert.equal(vfs.existsSync('/out'), false);
  const bytes = Buffer.from('secret'); v.putBytes('/s', bytes); v.wipe();
  assert.equal(vfs.existsSync('/s'), false); assert.deepEqual([...bytes], [0, 0, 0, 0, 0, 0], 'wipe overwrites the held bytes');
});
