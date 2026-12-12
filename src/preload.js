const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  minimize: () => ipcRenderer.invoke('win:minimize'),
  close: () => ipcRenderer.invoke('win:close'),
  getOverview: (options) => ipcRenderer.invoke('app:overview', options),
  captureAccount: (label) => ipcRenderer.invoke('account:capture', label),
  importLegacy: () => ipcRenderer.invoke('account:importLegacy'),
  renameAccount: (id, newLabel) => ipcRenderer.invoke('account:rename', id, newLabel),
  deleteAccount: (id) => ipcRenderer.invoke('account:delete', id),
  switchAccount: (id) => ipcRenderer.invoke('account:switch', id),
  rollbackSwitch: () => ipcRenderer.invoke('account:rollback'),
  saveConfig: (patch) => ipcRenderer.invoke('config:save', patch),
  pickExe: () => ipcRenderer.invoke('config:pickExe'),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  onSwitchProgress: (cb) => {
    ipcRenderer.removeAllListeners('switch:progress');
    ipcRenderer.on('switch:progress', (_evt, text) => cb(text));
  }
});
