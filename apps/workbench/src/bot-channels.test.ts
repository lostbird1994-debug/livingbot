import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Bot } from "../../../packages/workbench/src/contracts.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { BotChannels, botAccountId, deferUnusedChannels, humanizeChannelError } from "./bot-channels.ts";

type Config = Record<string, any>;

function mergePatch(target: Config, patch: Config, replacePaths: string[] = []): Config {
  const next: Config = structuredClone(target ?? {});
  const walk = (into: Config, from: Config, prefix: string) => {
    for (const [key, value] of Object.entries(from)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value === null) {
        delete into[key];
      } else if (Array.isArray(value)) {
        into[key] = structuredClone(value);
      } else if (value && typeof value === "object") {
        if (!into[key] || typeof into[key] !== "object") into[key] = {};
        walk(into[key], value as Config, path);
      } else {
        into[key] = value;
      }
    }
  };
  walk(next, patch, "");
  void replacePaths;
  return next;
}

type FakeOptions = {
  initialConfig?: Config;
  channelsStatus?: unknown;
  failPatchOnce?: string;
  /** Mimics config.patch landing on disk and then timing out while the channel reload is deferred. */
  timeoutAfterApplyOnce?: boolean;
  /** Mimics config.get hiding secrets behind the kernel's redaction marker. */
  redactSecrets?: boolean;
};

function redact(config: Config): Config {
  const next = structuredClone(config);
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === "object") walk(value);
      else if (/secret/i.test(key) && typeof value === "string" && value) node[key] = "__OPENCLAW_REDACTED__";
    }
  };
  walk(next);
  return next;
}

class FakeKernel {
  generation = 1;
  phase = "ready";
  config: Config;
  hash = 1;
  patchCalls: { params: any }[] = [];
  requests: { method: string; params: any }[] = [];
  rpc: Record<string, (params: any) => unknown> = {};
  private failPatchOnce?: string;
  private timeoutAfterApplyOnce: boolean;
  private redactSecrets: boolean;

  constructor(options: FakeOptions = {}) {
    this.config = structuredClone(options.initialConfig ?? {});
    this.failPatchOnce = options.failPatchOnce;
    this.timeoutAfterApplyOnce = options.timeoutAfterApplyOnce === true;
    this.redactSecrets = options.redactSecrets === true;
    this.rpc["plugins.list"] = () => ({
      plugins: [
        { id: "feishu", installed: true, enabled: true, state: "enabled" },
        { id: "wecom-openclaw-plugin", installed: true, enabled: true, state: "enabled" },
        { id: "openclaw-weixin", installed: true, enabled: true, state: "enabled" },
        { id: "openclaw-qqbot", installed: true, enabled: true, state: "enabled" },
      ],
    });
    this.rpc["channels.status"] = () => options.channelsStatus ?? {};
    this.rpc["config.get"] = () => ({
      hash: `h${this.hash}`,
      config: this.redactSecrets ? redact(this.config) : structuredClone(this.config),
    });
    this.rpc["config.patch"] = (params: any) => {
      if (this.failPatchOnce) {
        const message = this.failPatchOnce;
        this.failPatchOnce = undefined;
        throw new Error(message);
      }
      assert.equal(params.baseHash, `h${this.hash}`, "baseHash must match the latest get");
      const raw = JSON.parse(params.raw) as Config;
      if (Array.isArray(raw.bindings) && !params.replacePaths?.includes("bindings"))
        throw new Error("array replace requires replacePaths");
      this.config = mergePatch(this.config, raw, params.replacePaths);
      this.hash += 1;
      this.patchCalls.push({ params });
      if (this.timeoutAfterApplyOnce) {
        this.timeoutAfterApplyOnce = false;
        throw new Error("gateway request timeout for config.patch");
      }
      return { ok: true };
    };
  }

  async request<T>(method: string, params: any): Promise<T> {
    this.requests.push({ method, params });
    const handler = this.rpc[method];
    if (handler) return (await handler(params)) as T;
    if (method === "channels.start") return { ok: true } as T;
    throw new Error(`unexpected method ${method}`);
  }
  async send() {
    return { runId: "run", status: "started" };
  }
  async recoverHistory() {
    return { messages: [] };
  }
  async abort() {
    return { aborted: true };
  }
  on() {}
  off() {}
}

function setup(options: FakeOptions = {}) {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example Bot", agentId: "agent-example" });
  const kernel = new FakeKernel(options);
  const service = { store, kernel } as unknown as WorkbenchService;
  const channels = new BotChannels(service, { stateDir: tempStateDir });
  return { store, bot, kernel, channels };
}

let tempStateDir = "/tmp/livingbot-bot-channels-test";
test.before(async () => {
  tempStateDir = await mkdtemp(join(tmpdir(), "bot-channels-"));
});

function accountIdOf(bot: Bot) {
  return botAccountId(bot.id);
}

test("cards: four channels disconnected when nothing is configured", async () => {
  const { bot, channels } = setup();
  const cards = await channels.cards(bot.id);
  assert.deepEqual(
    cards.map((card) => [card.channel, card.status]),
    [
      ["feishu", "disconnected"],
      ["wecom", "disconnected"],
      ["openclaw-weixin", "disconnected"],
      ["qqbot", "disconnected"],
    ],
  );
});

test("cards: connected online with last activity, offline, and error states", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Bot A", agentId: "agent-a" });
  const accountId = accountIdOf(bot);
  const kernel = new FakeKernel({
    initialConfig: {
      channels: {
        feishu: { enabled: true, accounts: { [accountId]: { appId: "cli_a", appSecret: "x" } } },
        qqbot: { enabled: true, accounts: { "bot-other": { appId: "app-b", clientSecret: "y" } } },
      },
      bindings: [
        { type: "route", agentId: "agent-a", match: { channel: "feishu", accountId } },
        { type: "route", agentId: "agent-%s".replace("%s", "b"), match: { channel: "qqbot", accountId: "bot-other" } },
      ],
    },
    channelsStatus: {
      channelAccounts: {
        feishu: [
          {
            accountId,
            configured: true,
            running: true,
            lastInboundAt: 1000,
            lastOutboundAt: 2500,
            lastError: null,
          },
        ],
        qqbot: [{ accountId: "bot-other", running: false, lastError: "invalid appId" }],
      },
    },
  });
  const service = { store, kernel } as unknown as WorkbenchService;
  const channels = new BotChannels(service, { stateDir: tempStateDir });

  const cards = await channels.cards(bot.id);
  const feishu = cards.find((card) => card.channel === "feishu")!;
  assert.equal(feishu.status, "connected");
  assert.equal(feishu.running, true);
  assert.equal(feishu.lastActivityAt, 2500);
  // Another bot's binding never leaks into this bot's cards.
  assert.equal(cards.find((card) => card.channel === "qqbot")!.status, "disconnected");

  // Same account, offline
  kernel.rpc["channels.status"] = () => ({});
  const withoutRuntime = await channels.cards(bot.id);
  const offline = withoutRuntime.find((card) => card.channel === "feishu")!;
  assert.equal(offline.status, "connected");
  assert.equal(offline.running, undefined);
  assert.equal(offline.lastActivityAt, undefined);

  kernel.rpc["channels.status"] = () => ({
    channelAccounts: {
      feishu: [{ accountId, running: false, lastError: null }],
    },
  });
  const paused = (await channels.cards(bot.id)).find((card) => card.channel === "feishu")!;
  assert.equal(paused.status, "connected");
  assert.equal(paused.running, false);

  kernel.rpc["channels.status"] = () => ({
    channelAccounts: {
      feishu: [{ accountId, running: true, lastError: { message: "invalid appSecret" } }],
    },
  });
  const broken = (await channels.cards(bot.id)).find((card) => card.channel === "feishu")!;
  assert.equal(broken.status, "error");
  assert.equal(broken.error, "App Secret 不正确");
});

test("cards: missing binding and missing account are reported as repairable errors", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Bot A", agentId: "agent-a" });
  const accountId = accountIdOf(bot);
  const kernel = new FakeKernel({
    initialConfig: {
      channels: {
        feishu: { enabled: true, accounts: { [accountId]: { appId: "cli_a", appSecret: "x" } } },
        wecom: { enabled: true, accounts: { "bot-w": { botId: "w1", secret: "s" } } },
      },
      bindings: [{ type: "route", agentId: "agent-a", match: { channel: "wecom", accountId: "bot-missing" } }],
    },
  });
  const service = { store, kernel } as unknown as WorkbenchService;
  const channels = new BotChannels(service, { stateDir: tempStateDir });
  const cards = await channels.cards(bot.id);
  const feishu = cards.find((card) => card.channel === "feishu")!;
  assert.equal(feishu.status, "error");
  assert.match(feishu.error ?? "", /缺少绑定/);
  const wecom = cards.find((card) => card.channel === "wecom")!;
  assert.equal(wecom.status, "error");
  assert.match(wecom.error ?? "", /账号配置缺失/);

  // Retry restores the missing binding for the bot's own account.
  await channels.retry(bot.id, "feishu");
  const repaired = (await channels.cards(bot.id)).find((card) => card.channel === "feishu")!;
  assert.equal(repaired.status, "connected");
  assert.ok(
    (kernel.config.bindings as any[]).some(
      (binding) => binding.agentId === "agent-a" && binding.match.accountId === accountId,
    ),
  );
});

test("connectManual: writes channel defaults and a route binding, rejects duplicates", async () => {
  const { store, bot, kernel, channels } = setup({ failPatchOnce: "config changed since last load" });
  const other = store.createBot({ name: "Bot B", agentId: "agent-b" });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ code: 0, tenant_access_token: "t" }), { status: 200 })) as typeof fetch;
  try {
  await channels.connectManual(bot.id, "feishu", { appId: "cli_test", appSecret: "secret" });
  const accountId = accountIdOf(bot);
  assert.equal(kernel.config.channels.feishu.dmPolicy, "open");
  assert.deepEqual(kernel.config.channels.feishu.allowFrom, ["*"]);
  assert.equal(kernel.config.channels.feishu.groupPolicy, "open");
  assert.equal(kernel.config.channels.feishu.requireMention, true);
  assert.deepEqual(kernel.config.channels.feishu.accounts[accountId], {
    appId: "cli_test",
    appSecret: "secret",
    enabled: true,
  });
  assert.deepEqual(kernel.config.bindings, [
    { type: "route", agentId: "agent-example", match: { channel: "feishu", accountId } },
  ]);
  // First patch raced another writer; the retry succeeded with a fresh baseHash.
  assert.equal(kernel.patchCalls.length, 1);

  // A different bot cannot claim the same Feishu app.
  await assert.rejects(
    channels.connectManual(other.id, "feishu", { appId: "cli_test", appSecret: "secret" }),
    /已被其他 Bot 连接/,
  );

  // Validation
  await assert.rejects(channels.connectManual(bot.id, "wecom", { botId: "", secret: "s" }), /机器人 ID/);
  await assert.rejects(channels.connectManual(bot.id, "openclaw-weixin", {}), /扫码/);
  await assert.rejects(channels.connectManual(bot.id, "slack", {}), /不支持/);

  // WeCom bot mode uses botId + secret
  await channels.connectManual(bot.id, "wecom", { botId: "w1", secret: "s1" });
  assert.equal(kernel.config.channels.wecom.accounts[accountId].botId, "w1");
  assert.equal(kernel.config.bindings.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("connectManual: a deferred channel reload that times out still counts as connected", async () => {
  const { bot, kernel, channels } = setup({ timeoutAfterApplyOnce: true, redactSecrets: true });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ code: 0, tenant_access_token: "t" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    await channels.connectManual(bot.id, "feishu", { appId: "cli_test", appSecret: "secret" });
  } finally {
    globalThis.fetch = originalFetch;
  }
  // The write landed before the RPC timed out; it must not be retried or reported as a failure.
  assert.equal(kernel.patchCalls.length, 1);
  assert.equal(
    kernel.config.channels.feishu.accounts[accountIdOf(bot)].appSecret,
    "secret",
  );
  assert.deepEqual(kernel.config.bindings, [
    {
      type: "route",
      agentId: "agent-example",
      match: { channel: "feishu", accountId: accountIdOf(bot) },
    },
  ]);
});

test("connectManual: a timeout that did not land is retried", async () => {
  const { bot, kernel, channels } = setup({ failPatchOnce: "gateway request timeout for config.patch" });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ code: 0, tenant_access_token: "t" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    await channels.connectManual(bot.id, "feishu", { appId: "cli_test", appSecret: "secret" });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(kernel.patchCalls.length, 1);
  assert.equal(kernel.config.bindings.length, 1);
});

test("connectManual: replaces an old binding for the same bot and channel", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Bot A", agentId: "agent-a" });
  const kernel = new FakeKernel({
    initialConfig: {
      bindings: [
        { type: "route", agentId: "agent-a", match: { channel: "qqbot", accountId: "old-account" } },
        { type: "route", agentId: "agent-b", match: { channel: "qqbot", accountId: "other" } },
      ],
      channels: { qqbot: { enabled: true, accounts: { "old-account": { appId: "old", clientSecret: "z" } } } },
    },
  });
  const service = { store, kernel } as unknown as WorkbenchService;
  const channels = new BotChannels(service, { stateDir: tempStateDir });
  await channels.connectManual(bot.id, "qqbot", { appId: "new-app", appSecret: "new-secret" });
  const bindings = kernel.config.bindings as any[];
  assert.equal(bindings.length, 2);
  assert.ok(bindings.some((binding) => binding.agentId === "agent-a" && binding.match.accountId === accountIdOf(bot)));
  assert.ok(bindings.some((binding) => binding.agentId === "agent-b"));
  assert.equal(kernel.config.channels.qqbot.accounts[accountIdOf(bot)].clientSecret, "new-secret");
  assert.equal(kernel.config.channels.qqbot.dmPolicy, "open");
});

test("disconnect: removes only that channel's account and binding", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Bot A", agentId: "agent-a" });
  const accountId = accountIdOf(bot);
  const kernel = new FakeKernel({
    initialConfig: {
      channels: {
        feishu: { enabled: true, accounts: { [accountId]: { appId: "cli_a", appSecret: "x" } } },
        qqbot: { enabled: true, accounts: { [accountId]: { appId: "qq", clientSecret: "y" } } },
      },
      bindings: [
        { type: "route", agentId: "agent-a", match: { channel: "feishu", accountId } },
        { type: "route", agentId: "agent-a", match: { channel: "qqbot", accountId } },
        { type: "route", agentId: "agent-b", match: { channel: "feishu", accountId: "other" } },
      ],
    },
  });
  const service = { store, kernel } as unknown as WorkbenchService;
  const channels = new BotChannels(service, { stateDir: tempStateDir });
  await channels.disconnect(bot.id, "feishu");
  assert.deepEqual(kernel.config.channels.feishu.accounts, {});
  const remaining = kernel.config.bindings as any[];
  assert.equal(remaining.length, 2);
  assert.ok(remaining.some((binding) => binding.match.channel === "qqbot"));
  assert.ok(remaining.some((binding) => binding.agentId === "agent-b"));

  // Disconnecting everything clears the weixin state files too.
  const dir = await mkdtemp(join(tmpdir(), "bot-channels-wx-"));
  await mkdir(join(dir, "openclaw-weixin", "accounts"), { recursive: true });
  await writeFile(join(dir, "openclaw-weixin", "accounts.json"), JSON.stringify(["wx-1", "wx-2"]));
  await writeFile(join(dir, "openclaw-weixin", "accounts", "wx-1.json"), JSON.stringify({ token: "t" }));
  await writeFile(join(dir, "openclaw-weixin", "accounts", "wx-2.json"), JSON.stringify({ token: "t" }));
  kernel.rpc["plugins.list"] = () => ({ plugins: [] });
  kernel.config.bindings.push({ type: "route", agentId: "agent-a", match: { channel: "openclaw-weixin", accountId: "wx-1" } });
  const wxChannels = new BotChannels(service, { stateDir: dir });
  const before = await wxChannels.cards(bot.id);
  assert.equal(before.find((card) => card.channel === "openclaw-weixin")!.status, "connected");
  await wxChannels.disconnect(bot.id, "openclaw-weixin");
  const index = JSON.parse(await readFile(join(dir, "openclaw-weixin", "accounts.json"), "utf8"));
  assert.deepEqual(index, ["wx-2"]);
  const after = await wxChannels.cards(bot.id);
  assert.equal(after.find((card) => card.channel === "openclaw-weixin")!.status, "disconnected");
});

test("humanizeChannelError maps common kernel errors to short sentences", () => {
  assert.equal(humanizeChannelError("invalid appId: cli_x"), "App ID 不正确");
  assert.equal(humanizeChannelError("fetch failed"), "无法连接到渠道服务器，请检查网络");
  assert.equal(humanizeChannelError("x".repeat(300)).length, 160);
});

// ---- QR login flows with a stubbed fetch ---------------------------------------------------

test("loginStart: feishu renders a QR and loginWait writes the account on success", async () => {
  const { bot, kernel, channels } = setup();
  const originalFetch = globalThis.fetch;
  let polls = 0;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    assert.match(url, /accounts\.feishu\.cn\/oauth\/v1\/app\/registration/);
    const body = new URLSearchParams(String(init.body));
    if (body.get("action") === "begin") {
      return new Response(
        JSON.stringify({
          device_code: "dev-1",
          user_code: "ABCD-EFGH",
          verification_uri_complete: "https://open.feishu.cn/page/launcher?user_code=ABCD-EFGH",
          expires_in: 600,
          interval: 5,
        }),
        { status: 200 },
      );
    }
    if (body.get("action") === "poll") {
      assert.equal(body.get("device_code"), "dev-1");
      polls += 1;
      if (polls === 1) return new Response(JSON.stringify({ error: "authorization_pending" }));
      return new Response(JSON.stringify({ client_id: "cli_scanned", client_secret: "secret_scanned" }));
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  try {
    const started = await channels.loginStart(bot.id, "feishu");
    assert.match(started.qrDataUrl, /^data:image\/png;base64,/);
    assert.ok(started.expiresAt > Date.now());
    assert.equal((await channels.loginWait(bot.id, "feishu")).status, "pending");
    assert.equal((await channels.loginWait(bot.id, "feishu")).status, "done");
    assert.equal((await channels.loginWait(bot.id, "feishu")).status, "done");
    const accountId = accountIdOf(bot);
    assert.deepEqual(kernel.config.channels.feishu.accounts[accountId], {
      appId: "cli_scanned",
      appSecret: "secret_scanned",
      enabled: true,
    });
    assert.deepEqual(kernel.config.bindings, [
      { type: "route", agentId: "agent-example", match: { channel: "feishu", accountId } },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("loginStart: feishu scan records the scanner as the channel owner", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Bot A", agentId: "agent-a" });
  const kernel = new FakeKernel();
  const service = { store, kernel } as unknown as WorkbenchService;
  const recorded: [string, string, string | undefined][] = [];
  const channelOwners = {
    recordOwner: async (channel: string, senderId: string, _name?: string, how?: string) => {
      recorded.push([channel, senderId, how]);
      return true;
    },
    ownerInfo: async () => undefined,
  };
  const channels = new BotChannels(service, { stateDir: tempStateDir, channelOwners });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: any, init?: any) => {
    const body = new URLSearchParams(String(init.body));
    if (body.get("action") === "begin") {
      return new Response(
        JSON.stringify({
          device_code: "dev-owner",
          user_code: "ABCD-EFGH",
          verification_uri_complete: "https://open.feishu.cn/page/launcher?user_code=ABCD-EFGH",
          expires_in: 600,
          interval: 5,
        }),
        { status: 200 },
      );
    }
    if (body.get("action") === "poll") {
      return new Response(
        JSON.stringify({
          client_id: "cli_owner",
          client_secret: "secret_owner",
          user_info: { open_id: "ou_owner_1", tenant_brand: "feishu" },
        }),
      );
    }
    throw new Error(`unexpected fetch ${String(_input)}`);
  }) as typeof fetch;
  try {
    await channels.loginStart(bot.id, "feishu");
    assert.equal((await channels.loginWait(bot.id, "feishu")).status, "done");
    assert.deepEqual(recorded, [["feishu", "ou_owner_1", "scan"]]);
    const card = (await channels.cards(bot.id)).find((entry) => entry.channel === "feishu")!;
    assert.equal(card.status, "connected");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("loginStart: weixin surfaces the gateway QR and completes once the background wait resolves", async () => {
  const { bot, kernel, channels } = setup();
  let resolveWait: ((value: any) => void) | undefined;
  kernel.rpc["web.login.start"] = () => ({
    qrDataUrl: "https://liteapp.weixin.qq.com/q/test?qrcode=abc",
    sessionKey: "sess-1",
    message: "scan",
  });
  kernel.rpc["web.login.wait"] = (params: any) => {
    assert.equal(params.sessionKey, "sess-1");
    return new Promise((resolve) => {
      resolveWait = resolve;
    });
  };
  const started = await channels.loginStart(bot.id, "openclaw-weixin");
  assert.match(started.qrDataUrl, /^data:image\/png;base64,/);
  assert.equal((await channels.loginWait(bot.id, "openclaw-weixin", "sess-1")).status, "pending");
  resolveWait?.({ connected: true, accountId: "wx-user-1", message: "ok" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await channels.loginWait(bot.id, "openclaw-weixin", "sess-1")).status, "done");
  assert.deepEqual(kernel.config.bindings, [
    {
      type: "route",
      agentId: "agent-example",
      match: { channel: "openclaw-weixin", accountId: "wx-user-1" },
    },
  ]);
  // Unknown session is expired, mismatched session key is rejected.
  assert.equal((await channels.loginWait(bot.id, "openclaw-weixin", "other")).status, "expired");
});

test("loginStart: weixin maps an already-connected scan to a readable error", async () => {
  const { bot, kernel, channels } = setup();
  kernel.rpc["web.login.start"] = () => ({
    qrDataUrl: "https://liteapp.weixin.qq.com/q/test?qrcode=abc",
    sessionKey: "sess-2",
  });
  kernel.rpc["web.login.wait"] = async () => ({
    connected: false,
    message: "已连接过此 OpenClaw，无需重复连接。",
  });
  await channels.loginStart(bot.id, "openclaw-weixin");
  await new Promise((resolve) => setTimeout(resolve, 20));
  const result = await channels.loginWait(bot.id, "openclaw-weixin", "sess-2");
  assert.equal(result.status, "error");
  assert.match(result.error ?? "", /已经连接过本机/);
});

test("loginStart: wecom is rejected with a hint to use credentials", async () => {
  const { bot, channels } = setup();
  await assert.rejects(channels.loginStart(bot.id, "wecom"), /不支持扫码/);
});


test("startup defers only unused plugins and setup enables an installed channel without reinstalling", async () => {
  const root = await mkdtemp(join(tmpdir(), "startup-channels-"));
  const entries = {
    feishu: { enabled: true }, "openclaw-qqbot": { enabled: true },
    "wecom-openclaw-plugin": { enabled: true }, "openclaw-weixin": { enabled: true },
  };
  const plugins = { entries };
  deferUnusedChannels({ plugins }, root);
  assert.deepEqual(Object.values(entries).map((entry) => entry.enabled), [true, false, false, false]);
  for (const entry of Object.values(entries)) entry.enabled = true;
  await mkdir(join(root, "openclaw-weixin"));
  deferUnusedChannels({ plugins, channels: { qqbot: { accounts: {} } },
    bindings: [{ match: { channel: "wecom" } }] }, root);
  assert.ok(Object.values(entries).every((entry) => entry.enabled));
  const { bot, kernel, channels } = setup();
  kernel.rpc["plugins.list"] = () => ({ plugins: [{ id: "openclaw-qqbot", installed: true, enabled: false }] });
  kernel.rpc["plugins.setEnabled"] = (input) => {
    assert.deepEqual(input, { pluginId: "openclaw-qqbot", enabled: true });
    return { ok: true };
  };
  await channels.connectManual(bot.id, "qqbot", { appId: "demo", appSecret: "synthetic" });
  assert.deepEqual(kernel.requests.filter((item) => item.method.startsWith("plugins.")).map((item) => item.method),
    ["plugins.list", "plugins.setEnabled"]);
});
