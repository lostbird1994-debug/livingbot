import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { createRendererDiagnostics } = createRequire(import.meta.url)("./renderer-diagnostics.cjs");

function fixture() {
  let timestamp = 1_000;
  const writes = [];
  const diagnostics = createRendererDiagnostics({
    dataRoot: "/synthetic/data",
    now: () => timestamp,
    append: (_path, line, options) => writes.push({ value: JSON.parse(line), options }),
  });
  return {
    diagnostics,
    writes,
    advance: (ms) => {
      timestamp += ms;
    },
  };
}

test("renderer diagnostics record layout metadata without text, URLs, or unrestricted fields", () => {
  const { diagnostics, writes } = fixture();
  diagnostics.receive({ kind: "heartbeat" });
  diagnostics.receive({
    kind: "pointerdown",
    pointerType: "mouse",
    button: 0,
    x: 24.2,
    y: 48.8,
    text: "private conversation",
    url: "http://127.0.0.1/private-id",
    targets: [{ tag: "button", role: "button", classes: ["z-30", "pointer-events-auto"] }],
    hitTest: { tag: "button", pointerEvents: "auto", position: "relative", zIndex: "30" },
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].value.kind, "pointerdown");
  assert.deepEqual(writes[0].value.targets[0].classes, ["z-30", "pointer-events-auto"]);
  assert.equal(JSON.stringify(writes[0].value).includes("private conversation"), false);
  assert.equal(JSON.stringify(writes[0].value).includes("private-id"), false);
  assert.deepEqual(writes[0].options, { encoding: "utf8", mode: 0o600 });
});

test("renderer lifecycle records heartbeat age and rate-limits pointer samples", () => {
  const { diagnostics, writes, advance } = fixture();
  diagnostics.receive({ kind: "heartbeat" });
  diagnostics.receive({ kind: "pointerdown", targets: [] });
  advance(100);
  diagnostics.receive({ kind: "pointerdown", targets: [] });
  advance(1_500);
  diagnostics.lifecycle("unresponsive", { reason: "renderer-unresponsive" });
  assert.equal(writes.length, 2);
  assert.equal(writes[1].value.kind, "unresponsive");
  assert.equal(writes[1].value.heartbeatAgeMs, 1_600);
  assert.deepEqual(writes[1].value.lastPointer.targets, []);
});
