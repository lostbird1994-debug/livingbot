import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  asrModelsUrl,
  memoryPrefs,
  SkydiveSettings,
  type SkydivePrefs,
} from "./skydive-settings.ts";

const BUNDLE = "ai.miniskydive.app";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type FetchCall = { url: string; method: string; body?: unknown; headers?: Record<string, string> };

type BackendState = {
  config: Record<string, unknown> | null;
  device: Record<string, unknown> | null;
};

async function fixture(
  t: test.TestContext,
  options: { prefs?: Record<string, string | number | boolean>; backend?: BackendState } = {},
) {
  const home = await mkdtemp(join(tmpdir(), "livingbot-skydive-settings-"));
  const state: BackendState = options.backend ?? { config: null, device: null };
  const calls: FetchCall[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, method, headers, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (url.endsWith("/v1/config") && method === "GET") {
      if (!state.config) throw new Error("ECONNREFUSED");
      return jsonResponse(state.config);
    }
    if (url.endsWith("/v1/config") && method === "POST") {
      // Mirror the brain: a partial POST updates only the sections it names.
      const body = JSON.parse(String(init?.body)) as Record<string, Record<string, unknown>>;
      state.config = { ...(state.config ?? {}) };
      for (const section of ["asr", "wake"] as const) {
        if (body[section]) {
          state.config[section] = { ...(state.config[section] as object), ...body[section] };
        }
      }
      return jsonResponse({ ok: true });
    }
    if (url.includes("/v1/device") && method === "GET") {
      if (!state.device) throw new Error("ECONNREFUSED");
      return jsonResponse(state.device);
    }
    if (url.endsWith("/v1/device") && method === "POST") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      state.device = {
        ...(state.device ?? {}),
        configured_target: body.device_target,
        adb_serial: body.adb_serial,
      };
      return jsonResponse({ ok: true });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  });
  const prefs = memoryPrefs(options.prefs);
  const settings = new SkydiveSettings({
    home,
    platform: "darwin",
    backendBase: "http://127.0.0.1:8790",
    prefs,
    bundleId: BUNDLE,
    appPath: "/Applications/MiniSkydive.app",
  });
  return { home, prefs, settings, calls, state };
}

async function writeCredentials(home: string, data: Record<string, string>): Promise<void> {
  const dir = join(home, "Library/Application Support/Skydive-Agent");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "credentials.json"), JSON.stringify(data));
}

async function readCredentials(home: string): Promise<Record<string, string>> {
  return JSON.parse(
    await readFile(
      join(home, "Library/Application Support/Skydive-Agent/credentials.json"),
      "utf8",
    ),
  ) as Record<string, string>;
}

test("view falls back to MiniSkydive defaults when nothing is stored and the brain is down", async (t) => {
  const f = await fixture(t);
  const view = await f.settings.view();
  assert.equal(view.available, true);
  assert.equal(view.backendAlive, false);
  assert.equal(view.device, null);
  assert.deepEqual(view.asr, {
    mode: "local",
    endpoint: "https://api.siliconflow.cn/v1/audio/transcriptions",
    model: "FunAudioLLM/SenseVoiceSmall",
    hasKey: false,
  });
  assert.deepEqual(view.wake, { enabled: false, word: "Sky", idleTimeoutS: 30 });
  assert.deepEqual(view.general, {
    brainWsUrl: "ws://127.0.0.1:8790/v1/session",
    driveMode: true,
    routeCaptions: false,
    seeOwnWindow: false,
  });
});

test("view marks an uninstalled MiniSkydive as unavailable", async (t) => {
  const prefs = memoryPrefs();
  const settings = new SkydiveSettings({
    home: await mkdtemp(join(tmpdir(), "livingbot-skydive-settings-")),
    platform: "darwin",
    prefs,
    bundleId: BUNDLE,
    appPath: null,
  });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("ECONNREFUSED");
  });
  const view = await settings.view();
  assert.equal(view.available, false);
  assert.equal(view.backendAlive, false);
});

test("view reads stored preferences, credentials and the running brain", async (t) => {
  const f = await fixture(t, {
    prefs: {
      "ms.saved.asrMode": "bailian",
      "ms.saved.asrEndpoint": "https://dashscope.aliyuncs.com",
      "ms.saved.asrModel": "qwen-audio-3.0-asr-flash-streaming",
      "ms.saved.wakeEnabled": true,
      "ms.saved.wakeWord": "小飞",
      "ms.saved.wakeIdleTimeout": 45,
      "ms.brainWSURL": "ws://127.0.0.1:9000/v1/session",
      "ms.driveMode": false,
      "ms.routeCaptions": true,
      "ms.seeOwnWindow": true,
    },
    backend: {
      config: {
        asr: {
          mode: "bailian",
          endpoint: "https://dashscope.aliyuncs.com",
          model: "qwen-audio-3.0-asr-flash-streaming",
          has_api_key: true,
        },
        wake: { enabled: true, word: "小飞", idle_timeout_s: 45 },
      },
      device: {
        configured_target: "android",
        adb_serial: "emulator-5554",
        adb_devices: [{ serial: "emulator-5554", state: "device" }, "R58M123"],
      },
    },
  });
  await writeCredentials(f.home, { remote_asr_api_key: "asr-secret", vision_llm_api_key: "llm" });
  const view = await f.settings.view();
  assert.equal(view.backendAlive, true);
  assert.deepEqual(view.asr, {
    mode: "bailian",
    endpoint: "https://dashscope.aliyuncs.com",
    model: "qwen-audio-3.0-asr-flash-streaming",
    hasKey: true,
  });
  assert.deepEqual(view.wake, { enabled: true, word: "小飞", idleTimeoutS: 45 });
  assert.deepEqual(view.general, {
    brainWsUrl: "ws://127.0.0.1:9000/v1/session",
    driveMode: false,
    routeCaptions: true,
    seeOwnWindow: true,
  });
  assert.deepEqual(view.device, {
    target: "android",
    adbSerial: "emulator-5554",
    adbDevices: ["emulator-5554", "R58M123"],
  });
});

test("view prefers the running brain's effective values over stale defaults", async (t) => {
  const f = await fixture(t, {
    prefs: {
      "ms.saved.asrMode": "local",
      "ms.saved.wakeIdleTimeout": 999,
    },
    backend: {
      config: {
        asr: { mode: "http", endpoint: "https://asr.test/v1", model: "m1", has_api_key: true },
        wake: { enabled: true, word: "Sky", idle_timeout_s: 15 },
      },
      device: { configured_target: "auto", adb_serial: "", adb_devices: [] },
    },
  });
  const view = await f.settings.view();
  assert.equal(view.asr.mode, "http");
  assert.equal(view.asr.endpoint, "https://asr.test/v1");
  assert.equal(view.asr.model, "m1");
  assert.equal(view.asr.hasKey, true);
  assert.deepEqual(view.wake, { enabled: true, word: "Sky", idleTimeoutS: 15 });
});

test("updating speech recognition writes defaults, stores the key and pushes to the brain", async (t) => {
  const f = await fixture(t, {
    backend: {
      config: { asr: { mode: "local", endpoint: "e", model: "m" }, wake: { enabled: false } },
      device: { configured_target: "auto", adb_serial: "", adb_devices: [] },
    },
  });
  await writeCredentials(f.home, { vision_llm_api_key: "keep-me" });
  const view = await f.settings.update({
    asr: {
      mode: "bailian",
      endpoint: "https://dashscope.aliyuncs.com",
      model: "qwen-audio-3.0-asr-flash-streaming",
      apiKey: "sk-asr",
    },
  });
  assert.equal(view.asr.mode, "bailian");
  assert.equal(view.asr.hasKey, true);
  assert.equal(f.prefs.values.get("ms.saved.asrMode"), "bailian");
  assert.equal(f.prefs.values.get("ms.saved.asrEndpoint"), "https://dashscope.aliyuncs.com");
  assert.equal(f.prefs.values.get("ms.saved.asrModel"), "qwen-audio-3.0-asr-flash-streaming");
  assert.deepEqual(await readCredentials(f.home), {
    vision_llm_api_key: "keep-me",
    remote_asr_api_key: "sk-asr",
  });
  const post = f.calls.find((call) => call.method === "POST" && call.url.endsWith("/v1/config"));
  assert.deepEqual(post?.body, {
    asr: {
      mode: "bailian",
      endpoint: "https://dashscope.aliyuncs.com",
      model: "qwen-audio-3.0-asr-flash-streaming",
      api_key: "sk-asr",
    },
  });
});

test("updating speech recognition without a key keeps the stored key; clearing removes it", async (t) => {
  const f = await fixture(t, {
    prefs: { "ms.saved.asrMode": "http", "ms.saved.asrEndpoint": "https://asr.test/v1", "ms.saved.asrModel": "m1" },
    backend: {
      config: { asr: { mode: "http", endpoint: "https://asr.test/v1", model: "m1" } },
      device: { configured_target: "auto", adb_serial: "", adb_devices: [] },
    },
  });
  await writeCredentials(f.home, { remote_asr_api_key: "saved-key" });
  await f.settings.update({ asr: { model: "m2" } });
  assert.equal((await readCredentials(f.home)).remote_asr_api_key, "saved-key");
  const firstPost = f.calls.find(
    (call) => call.method === "POST" && call.url.endsWith("/v1/config"),
  );
  assert.deepEqual(firstPost?.body, {
    asr: { mode: "http", endpoint: "https://asr.test/v1", model: "m2" },
  });

  await f.settings.update({ asr: { clearKey: true } });
  assert.equal((await readCredentials(f.home)).remote_asr_api_key, undefined);
  const posts = f.calls.filter((call) => call.method === "POST" && call.url.endsWith("/v1/config"));
  assert.deepEqual(posts[1]?.body, {
    asr: { mode: "http", endpoint: "https://asr.test/v1", model: "m2", api_key: "" },
  });
});

test("speech recognition validation rejects bad engines, addresses and missing fields", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.settings.update({ asr: { mode: "cloud" } }), /不支持的识别引擎/);
  await assert.rejects(
    f.settings.update({ asr: { mode: "http", endpoint: "", model: "m" } }),
    /请填写识别接口地址/,
  );
  await assert.rejects(
    f.settings.update({ asr: { mode: "http", endpoint: "ftp://x", model: "m" } }),
    /识别地址格式不正确/,
  );
  await assert.rejects(
    f.settings.update({ asr: { mode: "bailian", endpoint: "https://dashscope.aliyuncs.com", model: "" } }),
    /请填写识别模型名称/,
  );
  await assert.rejects(f.settings.update({}), /没有可保存的设置/);
});

test("updating voice wake clamps the timeout, keeps the default word and pushes live", async (t) => {
  const f = await fixture(t, {
    backend: {
      config: { wake: { enabled: false, word: "Sky", idle_timeout_s: 30 }, asr: {} },
      device: { configured_target: "auto", adb_serial: "", adb_devices: [] },
    },
  });
  await f.settings.update({ wake: { enabled: true, word: "  ", idleTimeoutS: 1000 } });
  assert.equal(f.prefs.values.get("ms.saved.wakeEnabled"), "1");
  assert.equal(f.prefs.values.get("ms.saved.wakeWord"), "Sky");
  assert.equal(f.prefs.values.get("ms.saved.wakeIdleTimeout"), "600");
  const post = f.calls.find((call) => call.method === "POST" && call.url.endsWith("/v1/config"));
  assert.deepEqual(post?.body, { wake: { enabled: true, word: "Sky", idle_timeout_s: 600 } });

  await f.settings.update({ wake: { enabled: false, idleTimeoutS: 1 } });
  assert.equal(f.prefs.values.get("ms.saved.wakeEnabled"), "0");
  assert.equal(f.prefs.values.get("ms.saved.wakeIdleTimeout"), "5");
});

test("updating general settings stores the defaults without touching the brain", async (t) => {
  const f = await fixture(t, {
    backend: {
      config: { asr: {}, wake: {} },
      device: { configured_target: "auto", adb_serial: "", adb_devices: [] },
    },
  });
  const view = await f.settings.update({
    general: {
      brainWsUrl: " ws://127.0.0.1:9000/v1/session ",
      driveMode: false,
      routeCaptions: true,
      seeOwnWindow: true,
    },
  });
  assert.deepEqual(view.general, {
    brainWsUrl: "ws://127.0.0.1:9000/v1/session",
    driveMode: false,
    routeCaptions: true,
    seeOwnWindow: true,
  });
  assert.equal(f.prefs.values.get("ms.brainWSURL"), "ws://127.0.0.1:9000/v1/session");
  assert.equal(f.prefs.values.get("ms.driveMode"), "0");
  assert.equal(f.prefs.values.get("ms.routeCaptions"), "1");
  assert.equal(f.prefs.values.get("ms.seeOwnWindow"), "1");
  assert.equal(
    f.calls.some((call) => call.method === "POST"),
    false,
  );
  await assert.rejects(
    f.settings.update({ general: { brainWsUrl: "http://127.0.0.1:9000" } }),
    /后台地址格式不正确/,
  );
});

test("control target needs a running brain and is pushed through /v1/device", async (t) => {
  const offline = await fixture(t);
  await assert.rejects(
    offline.settings.update({ device: { target: "android", adbSerial: "abc" } }),
    /Mini Skydive 未运行/,
  );

  const f = await fixture(t, {
    backend: {
      config: { asr: {}, wake: {} },
      device: { configured_target: "auto", adb_serial: "", adb_devices: [] },
    },
  });
  await f.settings.update({ device: { target: "android", adbSerial: " emulator-5554 " } });
  const post = f.calls.find((call) => call.method === "POST" && call.url.endsWith("/v1/device"));
  assert.deepEqual(post?.body, { device_target: "android", adb_serial: "emulator-5554" });
  const rescans = f.calls.filter((call) => call.method === "GET" && call.url.includes("scan_adb=1"));
  assert.equal(rescans.length, 1);
});

test("saves still reach the defaults when the brain is not running", async (t) => {
  const f = await fixture(t);
  const view = await f.settings.update({
    asr: { mode: "http", endpoint: "https://asr.test/v1", model: "m1" },
    wake: { enabled: true, word: "Hey", idleTimeoutS: 20 },
  });
  assert.equal(view.backendAlive, false);
  assert.equal(view.asr.mode, "http");
  assert.deepEqual(view.wake, { enabled: true, word: "Hey", idleTimeoutS: 20 });
  assert.equal(f.calls.some((call) => call.method === "POST"), false);
  const prefs: SkydivePrefs = f.prefs;
  assert.equal(await prefs.get(BUNDLE, "ms.saved.asrModel"), "m1");
  assert.equal(await prefs.get(BUNDLE, "ms.saved.wakeTimeout"), undefined);
});

test("asrModelsUrl derives the upstream /models endpoint for each engine", () => {
  assert.equal(
    asrModelsUrl("bailian", "https://dashscope.aliyuncs.com"),
    "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
  );
  assert.equal(
    asrModelsUrl("bailian", "https://dashscope.aliyuncs.com/compatible-mode/v1"),
    "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
  );
  assert.equal(
    asrModelsUrl(
      "bailian",
      "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
    ),
    "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
  );
  assert.equal(
    asrModelsUrl("http", "https://api.siliconflow.cn/v1/audio/transcriptions"),
    "https://api.siliconflow.cn/v1/models",
  );
  assert.equal(asrModelsUrl("http", "https://api.openai.com/v1/"), "https://api.openai.com/v1/models");
  assert.equal(asrModelsUrl("http", "https://example.com"), "https://example.com/v1/models");
  assert.throws(() => asrModelsUrl("http", "not-a-url"), /识别地址/);
});

test("probeAsrModels lists upstream models with the typed or stored key", async (t) => {
  const f = await fixture(t);
  await writeCredentials(f.home, { remote_asr_api_key: "stored-key" });
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    f.calls.push({ url, method: init?.method ?? "GET", headers });
    if (url === "https://dashscope.aliyuncs.com/compatible-mode/v1/models") {
      assert.equal(headers.authorization, "Bearer typed-key");
      return jsonResponse({ data: [{ id: "qwen-audio-3.0-asr-flash-streaming" }, { id: "paraformer-v2" }] });
    }
    if (url === "https://asr.test/v1/models") {
      assert.equal(headers.authorization, "Bearer stored-key");
      return jsonResponse({ data: [{ id: "b" }, { id: "a" }, { id: "b" }] });
    }
    throw new Error(`unexpected ${url}`);
  });

  const bailian = await f.settings.probeAsrModels({
    mode: "bailian",
    endpoint: "https://dashscope.aliyuncs.com",
    apiKey: "typed-key",
  });
  assert.deepEqual(bailian.models, ["paraformer-v2", "qwen-audio-3.0-asr-flash-streaming"]);

  const http = await f.settings.probeAsrModels({
    mode: "http",
    endpoint: "https://asr.test/v1/audio/transcriptions",
  });
  assert.deepEqual(http.models, ["a", "b"]);
});

test("probeAsrModels reports missing keys, local mode and upstream failures", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.settings.probeAsrModels({ mode: "local" }), /本地引擎没有上游模型列表/);
  await assert.rejects(
    f.settings.probeAsrModels({ mode: "bailian", endpoint: "https://dashscope.aliyuncs.com" }),
    /请先填写 API 密钥/,
  );
  await writeCredentials(f.home, { remote_asr_api_key: "stored-key" });
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = String(input);
    if (url.includes("forbidden")) return new Response("nope", { status: 403 });
    if (url.includes("notjson")) return new Response("<html>", { status: 200 });
    throw new Error("ETIMEDOUT");
  });
  await assert.rejects(
    f.settings.probeAsrModels({ mode: "http", endpoint: "https://forbidden.test/v1" }),
    /模型探测失败（HTTP 403）/,
  );
  await assert.rejects(
    f.settings.probeAsrModels({ mode: "http", endpoint: "https://notjson.test/v1" }),
    /上游返回的不是 JSON/,
  );
  await assert.rejects(
    f.settings.probeAsrModels({ mode: "http", endpoint: "https://offline.test/v1" }),
    /模型探测失败：ETIMEDOUT/,
  );
});
