import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { memoryPrefs } from "./skydive-settings.ts";
import {
  findWakeRuntime,
  VoiceWakeService,
  type WakeProcessEvent,
  type VoiceWakeEvent,
} from "./voice-wake.ts";

const BUNDLE = "ai.miniskydive.app";
const RUNTIME = {
  python: "/opt/fake/python",
  root: "/opt/fake/MiniSkydive",
  config: "/opt/fake/MiniSkydive/config.toml",
};
const MODEL_DIR = "/opt/fake/kws";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function settle(ms = 5): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type ListenerCall = {
  words: string[];
  modelDir: string;
  emit: (event: WakeProcessEvent) => void;
  exit: () => void;
  kills: number;
};

function harness(
  prefs: Record<string, string | number | boolean> = {},
  options: { wakeWaitMs?: number; cooldownMs?: number; findModelDir?: () => Promise<string | null>; findRuntime?: () => Promise<typeof RUNTIME | null> } = {},
) {
  const state = {
    alive: false,
    appAttached: true,
    wokenResponses: [] as unknown[],
    wakeBodies: [] as unknown[],
    configBodies: [] as unknown[],
    openCalls: 0,
    listeners: [] as ListenerCall[],
  };
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/health")) {
      if (!state.alive) throw new Error("ECONNREFUSED");
      return jsonResponse({ active_sessions: state.appAttached ? 2 : 1 });
    }
    if (url.endsWith("/v1/config") && init?.method === "POST") {
      if (!state.alive) throw new Error("ECONNREFUSED");
      state.configBodies.push(JSON.parse(String(init.body ?? "{}")));
      return jsonResponse({ wake: { enabled: false } });
    }
    if (url.endsWith("/v1/wake") && init?.method === "POST") {
      if (!state.alive) throw new Error("ECONNREFUSED");
      state.wakeBodies.push(JSON.parse(String(init.body ?? "{}")));
      const next = state.wokenResponses.shift() ?? { ok: true, woken: 1 };
      return jsonResponse(next);
    }
    throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
  }) as typeof fetch;

  const service = new VoiceWakeService({
    platform: "darwin",
    prefs: memoryPrefs(prefs),
    bundleId: BUNDLE,
    appPath: "/Applications/MiniSkydive.app",
    backendBase: "http://127.0.0.1:8790",
    fetch: fetchImpl,
    findRuntime: options.findRuntime ?? (async () => RUNTIME),
    findModelDir: options.findModelDir ?? (async () => MODEL_DIR),
    openApp: async () => {
      state.openCalls += 1;
      state.alive = true;
    },
    wakeWaitMs: options.wakeWaitMs ?? 1500,
    cooldownMs: options.cooldownMs ?? 0,
    pollMs: 60_000,
    spawnListener: (_runtime, modelDir, words, onEvent, onExit) => {
      const call: ListenerCall = {
        words: [...words],
        modelDir,
        emit: (event) => onEvent(event),
        exit: () => onExit(),
        kills: 0,
      };
      state.listeners.push(call);
      return {
        kill: () => {
          call.kills += 1;
        },
      };
    },
  });
  return { service, state };
}

test("wakeKeywords collects names, default names and aliases without duplicates", async () => {
  const { wakeKeywords } = await import("./voice-wake.ts");
  assert.deepEqual(
    wakeKeywords([
      { id: "a", name: "阿蓝 | 财务助手", aliases: ["蓝蓝"] },
      { id: "b", name: "小雨", aliases: [] },
      { id: "c", name: "阿", aliases: ["X"] },
      { id: "d", name: "四月", aliases: ["阿蓝"] },
    ]),
    ["阿蓝", "蓝蓝", "小雨", "四月"],
  );
});

test("configure starts one listener for all wake words and restarts only when they change", async () => {
  const { service, state } = harness({ "ms.saved.wakeEnabled": false });
  service.configure({ bots: [{ id: "a", name: "四月", aliases: ["思月"] }] });
  await settle();
  assert.equal(state.listeners.length, 1);
  assert.deepEqual(state.listeners[0]?.words, ["四月", "思月"]);
  assert.equal(state.listeners[0]?.modelDir, MODEL_DIR);
  assert.equal(service.snapshot().state, "starting");
  state.listeners[0]?.emit({ event: "ready", words: ["四月", "思月"] });
  assert.equal(service.snapshot().state, "listening");

  service.configure({ bots: [{ id: "a", name: "四月", aliases: ["思月"] }] });
  await settle();
  assert.equal(state.listeners.length, 1);

  service.configure({
    bots: [
      { id: "a", name: "四月", aliases: ["思月"] },
      { id: "b", name: "小雨", aliases: [] },
    ],
  });
  await settle();
  assert.equal(state.listeners.length, 2);
  assert.equal(state.listeners[0]?.kills, 1);
  assert.deepEqual(state.listeners[1]?.words, ["四月", "思月", "小雨"]);
  service.stop();
});

test("a Bot wake event reaches subscribers and pause releases the microphone", async () => {
  const { service, state } = harness({ "ms.saved.wakeEnabled": false });
  const events: VoiceWakeEvent[] = [];
  service.subscribe((event) => events.push(event));
  service.configure({ bots: [{ id: "a", name: "四月", aliases: [] }] });
  await settle();
  state.listeners[0]?.emit({ event: "ready" });
  state.listeners[0]?.emit({ event: "wake", word: "四月" });
  assert.deepEqual(events, [{ type: "wake", word: "四月" }]);

  service.configure({ bots: [{ id: "a", name: "四月", aliases: [] }], paused: true });
  await settle();
  assert.equal(state.listeners[0]?.kills, 1);
  assert.equal(service.snapshot().state, "idle");
  service.configure({ bots: [{ id: "a", name: "四月", aliases: [] }], paused: false });
  await settle();
  assert.equal(state.listeners.length, 2);
  service.stop();
});

test("the Skydive word is taken over: standby is switched off, then the app is opened and woken", async () => {
  const { service, state } = harness({ "ms.saved.wakeEnabled": true, "ms.saved.wakeWord": "Sky" });
  state.alive = true;
  const events: VoiceWakeEvent[] = [];
  service.subscribe((event) => events.push(event));
  await service.tick();
  assert.deepEqual(state.listeners[0]?.words, ["Sky"]);
  assert.deepEqual(state.configBodies, [{ wake_enabled: false }]);
  assert.deepEqual(events, []);
  // MiniSkydive is connected and asked to drop its in-memory standby gate only once.
  await service.tick();
  assert.equal(state.configBodies.length, 1);

  state.alive = false;
  state.wokenResponses = [{ ok: true, woken: 0 }, { ok: true, woken: 1 }];
  state.listeners[0]?.emit({ event: "wake", word: "sky" });
  for (let i = 0; i < 30 && state.wakeBodies.length < 2; i += 1) await settle(20);
  assert.equal(state.openCalls, 1);
  assert.deepEqual(state.wakeBodies[0], { heard: "sky", remainder: "" });
  assert.deepEqual(events, []);
  service.stop();
});

test("without wake words the listener stays off, and a missing model reports why", async () => {
  const off = harness({ "ms.saved.wakeEnabled": false });
  await off.service.tick();
  assert.equal(off.state.listeners.length, 0);
  assert.equal(off.service.snapshot().state, "idle");

  const missing = harness({}, { findModelDir: async () => null });
  missing.service.configure({ bots: [{ id: "a", name: "四月", aliases: [] }] });
  await settle();
  assert.equal(missing.state.listeners.length, 0);
  assert.equal(missing.service.snapshot().state, "unavailable");
  assert.ok(missing.service.snapshot().error);

  const noRuntime = harness({ "ms.saved.wakeEnabled": false }, { findRuntime: async () => null });
  noRuntime.service.configure({ bots: [{ id: "a", name: "四月", aliases: [] }] });
  await settle();
  assert.equal(noRuntime.state.listeners.length, 0);
  assert.equal(noRuntime.service.snapshot().state, "unavailable");
});

test("a listener that dies is replaced on the next tick, and stop() releases the mic for good", async () => {
  const { service, state } = harness({ "ms.saved.wakeEnabled": true });
  await service.tick();
  assert.equal(state.listeners.length, 1);
  state.listeners[0]?.exit();
  await service.tick();
  assert.equal(state.listeners.length, 2);
  service.stop();
  assert.equal(state.listeners[1]?.kills, 1);
  await service.tick();
  assert.equal(state.listeners.length, 2);
});

test("findWakeRuntime follows the install record and the app bundle's parent repo", async () => {
  const home = await mkdtemp(join(tmpdir(), "livingbot-wake-runtime-"));
  const repo = join(home, "Desktop/MiniSkydive");
  const python = join(repo, ".venv/bin/python");
  await mkdir(join(repo, ".venv/bin"), { recursive: true });
  await mkdir(join(repo, "app/build/MiniSkydive.app/Contents"), { recursive: true });
  await writeFile(python, "");
  await writeFile(join(repo, "config.toml"), "");
  const app = join(repo, "app/build/MiniSkydive.app");
  assert.deepEqual(await findWakeRuntime(home, app), {
    python,
    root: repo,
    config: join(repo, "config.toml"),
  });

  const recordHome = await mkdtemp(join(tmpdir(), "livingbot-wake-record-"));
  const support = join(recordHome, "Library/Application Support/Skydive-Agent");
  await mkdir(support, { recursive: true });
  await writeFile(
    join(support, "brain.json"),
    JSON.stringify({ python: join(repo, ".venv/bin/python"), root: repo }),
  );
  assert.deepEqual(await findWakeRuntime(recordHome, null), {
    python,
    root: repo,
    config: join(repo, "config.toml"),
  });
});
