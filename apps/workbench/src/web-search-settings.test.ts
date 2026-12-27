import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { WorkbenchStore as Store } from "../../../packages/workbench/src/store.ts";
import type { KernelControl } from "../../../packages/workbench/src/service.ts";
import { WebSearchSettings } from "./web-search-settings.ts";

type Config = Record<string, any>;

/** merge-patch semantics the kernel applies: `null` removes the key. */
function mergePatch(target: Config, patch: Config): Config {
  const next: Config = structuredClone(target ?? {});
  const walk = (into: Config, from: Config) => {
    for (const [key, value] of Object.entries(from)) {
      if (value === null) delete into[key];
      else if (Array.isArray(value)) into[key] = structuredClone(value);
      else if (value && typeof value === "object") {
        if (!into[key] || typeof into[key] !== "object") into[key] = {};
        walk(into[key], value as Config);
      } else into[key] = value;
    }
  };
  walk(next, patch);
  return next;
}

function redact(config: Config): Config {
  const next = structuredClone(config);
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === "object") walk(value);
      else if (key === "apiKey" && typeof value === "string" && value) node[key] = "__OPENCLAW_REDACTED__";
    }
  };
  walk(next);
  return next;
}

type Step = { step?: any; done?: boolean; status?: string; error?: string; signIn?: boolean; pause?: number };

class FakeKernel {
  generation = 1;
  phase = "ready";
  config: Config;
  hash = 1;
  requests: { method: string; params: any }[] = [];
  steps: Step[] = [];
  installed = new Set<string>(["xai", "minimax"]);
  signedIn = false;
  private disk: string;

  constructor(disk: string, initial: Config = {}) {
    this.disk = disk;
    this.config = structuredClone(initial);
  }

  async writeDisk(): Promise<void> {
    await writeFile(this.disk, JSON.stringify(this.config, null, 2), "utf8");
  }

  async request<T>(method: string, params: any): Promise<T> {
    this.requests.push({ method, params: structuredClone(params ?? {}) });
    if (method === "config.get") return { hash: `rev-${this.hash}`, config: redact(this.config) } as T;
    if (method === "config.patch") {
      if (params.baseHash !== `rev-${this.hash}`) throw new Error("config changed since last read");
      this.config = mergePatch(this.config, JSON.parse(params.raw));
      this.hash++;
      await this.writeDisk();
      return { ok: true } as T;
    }
    if (method === "plugins.list") {
      return {
        plugins: ["xai", "minimax", "deepseek", "moonshot"].map((id) => ({
          id,
          installed: this.installed.has(id),
          enabled: this.installed.has(id),
          state: this.installed.has(id) ? "enabled" : "absent",
        })),
      } as T;
    }
    if (method === "plugins.install") {
      const id = String(params.spec).includes("moonshot") ? "moonshot" : "deepseek";
      this.installed.add(id);
      this.config.plugins ??= {};
      this.config.plugins.entries ??= {};
      this.config.plugins.entries[id] ??= { enabled: true };
      await this.writeDisk();
      return { ok: true } as T;
    }
    if (method === "plugins.setEnabled") {
      this.installed.add(params.pluginId);
      return { ok: true } as T;
    }
    if (method === "models.authStatus") {
      return {
        ts: Date.now(),
        providers: this.signedIn
          ? [
              {
                provider: "xai",
                authProvider: "xai",
                status: "ok",
                profiles: [{ profileId: "xai:default", type: "oauth", status: "ok", email: "tester@example.com" }],
              },
            ]
          : [],
      } as T;
    }
    if (method === "models.authLogin") return { sessionId: params.sessionId, done: false, status: "running" } as T;
    if (method === "models.authLogout") {
      this.signedIn = false;
      return { provider: "xai", removedProfiles: ["xai:default"], abortedRunIds: [] } as T;
    }
    if (method === "wizard.next") {
      const next = this.steps.shift();
      if (!next) return { done: true, status: "done" } as T;
      if (next.pause) await new Promise((resolve) => setTimeout(resolve, next.pause));
      if (next.signIn) this.signedIn = true;
      const { signIn: _ignored, pause: _pause, ...rest } = next;
      return rest as T;
    }
    if (method === "wizard.cancel") return { status: "cancelled" } as T;
    throw new Error(`Unexpected method ${method}`);
  }
}

async function fixture(initial: Config = {}) {
  const dir = await mkdtemp(join(tmpdir(), "livingbot-web-search-"));
  const disk = join(dir, "kernel-config.json");
  const kernel = new FakeKernel(disk, initial);
  await kernel.writeDisk();
  const store = new Store(join(dir, "workbench.sqlite"));
  const settings = new WebSearchSettings(
    { kernel: kernel as unknown as KernelControl, store },
    { kernelConfigPath: disk },
  );
  return { kernel, store, settings, dir };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

test("defaults: nothing configured, composer chip hidden, automatic mode", async () => {
  const { settings } = await fixture();
  const view = await settings.read();
  assert.equal(view.showInComposer, false);
  assert.equal(view.mode, "auto");
  assert.equal(view.pinnedProvider, null);
  assert.equal(view.configured, false);
  assert.deepEqual(
    view.providers.map((provider) => [provider.id, provider.enabled, provider.order]),
    [
      ["minimax", false, 15],
      ["grok", false, 30],
      ["kimi", false, 40],
      ["deepseek", false, 80],
    ],
  );
  assert.deepEqual(view.xaiLogin, { status: "idle" });
});

test("a key written from the settings page lands in the kernel config and can be switched off and back on", async () => {
  const { kernel, store, settings } = await fixture();
  const saved = await settings.save({ providers: { grok: { apiKey: "xai-test-key-1234" } } });
  assert.equal(kernel.config.plugins.entries.xai.config.webSearch.apiKey, "xai-test-key-1234");
  const grok = saved.providers.find((provider) => provider.id === "grok")!;
  assert.equal(grok.enabled, true);
  assert.equal(grok.hasKey, true);
  assert.equal(grok.keyHint, "••••1234");
  assert.equal(saved.configured, true);

  // Turning the switch off removes the credential from the kernel but keeps it in our private stash.
  const off = await settings.save({ providers: { grok: { enabled: false } } });
  assert.equal(kernel.config.plugins.entries.xai?.config?.webSearch?.apiKey, undefined);
  const offGrok = off.providers.find((provider) => provider.id === "grok")!;
  assert.equal(offGrok.enabled, false);
  assert.equal(offGrok.hasKey, true);
  assert.equal(offGrok.keyHint, "••••1234");
  assert.equal(off.configured, false);
  const stored = store.get<{ disabledKeys: Record<string, string> }>("webSearch", "web-search");
  assert.equal(stored?.disabledKeys.grok, "xai-test-key-1234");

  // Turning it back on restores the stored key without the owner retyping it.
  const on = await settings.save({ providers: { grok: { enabled: true } } });
  assert.equal(kernel.config.plugins.entries.xai.config.webSearch.apiKey, "xai-test-key-1234");
  assert.equal(on.providers.find((provider) => provider.id === "grok")!.enabled, true);
});

test("DeepSeek installs its plugin before the key is written and Kimi maps region to its base URL", async () => {
  const { kernel, settings } = await fixture();
  const view = await settings.save({
    providers: {
      deepseek: { apiKey: "ds-test-key-9876" },
      kimi: { enabled: true, apiKey: "kimi-test-key-5555", region: "cn" },
    },
  });
  const installs = kernel.requests.filter((call) => call.method === "plugins.install").map((call) => call.params.spec);
  assert.deepEqual(installs.sort(), [
    "@openclaw/deepseek-provider@2026.11.5",
    "@openclaw/moonshot-provider@2026.11.5",
  ]);
  assert.equal(kernel.config.plugins.entries.deepseek.config.webSearch.apiKey, "ds-test-key-9876");
  assert.equal(kernel.config.plugins.entries.moonshot.config.webSearch.baseUrl, "https://api.moonshot.cn/v1");
  const kimi = view.providers.find((provider) => provider.id === "kimi")!;
  assert.equal(kimi.region, "cn");
  assert.equal(kimi.enabled, true);
  assert.equal(view.providers.find((provider) => provider.id === "deepseek")!.enabled, true);

  const switched = await settings.save({ providers: { kimi: { region: "global" } } });
  assert.equal(kernel.config.plugins.entries.moonshot.config.webSearch.baseUrl, "https://api.moonshot.ai/v1");
  assert.equal(switched.providers.find((provider) => provider.id === "kimi")!.region, "global");
});

test("pinned mode writes the kernel provider id, automatic mode removes it, and unconfigured pins are refused", async () => {
  const { kernel, settings } = await fixture();
  await settings.save({ providers: { kimi: { apiKey: "kimi-test-key-5555" } } });
  const pinned = await settings.save({ mode: "pinned", pinnedProvider: "kimi" });
  assert.equal(kernel.config.tools.web.search.provider, "kimi");
  assert.equal(pinned.mode, "pinned");
  assert.equal(pinned.pinnedProvider, "kimi");

  const auto = await settings.save({ mode: "auto" });
  assert.equal(kernel.config.tools.web.search?.provider, undefined);
  assert.equal(auto.mode, "auto");

  await assert.rejects(settings.save({ mode: "pinned", pinnedProvider: "deepseek" }), /请先启用 DeepSeek/);
});

test("composer visibility is a workbench preference and never touches the kernel config", async () => {
  const { kernel, settings } = await fixture();
  const before = kernel.requests.filter((call) => call.method === "config.patch").length;
  const view = await settings.save({ showInComposer: true });
  assert.equal(view.showInComposer, true);
  assert.equal(kernel.requests.filter((call) => call.method === "config.patch").length, before);
  const back = await settings.save({ showInComposer: false });
  assert.equal(back.showInComposer, false);
});

test("clearing a key forgets the stash too", async () => {
  const { kernel, settings } = await fixture();
  await settings.save({ providers: { minimax: { apiKey: "mm-test-key-0000" } } });
  await settings.save({ providers: { minimax: { enabled: false } } });
  const cleared = await settings.save({
    providers: { minimax: { clearKey: true, enabled: false } },
  });
  assert.equal(kernel.config.plugins.entries.minimax?.config?.webSearch?.apiKey, undefined);
  const minimax = cleared.providers.find((provider) => provider.id === "minimax")!;
  assert.equal(minimax.hasKey, false);
  assert.equal(minimax.keyHint, undefined);
});

test("xAI device-code sign-in streams the code and URL and then marks Grok enabled", async () => {
  const { kernel, settings } = await fixture();
  kernel.steps = [
    { step: { type: "progress", message: "Starting xAI OAuth..." } },
    {
      pause: 60,
      step: {
        type: "progress",
        externalUrl: "https://accounts.x.ai/sign-in?code=ABC-123",
        deviceCode: { code: "ABC-123", expiresInMinutes: 5 },
        message: "Enter this one-time code on the sign-in page.",
      },
    },
    { pause: 100, step: { type: "progress", message: "Waiting for xAI device authorization..." } },
    { signIn: true, done: true, status: "done" },
  ];
  await settings.startXaiLogin();
  const login = kernel.requests.find((call) => call.method === "models.authLogin")!;
  assert.equal(login.params.authChoice, "xai/xai-oauth");
  assert.equal(login.params.agentId, "system-super-admin");

  // While the wizard waits for the person to approve in the browser, the code and URL are visible.
  let waiting = await settings.read();
  for (let attempt = 0; attempt < 40 && !waiting.xaiLogin.code; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    waiting = await settings.read();
  }
  assert.equal(waiting.xaiLogin.status, "waiting");
  assert.equal(waiting.xaiLogin.code, "ABC-123");
  assert.equal(waiting.xaiLogin.url, "https://accounts.x.ai/sign-in?code=ABC-123");
  assert.equal(waiting.xaiLogin.expiresInMinutes, 5);

  let view = waiting;
  for (let attempt = 0; attempt < 60 && view.xaiLogin.status !== "complete"; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    view = await settings.read();
  }
  assert.equal(view.xaiLogin.status, "complete");
  const grok = view.providers.find((provider) => provider.id === "grok")!;
  assert.equal(grok.enabled, true);
  assert.equal(grok.hasKey, false);
  assert.equal(grok.oauth?.signedIn, true);
  assert.equal(grok.oauth?.email, "tester@example.com");

  // OAuth is a credential for the kernel: switching the provider off requires signing out first.
  await assert.rejects(settings.save({ providers: { grok: { enabled: false } } }), /退出登录/);
  const out = await settings.logoutXai();
  assert.equal(out.providers.find((provider) => provider.id === "grok")!.enabled, false);
  assert.equal(out.providers.find((provider) => provider.id === "grok")!.oauth?.signedIn, false);
});

test("a failed xAI sign-in reports one readable sentence", async () => {
  const { kernel, settings } = await fixture();
  kernel.steps = [{ done: true, status: "error", error: "xAI device authorization timed out" }];
  await settings.startXaiLogin();
  await settle();
  const view = await settings.read();
  assert.equal(view.xaiLogin.status, "failed");
  assert.equal(view.xaiLogin.error, "连接 xAI 登录服务超时，请检查网络后重试");
});
