const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("assistantBuild", {
  getStatus: () => ipcRenderer.invoke("build:status"),
  rotateToken: () => ipcRenderer.invoke("build:rotate_token"),
  rename: (name) => ipcRenderer.invoke("build:rename", name),
  checkClaude: () => ipcRenderer.invoke("build:check_claude"),
  claudeLogin: () => ipcRenderer.invoke("build:claude_login"),
  syncPlane: () => ipcRenderer.invoke("build:sync_plane"),
  savePlaneEnv: (payload) => ipcRenderer.invoke("build:save_plane_env", payload),
  copy: (text) => ipcRenderer.invoke("build:copy", text),
  openDataDir: () => ipcRenderer.invoke("build:open_data_dir"),
  onLog: (callback) => {
    const handler = (_event, entry) => callback(entry);
    ipcRenderer.on("build:log", handler);
    return () => ipcRenderer.removeListener("build:log", handler);
  },
  onReady: (callback) => {
    const handler = (_event, info) => callback(info);
    ipcRenderer.on("build:ready", handler);
    return () => ipcRenderer.removeListener("build:ready", handler);
  },
});
