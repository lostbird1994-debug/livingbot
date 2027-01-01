import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parentPort, workerData } from "node:worker_threads";
import { readRunUsage, type RunActivityUsage } from "./run-activity.ts";

const root = join(workerData, "kernel-state");
const cache = join(workerData, "insights-kernel-cache.json");
let previous = new Map<string, RunActivityUsage>();
let pending = false;
parentPort!.on("message", () => {
  if (pending) return;
  pending = true;
  setImmediate(() => {
    pending = false;
    const next = readRunUsage(root, cache);
    // The board refetches on runs.changed. Do not publish another event for the same data.
    if (isDeepStrictEqual(previous, next)) return;
    previous = next;
    parentPort!.postMessage(next);
  });
});
