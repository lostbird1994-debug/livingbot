#!/usr/bin/env node
/**
 * Lets OpenClaw stream the model's reasoning to the client.
 *
 * The agent RPC entry calls runEmbeddedPiAgent with `thinkLevel` but without `reasoningLevel`
 * or `onReasoningStream`. The session subscriber only emits `{stream:"thinking"}` frames when
 * `reasoningMode === "stream" && thinkingLevel !== "off" && typeof onReasoningStream === "function"`,
 * so these must follow the session's explicit reasoning visibility setting.
 *
 * The frame itself is emitted by the session subscriber through the run's agent event sink, which
 * is already wired (`onAgentEvent`), so the callback passed here only has to exist.
 *
 * Re-run after upgrading the runtime. Idempotent, backs the file up, and rolls back if the result
 * does not parse.
 *
 * Usage: node scripts/patch-openclaw-reasoning-stream.mjs
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { patchReasoningStream } from "./openclaw-reasoning-patches.mjs";
import { resolveOpenClawRuntime, writeCheckedFile } from "./openclaw-runtime.mjs";

const FILE = /^attempt-execution-.*\.js$/;
const MARKER = "reasoningLevel: params.sessionEntry?.reasoningLevel";
const ANCHOR = "\t\tfastMode: params.fastMode,\n";

const runtime = resolveOpenClawRuntime();
if (!runtime || !existsSync(runtime)) {
  console.error(`No OpenClaw runtime found${runtime ? ` at ${runtime}` : ""}.`);
  process.exit(1);
}
const dist = join(runtime, "dist");
const matches = (await readdir(dist)).filter((entry) => FILE.test(entry));
const name = matches.length === 1 ? matches[0] : undefined;
if (!name) {
  console.error(`No agent entry point in ${dist}; is this an OpenClaw runtime?`);
  process.exit(1);
}
const file = join(dist, name);
const source = await readFile(file, "utf8");
if (source.includes(MARKER)) {
  console.log(`Already patched: ${file}`);
  process.exit(0);
}
if (!source.includes(ANCHOR)) {
  console.error(
    `The agent entry point does not look like this release expects; nothing changed.\n  ${file}`,
  );
  process.exit(1);
}
const patched = patchReasoningStream(source);
const backup = await writeCheckedFile(file, patched, { backupPrefix: "reasoning-stream" });

console.log(`Patched ${file}
  backup: ${backup}

Restart the engine gateway so new runs stream reasoning:
  openclaw gateway restart`);
