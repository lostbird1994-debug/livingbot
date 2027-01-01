const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  powerSaveBlocker,
  screen,
  shell,
  systemPreferences,
} = require("electron");
const { resultNotifications } = require("./notifications.cjs");
const { createRendererDiagnostics } = require("./renderer-diagnostics.cjs");
const { createOfficePreview } = require("./office-preview.cjs");
const { fork, spawn } = require("node:child_process");
const { createSystemSpeech } = require("./system-speech.cjs");
const { createBackendReady } = require("./backend-ready.cjs");
const { createStartupTiming } = require("./startup-timing.cjs");
const timing = createStartupTiming("main");
timing.mark("main-entry");
const {
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  existsSync,
} = require("node:fs");
const { join, isAbsolute } = require("node:path");

// macOS shows its Screen Recording dialog only to the app itself, and Electron has no call
// that raises it. The bundled addon asks CoreGraphics from inside this process; without it
// (a smoke run from source, say) the checks fall back to Electron's own status.
let screenPermission;
try {
  screenPermission = require(join(__dirname, "native", "screen_permission.node"));
} catch {
  screenPermission = undefined;
}

app.setName("LivingBot 2");
const smokeIndex = process.argv.indexOf("--smoke-root");
const smokeRoot = smokeIndex >= 0 ? process.argv[smokeIndex + 1] : undefined;
if (smokeIndex >= 0 && (!smokeRoot || !isAbsolute(smokeRoot))) app.exit(1);
// A visible isolated profile for startup timing and desktop acceptance. Unlike --smoke-root
// the window is shown normally; data still stays inside the given directory.
const isolatedIndex = process.argv.indexOf("--isolated-root");
const isolatedRoot = isolatedIndex >= 0 ? process.argv[isolatedIndex + 1] : undefined;
if (isolatedIndex >= 0 && (!isolatedRoot || !isAbsolute(isolatedRoot))) app.exit(1);
const dataRoot = smokeRoot || isolatedRoot || app.getPath("userData");
app.setPath("userData", dataRoot);
let child;
let window;
let connection;
let officePreview;
// Where http(s) links handed to the shell end up; the page picks, the shell acts.
let linkOpenMode = "system";
// A shared-group approval is waiting for the owner: keep nudging until they look.
let approvalAttention = false;
let approvalBounceId = null;
function armApprovalAttention() {
  if (!approvalAttention || !window || window.isDestroyed() || window.isFocused()) return;
  if (process.platform === "darwin" && app.dock?.bounce) {
    if (approvalBounceId === null) approvalBounceId = app.dock.bounce("critical");
  } else {
    window.flashFrame(true);
  }
}
function clearApprovalAttentionVisual() {
  if (approvalBounceId !== null && app.dock?.cancelBounce) app.dock.cancelBounce(approvalBounceId);
  approvalBounceId = null;
  if (window && !window.isDestroyed()) window.flashFrame(false);
}
function setApprovalAttention(active) {
  approvalAttention = active === true;
  if (approvalAttention) armApprovalAttention();
  else clearApprovalAttentionVisual();
}
let stopping = false;
let stopped = false;
let backendExited;
let exitCode = 0;
/**
 * Whether this computer may sleep while work is in flight. The page owns the preference,
 * but only the shell can ask the system to stay awake, so the decision and the assertion
 * both live here. The backend is the only reporter of how much work is running.
 */
const powerPreferencesPath = join(dataRoot, "desktop-preferences.json");
const power = { keepAwake: true, activeTasks: 0, blockerId: null, mode: "off" };

function readPowerPreferences() {
  try {
    const saved = JSON.parse(readFileSync(powerPreferencesPath, "utf8"));
    if (typeof saved?.keepAwakeWhileRunning === "boolean")
      power.keepAwake = saved.keepAwakeWhileRunning;
  } catch {
    // A first launch has no file; staying awake through its first task is the default.
  }
}

function savePowerPreference() {
  try {
    writeFileSync(
      powerPreferencesPath,
      JSON.stringify({ keepAwakeWhileRunning: power.keepAwake }),
      {
        mode: 0o600,
      },
    );
  } catch {
    // A preference that cannot be saved still governs this session.
  }
}

function stopKeepingAwake() {
  if (power.blockerId === null) return;
  try {
    if (powerSaveBlocker.isStarted(power.blockerId)) powerSaveBlocker.stop(power.blockerId);
  } catch {
    // A blocker the system already dropped needs no second release.
  }
  power.blockerId = null;
}

/** One assertion at a time, started only when the state it stands for changes. */
function applyPowerMode() {
  const wanted = power.keepAwake && power.activeTasks > 0 ? "prevent-app-suspension" : "off";
  if (wanted === "off") {
    stopKeepingAwake();
    power.mode = "off";
    return;
  }
  if (power.mode === wanted && power.blockerId !== null) return;
  stopKeepingAwake();
  try {
    power.blockerId = powerSaveBlocker.start(wanted);
    power.mode = wanted;
  } catch (error) {
    power.blockerId = null;
    power.mode = "off";
    console.error("This computer refused to stay awake", error);
  }
}

function setActiveTasks(count) {
  const next = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (next === power.activeTasks) return;
  power.activeTasks = next;
  applyPowerMode();
}

/**
 * macOS attributes simulated input to this app and only shows its Accessibility dialog when
 * the app asks. Ask once on launch so a missing grant is one click away, not a silent failure.
 * The page shows a quiet reminder when the dialog is dismissed without granting.
 */
function askForAccessibilityAtLaunch() {
  if (systemPreferences.isTrustedAccessibilityClient(false)) return;
  // Let the window paint under the dialog so it is clear which app is asking.
  setTimeout(() => {
    if (systemPreferences.isTrustedAccessibilityClient(false)) return;
    systemPreferences.isTrustedAccessibilityClient(true);
  }, 600);
}

/**
 * Screenshots taken by a tool the app starts are attributed to this app too, so macOS checks
 * Screen Recording against it. Only the app can raise the system's Screen Recording dialog,
 * so try once on launch, after the Accessibility dialog; the page reminds if it stays off.
 */
function hasScreenRecording() {
  if (process.platform !== "darwin") return true;
  if (screenPermission) return screenPermission.granted() === true;
  return systemPreferences.getMediaAccessStatus("screen") === "granted";
}

function requestScreenRecording() {
  if (process.platform !== "darwin") return true;
  if (hasScreenRecording()) return true;
  return screenPermission ? screenPermission.request() === true : false;
}

function askForScreenRecordingAtLaunch() {
  if (process.platform !== "darwin" || hasScreenRecording()) return;
  setTimeout(() => {
    if (hasScreenRecording()) return;
    requestScreenRecording();
  }, 1_800);
}

const desktopNotices = resultNotifications({
  BrowserWindow,
  ipcMain,
  screen,
  getWindow: () => window,
  getOrigin: () => connection?.origin,
  openResult: (id) => window.webContents.send("livingbot:open-result", id),
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    window?.show();
    window?.focus();
  });
  app.on("activate", () => {
    window?.show();
    window?.focus();
  });
  app.on("before-quit", (event) => {
    if (stopped || !child) return;
    event.preventDefault();
    if (stopping) return;
    stopping = true;
    // Leaving with a live assertion would keep the computer awake after the app is gone.
    setActiveTasks(0);
    desktopNotices.close();
    void officePreview?.dispose();
    // Release renderer subscriptions before waiting for the HTTP service.
    // Otherwise its reconnect loop can keep shutdown connections alive.
    if (window && !window.isDestroyed()) window.destroy();
    if (child.connected) child.send({ type: "stop" });
    else child.kill("SIGTERM");
    // Leave the kernel time to persist its queue and final writes, but never let a
    // stuck backend keep the shell alive after its window is gone.
    const deadline = setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      stopped = true;
      app.exit(exitCode);
    }, 12_000);
    void backendExited.then(() => {
      clearTimeout(deadline);
      stopped = true;
      app.exit(exitCode);
    });
  });
  // A logout, `kill` or a closed terminal must take the backend with the shell.
  const quitOnSignal = () => {
    if (stopping) app.exit(exitCode);
    else app.quit();
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, quitOnSignal);
  process.on("exit", () => {
    if (child && child.exitCode === null) child.kill("SIGKILL");
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  void app
    .whenReady()
    .then(start)
    .catch((error) => {
      console.error(error);
      try {
        mkdirSync(join(dataRoot, "logs"), { recursive: true, mode: 0o700 });
        appendFileSync(
          join(dataRoot, "logs", "desktop-main.log"),
          `${new Date().toISOString()}\n${error instanceof Error ? error.stack : String(error)}\n`,
          { mode: 0o600 },
        );
      } catch {
        /* stderr remains available when the data directory is unwritable. */
      }
      if (!smokeRoot) dialog.showErrorBox("LivingBot 2", "启动失败，请查看应用资料目录中的日志。");
      exitCode = 1;
      if (!child) {
        app.exit(1);
        return;
      }
      app.quit();
    });
}

/**
 * Reading a link without leaving the app. The window carries no preload and keeps a session of
 * its own, so a page opened here never touches the app's state.
 */
function openLinkWindow(url) {
  const target = URL.parse(url);
  if (target?.protocol !== "https:" && target?.protocol !== "http:") return;
  const reader = new BrowserWindow({
    width: 1080,
    height: 820,
    title: target.host,
    webPreferences: {
      preload: "",
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition: "persist:weblinks",
    },
  });
  reader.webContents.setWindowOpenHandler(({ url: next }) => {
    const parsed = URL.parse(next);
    if (parsed?.protocol === "https:" || parsed?.protocol === "http:")
      void shell.openExternal(next);
    return { action: "deny" };
  });
  void reader.loadURL(url);
}

function followLink(url) {
  if (linkOpenMode === "in-app") openLinkWindow(url);
  else void shell.openExternal(url);
}

/** Whether a page may be shown at all: the web, and nothing the shell itself can run. */
function isWebUrl(value) {
  const target = URL.parse(value ?? "");
  return target?.protocol === "https:" || target?.protocol === "http:";
}

/** Records when the shell paints and when the current conversation accepts typing. */
async function watchRendererReady(target, marks) {
  const deadline = Date.now() + 30_000;
  let shell = false;
  let composer = false;
  while (Date.now() < deadline && !composer) {
    if (target.isDestroyed()) return;
    let state;
    try {
      state = await target.webContents.executeJavaScript(`(() => {
        const root = Boolean(document.querySelector('[data-testid="shell-root"][data-ready="true"]'));
        const field = document.querySelector('[data-testid="composer-field"] textarea');
        return { root, composer: Boolean(field && !field.disabled && !field.readOnly) };
      })()`);
    } catch {
      state = undefined;
    }
    if (state?.root && !shell) {
      shell = true;
      marks.mark("shell-ready");
    }
    if (state?.root && state?.composer && !composer) {
      composer = true;
      marks.mark("composer-ready");
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function start() {
  timing.mark("app-ready");
  const resources = process.resourcesPath;
  const runtime = join(resources, "runtime");
  // A checked-out UI in the data directory wins over the bundled copy: editing the bundle
  // invalidates its signature, and re-signing resets the microphone and speech permissions
  // macOS granted to this app.
  const overrideWeb = join(dataRoot, "web");
  const web = existsSync(join(overrideWeb, "index.html")) ? overrideWeb : join(resources, "web");
  mkdirSync(join(dataRoot, "logs"), { recursive: true, mode: 0o700 });
  readPowerPreferences();
  const output = openSync(join(dataRoot, "logs", "desktop-backend.log"), "a", 0o600);
  const rendererDiagnostics = createRendererDiagnostics({
    dataRoot,
    metadata: { appVersion: app.getVersion(), electronVersion: process.versions.electron },
  });
  // Real-time voice calls: the qwen-audio-agent runtime ships in resources/qwen-audio.
  // Missing (older builds) simply disables the voice-call button.
  const qwenAudioRoot = join(resources, "qwen-audio");
  child = fork(
    join(runtime, "apps/workbench-desktop/src/backend.mjs"),
    [
      join(dataRoot, "data"),
      join(runtime, "node_modules/openclaw/openclaw.mjs"),
      web,
      existsSync(join(qwenAudioRoot, "cli", "bin", "qwenaudio.mjs")) ? qwenAudioRoot : "",
    ],
    {
      execPath: join(resources, "bin/node"),
      execArgv: [],
      stdio: ["ignore", output, output, "ipc"],
      env: {
        PATH: process.env.PATH,
        LANG: process.env.LANG,
        TMPDIR: process.env.TMPDIR,
        ...(process.env.LIVINGBOT_TIMING_FILE
          ? { LIVINGBOT_TIMING_FILE: process.env.LIVINGBOT_TIMING_FILE }
          : {}),
      },
    },
  );
  closeSync(output);
  timing.mark("backend-spawned");
  backendExited = new Promise((resolve) => {
    child.once("exit", (code) => {
      setActiveTasks(0);
      resolve(code);
      if (!stopping) {
        connection = undefined;
        if (!smokeRoot) dialog.showErrorBox("LivingBot 2", "本机内核已退出，请重新打开应用。");
        exitCode = 1;
        stopped = true;
        app.exit(1);
      }
    });
  });
  const readiness = createBackendReady();
  child.on("message", (message) => {
    if (message?.type === "active-tasks") setActiveTasks(message.count);
    if (message?.type === "result-notification" && !smokeRoot && !stopping)
      desktopNotices.receive(message);
    if (message?.type === "ui-ready") timing.mark("ipc-ui-ready");
    if (message?.type === "ready") timing.mark("ipc-full-ready");
    readiness.receive(message);
  });
  child.once("error", readiness.fail);
  child.once("exit", () => readiness.fail(new Error("Backend exited")));
  // Older backends only send `ready`; it then satisfies both stages.
  const ready = await readiness.uiReady;
  timing.mark("ui-ready-received");
  connection = ready;
  let smokeReceipt;
  let smokeNotification;
  if (smokeRoot) {
    const full = await readiness.fullReady;
    const headers = { authorization: `Bearer ${full.token}` };
    const snapshot = await fetch(`${full.origin}/api/snapshot`, { headers }).then((result) => {
      if (!result.ok) throw new Error("Snapshot unavailable");
      return result.json();
    });
    const web = await fetch(full.origin);
    const settings = await fetch(`${full.origin}/api/model-settings`, { headers });
    if (!web.ok || !settings.ok || snapshot.kernel.phase !== "ready")
      throw new Error("Smoke acceptance failed");
    smokeReceipt = {
      kernel: snapshot.kernel.phase,
      bots: snapshot.bots.length,
      web: web.status,
      modelSettings: settings.status,
      electron: process.versions.electron,
      modelConfigured: (await settings.json()).configured,
    };
    smokeNotification = snapshot.notifications.find((notice) => notice.outcome === "completed");
  }
  ipcMain.on("livingbot:renderer-diagnostic", (event, diagnostic) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      return;
    try {
      if (new URL(event.senderFrame.url).origin !== ready.origin) return;
    } catch {
      return;
    }
    rendererDiagnostics.receive(diagnostic);
  });
  function requireOwnedFrame(event) {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      new URL(event.senderFrame.url).origin !== ready.origin ||
      !connection
    )
      throw new Error("Connection unavailable");
  }
  ipcMain.handle("livingbot:connect", (event) => {
    requireOwnedFrame(event);
    return connection;
  });
  // A shared-group approval waits on the owner; bounce the Dock or flash the taskbar
  // until the page says it has been answered (or the window comes to the front).
  ipcMain.handle("desktop.approval.alert", (event, active) => {
    requireOwnedFrame(event);
    setApprovalAttention(active);
  });
  // Office files are laid out by the local editor engine rather than the page. Null means this
  // computer has no engine, and the page keeps its own download answer.
  officePreview = createOfficePreview({ dataRoot });
  ipcMain.handle("desktop.office.preview", async (event, file) => {
    requireOwnedFrame(event);
    if (typeof file?.name !== "string" || !(file.bytes instanceof Uint8Array)) return null;
    return officePreview.preview(file.name, file.bytes);
  });
  // Window controls act only on this window and only for the frame that owns it.
  ipcMain.handle("desktop.window.close", (event) => {
    requireOwnedFrame(event);
    window?.close();
  });
  ipcMain.handle("desktop.window.minimize", (event) => {
    requireOwnedFrame(event);
    window?.minimize();
  });
  ipcMain.handle("desktop.window.toggleMaximize", (event) => {
    requireOwnedFrame(event);
    if (!window) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  });
  ipcMain.handle("desktop.window.state", (event) => {
    requireOwnedFrame(event);
    return {
      maximized: window?.isMaximized() ?? false,
      fullScreen: window?.isFullScreen() ?? false,
      minimized: window?.isMinimized() ?? false,
    };
  });
  // Links and startup are shell decisions, so the page can only ask for them here.
  ipcMain.handle("desktop.links.setMode", (event, mode) => {
    requireOwnedFrame(event);
    if (mode === "system" || mode === "in-app") linkOpenMode = mode;
  });
  // Sign-in pages always belong in the system browser, whatever the link preference is.
  ipcMain.handle("desktop.links.openExternal", async (event, url) => {
    requireOwnedFrame(event);
    if (typeof url === "string" && isWebUrl(url)) await shell.openExternal(url);
  });
  // A tool the app starts runs as this app, so macOS checks Accessibility against this app.
  // Asking here is what raises the system's own dialog; tools cannot raise it themselves.
  ipcMain.handle("desktop.permissions.accessibility", (event, prompt) => {
    requireOwnedFrame(event);
    if (process.platform !== "darwin") return true;
    return systemPreferences.isTrustedAccessibilityClient(prompt === true);
  });
  ipcMain.handle("desktop.permissions.openAccessibilitySettings", (event) => {
    requireOwnedFrame(event);
    if (process.platform !== "darwin") return;
    void shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    );
  });
  // Screenshots from a started tool are checked against this app as well.
  ipcMain.handle("desktop.permissions.screenRecording", (event, prompt) => {
    requireOwnedFrame(event);
    if (process.platform !== "darwin") return true;
    return prompt === true ? requestScreenRecording() : hasScreenRecording();
  });
  ipcMain.handle("desktop.permissions.openScreenRecordingSettings", (event) => {
    requireOwnedFrame(event);
    if (process.platform !== "darwin") return;
    void shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
  });
  ipcMain.handle("desktop.system.loginItem", (event) => {
    requireOwnedFrame(event);
    return app.getLoginItemSettings().openAtLogin;
  });
  ipcMain.handle("desktop.system.setLoginItem", (event, enabled) => {
    requireOwnedFrame(event);
    app.setLoginItemSettings({ openAtLogin: enabled === true });
    // The system reports what it actually registered, which is what the switch should show.
    return app.getLoginItemSettings().openAtLogin;
  });
  // Staying awake is a system power assertion, so the page can read the preference and
  // change it, but never force the assertion itself.
  ipcMain.handle("desktop.power.keepAwake", (event) => {
    requireOwnedFrame(event);
    return power.keepAwake;
  });
  ipcMain.handle("desktop.power.setKeepAwake", (event, enabled) => {
    requireOwnedFrame(event);
    power.keepAwake = enabled === true;
    savePowerPreference();
    applyPowerMode();
    return power.keepAwake;
  });
  if (process.platform === "darwin") {
    const speech = createSystemSpeech(
      () =>
        window && !window.isDestroyed()
          ? { webContents: window.webContents, url: ready.origin }
          : null,
      (language) =>
        spawn(join(resources, "speech", "livingbot-speech"), [language], { stdio: "pipe" }),
    );
    ipcMain.handle("desktop.speech.start", (event, language, session) =>
      speech.start(event, language, session),
    );
    ipcMain.handle("desktop.speech.stop", (event, session) => speech.stop(event, session));
    ipcMain.handle("desktop.speech.abort", (event, session) => speech.abort(event, session));
  }
  ipcMain.handle("livingbot:choose-migration-bundle", async (event) => {
    requireOwnedFrame(event);
    const result = await dialog.showOpenDialog(window, {
      title: "选择伙伴迁移清单",
      properties: ["openFile"],
      filters: [{ name: "LivingBot 迁移清单", extensions: ["json"] }],
    });
    requireOwnedFrame(event);
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("desktop.dialog.chooseDirectory", async (event, options = {}) => {
    requireOwnedFrame(event);
    const result = await dialog.showOpenDialog(window, {
      title: typeof options?.title === "string" ? options.title : "选择目录",
      properties: ["openDirectory", "createDirectory"],
    });
    requireOwnedFrame(event);
    return result.canceled ? null : result.filePaths[0];
  });
  const mac = process.platform === "darwin";
  // The operating system owns Cmd+, and Cmd+W/Cmd+M, so the menu is what tells the
  // page to open Settings; the renderer never sees those keystrokes.
  const sendCommand = (command) => {
    if (window && !window.isDestroyed()) window.webContents.send(`livingbot:menu-${command}`);
  };
  const template = [
    ...(mac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              { label: "设置…", accelerator: "CmdOrCtrl+,", click: () => sendCommand("settings") },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
    // A non-macOS window has no application menu of its own; keep the item reachable.
    ...(mac
      ? []
      : [
          {
            label: "窗口",
            submenu: [
              { label: "设置…", accelerator: "CmdOrCtrl+,", click: () => sendCommand("settings") },
              { type: "separator" },
              { role: "minimize" },
              { role: "close" },
            ],
          },
        ]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 700,
    minHeight: 500,
    show: false,
    title: "LivingBot 2",
    // The frontend draws its own title row, so the traffic lights sit inside it.
    ...(mac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 16 } } : {}),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // A link opened inside the app is a page beside the chat, not a window of its own.
      webviewTag: true,
    },
  });
  timing.mark("window-created");
  // Reuse the 1.0 macOS close-to-hide behavior: routines and the kernel keep
  // running; Dock activation restores the existing frontend. Explicit Quit
  // still follows the normal durable backend shutdown above.
  window.on("close", (event) => {
    if (process.platform === "darwin" && !stopping && !smokeRoot) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("focus", clearApprovalAttentionVisual);
  window.on("blur", armApprovalAttention);
  window.webContents.on("unresponsive", (_event, details) => {
    rendererDiagnostics.lifecycle("unresponsive", {
      reason: "renderer-unresponsive",
      rendererPid: window?.webContents.getOSProcessId(),
      visible: window?.isVisible() ?? false,
      minimized: window?.isMinimized() ?? false,
      ...(typeof details?.reason === "string" ? { chromiumReason: details.reason } : {}),
    });
  });
  window.webContents.on("responsive", () => {
    rendererDiagnostics.lifecycle("responsive", {
      rendererPid: window?.webContents.getOSProcessId(),
      visible: window?.isVisible() ?? false,
      minimized: window?.isMinimized() ?? false,
    });
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    rendererDiagnostics.lifecycle("render-process-gone", {
      rendererPid: window?.webContents.getOSProcessId(),
      reason: details?.reason,
      exitCode: details?.exitCode,
    });
  });
  window.webContents.on("did-fail-load", (_event, errorCode, _description, _url, isMainFrame) => {
    if (isMainFrame) rendererDiagnostics.lifecycle("main-frame-load-failed", { errorCode });
  });
  // The page beside the chat brings its own content, so nothing of the app rides along.
  window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    if (!isWebUrl(params.src)) event.preventDefault();
  });
  window.webContents.on("did-attach-webview", (_event, guest) => {
    // A link opened from inside that page replaces it, staying where the person is reading.
    guest.setWindowOpenHandler(({ url }) => {
      if (isWebUrl(url)) void guest.loadURL(url);
      return { action: "deny" };
    });
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    const target = URL.parse(url);
    if (target?.protocol === "https:" || target?.protocol === "http:") followLink(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== ready.origin) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler(
    (contents, permission, callback, details) => {
      const fromApp =
        contents === window.webContents && new URL(contents.getURL()).origin === ready.origin;
      // Copy actions write to the clipboard through the window's own origin; dictation
      // additionally needs audio-only microphone access.
      if (permission === "clipboard-sanitized-write") {
        callback(fromApp);
        return;
      }
      callback(
        fromApp &&
          permission === "media" &&
          details.mediaTypes?.every((type) => type === "audio") === true,
      );
    },
  );
  if (!smokeRoot) {
    window.once("ready-to-show", () => {
      timing.mark("ready-to-show");
      window.show();
      timing.mark("window-show");
      // An isolated timing run never asks for system permissions.
      if (mac && !isolatedRoot) {
        askForAccessibilityAtLaunch();
        askForScreenRecordingAtLaunch();
      }
    });
  }
  timing.mark("load-start");
  await window.loadURL(ready.origin);
  timing.mark("load-finished");
  if (timing.enabled && !smokeRoot) void watchRendererReady(window, timing);
  if (smokeRoot) {
    const renderer = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const observer = new MutationObserver(check);
      const timer = setTimeout(() => { observer.disconnect(); reject(new Error("Renderer connection deadline exceeded")); }, 30000);
      function check() {
        if (!document.querySelector('[data-testid="shell-root"][data-ready="true"]')) return;
        observer.disconnect(); clearTimeout(timer);
        resolve({ connected: true, selectedFrontend: true,
          preload: typeof window.livingbotDesktop?.connect === "function",
          windowControls: typeof window.livingbotDesktop?.window?.minimize === "function",
          nativeSpeech: typeof window.livingbotDesktop?.speech?.start === "function" &&
            typeof window.livingbotDesktop?.speech?.onEvent === "function",
          nativeWindowFrame: window.livingbotDesktop?.nativeWindowFrame,
          migrationPicker: typeof window.livingbotDesktop?.chooseMigrationBundle === "function",
          resultNotifications: typeof window.livingbotDesktop?.onOpenResult === "function" });
      }
      observer.observe(document.documentElement, { childList: true, subtree: true }); check();
    })`);
    if (
      !renderer.preload ||
      !renderer.windowControls ||
      !renderer.nativeSpeech ||
      !renderer.migrationPicker ||
      !renderer.resultNotifications ||
      window.isVisible()
    ) {
      throw new Error("Hidden renderer acceptance failed");
    }
    if (smokeNotification) {
      // Exercise the real main/preload/renderer route against a retained result.
      // Smoke mode never displays an operating-system alert.
      window.webContents.send("livingbot:open-result", smokeNotification.id);
      renderer.resultTarget =
        await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        const messageId = ${JSON.stringify(smokeNotification.messageId)};
        const observer = new MutationObserver(check);
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error("Result navigation deadline exceeded"));
        }, 10000);
        function cleanup() { observer.disconnect(); clearTimeout(timer); }
        function check() {
          const target = [...document.querySelectorAll("[data-message-id]")]
            .find(node => node.dataset.messageId === messageId);
          if (!target) return;
          cleanup(); resolve(true);
        }
        observer.observe(document.documentElement, { childList: true, subtree: true });
        check();
      })`);
    }
    writeFileSync(
      join(dataRoot, "desktop-smoke.json"),
      JSON.stringify(
        {
          ...smokeReceipt,
          renderer,
          windowVisible: window.isVisible(),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    app.quit();
  }
}
