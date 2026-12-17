import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRuntimeNames, resolveOpenClawRuntime } from "./openclaw-runtime.mjs";

test("runtime folder 10 sorts after 9", () => {
  const names = ["OpenClaw-runtime-9.1.0", "OpenClaw-runtime-10.0.0", "OpenClaw-runtime-9.10.0"];
  names.sort(compareRuntimeNames);
  assert.deepEqual(names, [
    "OpenClaw-runtime-9.1.0",
    "OpenClaw-runtime-9.10.0",
    "OpenClaw-runtime-10.0.0",
  ]);
});

test("an explicit runtime path wins over the environment", () => {
  const previous = process.env.OPENCLAW_RUNTIME;
  process.env.OPENCLAW_RUNTIME = "/tmp/from-env";
  try {
    assert.equal(
      resolveOpenClawRuntime({ explicit: "/tmp/from-flag", argv: ["node", "script"] }),
      "/tmp/from-flag",
    );
  } finally {
    if (previous === undefined) delete process.env.OPENCLAW_RUNTIME;
    else process.env.OPENCLAW_RUNTIME = previous;
  }
});
