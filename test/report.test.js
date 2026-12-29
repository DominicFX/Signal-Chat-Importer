import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describeForReport, nameShape } from '../src/report.js';
import { mkTmp } from './helpers/tmp.js';

// Everything here is invented. The words below stand for personal content: none of them may appear in a report.
const PRIVATE = ['Zebulon', 'Quux', 'Kartoffelsalat', 'hunter2', '5012345', 'Gartenzwerg'];
const nothingPersonal = (report) => { for (const word of PRIVATE) assert.ok(!report.includes(word), `the report holds "${word}":\n${report}`); };

const ANDROID = [
  '12.03.24, 14:05 - Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.',
  '12.03.24, 14:06 - Zebulon Quux: Kartoffelsalat bei +49 155 5012345',
  'zweite Zeile mit Passwort hunter2',
  '12.03.24, 14:07 - Gartenzwerg: <Medien ausgeschlossen>',
  '12.03.24, 14:08 - Gartenzwerg: <Medien ausgeschlossen>',
  '12.03.24, 14:09 - Zebulon Quux: <Medien ausgeschlossen>',
  '12.03.24, 14:10 - Zebulon Quux: \u200eIMG-20240312-WA0001.jpg (Datei angehängt)',
].join('\n');

test('developer report: an export the program does not know is described by its build, without its content', async () => {
  const file = path.join(mkTmp('sci-report-'), 'WhatsApp Chat mit Zebulon.txt');
  fs.writeFileSync(file, ANDROID);
  const report = (await describeForReport(path.basename(file), file)).join('\n');
  nothingPersonal(report);
  assert.match(report, /^export: WhatsApp Chat mit a\.txt/);
  assert.match(report, /recognized by the program: no \(whatsapp: noMessages\)/);
  assert.match(report, /6 x {2}99\.99\.99, 99:99 - /, 'how a message starts');
  assert.match(report, /3 x {2}<Medien ausgeschlossen>/, 'a marker the messenger writes, repeated');
  assert.match(report, /IMG-99999999-WA9999\.jpg/, 'how attached files are named');
  assert.match(report, /<U\+200E>/);
});

test('developer report: ZIP, HTML and JSON are described by names, tags and keys only', async () => {
  const dir = mkTmp('sci-report-');
  fs.writeFileSync(path.join(dir, 'messages.html'), '<div class="message default" id="m1"><div class="from_name">Zebulon Quux</div><div class="text">Kartoffelsalat</div></div>');
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ name: 'Zebulon', contacts: { Gartenzwerg: '5012345' }, list: [{ type: 'message', from: 'Quux', text: 'hunter2' }] }));
  fs.writeFileSync(path.join(dir, 'Gartenzwerg.bin'), zlib.gzipSync('hunter2'));
  const report = (await describeForReport('Zebulon export', dir)).join('\n');
  nothingPersonal(report);
  assert.match(report, /div\.default\.message\[id\]/);
  assert.match(report, /\$\.list\[\]\.type: string = "message"/);
  assert.match(report, /\$\.contacts\.<key>: string/, 'a key that could be a name is not written');
  assert.match(report, /\.bin: 1 files/);
  assert.equal(nameShape('Fotos/Zebulon am See 2024.jpeg'), 'a/a a a 9999.jpeg');
});

test('developer report: a chosen file that is not there is said, not thrown', async () => {
  const report = (await describeForReport('Zebulon.zip', path.join(mkTmp('sci-report-'), 'Zebulon.zip'))).join('\n');
  nothingPersonal(report);
  assert.match(report, /could not be opened/);
});
