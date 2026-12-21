const { contextBridge, ipcRenderer } = require("electron");

/** One notice per window; it arrives before React mounts, so hold it until someone listens. */
const listeners = [];
let pending;

ipcRenderer.on("notice:show", (_event, notice) => {
  if (listeners.length === 0) {
    pending = notice;
    return;
  }
  for (const listener of listeners) listener(notice);
});

contextBridge.exposeInMainWorld("notice", {
  onShow: (listener) => {
    listeners.push(listener);
    if (!pending) return;
    const notice = pending;
    pending = undefined;
    listener(notice);
  },
  open: () => ipcRenderer.send("notice:open"),
  dismiss: () => ipcRenderer.send("notice:dismiss"),
  hold: () => ipcRenderer.send("notice:hold"),
  resume: () => ipcRenderer.send("notice:resume"),
});
