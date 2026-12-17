// Desktop window (Windows, macOS, Linux). Starts the local server and shows the UI.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, session, shell } from 'electron';
import { createServer } from '../src/server.js';

let server, win;
const dir = path.dirname(fileURLToPath(import.meta.url));

/** File/folder dialogs for the "Browse…" buttons. 'exports' returns a list, the others a single path. */
const pickPath = async (kind) => {
  const opts = {
    backup: { properties: ['openDirectory'] },
    out: { properties: ['openDirectory', 'createDirectory'] },
    exportFolder: { properties: ['openDirectory'] },
    exports: { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Chat export (ZIP or text file)', extensions: ['zip', 'txt'] }, { name: 'All files', extensions: ['*'] }] },
  }[kind];
  if (!opts) throw new Error(`Unknown picker: ${kind}`);
  const r = await dialog.showOpenDialog(win, opts);
  if (r.canceled) return kind === 'exports' ? [] : null;
  return kind === 'exports' ? r.filePaths : r.filePaths[0];
};

app.whenReady().then(async () => {
  server = createServer({ pickPath, prefsPath: path.join(app.getPath('userData'), 'preferences.json') });
  const url = await server.start();
  const origin = new URL(url).origin;
  // A private, in-memory browser session (no "persist:" prefix): no cache, cookies or storage are written to disk.
  const PARTITION = 'signal-chat-importer-memory';
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false)); // no camera, microphone, location, notifications ...
  ses.setPermissionCheckHandler(() => false);
  ses.setSpellCheckerEnabled(false);                                                  // would download dictionaries from the internet
  // This program makes no network requests apart from the local page: everything else is cancelled.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !(details.url.startsWith(origin) || details.url.startsWith('devtools://') || details.url.startsWith('data:')) }));
  win = new BrowserWindow({
    width: 900, height: 920, title: 'Signal Chat Importer',
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false,
      partition: PARTITION, spellcheck: false, devTools: !app.isPackaged, preload: path.join(dir, 'preload.cjs'),
    },
  });
  win.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https:\/\//i.test(u)) shell.openExternal(u); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith(origin)) e.preventDefault(); });
  win.loadURL(url);
});
app.on('web-contents-created', (_e, contents) => contents.on('will-attach-webview', (e) => e.preventDefault())); // no <webview> embeds
app.on('window-all-closed', () => { server?.stop(); app.quit(); });
