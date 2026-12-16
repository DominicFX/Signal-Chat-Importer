// Desktop window (Windows, macOS, Linux). Starts the local server and shows the UI.
import { app, BrowserWindow, dialog, shell } from 'electron';
import { createServer } from '../src/server.js';

let server;
const pickPath = async (kind) => {
  const r = await dialog.showOpenDialog({
    properties: kind === 'folder' ? ['openDirectory', 'createDirectory'] : ['openFile'],
    filters: kind === 'zip' ? [{ name: 'Chat export', extensions: ['zip'] }, { name: 'All files', extensions: ['*'] }] : undefined,
  });
  return r.canceled ? null : r.filePaths[0];
};

app.whenReady().then(async () => {
  server = createServer({ pickPath });
  const url = await server.start();
  const win = new BrowserWindow({ width: 860, height: 900, title: 'Signal Chat Importer', webPreferences: { sandbox: true, contextIsolation: true } });
  win.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' }; });
  win.loadURL(url);
});
app.on('window-all-closed', () => { server?.stop(); app.quit(); });
