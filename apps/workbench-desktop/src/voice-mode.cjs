const path = require("node:path");
const { BrowserWindow, globalShortcut, ipcMain, screen } = require("electron");

const VOICE_SHORTCUT = "Alt+Space";

/** The page owns the words; the shell only bounds them, so a runaway label cannot grow the panel. */
function voiceOverlayState(value) {
  if (!value || typeof value !== "object") return null;
  if (
    typeof value.active !== "boolean" ||
    typeof value.muted !== "boolean" ||
    typeof value.label !== "string" ||
    typeof value.detail !== "string"
  )
    return null;
  return {
    active: value.active,
    muted: value.muted,
    label: value.label.slice(0, 100),
    detail: value.detail.slice(0, 200),
  };
}

/**
 * One shortcut and a small, non-activating local window that says what the microphone is doing.
 *
 * The page decides when voice mode is on; the shell only registers the key, forwards the
 * command, and keeps the panel visible above every workspace. The panel loads a local file
 * with no remote content, so nothing the page shows can appear inside it.
 */
function installVoiceMode(options) {
  let overlay = null;
  let registered = false;
  let state = { active: false, label: "", detail: "", muted: false };
  const send = (command) => {
    const win = options.window();
    if (win && !win.isDestroyed()) win.webContents.send("desktop.voice.command", command);
  };
  const hide = () => {
    if (overlay && !overlay.isDestroyed()) overlay.hide();
  };
  const publish = () => {
    if (!state.active) {
      hide();
      return;
    }
    if (!overlay || overlay.isDestroyed()) {
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const panel = new BrowserWindow({
        width: 360,
        height: 112,
        x: workArea.x + workArea.width - 380,
        y: workArea.y + 20,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        show: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        webPreferences: {
          preload: path.join(__dirname, "voice-preload.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      overlay = panel;
      panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      panel.webContents.on("will-navigate", (event) => event.preventDefault());
      panel.webContents.on("did-finish-load", () => {
        if (!panel.isDestroyed() && state.active) {
          panel.webContents.send("desktop.voice.state", state);
          panel.showInactive();
        }
      });
      panel.on("closed", () => {
        overlay = null;
      });
      void panel.loadFile(path.join(__dirname, "voice.html")).catch(() => send("exit"));
    } else {
      overlay.webContents.send("desktop.voice.state", state);
      overlay.showInactive();
    }
  };
  ipcMain.handle("desktop.voice.connect", (event) => {
    if (!options.authorize(event)) return { registered: false, shortcut: VOICE_SHORTCUT };
    if (!registered) {
      try {
        registered = globalShortcut.register(VOICE_SHORTCUT, () => {
          const win = options.window();
          if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(false);
          send("toggle");
        });
      } catch {
        registered = false;
      }
    }
    return { registered, shortcut: VOICE_SHORTCUT };
  });
  ipcMain.handle("desktop.voice.update", (event, value) => {
    if (!options.authorize(event)) return;
    const next = voiceOverlayState(value);
    if (!next) return;
    state = next;
    const win = options.window();
    if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!state.active);
    publish();
  });
  ipcMain.handle("desktop.voice.reveal", (event) => {
    if (!options.authorize(event)) return;
    const win = options.window();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  ipcMain.handle("desktop.voice.control", (event, command) => {
    if (
      !overlay ||
      overlay.isDestroyed() ||
      event.sender !== overlay.webContents ||
      event.senderFrame !== overlay.webContents.mainFrame
    )
      return;
    if (command === "exit" || command === "mute") send(command);
  });
  return {
    reset() {
      state = { active: false, label: "", detail: "", muted: false };
      hide();
    },
    dispose() {
      if (registered) globalShortcut.unregister(VOICE_SHORTCUT);
      registered = false;
      if (overlay && !overlay.isDestroyed()) overlay.close();
      overlay = null;
      for (const channel of ["connect", "update", "reveal", "control"])
        ipcMain.removeHandler(`desktop.voice.${channel}`);
    },
  };
}

module.exports = { installVoiceMode, voiceOverlayState, VOICE_SHORTCUT };
