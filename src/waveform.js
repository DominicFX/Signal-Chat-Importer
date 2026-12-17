// The loudness curve of a voice message ("waveform"): up to 100 bars, one byte each, 0 = silence, 255 = the loudest bar.
// Signal for iPhone reads it from the backup (field 14 of the file pointer) and does not work it out itself for an imported file.
// The bars are made the way Signal's own app makes them: the audio is cut into equal parts, the mean of the squared samples
// of each part is turned into decibels, and everything below -60 dB counts as silence.

const BARS = 100;
const NOISE_FLOOR_DB = -60;

/** One bar from the mean square of a part of the audio (samples scaled to -1..1). */
export function barFromMeanSquare(ms) {
  if (!(ms > 0)) return 0;
  const level = Math.min(1, Math.max(0, 10 * Math.log10(ms) - NOISE_FLOOR_DB) / -NOISE_FLOOR_DB);
  return Math.round(255 * level);
}

/**
 * Collects audio in small blocks while it is decoded; `bars()` then joins the blocks into at most 100 equal parts.
 * Memory stays tiny: two numbers per block of 10 ms.
 */
export class WaveformMeter {
  constructor(blockFrames = 480) {
    this.blockFrames = blockFrames;
    this.sums = []; // sum of squares per block, over all channels
    this.counts = []; // number of samples per block, over all channels
    this.fill = 0; // samples in the open block
  }

  /** @param {ArrayLike<number>[]} channels one array per channel, samples between -1 and 1, all the same length */
  add(channels) {
    const n = channels[0]?.length ?? 0;
    for (let i = 0; i < n; i++) {
      if (this.fill === 0) { this.sums.push(0); this.counts.push(0); }
      const b = this.sums.length - 1;
      for (const c of channels) { const v = c[i]; this.sums[b] += v * v; }
      this.counts[b] += channels.length;
      if (++this.fill >= this.blockFrames) this.fill = 0;
    }
  }

  /** @returns {Buffer|null} the bars (1 to 100 bytes), or null if there was no audio */
  bars() {
    const n = this.sums.length;
    if (!n) return null;
    const parts = Math.min(BARS, n), out = Buffer.alloc(parts);
    for (let i = 0; i < parts; i++) {
      const from = Math.floor(i * n / parts), to = Math.floor((i + 1) * n / parts);
      let s = 0, c = 0;
      for (let b = from; b < to; b++) { s += this.sums[b]; c += this.counts[b]; }
      out[i] = barFromMeanSquare(c ? s / c : 0);
    }
    return out;
  }
}

/** The bars of 16-bit audio (little endian, channels interleaved), as ffmpeg writes it. */
export function waveformFromPcm16(pcm, channels = 1) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength - (pcm.byteLength % (2 * channels)));
  const frames = view.byteLength / (2 * channels), meter = new WaveformMeter();
  const chunk = 4800;
  for (let at = 0; at < frames; at += chunk) {
    const n = Math.min(chunk, frames - at), arrays = Array.from({ length: channels }, () => new Float32Array(n));
    for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) arrays[c][i] = view.getInt16((at + i) * 2 * channels + c * 2, true) / 32768;
    meter.add(arrays);
  }
  return meter.bars();
}

/** Attaches the bars to a converted file so that they travel with it (the file itself stays unchanged). */
export function withWaveform(buf, bars) {
  if (buf && bars) Object.defineProperty(buf, 'waveform', { value: bars, enumerable: false, configurable: true });
  return buf;
}
