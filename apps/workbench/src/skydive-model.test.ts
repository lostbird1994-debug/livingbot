import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ModelSettings } from "../../../packages/kernel-runtime/src/model-settings.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SkydiveModelSync } from "./skydive-model.ts";

const globalModel = {
  id: "local",
  baseUrl: "https://example.test/v1",
  api: "openai-completions" as const,
  model: "global-model",
  apiKey: "global-secret",
};

const globalView: ModelSettings = {
  configured: true,
  id: "local",
  baseUrl: globalModel.baseUrl,
  api: "openai-completions",
  model: globalModel.model,
  hasKey: true,
  input: ["text", "image"],
};

async function fixture(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "livingbot-skydive-model-"));
  const app = join(home, "Applications/MiniSkydive.app");
  await mkdir(join(app, "Contents"), { recursive: true });
  await writeFile(join(app, "Contents/Info.plist"), "");
  const store = new WorkbenchStore(":memory:");
  t.after(() => store.close());
  const requests: { method: string; body?: unknown }[] = [];
  let backend: { url: string; model: string } | null = { url: "https://old.test/v1", model: "old-model" };
  t.mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    assert.equal(url, "http://127.0.0.1:8790/v1/config");
    if (!backend) throw new Error("ECONNREFUSED");
    if ((init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify(backend), { headers: { "content-type": "application/json" } });
    }
    const body = JSON.parse(String(init?.body)) as { llm: { base_url: string; model: string; api_key: string } };
    requests.push({ method: "POST", body: body.llm });
    backend = { url: body.llm.base_url, model: body.llm.model };
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  });
  const defaults: { baseUrl: string; model: string }[] = [];
  const sync = new SkydiveModelSync({
    store,
    home,
    primaryConnection: async () => globalModel,
    readGlobal: async () => globalView,
    defaultsWriter: async (_app, target) => {
      defaults.push({ baseUrl: target.baseUrl, model: target.model });
    },
  });
  return { home, store, sync, requests, defaults, setBackend: (value: typeof backend) => (backend = value) };
}

test("follow mode copies the global model into MiniSkydive and pushes it to a running brain", async (t) => {
  const f = await fixture(t);
  const credentialsDir = join(f.home, "Library/Application Support/Skydive-Agent");
  await mkdir(credentialsDir, { recursive: true });
  await writeFile(
    join(credentialsDir, "credentials.json"),
    JSON.stringify({ vision_llm_api_key: "stale-key", remote_asr_api_key: "keep-me" }),
  );
  const view = await f.sync.view();
  assert.equal(view.mode, "follow");
  assert.equal(view.backendAlive, true);
  assert.equal(view.status?.ok, true);
  assert.deepEqual(view.active, { baseUrl: globalModel.baseUrl, model: globalModel.model, source: "follow" });
  assert.deepEqual(f.requests, [
    {
      method: "POST",
      body: { base_url: globalModel.baseUrl, model: globalModel.model, api_key: globalModel.apiKey },
    },
  ]);
  assert.deepEqual(f.defaults, [{ baseUrl: globalModel.baseUrl, model: globalModel.model }]);
  const credentialsPath = join(credentialsDir, "credentials.json");
  const saved = JSON.parse(await readFile(credentialsPath, "utf8"));
  assert.equal(saved.vision_llm_api_key, "global-secret");
  assert.equal(saved.remote_asr_api_key, "keep-me");
  assert.equal((await stat(credentialsPath)).mode & 0o777, 0o600);
  // A second read does not rewrite anything while nothing changed.
  f.requests.length = 0;
  await f.sync.view();
  assert.equal(f.requests.length, 0);
});

test("follow mode still stores the key when MiniSkydive is not running", async (t) => {
  const f = await fixture(t);
  f.setBackend(null);
  const view = await f.sync.view();
  assert.equal(view.backendAlive, false);
  assert.equal(view.status?.ok, true);
  assert.match(view.status?.message ?? "", /启动后自动生效/);
  const saved = JSON.parse(
    await readFile(join(f.home, "Library/Application Support/Skydive-Agent/credentials.json"), "utf8"),
  );
  assert.equal(saved.vision_llm_api_key, "global-secret");
});

test("custom mode overrides the global model and keeps its key when left blank", async (t) => {
  const f = await fixture(t);
  const view = await f.sync.update({
    mode: "custom",
    baseUrl: "https://custom.test/v1/",
    model: "custom-model",
    apiKey: "custom-secret",
  });
  assert.equal(view.mode, "custom");
  assert.deepEqual(view.active, {
    baseUrl: "https://custom.test/v1",
    model: "custom-model",
    source: "custom",
  });
  assert.equal(view.custom.hasKey, true);
  assert.deepEqual(f.requests.at(-1)?.body, {
    base_url: "https://custom.test/v1",
    model: "custom-model",
    api_key: "custom-secret",
  });
  const again = await f.sync.update({ mode: "custom", baseUrl: "https://custom.test/v1", model: "custom-2" });
  assert.equal(again.custom.hasKey, true);
  assert.equal(again.active?.model, "custom-2");
  assert.equal((f.requests.at(-1)?.body as { api_key: string }).api_key, "custom-secret");
  await assert.rejects(
    () => f.sync.update({ mode: "custom", baseUrl: "not a url", model: "x" }),
    /模型服务地址/,
  );
});

test("switching back to follow restores the global model", async (t) => {
  const f = await fixture(t);
  await f.sync.update({ mode: "custom", baseUrl: "https://custom.test/v1", model: "custom-model", apiKey: "k" });
  const view = await f.sync.update({ mode: "follow" });
  assert.equal(view.mode, "follow");
  assert.equal(view.active?.source, "follow");
  assert.equal(view.active?.model, globalModel.model);
  assert.equal((f.requests.at(-1)?.body as { api_key: string }).api_key, globalModel.apiKey);
});

test("reports when the global model cannot drive MiniSkydive", async (t) => {
  const f = await fixture(t);
  const sync = new SkydiveModelSync({
    store: f.store,
    home: f.home,
    primaryConnection: async () => ({ ...globalModel, api: "anthropic-messages" }),
    defaultsWriter: async () => undefined,
  });
  const view = await sync.view();
  assert.equal(view.status?.ok, false);
  assert.match(view.status?.message ?? "", /Chat Completions/);
  assert.equal(view.active, null);
});

test("probe lists upstream models with the saved key only when the address matches", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "livingbot-skydive-probe-"));
  const store = new WorkbenchStore(":memory:");
  t.after(() => store.close());
  const seen: Record<string, unknown>[] = [];
  const sync = new SkydiveModelSync({
    store,
    home,
    listModels: async (input) => {
      seen.push(input);
      return { models: ["vision-a", "vision-b"] };
    },
  });
  await sync.update({
    mode: "custom",
    baseUrl: "https://upstream.test/v1/",
    model: "vision-a",
    apiKey: "upstream-secret",
  });
  const result = await sync.probeModels({ baseUrl: "https://upstream.test/v1" });
  assert.deepEqual(result, { models: ["vision-a", "vision-b"] });
  assert.deepEqual(seen[0], {
    baseUrl: "https://upstream.test/v1",
    api: "openai-completions",
    apiKey: "upstream-secret",
  });
  await assert.rejects(() => sync.probeModels({ baseUrl: "https://other.test/v1" }), /API 密钥/);
  await assert.rejects(() => sync.probeModels({ baseUrl: "not-a-url" }), /模型服务地址/);
  await sync.probeModels({ baseUrl: "https://other.test/v1", apiKey: "typed-key" });
  assert.equal(seen[1]?.apiKey, "typed-key");
});
