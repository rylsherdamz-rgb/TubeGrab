const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  download: (id, opts) => ipcRenderer.invoke('download', id, opts),
  cancel: (id) => ipcRenderer.invoke('cancel', id),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  setSetting: (k, v) => ipcRenderer.invoke('set-setting', k, v),
  openFolder: () => ipcRenderer.invoke('open-folder'),
  showFile: (f) => ipcRenderer.invoke('show-file', f),
  installFfmpeg: () => ipcRenderer.invoke('install-ffmpeg'),
  updateYtdlp: () => ipcRenderer.invoke('update-ytdlp'),
  onJobUpdate: (cb) => ipcRenderer.on('job-update', (_e, d) => cb(d)),
  onStatus: (cb) => ipcRenderer.on('status', (_e, t) => cb(t)),
  onQueue: (cb) => ipcRenderer.on('queue', (_e, d) => cb(d)),
});
