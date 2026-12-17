import test from 'node:test';
import assert from 'node:assert/strict';
import { WaveformMeter, waveformFromPcm16, barFromMeanSquare, withWaveform } from '../src/waveform.js';

const sine = (n, amp, freq = 440, rate = 48000) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin(2 * Math.PI * freq * i / rate));

test('bars: silence is 0, below the -60 dB floor is 0, a full-scale tone is near 255, and the scale is in decibels', () => {
  assert.equal(barFromMeanSquare(0), 0);
  assert.equal(barFromMeanSquare(1e-7), 0); // -70 dB
  assert.equal(barFromMeanSquare(1), 255); // 0 dB
  assert.equal(barFromMeanSquare(1e-3), 128); // -30 dB is half way (127.5 rounds up)
  assert.equal(barFromMeanSquare(0.5), 242); // a full-scale sine: -3 dB
});

test('meter: a 3 s tone gives 100 bars of equal height; a quiet half and a loud half give two levels', () => {
  const m = new WaveformMeter();
  m.add([sine(144000, 1)]);
  const bars = m.bars();
  assert.equal(bars.length, 100);
  assert.ok([...bars].every((b) => Math.abs(b - 242) <= 2), `bars ${[...bars].slice(0, 5)}`);
  const two = new WaveformMeter();
  two.add([sine(48000, 0.01)]); // -43 dB
  two.add([sine(48000, 1)]);
  const b = two.bars();
  assert.ok(b[10] < 100 && b[10] > 40 && b[90] > 230, `${b[10]} ${b[90]}`);
});

test('meter: a very short sound gives fewer than 100 bars, silence gives zeros, no audio gives nothing', () => {
  const m = new WaveformMeter();
  m.add([sine(4800, 0.5)]); // 100 ms = 10 blocks
  assert.equal(m.bars().length, 10);
  const s = new WaveformMeter(); s.add([new Float32Array(48000)]);
  assert.ok([...s.bars()].every((x) => x === 0));
  assert.equal(new WaveformMeter().bars(), null);
});

test('meter: the channels are averaged, and the pieces of one add() may be any size', () => {
  const a = new WaveformMeter(); a.add([sine(9600, 1), sine(9600, 1)]);
  const b = new WaveformMeter(); for (let i = 0; i < 9600; i += 1234) { const e = Math.min(9600, i + 1234); b.add([sine(9600, 1).subarray(i, e), sine(9600, 1).subarray(i, e)]); }
  assert.deepEqual([...a.bars()], [...b.bars()]);
});

test('PCM: 16-bit samples as ffmpeg writes them give the same bars as floats', () => {
  const f = sine(48000, 0.5), pcm = Buffer.alloc(f.length * 2);
  f.forEach((v, i) => pcm.writeInt16LE(Math.round(v * 32767), i * 2));
  const bars = waveformFromPcm16(pcm, 1), ref = new WaveformMeter(); ref.add([f]);
  assert.ok(bars.every((x, i) => Math.abs(x - ref.bars()[i]) <= 1));
  assert.equal(waveformFromPcm16(Buffer.alloc(0)), null);
});

test('withWaveform: the bars travel with the buffer without changing it', () => {
  const buf = Buffer.from('abc'), out = withWaveform(buf, Buffer.from([1, 2]));
  assert.equal(out, buf); assert.deepEqual([...out.waveform], [1, 2]); assert.equal(out.toString(), 'abc');
  assert.equal(withWaveform(Buffer.from('x'), null).waveform, undefined);
});
