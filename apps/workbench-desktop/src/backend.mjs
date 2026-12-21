import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { launchWorkbench } from "../../workbench/src/main.ts";
import { watchResultNotifications } from "./result-events.mjs";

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
async function stop() {
  if (closing) return closing;
  closing = (async () => {
    detachNotifications?.();
    detachActiveTasks?.();
    // Closing stops the work this process was keeping the computer awake for.
    reportedActiveTasks = 0;
    sendToParent({ type: "active-tasks", count: 0 });
    if (instance) await instance.close();
    if (process.connected) process.disconnect?.();
  })();
  return closing;
}
process.on("message", (message) => {
  if (message?.type === "stop")
    void stop().catch(() => {
      process.exitCode = 1;
    });
});
process.once("SIGTERM", () => {
  void stop();
});
process.once("SIGINT", () => {
  void stop();
});
process.once("disconnect", () => {
  void stop();
});

try {
  const [root, kernelEntry, webRoot, qwenAudioRoot] = process.argv.slice(2);
  if (!process.send || !root || !kernelEntry || !webRoot)
    throw new Error("Desktop backend requires its parent");
  instance = await launchWorkbench({
    root,
    nodeExecutable: process.execPath,
    kernelEntry,
    webRoot,
    // Real-time voice calls need the qwen-audio-agent runtime beside the web
    // assets; without it (older or minimal bundles) calls stay off.
    ...(qwenAudioRoot ? { qwenAudio: { runtimeRoot: qwenAudioRoot } } : {}),
  });
  if (closing || !process.connected) {
    await instance.close();
  } else {
    const { token } = JSON.parse(await readFile(join(root, "client-auth.json"), "utf8"));
    detachNotifications = watchResultNotifications(instance.store, (message) => {
      sendToParent(message);
    });
    // Start watching before reporting ready: a turn queued during startup still counts.
    detachActiveTasks = watchActiveTasks(instance.store);
    sendToParent({ type: "ready", origin: instance.url, token });
  }
} catch (error) {
  console.error(error);
  sendToParent({ type: "failed" });
  await stop().catch(() => {});
  process.exitCode = 1;
}
