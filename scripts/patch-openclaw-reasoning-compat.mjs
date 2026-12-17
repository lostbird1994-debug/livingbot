#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { patchReasoningCompat } from "./openclaw-reasoning-patches.mjs";
import { resolveOpenClawRuntime, writeCheckedFile } from "./openclaw-runtime.mjs";

const runtime = resolveOpenClawRuntime();
if (!runtime) {
  console.error("No OpenClaw runtime found. Pass --runtime or set OPENCLAW_RUNTIME.");
  process.exit(1);
}
const dist = join(runtime, "dist");
const names = (await readdir(dist)).filter((name) => /^provider-model-compat-.*\.js$/.test(name));
if (names.length !== 1) throw new Error("Expected one model compatibility module; nothing changed");
const file = join(dist, names[0]);
const before = await readFile(file, "utf8");
const after = patchReasoningCompat(before);
if (after === before) {
  console.log(`Already patched: ${file}`);
} else {
  const backup = await writeCheckedFile(file, after, { backupPrefix: "reasoning-compat" });
  console.log(
    `Patched ${file}\nBackup: ${backup}\nA gateway restart is required to load this change.`,
  );
}
