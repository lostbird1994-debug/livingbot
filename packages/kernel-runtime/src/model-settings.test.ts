import assert from "node:assert/strict";
import test from "node:test";
import type { GatewayRequests } from "./contracts.ts";
import { OpenClawModelSettings } from "./model-settings.ts";

function fixture(fail = false, modelInput?: ("text" | "image")[], fetcher?: typeof fetch) {
  const patches: Record<string, unknown>[] = [];
  const config: Record<string, unknown> = {
    agents: { defaults: { model: { primary: "local/example/model" } } },
    models: {
      providers: {
        local: {
          baseUrl: "http://127.0.0.1:9000/v1",
          api: "openai-completions",
          apiKey: "synthetic-secret",
          models: [{ id: "example/model", input: modelInput }],
        },
      },
    },
  };
  const gateway: GatewayRequests = {
    async request<T>(method: string, params: Record<string, unknown>) {
      if (method === "config.get")
        return { hash: "revision", config: structuredClone(config) } as T;
      patches.push(params);
      if (fail) throw new Error("invalid synthetic-secret");
      const patch = JSON.parse(params.raw as string);
      // Native replacePaths replaces objects too, including an explicitly empty header set.
      for (const path of (params.replacePaths as string[] | undefined) ?? []) {
        const keys = path.split(".");
        let target = config;
        let source = patch;
        for (const key of keys.slice(0, -1)) {
          target[key] ??= {};
          target = target[key] as Record<string, unknown>;
          source = source[key];
        }
        target[keys.at(-1)!] = source[keys.at(-1)!];
      }
      merge(config, patch);
      return {} as T;
    },
  };
  return { settings: new OpenClawModelSettings(gateway, fetcher), patches, config };
}
function merge(target: Record<string, unknown>, patch: Record<string, unknown>) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete target[key];
    else if (value && typeof value === "object" && !Array.isArray(value)) {
      const old = target[key];
      const child =
        old && typeof old === "object" && !Array.isArray(old)
          ? (old as Record<string, unknown>)
          : {};
      target[key] = child;
      merge(child, value as Record<string, unknown>);
    } else target[key] = value;
  }
}
const input = {
  id: "local",
  model: "new-model",
  api: "openai-responses",
  baseUrl: "http://127.0.0.1:9000/v1",
};
test("model summary omits credentials and preserves model slashes", async () => {
  const { settings } = fixture();
  const value = await settings.read();
  assert.equal(value.model, "example/model");
  assert.equal(value.hasKey, true);
  assert.deepEqual(value.input, ["text"]);
  assert.ok(!JSON.stringify(value).includes("synthetic-secret"));
});
test("image input is configured explicitly and retained when an older client edits the same model", async () => {
  const { settings, patches } = fixture(false, ["text", "image"]);
  assert.deepEqual((await settings.read()).input, ["text", "image"]);
  const retained = await settings.save({ ...input, model: "example/model" });
  assert.deepEqual(retained.input, ["text", "image"]);
  assert.deepEqual(JSON.parse(patches[0].raw as string).models.providers.local.models[0].input, [
    "text",
    "image",
  ]);
  const textOnly = await settings.save({ ...input, input: ["text"] });
  assert.deepEqual(textOnly.input, ["text"]);
  assert.deepEqual(JSON.parse(patches[1].raw as string).models.providers.local.models[1].input, [
    "text",
  ]);
  const enabled = await settings.save({ ...input, input: ["text", "image"] });
  assert.deepEqual(enabled.input, ["text", "image"]);
  for (const invalid of [null, [], ["image"], ["text", "video"], ["text", "text"], "image"]) {
    await assert.rejects(settings.save({ ...input, input: invalid }), /输入类型/);
  }
  assert.equal(patches.length, 3);
});
test("saving retains a stored key and other models and uses config revision", async () => {
  const { settings, patches } = fixture();
  const saved = await settings.save(input);
  assert.equal(saved.hasKey, true);
  assert.equal(patches[0].baseHash, "revision");
  assert.deepEqual(patches[0].replacePaths, ["models.providers.local.models"]);
  const patch = JSON.parse(patches[0].raw as string);
  assert.equal(patch.agents.defaults.model.primary, "local/new-model");
  assert.equal(patch.models.providers.local.apiKey, undefined);
  assert.equal(patch.models.providers.local.models.length, 2);
  assert.equal(saved.contextWindow, 128000);
  assert.equal(saved.maxTokens, 32000);
});
test("new key reaches native config but never the returned value or error", async () => {
  const { settings, patches } = fixture();
  assert.ok(
    !JSON.stringify(await settings.save({ ...input, apiKey: "new-secret" })).includes("new-secret"),
  );
  assert.equal(JSON.parse(patches[0].raw as string).models.providers.local.apiKey, "new-secret");
  await assert.rejects(
    fixture(true).settings.save(input),
    (error: Error) => !error.message.includes("synthetic-secret"),
  );
});
test("invalid configuration never reaches native writes", async () => {
  const { settings, patches } = fixture();
  for (const change of [
    { id: "__proto__" },
    { api: "unknown" },
    { model: "" },
    { baseUrl: "file:///tmp/config" },
    { baseUrl: "https://user:secret@example.invalid" },
    { baseUrl: "https://example.invalid?apiKey=secret" },
    { apiKey: "bad\nkey" },
  ]) {
    await assert.rejects(settings.save({ ...input, ...change }));
  }
  assert.equal(patches.length, 0);
});

test("advanced settings roundtrip, omit secrets, preserve native metadata and support clearing", async () => {
  const { settings, patches, config } = fixture();
  merge(config, {
    models: {
      providers: {
        local: {
          timeoutSeconds: 90,
          headers: { "X-Old": "old-header-secret" },
          models: [
            {
              id: "example/model",
              input: ["text", "image", "audio"],
              contextWindow: 200000,
              maxTokens: 45000,
              mediaInput: { image: { maxPixels: 4000000 } },
              compat: { supportsDeveloperRole: false },
              cost: { input: 1, output: 2 },
            },
          ],
        },
      },
    },
    agents: {
      defaults: {
        models: {
          "local/example/model": {
            alias: "Existing",
            params: { temperature: 0.3, thinking: "low" },
          },
        },
      },
    },
  });
  const edit = { ...input, model: "example/model" };
  const advanced = await settings.save({
    ...edit,
    headers: { "X-New": "new-header-secret" },
    reasoning: true,
    thinkingLevel: "high",
    contextWindow: 256000,
    maxTokens: 64000,
  });
  assert.equal(advanced.reasoning, true);
  assert.equal(advanced.thinkingLevel, "high");
  assert.equal(advanced.contextWindow, 256000);
  assert.equal(advanced.maxTokens, 64000);
  assert.deepEqual(advanced.headerNames, ["X-New"]);
  assert.ok(!JSON.stringify(advanced).includes("header-secret"));
  const retained = await settings.save(edit);
  assert.deepEqual(retained, advanced);
  const data = config as any;
  const row = data.models.providers.local.models[0];
  assert.deepEqual(row.input, ["text", "image", "audio"]);
  assert.deepEqual(row.mediaInput, { image: { maxPixels: 4000000 } });
  assert.deepEqual(row.cost, { input: 1, output: 2 });
  assert.equal(data.models.providers.local.timeoutSeconds, 90);
  assert.deepEqual(data.agents.defaults.models["local/example/model"], {
    alias: "Existing",
    params: { temperature: 0.3, thinking: "high" },
  });
  assert.ok(!Object.hasOwn(JSON.parse(patches[1].raw as string).models.providers.local, "headers"));
  const cleared = await settings.save({
    ...edit,
    headers: {},
    thinkingLevel: null,
    reasoning: false,
    maxTokens: null,
  });
  assert.deepEqual(cleared.headerNames, []);
  assert.equal(cleared.thinkingLevel, null);
  assert.equal(cleared.reasoning, false);
  assert.equal(cleared.maxTokens, 32000);
  assert.equal(data.agents.defaults.models["local/example/model"].params.temperature, 0.3);
});

test("advanced validation and endpoint secret guards run before any native write", async () => {
  const { settings, patches, config } = fixture();
  merge(config, { models: { providers: { local: { headers: { "X-Key": "header-secret" } } } } });
  for (const change of [
    { headers: { Authorization: "secret" } },
    { headers: { "X-Key": "bad\nsecret" } },
    { headers: { "X-Key": "one", "x-key": "two" } },
    { reasoning: "true" },
    { thinkingLevel: "unknown" },
    { contextWindow: 32000, maxTokens: 32000 },
    { maxTokens: 0 },
    { contextWindow: null },
    { maxTokens: "64000" },
    { baseUrl: "https://example.invalid/v1" },
    { baseUrl: "https://example.invalid/v1", apiKey: "replacement" },
  ])
    await assert.rejects(settings.save({ ...input, ...change }));
  assert.equal(patches.length, 0);
  await settings.save({
    ...input,
    baseUrl: "https://example.invalid/v1",
    apiKey: "replacement",
    headers: {},
  });
});

test("readback mismatch cannot return an optimistic success", async () => {
  const { config } = fixture();
  const gateway: GatewayRequests = {
    async request<T>(method: string) {
      return (method === "config.get" ? { hash: "revision", config } : {}) as T;
    },
  };
  await assert.rejects(new OpenClawModelSettings(gateway).save(input), /尚未确认保存/);
});

test("declared efforts constrain settings, select a legal default, and survive reopening", async () => {
  let reads = 0;
  const { settings, patches } = fixture(false, undefined, async () => {
    reads++;
    return Response.json({
      data: [
        {
          id: "new-model",
          effort: {
            supported_levels: ["low", "high", "xhigh"],
            default_level: "high",
          },
          context_window: 256000,
          max_output_tokens: 64000,
        },
      ],
    });
  });
  const saved = await settings.save({
    ...input,
    reasoning: true,
    thinkingLevel: null,
    discover: true,
  });
  assert.equal(saved.thinkingLevel, "high");
  assert.deepEqual(saved.thinkingLevels, ["low", "high", "xhigh"]);
  assert.equal(saved.contextWindow, 128000);
  assert.equal(saved.maxTokens, 32000);
  assert.deepEqual(await settings.read(), saved);
  assert.equal(reads, 1);
  const row = JSON.parse(patches[0].raw as string).models.providers.local.models[1];
  assert.equal(row.thinkingLevelMap.medium, null);
  assert.equal(row.compat.thinkingFormat, undefined);
  await assert.rejects(settings.save({ ...input, thinkingLevel: "medium" }), /服务不支持/);
  assert.equal(patches.length, 1);
  await settings.save({ ...input, maxTokens: 16000 });
  assert.deepEqual((await settings.read()).thinkingLevels, saved.thinkingLevels);
});

test("unknown metadata and unavailable discovery never overwrite retained compatibility or leak secrets", async () => {
  const { settings, config } = fixture(false, undefined, async () => {
    throw new Error("synthetic-secret");
  });
  const provider = (config.models as any).providers.local;
  provider.models[0].compat = {
    thinkingFormat: "deepseek",
    supportedReasoningEfforts: ["low", "high"],
  };
  const saved = await settings.save({
    ...input,
    model: "example/model",
    api: "openai-completions",
    discover: true,
  });
  assert.deepEqual(saved.thinkingLevels, ["low", "high"]);
  assert.equal(provider.models[0].compat.thinkingFormat, "deepseek");
  await assert.rejects(
    settings.discover(),
    (error: Error) => !error.message.includes("synthetic-secret"),
  );
  await settings.save({
    ...input,
    model: "example/model",
    api: "openai-completions",
    baseUrl: "https://other.invalid/v1",
    apiKey: "replacement",
  });
  assert.equal((await settings.read()).thinkingLevels, undefined);
  assert.equal(provider.models[0].compat, undefined);
});

test("unknown compatible model default defers effort to the server instead of injecting medium", async () => {
  const { settings, patches } = fixture(false, undefined, async () =>
    Response.json({
      data: [{ id: "new-model", object: "model" }],
    }),
  );
  const saved = await settings.save({
    ...input,
    reasoning: true,
    thinkingLevel: null,
    discover: true,
  });
  assert.deepEqual(saved.thinkingLevels, []);
  const row = JSON.parse(patches[0].raw as string).models.providers.local.models[1];
  assert.equal(row.compat.supportsReasoningEffort, false);
  assert.equal(row.compat.thinkingFormat, undefined);
});

test("ordered model chain saves primary and fallbacks in order and preserves keys across reorders", async () => {
  const { settings, config } = fixture();
  const saved = await settings.saveChain({
    models: [
      {
        model: "primary-model",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:9000/v1",
        apiKey: "primary-secret",
      },
      {
        model: "backup-model",
        api: "openai-responses",
        baseUrl: "http://127.0.0.1:9100/v1",
        apiKey: "backup-secret",
      },
      {
        id: "local-9",
        model: "third-model",
        api: "anthropic-messages",
        baseUrl: "http://127.0.0.1:9200/v1",
      },
    ],
  });
  assert.equal(saved.configured, true);
  assert.deepEqual(
    saved.models?.map((entry) => [entry.id, entry.model, entry.baseUrl, entry.api, entry.hasKey]),
    [
      ["local-2", "primary-model", "http://127.0.0.1:9000/v1", "openai-completions", true],
      ["local-3", "backup-model", "http://127.0.0.1:9100/v1", "openai-responses", true],
      ["local-9", "third-model", "http://127.0.0.1:9200/v1", "anthropic-messages", false],
    ],
  );
  assert.equal(saved.model, "primary-model");
  assert.ok(!JSON.stringify(saved).includes("secret"));
  const data = config as any;
  assert.deepEqual(data.agents.defaults.model, {
    primary: "local-2/primary-model",
    fallbacks: ["local-3/backup-model", "local-9/third-model"],
  });

  // Reordering and removal keeps the stored credentials of entries kept by id.
  const reordered = await settings.saveChain({
    models: [
      {
        id: "local-3",
        model: "backup-model",
        api: "openai-responses",
        baseUrl: "http://127.0.0.1:9100/v1",
      },
      {
        id: "local-9",
        model: "third-model",
        api: "anthropic-messages",
        baseUrl: "http://127.0.0.1:9200/v1",
      },
    ],
  });
  assert.deepEqual(
    reordered.models?.map((entry) => [entry.id, entry.model, entry.hasKey]),
    [
      ["local-3", "backup-model", true],
      ["local-9", "third-model", false],
    ],
  );
  assert.equal(data.models.providers["local-3"].apiKey, "backup-secret");
  assert.deepEqual(data.agents.defaults.model, {
    primary: "local-3/backup-model",
    fallbacks: ["local-9/third-model"],
  });
  assert.ok(!JSON.stringify(reordered).includes("backup-secret"));

  // Editing the primary through the single-model save keeps the fallback chain.
  await settings.save({
    id: "local-3",
    model: "backup-model",
    api: "openai-responses",
    baseUrl: "http://127.0.0.1:9100/v1",
  });
  assert.deepEqual(data.agents.defaults.model, {
    primary: "local-3/backup-model",
    fallbacks: ["local-9/third-model"],
  });
});

test("model chain rejects invalid or duplicate entries before any native write", async () => {
  const { settings, patches } = fixture();
  for (const models of [
    [],
    [{ model: "a", api: "openai-completions", baseUrl: "file:///tmp/x" }],
    [
      { id: "local-2", model: "a", api: "openai-completions", baseUrl: "http://127.0.0.1:9000/v1" },
      { id: "local-2", model: "b", api: "openai-completions", baseUrl: "http://127.0.0.1:9000/v1" },
    ],
    [
      { id: "local-2", model: "a", api: "openai-completions", baseUrl: "http://127.0.0.1:9000/v1" },
      { id: "local-2", model: "a", api: "openai-completions", baseUrl: "http://127.0.0.1:9000/v1" },
    ],
  ]) {
    await assert.rejects(settings.saveChain({ models }));
  }
  assert.equal(patches.length, 0);
});

test("model probing lists sorted ids and reuses a stored key only for the saved endpoint", async () => {
  const calls: Array<{ url: string; headers: Headers }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    return Response.json({
      data: [{ id: "model-b" }, { id: "model-a" }, { id: "model-a" }, { name: "named-model" }],
    });
  }) as typeof fetch;
  const { settings } = fixture(false, undefined, fetcher);
  const listed = await settings.listModels({
    baseUrl: "http://127.0.0.1:9000/v1",
    api: "openai-completions",
    id: "local",
  });
  assert.deepEqual(listed.models, ["model-a", "model-b", "named-model"]);
  assert.equal(calls[0]?.url, "http://127.0.0.1:9000/v1/models");
  assert.equal(calls[0]?.headers.get("authorization"), "Bearer synthetic-secret");

  // Another endpoint never borrows the stored key.
  await settings.listModels({
    baseUrl: "http://127.0.0.1:9001/v1",
    api: "openai-completions",
    id: "local",
  });
  assert.equal(calls[1]?.headers.get("authorization"), null);

  await settings.listModels({
    baseUrl: "https://api.anthropic.com/v1",
    api: "anthropic-messages",
    apiKey: "typed-key",
  });
  assert.equal(calls[2]?.url, "https://api.anthropic.com/v1/models");
  assert.equal(calls[2]?.headers.get("x-api-key"), "typed-key");
  assert.equal(calls[2]?.headers.get("anthropic-version"), "2023-06-01");

  for (const [status, pattern] of [
    [401, /密钥被拒绝/],
    [404, /不支持模型列表探测/],
    [500, /返回 500/],
  ] as const) {
    const failing = fixture(false, undefined, (async () => new Response("{}", { status })) as typeof fetch);
    await assert.rejects(
      failing.settings.listModels({ baseUrl: "http://127.0.0.1:9000/v1" }),
      pattern,
    );
  }
  await assert.rejects(
    settings.listModels({ baseUrl: "file:///tmp/models" }),
    /请检查服务地址/,
  );
});

test("promoting a fallback declares the fallback array replacement for native config.patch", async () => {
  const config: Record<string, unknown> = {
    agents: {
      defaults: {
        model: { primary: "alpha/example", fallbacks: ["beta/example"] },
      },
    },
    models: {
      providers: {
        alpha: {
          baseUrl: "http://127.0.0.1:9000/v1",
          api: "openai-completions",
          apiKey: "synthetic-alpha",
          models: [{ id: "example" }],
        },
        beta: {
          baseUrl: "http://127.0.0.1:9100/v1",
          api: "openai-completions",
          apiKey: "synthetic-beta",
          models: [{ id: "example" }],
        },
      },
    },
  };
  const gateway: GatewayRequests = {
    async request<T>(method: string, params: Record<string, unknown>) {
      if (method === "config.get")
        return { hash: "revision", config: structuredClone(config) } as T;
      const patch = JSON.parse(params.raw as string);
      const replacePaths = params.replacePaths as string[];
      // Mirrors native config.patch: dropping an existing array entry needs replacePaths.
      const fallbackPatch = patch.agents?.defaults?.model?.fallbacks;
      const previous = (config.agents as any).defaults.model.fallbacks as string[];
      if (
        Array.isArray(fallbackPatch) &&
        previous.some((ref) => !fallbackPatch.includes(ref)) &&
        !replacePaths.includes("agents.defaults.model.fallbacks")
      ) {
        throw new Error("config.patch would remove entries from array path(s)");
      }
      merge(config, patch);
      return {} as T;
    },
  };
  const settings = new OpenClawModelSettings(gateway);
  const saved = await settings.saveChain({
    models: [
      {
        id: "beta",
        model: "example",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:9100/v1",
      },
      {
        id: "alpha",
        model: "example",
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:9000/v1",
      },
    ],
  });
  assert.deepEqual(
    saved.models?.map((entry) => entry.id),
    ["beta", "alpha"],
  );
  assert.deepEqual((config.agents as any).defaults.model, {
    primary: "beta/example",
    fallbacks: ["alpha/example"],
  });
});

test("layered model overrides point a Bot at its group model and restore the global default", async () => {
  const { settings, patches, config } = fixture();
  const root = config as any;
  root.agents.entries = {
    "bot-a": { identity: { name: "A" } },
    "bot-b": { model: "local/legacy" },
  };
  root.models.providers.local.models.push({ id: "other/model" });
  await settings.syncAgentModels([
    { agentId: "bot-a", ref: "local/other/model", thinking: "high" },
    { agentId: "bot-b", ref: null },
    { agentId: "missing", ref: "local/other/model" },
  ]);
  assert.equal(patches.length, 1);
  assert.equal(patches[0]!.baseHash, "revision");
  const patch = JSON.parse(patches[0]!.raw as string);
  assert.deepEqual(patch, {
    agents: {
      entries: {
        "bot-a": {
          model: "local/other/model",
          models: { "local/other/model": { params: { thinking: "high" } } },
        },
        "bot-b": { model: "local/example/model" },
      },
    },
  });
  assert.equal(root.agents.entries.missing, undefined);
  // Re-applying the same choices is a no-op.
  await settings.syncAgentModels([
    { agentId: "bot-a", ref: "local/other/model", thinking: "high" },
    { agentId: "bot-b", ref: null },
  ]);
  assert.equal(patches.length, 1);
  // Removing the override follows the global default again.
  await settings.syncAgentModels([{ agentId: "bot-a", ref: null }]);
  assert.equal(patches.length, 2);
  assert.equal(JSON.parse(patches[1]!.raw as string).agents.entries["bot-a"].model, "local/example/model");
});
