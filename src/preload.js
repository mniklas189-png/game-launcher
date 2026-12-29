'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('launcher', {
  do: async (name, ...args) => { const r = await ipcRenderer.invoke('do', name, ...args); if (r.error) throw new Error(r.error); return r.value; },
  onState: (f) => ipcRenderer.on('state', (_, s) => f(s)),
  onProgress: (f) => ipcRenderer.on('progress', (_, p) => f(p)),
});
