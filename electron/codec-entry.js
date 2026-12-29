// Runs inside the hidden window of the desktop app (bundled by scripts/build-desktop.mjs): the same voice conversion as in the
// browser version, with the AAC encoder that Chromium takes from the operating system (Windows and macOS have one).
import { Buffer } from 'buffer';
import { opusToM4a, webCodecsVoiceSupported } from '../src/voice-codec.js';

globalThis.SCI_CODEC = {
  supported: () => webCodecsVoiceSupported(),
  async convert(base64) {
    const m4a = await opusToM4a(Buffer.from(base64, 'base64'));
    return m4a ? { data: m4a.toString('base64'), waveform: m4a.waveform ? Buffer.from(m4a.waveform).toString('base64') : null } : null;
  },
};
