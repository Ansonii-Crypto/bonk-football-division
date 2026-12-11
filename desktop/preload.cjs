const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omexiDesktop', Object.freeze({
  getState: () => ipcRenderer.invoke('desktop:state'),
  connect: (url) => ipcRenderer.invoke('desktop:connect', url),
  openConnection: () => ipcRenderer.invoke('desktop:connection'),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('desktop:state-changed', listener);
    return () => ipcRenderer.removeListener('desktop:state-changed', listener);
  }
}));
