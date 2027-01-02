import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { TestContext } from "node:test";
import { openClawListening, openClawStartupReady } from "./sdk-peer.ts";
import { KernelRuntime } from "./runtime.ts";
import { preparePaths, runtimePaths } from "./paths.ts";
import type { GatewayPeer, RuntimeObservation } from "./contracts.ts";

async function fixture(t: TestContext, initialGeneration?: number) {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp(resolve("local/test-fixtures/supervisor-"));
  const paths = runtimePaths(root);
  await preparePaths(paths);
  const peers: { stopped: boolean }[] = [];
  const sessions: { hasActiveRun?: boolean }[] = [];
  const runtime: KernelRuntime = new KernelRuntime({
    nodeExecutable: process.execPath,
    entry: fileURLToPath(new URL("./fixtures/gateway.mjs", import.meta.url)),
    paths, port: 32123, token: "synthetic", expectedVersion: "synthetic", initialGeneration,
    peerFactory: async (options) => {
      const state = { stopped: false };
      peers.push(state);
      const peer: GatewayPeer = {
        start() { options.onHelloOk({ server: { version: "synthetic" } }); },
        async stopAndWait() {
          assert.equal(runtime.processId, undefined, "Retain the operator peer until its Gateway exits");
          state.stopped = true;
        },
        async request<T>(method: string) { return (method === "sessions.list" ? { sessions } : {}) as T; },
      };
      return peer;
    },
  });
  t.after(() => runtime.stop());
  return { runtime, peers, sessions };
}

function observation(runtime: KernelRuntime, predicate: (event: RuntimeObservation) => boolean): Promise<RuntimeObservation> {
  return new Promise((done, reject) => {
    const timer = setTimeout(() => { runtime.off("observation", changed); reject(new Error("Supervisor observation deadline exceeded")); }, 10_000);
    function changed(event: RuntimeObservation) {
      if (!predicate(event)) return;
      clearTimeout(timer); runtime.off("observation", changed); done(event);
    }
    runtime.on("observation", changed);
  });
}

test("an unexpected child exit restarts only its owned Gateway and closes the previous peer", async (t) => {
  const { runtime, peers } = await fixture(t);
  await runtime.start();
  const previous = runtime.processId;
  assert.ok(previous);
  const ready = observation(runtime, (event) => event.type === "ready" && event.generation === 2);
  process.kill(previous, "SIGKILL");
  await ready;
  assert.equal(runtime.phase, "ready");
  assert.ok(runtime.processId);
  assert.notEqual(runtime.processId, previous);
  assert.equal(peers.length, 2);
  assert.equal(peers[0].stopped, true);
  assert.equal(peers[1].stopped, false);
});

test("explicit shutdown cancels pending crash recovery and a later start remains possible", async (t) => {
  const { runtime, peers } = await fixture(t);
  await runtime.start();
  const exited = observation(runtime, (event) => event.type === "exit");
  process.kill(runtime.processId!, "SIGKILL");
  await exited;
  await runtime.stop();
  await new Promise((done) => setTimeout(done, 1200));
  assert.equal(runtime.generation, 1);
  assert.equal(runtime.phase, "stopped");
  assert.equal(runtime.processId, undefined);
  assert.equal(peers.length, 1);
  assert.equal(peers[0].stopped, true);
  await runtime.start();
  assert.equal(runtime.generation, 2);
  assert.equal(runtime.phase, "ready");
});

test("a persisted generation seeds the first launch and subsequent restart", async (t) => {
  const { runtime } = await fixture(t, 12);
  const starting: number[] = [];
  runtime.on("observation", (event: RuntimeObservation) => {
    if (event.type === "phase" && event.phase === "starting") starting.push(event.generation);
  });
  await runtime.start();
  assert.equal(runtime.generation, 13);
  await runtime.restart();
  assert.equal(runtime.generation, 14);
  assert.deepEqual(starting, [13, 14]);
});

test("offline maintenance refuses active or uncertain native runs without stopping the kernel", async (t) => {
  const { runtime, sessions } = await fixture(t);
  await runtime.start();
  const pid = runtime.processId;
  for (const session of [{ hasActiveRun: true }, {}]) {
    sessions.splice(0, sessions.length, session);
    await assert.rejects(runtime.offlineMaintenance(async () => { throw new Error("Must not run"); }), /native work/);
    assert.equal(runtime.processId, pid);
    assert.equal(runtime.maintenance, false);
  }
});

test("offline maintenance retains admission ownership, recovers after failure, and respects explicit shutdown", async (t) => {
  const { runtime } = await fixture(t);
  await runtime.start();
  await assert.rejects(runtime.offlineMaintenance(async () => {
    assert.equal(runtime.processId, undefined);
    assert.equal(runtime.maintenance, true);
    await assert.rejects(runtime.start(), /maintenance/);
    await assert.rejects(runtime.offlineMaintenance(async () => {}), /not available/);
    throw new Error("Synthetic preview failure");
  }), /Synthetic preview failure/);
  assert.equal(runtime.phase, "ready");
  assert.equal(runtime.generation, 2);
  assert.equal(runtime.maintenance, false);
  await runtime.offlineMaintenance(async () => { await runtime.stop(); });
  assert.equal(runtime.phase, "stopped");
  assert.equal(runtime.processId, undefined);
  assert.equal(runtime.generation, 2);
});

test("unfinished destructive maintenance can explicitly retain the stopped kernel", async (t) => {
  const { runtime } = await fixture(t);
  await runtime.start();
  const result = await runtime.offlineMaintenance(async () => ({ status: "recovery-required" }), { restartAfter: () => false });
  assert.equal(result.status, "recovery-required");
  assert.equal(runtime.phase, "stopped");
  assert.equal(runtime.processId, undefined);
  assert.equal(runtime.generation, 1);
  assert.equal(runtime.maintenance, false);
});

test("a startup deadline retains the last handshake error instead of hiding its cause", async (t) => {
  const { runtime } = await fixture(t);
  runtime.options.startupTimeoutMs = 50;
  runtime.options.peerFactory = async (options) => ({
    start() { options.onConnectError(new Error("Synthetic handshake rejected")); },
    async stopAndWait() {},
    async request() { throw new Error("Not connected"); },
  });
  await assert.rejects(runtime.start(), /Kernel startup deadline exceeded: Synthetic handshake rejected/);
  assert.equal(runtime.phase, "failed");
});

test("send retries a starting Gateway's retryable UNAVAILABLE instead of failing the turn", async (t) => {
  const { runtime } = await fixture(t);
  let creates = 0;
  let sends = 0;
  runtime.options.peerFactory = async (options) => ({
    start() { options.onHelloOk({ server: { version: "synthetic" } }); },
    async stopAndWait() {},
    async request<T>(method: string) {
      if (method === "sessions.create") {
        creates++;
        if (creates < 3) {
          throw Object.assign(new Error("sessions.create unavailable during gateway startup"), {
            code: "UNAVAILABLE", retryable: true, retryAfterMs: 10,
          });
        }
        return {} as T;
      }
      if (method === "chat.send") {
        sends++;
        return { runId: "run-1", status: "started" } as T;
      }
      return {} as T;
    },
  });
  await runtime.start();
  const acceptance = await runtime.send({
    sessionKey: "agent:atlas:explicit:livingbot-test",
    sessionOwner: { agentId: "atlas", kind: "private" },
    message: "hello", idempotencyKey: "input-1", queueMode: "followup",
  });
  assert.equal(acceptance.runId, "run-1");
  assert.equal(creates, 3);
  assert.equal(sends, 1);
  await runtime.stop();
});

test("send surfaces a non-retryable rejection without retrying", async (t) => {
  const { runtime } = await fixture(t);
  let creates = 0;
  runtime.options.peerFactory = async (options) => ({
    start() { options.onHelloOk({ server: { version: "synthetic" } }); },
    async stopAndWait() {},
    async request<T>(method: string) {
      if (method === "sessions.create") {
        creates++;
        throw Object.assign(new Error("invalid agent"), { code: "INVALID_REQUEST", retryable: false });
      }
      return {} as T;
    },
  });
  await runtime.start();
  await assert.rejects(runtime.send({
    sessionKey: "agent:atlas:explicit:livingbot-test",
    sessionOwner: { agentId: "atlas", kind: "private" },
    message: "hello", idempotencyKey: "input-1", queueMode: "followup",
  }), /invalid agent/);
  assert.equal(creates, 1);
  await runtime.stop();
});

test("cold startup retries a terminal credential-preparation race without restarting the Gateway", async (t) => {
  const { runtime } = await fixture(t);
  let attempts = 0;
  let retired = 0;
  let subscriptions = 0;
  let firstPid: number | undefined;
  runtime.options.peerFactory = async (options) => {
    const attempt = ++attempts;
    return {
      start() {
        firstPid ??= runtime.processId;
        assert.equal(runtime.processId, firstPid);
        if (attempt === 1) {
          options.onConnectError(Object.assign(new Error("Credential preparation pending"), {
            code: "gateway.maintenance_required", kind: "state-migrations",
          }));
          options.onClose(1006, "Credential preparation pending");
        } else options.onHelloOk({ server: { version: "synthetic" } });
      },
      async stopAndWait() { if (attempt === 1) retired++; },
      async request<T>(method: string) {
        if (method === "sessions.subscribe") subscriptions++;
        return {} as T;
      },
    };
  };
  await runtime.start();
  assert.equal(runtime.phase, "ready");
  assert.equal(attempts, 2);
  assert.equal(retired, 1);
  assert.equal(subscriptions, 1);
  assert.equal(runtime.generation, 1);
  await runtime.stop();
});

test("credential retries remain bounded by the startup deadline", async (t) => {
  const { runtime } = await fixture(t);
  runtime.options.startupTimeoutMs = 650;
  let attempts = 0;
  let stopped = 0;
  runtime.options.peerFactory = async (options) => ({
    start() {
      attempts++;
      options.onConnectError(Object.assign(new Error("Credential preparation pending"), {
        code: "gateway.maintenance_required", kind: "state-migrations",
      }));
    },
    async stopAndWait() { stopped++; },
    async request() { throw new Error("Not connected"); },
  });
  await assert.rejects(runtime.start(), /startup deadline exceeded: Credential preparation pending/);
  assert.equal(runtime.phase, "failed");
  assert.equal(attempts, 2);
  assert.equal(stopped, 2);
  await new Promise(resolve => setTimeout(resolve, 550));
  assert.equal(attempts, 2);
});

test("subscription alone does not release startup work; stale probes cannot admit a reconnect", async (t) => {
  const { runtime } = await fixture(t);
  const factory = runtime.options.peerFactory;
  let connection!: Parameters<typeof factory>[0];
  runtime.options.peerFactory = (options) => {
    connection = options;
    return factory(options);
  };
  let finish!: (ready: boolean) => void;
  let notify!: () => void;
  const first = new Promise<boolean>((resolve) => { finish = resolve; });
  const probing = new Promise<void>((resolve) => { notify = resolve; });
  let probes = 0;
  runtime.options.startupReady = async () => {
    probes++;
    if (probes === 1) {
      notify();
      return first;
    }
    return probes >= 3;
  };
  let admissions = 0;
  runtime.on("observation", (event) => { if (event.type === "ready") admissions++; });
  const started = runtime.start();
  await probing;
  assert.equal(runtime.phase, "connecting");
  connection.onClose(1006, "reconnect");
  finish(true);
  await new Promise((done) => setImmediate(done));
  assert.equal(admissions, 0);
  connection.onHelloOk({ server: { version: "synthetic" } });
  await started;
  assert.equal(probes, 3);
  assert.equal(admissions, 1);
});

test("the first socket waits for the listener, not for session admission", async (t) => {
  const { runtime } = await fixture(t);
  const order: string[] = [];
  const factory = runtime.options.peerFactory;
  runtime.options.peerFactory = async (options) => {
    const peer = await factory(options);
    return { ...peer, start() { order.push("socket"); peer.start(); } };
  };
  runtime.options.startupListening = async () => {
    order.push("probe");
    return order.length === 2;
  };
  runtime.options.onSubscribed = () => order.push("subscribed");
  runtime.options.startupReady = async () => { order.push("admission"); return true; };
  await runtime.start();
  assert.deepEqual(order, ["probe", "probe", "socket", "subscribed", "admission"]);
});

test("a starting Gateway accepts a socket but not session writes", async (t) => {
  let status = 503;
  let body = { status: "starting", ok: false };
  const server = createServer((_, response) => response.writeHead(status).end(JSON.stringify(body)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const { port } = address;
  assert.equal(await openClawListening(port), true);
  assert.equal(await openClawStartupReady(port), false);
  body = { status: "error", ok: false };
  assert.equal(await openClawListening(port), false);
  status = 200;
  body = { status: "started", ok: true };
  assert.equal(await openClawListening(port), true);
  assert.equal(await openClawStartupReady(port), true);
});
