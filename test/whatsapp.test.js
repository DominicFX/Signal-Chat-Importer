import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePoll, parseChat, zonedToEpochMs, classifyCall, LOCALES } from '../src/sources/whatsapp.js';

const LRM = '‎';
const sample = [
  `[21.11.25, 12:36:35] ‪+15555550123‬: ${LRM}Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.`,
  `[21.11.25, 12:36:35] Me: Hi\r`,
  `[21.11.25, 13:43:26] Me: Zeile 1`,
  ``,
  `Zeile 3 nach Leerzeile`,
  `${LRM}[04.01.26, 22:33:37] Me: ${LRM}<Anhang: 00000006-AUDIO-2026-01-04-22-33-37.opus>`,
  `[04.01.26, 22:33:41] Anna: Bild mit Text ${LRM}<Anhang: 00000007-PHOTO.jpg>`,
  `[18.02.26, 21:34:26] Me: ${LRM}Du hast diese Nachricht gelöscht.`,
  `[18.02.26, 21:34:27] Anna: ${LRM}Diese Nachricht wurde gelöscht.`,
  `[25.10.26, 00:39:14] Anna: ${LRM}Videoanruf. ${LRM}Auf einem anderen Gerät entgegengenommen`,
  `[25.10.26, 00:40:14] Anna: ${LRM}Sprachanruf. ${LRM}Keine Antwort`,
  `[25.10.26, 00:41:14] Me: ${LRM}Sprachanruf. ${LRM}Keine Antwort`,
  `[25.10.26, 00:41:14] Me: Gleiche Sekunde`,
].join('\n');

test('Berlin time zone including daylight saving', () => {
  assert.equal(zonedToEpochMs(2026, 1, 15, 12, 0, 0, 'Europe/Berlin'), Date.UTC(2026, 0, 15, 11, 0, 0));
  assert.equal(zonedToEpochMs(2026, 7, 15, 12, 0, 0, 'Europe/Berlin'), Date.UTC(2026, 6, 15, 10, 0, 0));
  assert.equal(zonedToEpochMs(2026, 7, 15, 12, 0, 0, 'UTC'), Date.UTC(2026, 6, 15, 12, 0, 0));
});

test('messages, multi-line, attachments, deleted, calls', () => {
  const r = parseChat(sample);
  assert.equal(r.me, 'Me');
  assert.deepEqual(r.senders.sort(), ['+15555550123', 'Anna', 'Me']);
  const byText = (t) => r.messages.find((m) => m.text === t);
  assert.ok(byText('Hi'));
  assert.equal(byText('Zeile 1\n\nZeile 3 nach Leerzeile').kind, 'text');
  const audio = r.messages.find((m) => m.file?.endsWith('.opus'));
  assert.equal(audio.kind, 'attachment'); assert.equal(audio.outgoing, true); assert.equal(audio.text, '');
  const photo = r.messages.find((m) => m.file === '00000007-PHOTO.jpg');
  assert.equal(photo.text, 'Bild mit Text'); assert.equal(photo.outgoing, false);
  assert.equal(r.messages.filter((m) => m.kind === 'deleted').length, 2);
  const calls = r.messages.filter((m) => m.kind === 'call');
  assert.deepEqual(calls.map((c) => [c.video, c.outgoing, c.callState]), [
    [true, false, 'ACCEPTED'], [false, false, 'MISSED'], [false, true, 'MISSED'], // Signal stores unanswered calls as MISSED in both directions
  ]);
});

test('a call silenced by a Focus mode is its own state (missed because of the notification profile), not a text from the partner', () => {
  const r = parseChat([
    `[25.10.26, 01:00:00] Anna: ${LRM}Stummgeschalteter Videoanruf. ${LRM}Fokusstatus`,
    `[25.10.26, 01:01:00] Anna: Stummgeschalteter Sprachanruf. Fokusstatus`,
    `[25.10.26, 01:02:00] Me: Hallo`,
  ].join('\n'), { me: 'Me' });
  assert.deepEqual(r.messages.map((m) => [m.kind, m.video, m.outgoing, m.callState]), [['call', true, false, 'MISSED_NOTIFICATION_PROFILE'], ['call', false, false, 'MISSED_NOTIFICATION_PROFILE'], ['text', undefined, true, undefined]]);
  assert.deepEqual(r.warnings.filter((w) => /Unknown call/.test(w)), []);
  // the state exists for incoming calls only; an outgoing call that was silenced is a plain missed call
  assert.equal(classifyCall('Fokusstatus', false).state, 'MISSED');
  assert.equal(classifyCall('Fokusstatus', true).state, 'MISSED_NOTIFICATION_PROFILE');
  assert.equal(classifyCall('Do Not Disturb', true, LOCALES.en).state, 'MISSED_NOTIFICATION_PROFILE');
  assert.equal(classifyCall('Zum Zurückrufen tippen', true).state, 'MISSED');
});

test('a missed call line with "Zum Zurückrufen tippen" is a missed call, not a text from the partner', () => {
  const r = parseChat([
    `[25.10.26, 01:00:00] Anna: ${LRM}Verpasster Videoanruf. ${LRM}Zum Zurückrufen tippen`,
    `[25.10.26, 01:01:00] Anna: Verpasster Sprachanruf. Zum Zurückrufen tippen`,
    `[25.10.26, 01:02:00] Me: Abgelehnter Sprachanruf.`,
    `[25.10.26, 01:03:00] Me: Hallo`,
  ].join('\n'), { me: 'Me' });
  assert.deepEqual(r.messages.map((m) => [m.kind, m.video, m.callState]), [['call', true, 'MISSED'], ['call', false, 'MISSED'], ['call', false, 'NOT_ACCEPTED'], ['text', undefined, undefined]]);
  assert.deepEqual(r.warnings.filter((w) => /Unknown call/.test(w)), []);
});

test('in an export without media the line "Bild weggelassen" is not text, a caption stays', () => {
  const r = parseChat([
    '[25.10.26, 01:00:00] Anna: Bild weggelassen',
    '[25.10.26, 01:01:00] Anna: Bild weggelassen',
    'Schau mal, das Foto',
    '[25.10.26, 01:02:00] Anna: Ein Satz',
    'Video weggelassen',
    '[25.10.26, 01:03:00] Me: Das hab ich weggelassen',
    `[25.10.26, 01:04:00] Me: Und das Foto ${LRM}Bild weggelassen`,
    '[25.10.26, 01:05:00] Me: Das Bild weggelassen? Nein',
  ].join('\n'), { me: 'Me' });
  assert.deepEqual(r.messages.map((m) => [m.kind, m.text, !!m.captionOfOmitted]), [
    ['empty', 'Bild weggelassen', false], ['text', 'Schau mal, das Foto', true], ['text', 'Ein Satz', true], ['text', 'Das hab ich weggelassen', false],
    ['text', 'Und das Foto', true], ['text', 'Das Bild weggelassen? Nein', false],
  ]);
});

test('timestamps are unique and ascending', () => {
  const r = parseChat(sample);
  for (let i = 1; i < r.messages.length; i++) assert.ok(r.messages[i].ts > r.messages[i - 1].ts);
});

test('a call with a duration (hours, minutes, seconds) is a connected call, not a missed one', () => {
  for (const t of ['1 Std.', '5 Std.', '1 Std. 5 Min.', '12 Min.', '30 Sek.', '1:02:03']) {
    const c = classifyCall(t, true);
    assert.deepEqual([t, c.state, c.known], [t, 'ACCEPTED', true]);
  }
  assert.equal(classifyCall('2 hrs', true, LOCALES.en).state, 'ACCEPTED');
  assert.equal(classifyCall('Keine Antwort', true).state, 'MISSED');
  const r = parseChat(`[01.01.26, 10:00:00] Anna: \u200eSprachanruf. \u200e1 Std.\n[01.01.26, 10:05:00] Me: Hallo`);
  assert.equal(r.warnings.filter((w) => /Unknown call status/.test(w)).length, 0);
  assert.equal(r.messages.find((m) => m.kind === 'call').callState, 'ACCEPTED');
});

test('unknown call status is reported', () => {
  assert.equal(classifyCall('Irgendwas Neues', true).known, false);
  const r = parseChat(`[01.01.26, 10:00:00] Anna: Sprachanruf. Strange\n[01.01.26, 10:00:01] Me: Du hast diese Nachricht gelöscht.`);
  assert.ok(r.warnings.some((w) => w.includes('Strange')));
});

test('missing "me" -> warning; me option overrides', () => {
  const t = `[01.01.26, 10:00:00] Anna: Hallo\n[01.01.26, 10:00:05] Bob: Hi`;
  assert.ok(parseChat(t).warnings.some((w) => w.includes('me')));
  assert.equal(parseChat(t, { me: 'Bob' }).messages[1].outgoing, true);
});

test('call outcomes: "Beendet" is a connected call, unanswered calls are MISSED in both directions', () => {
  assert.equal(classifyCall('Beendet', true).state, 'ACCEPTED');
  assert.equal(classifyCall('Auf einem anderen Ger\u00e4t entgegengenommen', true).state, 'ACCEPTED');
  assert.equal(classifyCall('Keine Antwort', false).state, 'MISSED');
  assert.equal(classifyCall('Keine Antwort', true).state, 'MISSED');
  assert.equal(classifyCall('Abgelehnt', true).state, 'NOT_ACCEPTED');
  assert.equal(classifyCall('Beendet', false).known, true);
});

test('polls are recognized (question, options, votes); other text is not', () => {
  const t = 'ABSTIMMUNG:\nWann?\nOPTION: Montag (0 Stimmen)\nOPTION: Dienstag (2 Stimmen)\nOPTION: Mittwoch (1 Stimme)';
  assert.deepEqual(parsePoll(t), { question: 'Wann?', options: [{ text: 'Montag', votes: 0 }, { text: 'Dienstag', votes: 2 }, { text: 'Mittwoch', votes: 1 }] });
  assert.deepEqual(parsePoll('ABSTIMMUNG:\nMehrzeilig\nFrage\nOPTION: A (0 Stimmen)\nOPTION: B (0 Stimmen)').question, 'Mehrzeilig\nFrage');
  // the real export puts a no-break space (U+00A0) between the number and "Stimmen"
  assert.equal(parsePoll('\u200eABSTIMMUNG:\nFrage\n\u200eOPTION: A (0\u00a0Stimmen)\n\u200eOPTION: B (3\u00a0Stimmen)'.replace(/\u200e/g, '')).options[1].votes, 3);
  assert.equal(parsePoll('ABSTIMMUNG:\nNur Frage'), null);
  assert.equal(parsePoll('Hallo\nOPTION: A (0 Stimmen)'), null);
  assert.equal(parsePoll('ABSTIMMUNG:\nF\nOPTION: A (0 Stimmen)\nZwischen\nOPTION: B (0 Stimmen)'), null);
  const r = parseChat(`[01.01.26, 10:00:00] Anna: Hi\n[01.01.26, 10:00:05] Me: ${t}`);
  const poll = r.messages.find((m) => m.kind === 'poll');
  assert.equal(poll.poll.options.length, 3); assert.ok(poll.text.startsWith('ABSTIMMUNG'));
});

test('clock change: a repeated local hour keeps the messages in file order', async () => {
  const { parseChat, zonedCandidates } = await import('../src/sources/whatsapp.js');
  // Europe/Berlin, 25.10.2026: 02:00-03:00 happens twice (CEST, then CET).
  assert.equal(zonedCandidates(2026, 10, 25, 2, 30, 0, 'Europe/Berlin').length, 2);
  assert.equal(zonedCandidates(2026, 10, 25, 4, 0, 0, 'Europe/Berlin').length, 1);
  // 29.03.2026: 02:00-03:00 does not exist.
  assert.equal(zonedCandidates(2026, 3, 29, 2, 30, 0, 'Europe/Berlin').length, 1);
  const t = [
    '[25.10.26, 02:10:00] Anna: first pass',
    '[25.10.26, 02:50:00] Me: first pass later',
    '[25.10.26, 02:20:00] Anna: second pass',
    '[25.10.26, 03:10:00] Me: after',
  ].join('\n');
  const msgs = parseChat(t, { timeZone: 'Europe/Berlin', me: 'Me' }).messages;
  assert.deepEqual(msgs.map((m) => m.text), ['first pass', 'first pass later', 'second pass', 'after']);
  assert.ok(msgs.every((m, i) => i === 0 || m.ts > msgs[i - 1].ts), 'strictly ascending');
  // 02:50 (summer time) is followed 30 minutes later by 02:20 (winter time, second pass).
  assert.equal(msgs[2].ts - msgs[1].ts, 30 * 60 * 1000);
});
