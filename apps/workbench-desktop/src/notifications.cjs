const { join } = require("node:path");

const TOAST_WIDTH = 392;
const TOAST_HEIGHT = 88;
const TOAST_GAP = 6;
const TOAST_EDGE = 6;
const TOAST_STACK_LIMIT = 4;
// A toast must never outlive its welcome: if the page never answers, the shell still clears it.
const TOAST_HOLD_MS = 9000;

/**
 * Desktop alerts drawn by our own window, so each one wears the Bot's own face —
 * the system alert can only ever show the application icon.
 */
function resultNotifications({ BrowserWindow, ipcMain, screen, getWindow, getOrigin, openResult }) {
  const notices = [];
  const seen = new Set();

  function toastArea() {
    const window = getWindow();
    const display =
      window && !window.isDestroyed()
        ? screen.getDisplayMatching(window.getBounds())
        : screen.getPrimaryDisplay();
    return display.workArea;
  }

  function layout() {
    const area = toastArea();
    notices.forEach((notice, index) => {
      if (notice.window.isDestroyed()) return;
      notice.window.setBounds({
        x: area.x + area.width - TOAST_WIDTH - TOAST_EDGE,
        y: area.y + TOAST_EDGE + index * (TOAST_HEIGHT + TOAST_GAP),
        width: TOAST_WIDTH,
        height: TOAST_HEIGHT,
      });
    });
  }

  function armDismiss(notice, delay = TOAST_HOLD_MS) {
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => drop(notice), delay);
    notice.timer.unref?.();
  }

  function drop(notice) {
    clearTimeout(notice.timer);
    const index = notices.indexOf(notice);
    if (index >= 0) notices.splice(index, 1);
    if (!notice.window.isDestroyed()) notice.window.destroy();
    layout();
  }

  function open(notice) {
    const window = getWindow();
    drop(notice);
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    openResult(notice.id);
  }

  function noticeFor(sender) {
    return notices.find(
      (notice) => !notice.window.isDestroyed() && notice.window.webContents === sender,
    );
  }

  ipcMain.on("notice:open", (event) => {
    const notice = noticeFor(event.sender);
    if (notice) open(notice);
  });
  ipcMain.on("notice:dismiss", (event) => {
    const notice = noticeFor(event.sender);
    if (notice) drop(notice);
  });
  ipcMain.on("notice:hold", (event) => {
    const notice = noticeFor(event.sender);
    if (notice) clearTimeout(notice.timer);
  });
  ipcMain.on("notice:resume", (event) => {
    const notice = noticeFor(event.sender);
    if (notice) armDismiss(notice);
  });

  return {
    receive(result) {
      const window = getWindow();
      const origin = getOrigin();
      if (seen.has(result.id) || !window || window.isDestroyed() || !origin) return;
      seen.add(result.id);
      if (window.isFocused()) return;
      const notice = {
        id: result.id,
        window: new BrowserWindow({
          width: TOAST_WIDTH,
          height: TOAST_HEIGHT,
          show: false,
          frame: false,
          transparent: true,
          hasShadow: false,
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          acceptFirstMouse: true,
          webPreferences: {
            preload: join(__dirname, "notice-preload.cjs"),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
        }),
      };
      notice.window.setAlwaysOnTop(true, "screen-saver");
      notice.window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      notice.window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      notices.push(notice);
      while (notices.length > TOAST_STACK_LIMIT) drop(notices[0]);
      layout();
      notice.window.webContents.once("did-finish-load", () => {
        if (notice.window.isDestroyed()) return;
        notice.window.webContents.send("notice:show", {
          name: result.name,
          outcome: result.outcome,
          identity: result.identity,
          color: result.color,
          ...(result.avatarSet ? { avatarSet: result.avatarSet } : {}),
        });
        notice.window.showInactive();
        armDismiss(notice);
      });
      notice.window.webContents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
        if (isMainFrame) drop(notice);
      });
      notice.window.webContents.on("render-process-gone", () => drop(notice));
      notice.window.on("closed", () => drop(notice));
      void notice.window.loadURL(`${origin}/?notice=1`);
    },
    close() {
      for (const notice of [...notices]) drop(notice);
    },
  };
}
module.exports = { resultNotifications };
