const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  download: (id, opts) => ipcRenderer.invoke('download', id, opts),
  cancel: (id) => ipcRenderer.invoke('cancel', id),
  probe: (url) => ipcRenderer.invoke('probe', url),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  setSetting: (k, v) => ipcRenderer.invoke('set-setting', k, v),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  createShortcuts: (which) => ipcRenderer.invoke('create-shortcuts', which),
  showFile: (f) => ipcRenderer.invoke('show-file', f),
  installTool: (tool, force) => ipcRenderer.invoke('install-tool', tool, force),
  onJobUpdate: (cb) => ipcRenderer.on('job-update', (_e, d) => cb(d)),
  onToolUpdate: (cb) => ipcRenderer.on('tool-update', (_e, d) => cb(d)),
  onQueue: (cb) => ipcRenderer.on('queue', (_e, d) => cb(d)),
  onShortcut: (cb) => ipcRenderer.on('shortcut', (_e, m) => cb(m)),
});
