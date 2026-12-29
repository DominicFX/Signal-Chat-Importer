// Voice messages in the desktop app: an invisible, sandboxed window does the conversion with the system's AAC encoder.
// Returns null where there is none (Linux); the app then offers the add-on (src/voice-tool.js).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BrowserWindow, session } from 'electron';

const dir = path.dirname(fileURLToPath(import.meta.url));

/** Why the last attempt to set the window up failed (a system without the encoder is not a failure). */
export let voiceWindowError = null;

export async function createVoiceConverter() {
  const bundle = path.join(dir, 'codec.bundle.js'), page = path.join(dir, 'codec.html');
  if (!fs.existsSync(bundle)) { voiceWindowError = 'codec.bundle.js is missing'; return null; }
  const ses = session.fromPartition('signal-chat-importer-voice'); // in memory only
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: details.url !== pathToFileURL(page).href }));
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'signal-chat-importer-voice', backgroundThrottling: false, spellcheck: false } });
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  try {
    await win.loadFile(page);
    await win.webContents.executeJavaScript(`${fs.readFileSync(bundle, 'utf8')}\n;true`);
    if (!(await win.webContents.executeJavaScript('SCI_CODEC.supported()'))) { close(); return null; }
  } catch (e) { voiceWindowError = String(e?.message ?? e); close(); return null; }
  const convert = async (bytes) => {
    const r = await win.webContents.executeJavaScript(`SCI_CODEC.convert(${JSON.stringify(Buffer.from(bytes).toString('base64'))})`);
    if (!r) return null;
    const m4a = Buffer.from(r.data, 'base64');
    if (r.waveform) m4a.waveform = Buffer.from(r.waveform, 'base64');
    return m4a;
  };
  return { convert, close };
}
