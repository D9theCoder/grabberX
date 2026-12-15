const { contextBridge, ipcRenderer } = require("electron");

/** Calls `listener` with what main.cjs sends on `channel`; returns the unsubscribe. */
const on = (channel) => (listener) => {
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

// The only things the page may ask the shell for. main.cjs checks the sender's origin again.
contextBridge.exposeInMainWorld("gatherShell", {
  pickFolder: (defaultPath) => ipcRenderer.invoke("gather:pick-folder", defaultPath),
  openLogs: () => ipcRenderer.invoke("gather:open-logs"),
  trashItem: (filePath) => ipcRenderer.invoke("gather:trash-item", filePath),
  showItem: (filePath) => ipcRenderer.invoke("gather:show-item", filePath),
  openItem: (filePath) => ipcRenderer.invoke("gather:open-item", filePath),
  setTheme: (theme) => ipcRenderer.invoke("gather:set-theme", theme),
  startsWithWindows: () => ipcRenderer.invoke("gather:starts-with-windows"),
  setStartWithWindows: (on) => ipcRenderer.invoke("gather:start-with-windows", on),
  getScreenRate: () => ipcRenderer.invoke("gather:screen-rate"),
  onScreenRate: on("gather:screen-rate"),
  getUpdateState: () => ipcRenderer.invoke("gather:update-state"),
  checkForUpdate: () => ipcRenderer.invoke("gather:check-update"),
  installUpdate: () => ipcRenderer.invoke("gather:install-update"),
  onUpdateState: on("gather:update-state"),
});
