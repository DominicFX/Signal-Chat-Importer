// Gives the page the real path of a dropped file or folder (browsers hide it). Nothing else is exposed.
const { contextBridge, webUtils } = require('electron');
contextBridge.exposeInMainWorld('signalImporter', { pathForFile: (file) => webUtils.getPathForFile(file) });
