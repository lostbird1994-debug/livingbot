import assert from "node:assert/strict";
import test from "node:test";
import ready from "./backend-ready.cjs";

const { createBackendReady, parseLocalService } = ready;
const origin = "http://127.0.0.1:49213";
const token = "t".repeat(40);

test("ui-ready opens the window before full startup finishes", async () => {
  const gate = createBackendReady();
  let fullSettled = false;
  void gate.fullReady.then(() => {
    fullSettled = true;
  });
  assert.equal(gate.receive({ type: "ui-ready", origin, token }), true);
  assert.deepEqual(await gate.uiReady, { origin, token });
  await Promise.resolve();
  assert.equal(fullSettled, false);
  assert.equal(gate.receive({ type: "ready", origin, token }), true);
  assert.deepEqual(await gate.fullReady, { origin, token });
});

test("an older backend that only sends ready satisfies both stages", async () => {
  const gate = createBackendReady();
  gate.receive({ type: "ready", origin, token });
  assert.deepEqual(await gate.uiReady, { origin, token });
  assert.deepEqual(await gate.fullReady, { origin, token });
});

test("startup failure rejects a pending UI stage and a waiting smoke stage", async () => {
  const gate = createBackendReady();
  gate.receive({ type: "failed" });
  await assert.rejects(gate.uiReady, /Backend startup failed/);
  await assert.rejects(gate.fullReady, /Backend startup failed/);
});

test("a service address must be loopback with a real token", () => {
  assert.throws(() => parseLocalService({ origin: "http://10.0.0.2:1234", token }), /Invalid local service/);
  assert.throws(() => parseLocalService({ origin, token: "short" }), /Invalid local service/);
  assert.throws(() => parseLocalService({ origin: "file:///tmp/x", token }), /Invalid local service/);
  assert.deepEqual(parseLocalService({ origin: `${origin}/path`, token }), { origin, token });
});
