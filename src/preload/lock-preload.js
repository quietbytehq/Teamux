// src/preload/lock-preload.js
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lockAPI', {
  getState: () => ipcRenderer.invoke('lock-get-state'),
  tryPin: (pin) => ipcRenderer.invoke('lock-try-pin', String(pin || '')),
  forgotPin: () => ipcRenderer.invoke('lock-forgot-pin')
});
