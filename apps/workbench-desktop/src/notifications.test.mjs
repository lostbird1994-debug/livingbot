import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { watchResultNotifications } from "./result-events.mjs";

const { resultNotifications } = createRequire(import.meta.url)("./notifications.cjs");

const WORK_AREA = { x: 0, y: 0, width: 1440, height: 875 };
const ORIGIN = "http://127.0.0.1:4321";
const TOAST_WIDTH = 392;
const TOAST_HEIGHT = 88;

class FakeContents extends EventEmitter {
  setWindowOpenHandler() {}
  send(channel, payload) {
    this.last = { channel, payload };
    this.emit(channel, {}, payload);
  }
}

class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.webContents = new FakeContents();
    this.bounds = undefined;
    this.shown = false;
    this.destroyed = false;
  }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  setBounds(bounds) {
    this.bounds = bounds;
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("closed");
  }
  showInactive() {
    this.shown = true;
  }
  loadURL(url) {
    this.url = url;
    this.webContents.emit("did-finish-load");
    return Promise.resolve();
  }
}

function fixture() {
  const actions = [];
  const toasts = [];
  let focused = false;
  const main = {
    isDestroyed: () => false,
    isFocused: () => focused,
    isMinimized: () => true,
    getBounds: () => ({ x: 0, y: 0, width: 1280, height: 860 }),
    restore: () => actions.push("restore"),
    show: () => actions.push("show"),
    focus: () => actions.push("focus"),
    webContents: { send: (_channel, id) => actions.push(id) },
  };
  const handlers = new Map();
  const controller = resultNotifications({
    BrowserWindow: class extends FakeWindow {
      constructor(options) {
        super(options);
        toasts.push(this);
      }
    },
    ipcMain: { on: (channel, handler) => handlers.set(channel, handler) },
    screen: {
      getPrimaryDisplay: () => ({ workArea: WORK_AREA }),
      getDisplayMatching: () => ({ workArea: WORK_AREA }),
    },
    getWindow: () => main,
    getOrigin: () => ORIGIN,
    openResult: (id) => main.webContents.send("livingbot:open-result", id),
  });
  return {
    controller,
    toasts,
    actions,
    handlers,
    focus: (value) => {
      focused = value;
    },
  };
}

function liveBounds(desktop) {
  return desktop.toasts.filter((toast) => !toast.destroyed).map((toast) => toast.bounds);
}

test("a committed result wears its Bot in an alert window that opens the exact report", () => {
  const store = new WorkbenchStore(":memory:");
  const desktop = fixture();
  const notice = {
    id: "result-moss",
    taskId: "task-moss",
    runId: "run-moss",
    botId: "moss",
    conversationId: "private-moss",
    messageId: "message-moss",
    outcome: "completed",
    createdAt: 1,
  };
  // Existing history is visible in-app, without an alert on startup.
  store.put("notifications", { ...notice, id: "old-result" });
  store.put("bots", {
    id: "moss",
    name: "Moss",
    color: "data:image/webp;base64,AAAA",
    avatarSet: "organic",
  });
  const detach = watchResultNotifications(store, (result) => desktop.controller.receive(result));
  try {
    store.put("notifications", notice);
    store.put("notifications", notice);
    assert.equal(desktop.toasts.length, 1);
    const [toast] = desktop.toasts;
    assert.equal(toast.url, `${ORIGIN}/?notice=1`);
    assert.equal(toast.options.transparent, true);
    assert.equal(toast.options.webPreferences.preload.endsWith("notice-preload.cjs"), true);
    assert.equal(toast.shown, true);
    assert.deepEqual(toast.bounds, {
      x: WORK_AREA.width - TOAST_WIDTH - 6,
      y: 6,
      width: TOAST_WIDTH,
      height: TOAST_HEIGHT,
    });
    assert.equal(toast.webContents.last.channel, "notice:show");
    assert.deepEqual(toast.webContents.last.payload, {
      name: "Moss",
      outcome: "completed",
      identity: "moss",
      color: "data:image/webp;base64,AAAA",
      avatarSet: "organic",
    });
    desktop.handlers.get("notice:open")({ sender: toast.webContents });
    assert.deepEqual(desktop.actions, ["restore", "show", "focus", "result-moss"]);
    assert.equal(toast.destroyed, true);
  } finally {
    detach();
    store.close();
  }
});

test("a focused application and a repeated result never alert", () => {
  const desktop = fixture();
  desktop.focus(true);
  desktop.controller.receive({ id: "focused", name: "Moss", outcome: "completed" });
  desktop.focus(false);
  desktop.controller.receive({ id: "focused", name: "Moss", outcome: "completed" });
  desktop.controller.receive({ id: "focused", name: "Moss", outcome: "completed" });
  assert.equal(desktop.toasts.length, 0);
});

test("alerts stack from the top corner, leave on request and stay bounded", () => {
  const desktop = fixture();
  for (const id of ["one", "two", "three", "four", "five"]) {
    desktop.controller.receive({
      id,
      name: "Fern",
      outcome: "failed",
      identity: "fern",
      color: "",
    });
  }
  assert.deepEqual(
    liveBounds(desktop).map((bounds) => bounds.y),
    [6, 100, 194, 288],
  );
  assert.deepEqual(liveBounds(desktop)[0], {
    x: WORK_AREA.width - TOAST_WIDTH - 6,
    y: 6,
    width: TOAST_WIDTH,
    height: TOAST_HEIGHT,
  });
  const oldest = desktop.toasts[0];
  desktop.handlers.get("notice:dismiss")({ sender: desktop.toasts[1].webContents });
  assert.equal(desktop.toasts[1].destroyed, true);
  assert.deepEqual(
    liveBounds(desktop).map((bounds) => bounds.y),
    [6, 100, 194],
  );
  desktop.controller.close();
  assert.equal(oldest.destroyed, true);
  assert.equal(
    desktop.toasts.every((toast) => toast.destroyed),
    true,
  );
});

test("a toast whose page never answers leaves on its own instead of blocking the screen", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const desktop = fixture();
  desktop.controller.receive({ id: "silent", name: "Moss", outcome: "completed", identity: "moss", color: "" });
  const [toast] = desktop.toasts;
  assert.equal(toast.destroyed, false);
  t.mock.timers.tick(9000);
  assert.equal(toast.destroyed, true);
  assert.deepEqual(liveBounds(desktop), []);
});

test("hovering holds the fallback timer until the pointer leaves", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const desktop = fixture();
  desktop.controller.receive({ id: "hover", name: "Fern", outcome: "completed", identity: "fern", color: "" });
  const [toast] = desktop.toasts;
  desktop.handlers.get("notice:hold")({ sender: toast.webContents });
  t.mock.timers.tick(30000);
  assert.equal(toast.destroyed, false);
  desktop.handlers.get("notice:resume")({ sender: toast.webContents });
  t.mock.timers.tick(9000);
  assert.equal(toast.destroyed, true);
});

test("a toast that fails to load closes instead of lingering invisible", () => {
  const desktop = fixture();
  desktop.controller.receive({ id: "broken", name: "Moss", outcome: "failed", identity: "moss", color: "" });
  const [toast] = desktop.toasts;
  toast.webContents.emit("did-fail-load", {}, -3, "ERR_ABORTED", "http://127.0.0.1:4321/?notice=1", true);
  assert.equal(toast.destroyed, true);
  assert.deepEqual(liveBounds(desktop), []);
});
