// src/preload/picker-preload.js
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pickerAPI', {
  onSources: (callback) => {
    ipcRenderer.on('populate-sources', (_event, sources, options) => callback(sources, options));
  },
  selectSource: (sourceId, shareAudio) => {
    ipcRenderer.send('screen-picker-select', sourceId, shareAudio === true);
  },
  cancel: () => {
    ipcRenderer.send('screen-picker-cancel');
  }
});
