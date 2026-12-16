#!/usr/bin/env node
/**
 * Lets a DeepSeek model think while it is calling tools on an OpenAI-compatible provider.
 *
 * Measured against the provider this bot uses, with tools in the request:
 *   - no reasoning parameters      -> no reasoning_content
 *   - reasoning_effort only        -> no reasoning_content
 *   - thinking:{type:"enabled"} + a concrete effort -> reasoning_content
 * The engine's generic transport sends only `reasoning_effort`, and its DeepSeek switch lives in
 * the deepseek provider plugin, which a custom provider never reaches. This patch adds the switch
 * to the transport only when compat.thinkingFormat explicitly selects the DeepSeek protocol.
 *
 * Re-run after upgrading the runtime. Idempotent, backs the file up, rolls back if the result
 * does not parse.
 *
 * Usage: node scripts/patch-openclaw-deepseek-thinking.mjs
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { patchThinkingTransport } from "./openclaw-reasoning-patches.mjs";
import { resolveOpenClawRuntime, writeCheckedFile } from "./openclaw-runtime.mjs";

const FILE = /^openai-transport-stream-.*\.js$/;
const MARKER = 'compat.thinkingFormat === "deepseek") params.thinking';
const ANCHOR =
  "\telse if (resolvedCompletionsReasoningEffort && model.reasoning && compat.supportsReasoningEffort && !omitGpt54MiniToolReasoningEffort) params.reasoning_effort = resolvedCompletionsReasoningEffort;\n";

const runtime = resolveOpenClawRuntime();
if (!runtime || !existsSync(runtime)) {
  console.error(`No OpenClaw runtime found${runtime ? ` at ${runtime}` : ""}.`);
  process.exit(1);
}
const dist = join(runtime, "dist");
const matches = (await readdir(dist)).filter((entry) => FILE.test(entry));
const name = matches.length === 1 ? matches[0] : undefined;
if (!name) {
  console.error(`No openai transport in ${dist}; is this an OpenClaw runtime?`);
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
    `The transport does not look like this release expects; nothing changed.\n  ${file}`,
  );
  process.exit(1);
}
const patched = patchThinkingTransport(source);
const backup = await writeCheckedFile(file, patched, { backupPrefix: "deepseek-thinking" });

console.log(`Patched ${file}
  backup: ${backup}

Restart the engine gateway:
  openclaw gateway restart`);
