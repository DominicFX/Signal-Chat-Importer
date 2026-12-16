// Desktop window (Windows, macOS, Linux). Starts the local server and shows the UI.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, shell } from 'electron';
import { createServer } from '../src/server.js';

let server, win;
const dir = path.dirname(fileURLToPath(import.meta.url));

/** File/folder dialogs for the "Browse…" buttons. 'exports' returns a list, the others a single path. */
const pickPath = async (kind) => {
  const opts = {
    backup: { properties: ['openDirectory'] },
    out: { properties: ['openDirectory', 'createDirectory'] },
    exportFolder: { properties: ['openDirectory'] },
    exports: { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Chat export (ZIP)', extensions: ['zip'] }, { name: 'All files', extensions: ['*'] }] },
  }[kind];
  if (!opts) throw new Error(`Unknown picker: ${kind}`);
  const r = await dialog.showOpenDialog(win, opts);
  if (r.canceled) return kind === 'exports' ? [] : null;
  return kind === 'exports' ? r.filePaths : r.filePaths[0];
};

app.whenReady().then(async () => {
  server = createServer({ pickPath, prefsPath: path.join(app.getPath('userData'), 'preferences.json') });
  const url = await server.start();
  win = new BrowserWindow({
    width: 900, height: 920, title: 'Signal Chat Importer',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.join(dir, 'preload.cjs') },
  });
  win.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' }; });
  win.loadURL(url);
});
app.on('window-all-closed', () => { server?.stop(); app.quit(); });
