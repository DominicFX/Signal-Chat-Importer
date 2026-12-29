// Self-check of a packaged app, for the automated builds (scripts/smoke.mjs): does the window load, can this system convert
// voice messages by itself, and does the add-on install and start? Writes the answers to a file and ends the app.
import fs from 'node:fs';
import { installVoiceTool } from '../src/voice-tool.js';
import { findFfmpeg, setFfmpegTool } from '../src/media.js';
import { voiceWindowError } from './voice-window.js';

export async function runSmokeTest({ app, win, loaded, voice, voiceTool, out }) {
  const r = { platform: `${process.platform}-${process.arch}`, version: app.getVersion() };
  try {
    await loaded;
    const ready = "!!document.getElementById('bOpen') && !!document.querySelector('#langFlag svg')";
    for (let i = 0; i < 100 && !(r.page = await win.webContents.executeJavaScript(ready)); i++) await new Promise((done) => setTimeout(done, 200));
    r.builtinVoice = !!voice;
    if (voiceWindowError) r.error = voiceWindowError;
    if (voice && process.env.SCI_SMOKE_AUDIO) {
      const m4a = await voice.convert(fs.readFileSync(process.env.SCI_SMOKE_AUDIO));
      r.converted = m4a ? { bytes: m4a.length, m4a: m4a.toString('latin1', 4, 8) === 'ftyp', waveform: m4a.waveform?.length ?? 0 } : false;
    }
    if (process.env.SCI_SMOKE_INSTALL) {
      setFfmpegTool(await installVoiceTool(voiceTool));
      r.addon = !!findFfmpeg();
    }
  } catch (e) { r.error = String(e?.code ?? e?.message ?? e); }
  fs.writeFileSync(out, JSON.stringify(r));
  app.exit(r.page && !r.error ? 0 : 1);
}
