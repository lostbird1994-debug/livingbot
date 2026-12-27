const { contextBridge, ipcRenderer, webUtils } = require("electron");

/**
 * One bridge object shared by both world names. The selected frontend reads
 * `rakazoDesktop`; the connection helpers use `livingbotDesktop`. Duplicating the
 * object would let the two drift, so both names expose this same frozen value.
 */
const bridge = Object.freeze({
  platform: process.platform,
  /** Windows draws its own frame, so the frontend leaves room instead of adding buttons. */
  nativeWindowFrame: process.platform === "win32",
  connect: () => ipcRenderer.invoke("livingbot:connect"),
  approvalAlert: (active) => ipcRenderer.invoke("desktop.approval.alert", active === true),
  chooseMigrationBundle: () => ipcRenderer.invoke("livingbot:choose-migration-bundle"),
  /** Native directory picker for 资料仓库 (code roots, relocated sources). */
  dialog: {
    chooseDirectory: (options) => ipcRenderer.invoke("desktop.dialog.chooseDirectory", options),
  },
  /** Absolute path of a dropped or picked file/folder; the renderer only gets its name otherwise. */
  paths: {
    forFile: (file) => {
      try {
        return webUtils.getPathForFile(file) || "";
      } catch {
        return "";
      }
    },
  },
  onOpenResult: (open) => {
    const listener = (_event, id) => open(id);
    ipcRenderer.on("livingbot:open-result", listener);
    return () => ipcRenderer.removeListener("livingbot:open-result", listener);
  },
  window: {
    close: () => ipcRenderer.invoke("desktop.window.close"),
    minimize: () => ipcRenderer.invoke("desktop.window.minimize"),
    toggleMaximize: () => ipcRenderer.invoke("desktop.window.toggleMaximize"),
    state: () => ipcRenderer.invoke("desktop.window.state"),
  },
  /** Word, Excel and PowerPoint read in the local editor engine; null when it is not installed. */
  office: {
    preview: (file) => ipcRenderer.invoke("desktop.office.preview", file),
  },
  speech: {
    start: (language, session) => ipcRenderer.invoke("desktop.speech.start", language, session),
    stop: (session) => ipcRenderer.invoke("desktop.speech.stop", session),
    abort: (session) => ipcRenderer.invoke("desktop.speech.abort", session),
    onEvent: (listener) => {
      const handler = (_event, value) => listener(value);
      ipcRenderer.on("desktop.speech.event", handler);
      return () => ipcRenderer.removeListener("desktop.speech.event", handler);
    },
  },
  /**
   * Persistent voice mode: the page decides when the ear is on, the shell owns the shortcut and
   * the small panel that says what the microphone is doing.
   */
  voice: {
    connect: () => ipcRenderer.invoke("desktop.voice.connect"),
    update: (state) => ipcRenderer.invoke("desktop.voice.update", state),
    reveal: () => ipcRenderer.invoke("desktop.voice.reveal"),
    onCommand: (listener) => {
      const handler = (_event, command) => listener(command);
      ipcRenderer.on("desktop.voice.command", handler);
      return () => ipcRenderer.removeListener("desktop.voice.command", handler);
    },
  },
  /** The app menu's Settings… item; Cmd+, is claimed by the OS, not the page. */
  settings: {
    onOpen: (open) => {
      const listener = () => open();
      ipcRenderer.on("livingbot:menu-settings", listener);
      return () => ipcRenderer.removeListener("livingbot:menu-settings", listener);
    },
  },
  /** Where a link the page hands over goes, and whether the app starts with the computer. */
  links: {
    setMode: (mode) => ipcRenderer.invoke("desktop.links.setMode", mode),
    openExternal: (url) => ipcRenderer.invoke("desktop.links.openExternal", url),
  },
  /**
   * macOS permissions tools inherit from this app. Only the app can raise the system's own
   * prompt, so the page asks here when a tool reports the permission is missing.
   */
  permissions: {
    hasAccessibility: () => ipcRenderer.invoke("desktop.permissions.accessibility", false),
    requestAccessibility: () => ipcRenderer.invoke("desktop.permissions.accessibility", true),
    openAccessibilitySettings: () =>
      ipcRenderer.invoke("desktop.permissions.openAccessibilitySettings"),
    hasScreenRecording: () => ipcRenderer.invoke("desktop.permissions.screenRecording", false),
    requestScreenRecording: () => ipcRenderer.invoke("desktop.permissions.screenRecording", true),
    openScreenRecordingSettings: () =>
      ipcRenderer.invoke("desktop.permissions.openScreenRecordingSettings"),
  },
  system: {
    loginItem: () => ipcRenderer.invoke("desktop.system.loginItem"),
    setLoginItem: (enabled) => ipcRenderer.invoke("desktop.system.setLoginItem", enabled),
    /** The shell holds the power assertion; the page only reads and sets the preference. */
    keepAwakeWhileRunning: () => ipcRenderer.invoke("desktop.power.keepAwake"),
    setKeepAwakeWhileRunning: (enabled) =>
      ipcRenderer.invoke("desktop.power.setKeepAwake", enabled),
  },
});

contextBridge.exposeInMainWorld("livingbotDesktop", bridge);
contextBridge.exposeInMainWorld("rakazoDesktop", bridge);

// Local-only signals let the main process distinguish a wedged renderer from a click
// intercepted by a page layer. Never send visible text, URLs, or form values.
function describeElement(node) {
  if (!node || typeof node.tagName !== "string") return undefined;
  const style = window.getComputedStyle(node);
  const className = typeof node.className === "string" ? node.className : "";
  return {
    tag: node.tagName.toLowerCase(),
    role: node.getAttribute("role"),
    classes: className.split(/\s+/).filter(Boolean).slice(0, 5),
    pointerEvents: style.pointerEvents,
    position: style.position,
    zIndex: style.zIndex,
  };
}

window.addEventListener("DOMContentLoaded", () => {
  const report = (value) => ipcRenderer.send("livingbot:renderer-diagnostic", value);
  report({ kind: "heartbeat" });
  window.setInterval(() => report({ kind: "heartbeat" }), 5_000);
  let lastPointerAt = 0;
  document.addEventListener(
    "pointerdown",
    (event) => {
      const now = Date.now();
      if (now - lastPointerAt < 500) return;
      lastPointerAt = now;
      const targets = event
        .composedPath()
        .filter((node) => typeof node?.tagName === "string")
        .slice(0, 6)
        .map(describeElement);
      report({
        kind: "pointerdown",
        pointerType: event.pointerType,
        button: event.button,
        x: event.clientX,
        y: event.clientY,
        targets,
        hitTest: describeElement(document.elementFromPoint(event.clientX, event.clientY)),
      });
    },
    true,
  );
});
