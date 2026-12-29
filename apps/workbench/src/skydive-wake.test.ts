import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findWakeRuntime, SkydiveWakeWatcher, type WakeEvent } from "./skydive-wake.ts";
import { memoryPrefs } from "./skydive-settings.ts";

const BUNDLE = "ai.miniskydive.app";
const RUNTIME = {
  python: "/opt/fake/python",
  root: "/opt/fake/MiniSkydive",
  config: "/opt/fake/MiniSkydive/config.toml",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type ListenerCall = {
  word: string;
  emit: (event: WakeEvent) => void;
  exit: () => void;
  kills: number;
};

function harness(
  prefs: Record<string, string | number | boolean>,
  options: { wakeWaitMs?: number; cooldownMs?: number } = {},
) {
  const state = {
    alive: false,
    appAttached: true,
    wokenResponses: [] as unknown[],
    wakeBodies: [] as unknown[],
    openCalls: 0,
    listeners: [] as ListenerCall[],
  };
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/health")) {
      if (!state.alive) throw new Error("ECONNREFUSED");
      return jsonResponse({ active_sessions: state.appAttached ? 2 : 1 });
    }
    if (url.endsWith("/v1/config")) {
      if (!state.alive) throw new Error("ECONNREFUSED");
      return jsonResponse({ asr: {}, wake: { enabled: true } });
    }
    if (url.endsWith("/v1/wake") && init?.method === "POST") {
      if (!state.alive) throw new Error("ECONNREFUSED");
      state.wakeBodies.push(JSON.parse(String(init.body ?? "{}")));
      const next = state.wokenResponses.shift() ?? { ok: true, woken: 1 };
      return jsonResponse(next);
    }
    throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
  }) as typeof fetch;

  const watcher = new SkydiveWakeWatcher({
    platform: "darwin",
    prefs: memoryPrefs(prefs),
    bundleId: BUNDLE,
    appPath: "/Applications/MiniSkydive.app",
    backendBase: "http://127.0.0.1:8790",
    fetch: fetchImpl,
    findRuntime: async () => RUNTIME,
    openApp: async () => {
      state.openCalls += 1;
      state.alive = true;
    },
    wakeWaitMs: options.wakeWaitMs ?? 1500,
    cooldownMs: options.cooldownMs ?? 0,
    pollMs: 60_000,
    spawnListener: (_runtime, word, onEvent, onExit) => {
      const call: ListenerCall = {
        word,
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
  return { watcher, state };
}

test("listens only while wake is on and MiniSkydive's brain is closed", async () => {
  const off = harness({ "ms.saved.wakeEnabled": false });
  await off.watcher.tick();
  assert.equal(off.state.listeners.length, 0);

  const on = harness({ "ms.saved.wakeEnabled": true, "ms.saved.wakeWord": "Sky" });
  await on.watcher.tick();
  assert.equal(on.state.listeners.length, 1);
  assert.equal(on.state.listeners[0]?.word, "Sky");
  await on.watcher.tick();
  assert.equal(on.state.listeners.length, 1);

  on.state.alive = true;
  await on.watcher.tick();
  assert.equal(on.state.listeners[0]?.kills, 1);
  await on.watcher.tick();
  assert.equal(on.state.listeners.length, 1);
  on.watcher.stop();
});

test("a wake event opens MiniSkydive and wakes its session with the remainder", async () => {
  const { watcher, state } = harness({ "ms.saved.wakeEnabled": true });
  state.wokenResponses = [{ ok: true, woken: 0 }, { ok: true, woken: 1 }];
  await watcher.tick();
  assert.equal(state.listeners.length, 1);
  state.listeners[0]?.emit({
    event: "wake",
    heard: "sky打开浏览器",
    remainder: "打开浏览器",
  });
  for (let i = 0; i < 30 && state.wakeBodies.length < 2; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(state.listeners[0]?.kills, 1);
  assert.equal(state.openCalls, 1);
  assert.equal(state.wakeBodies.length, 2);
  assert.deepEqual(state.wakeBodies[0], { heard: "sky打开浏览器", remainder: "打开浏览器" });
  // Brain is up now, so the watcher stays quiet and counts the launch as done.
  await watcher.tick();
  assert.equal(state.listeners.length, 1);
  watcher.stop();
});

test("a listener that dies is replaced on the next tick", async () => {
  const { watcher, state } = harness({ "ms.saved.wakeEnabled": true });
  await watcher.tick();
  assert.equal(state.listeners.length, 1);
  state.listeners[0]?.exit();
  await watcher.tick();
  assert.equal(state.listeners.length, 2);
  watcher.stop();
});

test("an orphaned brain without an attached app still keeps the local listener running", async () => {
  const { watcher, state } = harness({ "ms.saved.wakeEnabled": true });
  state.alive = true;
  state.appAttached = false;
  await watcher.tick();
  assert.equal(state.listeners.length, 1);
  state.appAttached = true;
  await watcher.tick();
  assert.equal(state.listeners[0]?.kills, 1);
  watcher.stop();
});

test("stop() kills the running listener so quitting LivingBot releases the microphone", async () => {
  const { watcher, state } = harness({ "ms.saved.wakeEnabled": true });
  await watcher.tick();
  assert.equal(state.listeners.length, 1);
  assert.equal(state.listeners[0]?.kills, 0);
  watcher.stop();
  assert.equal(state.listeners[0]?.kills, 1);
  // A stopped watcher never brings the listener back.
  await watcher.tick();
  assert.equal(state.listeners.length, 1);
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
  assert.equal(await findWakeRuntime(recordHome, null).then((r) => r !== null), true);
});
