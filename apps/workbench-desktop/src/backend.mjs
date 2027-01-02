import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { launchWorkbench } from "../../workbench/src/main.ts";
import { watchResultNotifications } from "./result-events.mjs";

const require = createRequire(import.meta.url);
const { createStartupTiming } = require("./startup-timing.cjs");
const timing = createStartupTiming("backend");
timing.mark("backend-entry");

const startup = new AbortController();
let instance;
let closing;
let detachNotifications;
let detachActiveTasks;
let reportedActiveTasks = 0;
// Disconnect can race both startup and delivery; a failed send is never a process error.
function sendToParent(message) {
  if (process.connected) process.send?.(message, () => {});
}

/**
 * Whether a turn or task is underway, which is what justifies keeping the computer awake.
 * The count is one while any record says so and zero once none do; the shell only asks
 * whether something is in flight.
 */
function publishActiveTasks() {
  if (!instance || closing) return;
  const count = instance.store.workInFlight() ? 1 : 0;
  if (count === reportedActiveTasks) return;
  reportedActiveTasks = count;
  sendToParent({ type: "active-tasks", count });
}

let publishScheduled = false;
function schedulePublishActiveTasks() {
  if (publishScheduled) return;
  publishScheduled = true;
  // A streaming reply writes many rows; one read per event-loop turn is enough.
  setImmediate(() => {
    publishScheduled = false;
    publishActiveTasks();
  });
}

/** Task records are the only rows that can start or finish work worth staying awake for. */
function watchActiveTasks(store) {
  const onEvent = (event) => {
    if (typeof event?.type === "string" && event.type.startsWith("tasks."))
      schedulePublishActiveTasks();
  };
  store.on("event", onEvent);
  publishActiveTasks();
  return () => store.off("event", onEvent);
}
// A shutdown that waits on a stuck child must not keep the backend alive after the shell is gone.
const STOP_GRACE_MS = 10_000;
async function stop() {
  if (closing) return closing;
  const deadline = setTimeout(() => process.exit(0), STOP_GRACE_MS);
  closing = (async () => {
    detachNotifications?.();
    detachActiveTasks?.();
    // Closing stops the work this process was keeping the computer awake for.
    reportedActiveTasks = 0;
    sendToParent({ type: "active-tasks", count: 0 });
    if (instance) {
      await instance.close();
      timing.mark("backend-closed");
    } else startup.abort();
    if (process.connected) process.disconnect?.();
    // The gateway has exited and SQLite is closed. SDK timers must not hold the shell open.
    if (instance) process.exit(process.exitCode ?? 0);
  })();
  const clear = () => clearTimeout(deadline);
  void closing.then(clear, clear);
  return closing;
}
process.on("message", (message) => {
  if (message?.type === "stop")
    void stop().catch(() => {
      process.exitCode = 1;
    });
});
process.once("SIGTERM", () => {
  if (closing) process.exit(0);
  void stop();
});
process.once("SIGINT", () => {
  if (closing) process.exit(0);
  void stop();
});
process.once("disconnect", () => {
  if (!closing && !instance) process.exitCode = 1;
  void stop();
});

try {
  const [root, kernelEntry, webRoot, qwenAudioRoot] = process.argv.slice(2);
  if (!process.send || !root || !kernelEntry || !webRoot)
    throw new Error("Desktop backend requires its parent");
  let uiReadySent = false;
  timing.mark("launch-start");
  instance = await launchWorkbench({
    root,
    startupSignal: startup.signal,
    onStartupMark: timing.enabled ? (event) => timing.mark(event) : undefined,
    nodeExecutable: process.execPath,
    kernelEntry,
    webRoot,
    // Real-time voice calls need the qwen-audio-agent runtime beside the web
    // assets; without it (older or minimal bundles) calls stay off.
    ...(qwenAudioRoot ? { qwenAudio: { runtimeRoot: qwenAudioRoot } } : {}),
    // The local service is up: open the window now instead of holding it behind kernel startup.
    onUiReady(service) {
      if (uiReadySent) return;
      uiReadySent = true;
      timing.mark("ui-ready");
      sendToParent({ type: "ui-ready", origin: service.origin, token: service.token });
    },
  });
  timing.mark("launch-returned");
  if (closing || !process.connected) {
    await instance.close();
    process.exit(process.exitCode ?? 0);
  } else {
    const { token } = JSON.parse(await readFile(join(root, "client-auth.json"), "utf8"));
    detachNotifications = watchResultNotifications(instance.store, (message) => {
      sendToParent(message);
    });
    // Start watching before reporting ready: a turn queued during startup still counts.
    detachActiveTasks = watchActiveTasks(instance.store);
    timing.mark("full-ready");
    sendToParent({ type: "ready", origin: instance.url, token });
  }
} catch (error) {
  if (startup.signal.aborted) process.exit(process.exitCode ?? 0);
  console.error(error);
  sendToParent({ type: "failed" });
  await stop().catch(() => {});
  process.exitCode = 1;
}
