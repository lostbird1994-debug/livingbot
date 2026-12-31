import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Interaction, Run } from "../../../packages/workbench/src/contracts.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import {
  type FeishuOAuthCallback,
  type FeishuOAuthHost,
  type FeishuOAuthReply,
  WarehouseService,
} from "../../../packages/workbench/src/warehouse/index.ts";
import { createWarehouseHttp, type WarehouseCurator } from "./warehouse-http.ts";
import { assertStartCommand, WarehouseRuntime } from "./warehouse-runtime.ts";

const APP_TOKEN = "app-token-".padEnd(40, "a");
const TOOL_TOKEN = "tool-token-".padEnd(40, "b");

class HttpError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function setup(
  store: WorkbenchStore,
  organizer?: WarehouseCurator,
  deps: ConstructorParameters<typeof WarehouseService>[1] = {},
) {
  const warehouse = new WarehouseService(store, deps);
  const runtime = new WarehouseRuntime();
  const handler = createWarehouseHttp({
    warehouse,
    runtime,
    ...(organizer ? { organizer } : {}),
    store,
    token: APP_TOKEN,
    nativeToolToken: TOOL_TOKEN,
    authenticate: (request, token) => {
      if (request.headers.authorization !== `Bearer ${token}`) {
        throw new HttpError(401, "Authentication required");
      }
    },
    input: async (request) => JSON.parse((request as unknown as { body?: string }).body ?? "{}"),
    send: (_response, status, value) => {
      captured = { status, value };
    },
    fail: (status, message, code) => new HttpError(status, message, code),
  });
  let captured: { status: number; value: unknown } | undefined;
  const call = async (
    method: string,
    url: string,
    options: { token?: string; body?: unknown } = {},
  ) => {
    captured = undefined;
    const request = {
      headers: options.token === undefined ? {} : { authorization: `Bearer ${options.token}` },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    } as unknown as IncomingMessage;
    const handled = await handler(
      new URL(url, "http://127.0.0.1"),
      request,
      {} as ServerResponse,
      method,
    );
    assert.equal(handled, true);
    return captured as unknown as { status: number; value: any };
  };
  return { warehouse, runtime, call };
}

test("http: sources CRUD, grants and remove keep files", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-data-"));
  const sourceDir = await mkdtemp(join(tmpdir(), "lb-wh-src-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
    await mkdir(join(sourceDir, "secret"), { recursive: true });
    await writeFile(join(sourceDir, "secret", "k.txt"), "k");
    // A Bot record so the kernel endpoint can resolve the caller.
    store.createBot({ name: "测试员", agentId: "tester" });
    const bot = store.list<{ id: string; agentId: string }>("bots", -1)[0]!;
    const { warehouse, runtime, call } = setup(store);
    void runtime;

    // Wrong token is refused before any work.
    await assert.rejects(
      () => call("GET", "/api/warehouse/sources", { token: "nope" }),
      (error: unknown) => error instanceof HttpError && error.status === 401,
    );

    const empty = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.value.sources, []);

    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "local_dir", locator: sourceDir, name: "资料夹", botIds: [bot.id] },
    });
    assert.equal(added.status, 201);
    const id: string = added.value.source.id;
    assert.equal(added.value.source.status, "scanning");

    const duplicate = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "local_dir", locator: sourceDir },
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.ok(duplicate instanceof HttpError && duplicate.status === 409);

    await warehouse.refresh(id);
    const map = await call("GET", `/api/warehouse/sources/${id}/map`, { token: APP_TOKEN });
    assert.equal(map.status, 200);
    assert.ok(map.value.nodes.some((node: { path: string }) => node.path === "a.md"));

    const patched = await call("PATCH", `/api/warehouse/sources/${id}`, {
      token: APP_TOKEN,
      body: { name: "改名了", botIds: [bot.id] },
    });
    assert.equal(patched.value.source.name, "改名了");

    // Kernel endpoint: needs the tool token, resolves the bot, sees the whole source.
    await assert.rejects(
      () =>
        call("POST", "/api/kernel/warehouse", {
          token: APP_TOKEN,
          body: { operation: "list", agentId: "tester", sessionKey: "s", runId: "r" },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 401,
    );
    const listed = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: { operation: "list", agentId: "tester", sessionKey: "s", runId: "r" },
    });
    assert.equal(listed.value.sources.length, 1);
    const botMap = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "map",
        source: id,
        agentId: "tester",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.ok(botMap.value.nodes.some((node: { path: string }) => node.path === "a.md"));
    assert.ok(botMap.value.nodes.some((node: { path: string }) => node.path.startsWith("secret/")));

    const opened = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "open",
        source: id,
        ref: "a.md",
        agentId: "tester",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.equal(opened.value.location, join(sourceDir, "a.md"));
    assert.equal(opened.value.how, "local");

    const inside = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "open",
        source: id,
        ref: "secret/k.txt",
        agentId: "tester",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.equal(inside.value.location, join(sourceDir, "secret", "k.txt"));

    const removed = await call("DELETE", `/api/warehouse/sources/${id}`, { token: APP_TOKEN });
    assert.equal(removed.status, 200);
    const check = await mkdtemp(join(tmpdir(), "lb-wh-audit-")).then(async (audit) => {
      await rm(audit, { recursive: true, force: true });
      return true;
    });
    assert.ok(check);
    // The original folder is untouched by removing the registration.
    const { stat } = await import("node:fs/promises");
    assert.ok((await stat(join(sourceDir, "a.md"))).isFile());
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("http: feishu credentials gate feishu sources and never come back in responses", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-feishu-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    const { call } = setup(store);
    const before = await call("GET", "/api/warehouse/integrations", { token: APP_TOKEN });
    assert.equal(before.value.feishu.configured, false);
    assert.equal(before.value.feishu.source, "none");
    assert.deepEqual(before.value.feishu.connected, []);
    await assert.rejects(
      () =>
        call("POST", "/api/warehouse/sources", {
          token: APP_TOKEN,
          body: { link: "https://acme.feishu.cn/base/AbC123" },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 400,
    );
    const saved = await call("PUT", "/api/warehouse/integrations/feishu", {
      token: APP_TOKEN,
      body: { appId: "cli_demo", appSecret: "super-secret" },
    });
    assert.equal(saved.value.feishu.configured, true);
    assert.equal(saved.value.feishu.source, "manual");
    assert.ok(!JSON.stringify(saved.value).includes("super-secret"));
    const after = await call("GET", "/api/warehouse/integrations", { token: APP_TOKEN });
    assert.equal(after.value.feishu.configured, true);
    assert.ok(!JSON.stringify(after.value).includes("super-secret"));
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("http: a Bot already connected to Feishu lends its app to the warehouse", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-feishu-bot-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    const bot = store.createBot({ name: "飞书经理", agentId: "feishu-manager" });
    const { call } = setup(store, undefined, {
      readKernelConfig: () => ({
        channels: {
          feishu: {
            accounts: {
              "bot-manager": { appId: "cli_bot", appSecret: "bot-secret", enabled: true },
            },
          },
        },
        bindings: [
          {
            type: "route",
            agentId: "feishu-manager",
            match: { channel: "feishu", accountId: "bot-manager" },
          },
        ],
      }),
    });
    const listed = await call("GET", "/api/warehouse/integrations", { token: APP_TOKEN });
    assert.deepEqual(listed.value.feishu.connected, [
      { botId: bot.id, botName: "飞书经理", appId: "cli_bot" },
    ]);
    assert.ok(!JSON.stringify(listed.value).includes("bot-secret"));
    const chosen = await call("PUT", "/api/warehouse/integrations/feishu", {
      token: APP_TOKEN,
      body: { botId: bot.id },
    });
    assert.equal(chosen.value.feishu.configured, true);
    assert.equal(chosen.value.feishu.source, "connected");
    assert.equal(chosen.value.feishu.botId, bot.id);
    assert.ok(!JSON.stringify(chosen.value).includes("bot-secret"));
    await assert.rejects(
      () =>
        call("PUT", "/api/warehouse/integrations/feishu", {
          token: APP_TOKEN,
          body: { botId: "not-connected" },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 400,
    );
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("http: roots scan lists project candidates and excludes collected ones", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-roots-"));
  const rootDir = await mkdtemp(join(tmpdir(), "lb-wh-code-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await mkdir(join(rootDir, "demo-app"), { recursive: true });
    await writeFile(
      join(rootDir, "demo-app", "package.json"),
      JSON.stringify({ name: "demo-app", scripts: { dev: "vite" } }),
    );
    await mkdir(join(rootDir, "plain"), { recursive: true });
    const { call } = setup(store);
    const scanned = await call("POST", "/api/warehouse/roots/scan", {
      token: APP_TOKEN,
      body: { path: rootDir },
    });
    assert.equal(scanned.value.candidates.length, 1);
    assert.equal(scanned.value.candidates[0].name, "demo-app");
    assert.equal(scanned.value.candidates[0].startCommand, "npm run dev");
    const roots = await call("GET", "/api/warehouse/roots", { token: APP_TOKEN });
    assert.equal(roots.value.roots.length, 1);

    // Once collected, the project no longer shows up as a candidate.
    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "project", locator: join(rootDir, "demo-app") },
    });
    assert.equal(added.status, 201);
    const again = await call("POST", "/api/warehouse/roots/scan", {
      token: APP_TOKEN,
      body: { rootId: roots.value.roots[0].id },
    });
    assert.equal(again.value.candidates.length, 0);

    // Picking the project folder itself (a directory with .git at its root) also finds it.
    const soloDir = join(rootDir, "solo-app");
    await mkdir(join(soloDir, ".git"), { recursive: true });
    const solo = await call("POST", "/api/warehouse/roots/scan", {
      token: APP_TOKEN,
      body: { path: soloDir },
    });
    assert.equal(solo.value.candidates.length, 1);
    assert.equal(solo.value.candidates[0].path, soloDir);
    assert.equal(solo.value.candidates[0].name, "solo-app");
    assert.ok(solo.value.candidates[0].markers.includes(".git"));
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("http: inspect only suggests project markers and registers nothing", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-inspect-"));
  const codeDir = await mkdtemp(join(tmpdir(), "lb-wh-inspect-code-"));
  const plainDir = await mkdtemp(join(tmpdir(), "lb-wh-inspect-plain-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await mkdir(join(codeDir, ".git"), { recursive: true });
    await writeFile(join(codeDir, "package.json"), JSON.stringify({ name: "demo" }));
    const { call } = setup(store);

    const code = await call("POST", "/api/warehouse/inspect", {
      token: APP_TOKEN,
      body: { path: codeDir },
    });
    assert.equal(code.status, 200);
    assert.equal(code.value.project, true);
    assert.ok(code.value.markers.includes(".git"));
    assert.ok(code.value.markers.includes("package.json"));

    const plain = await call("POST", "/api/warehouse/inspect", {
      token: APP_TOKEN,
      body: { path: plainDir },
    });
    assert.equal(plain.value.project, false);
    assert.deepEqual(plain.value.markers, []);

    await assert.rejects(
      () =>
        call("POST", "/api/warehouse/inspect", { token: APP_TOKEN, body: { path: "relative" } }),
      (error: unknown) => error instanceof HttpError && error.status === 400,
    );
    const roots = await call("GET", "/api/warehouse/roots", { token: APP_TOKEN });
    assert.equal(roots.value.roots.length, 0);
    const sources = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.equal(sources.value.sources.length, 0);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(codeDir, { recursive: true, force: true });
    await rm(plainDir, { recursive: true, force: true });
  }
});

test("start commands reject shell chaining", () => {
  assert.equal(assertStartCommand("pnpm dev"), "pnpm dev");
  assert.equal(assertStartCommand("python -m skydive_agent"), "python -m skydive_agent");
  assert.throws(() => assertStartCommand("pnpm dev && rm -rf /"), /不对劲/);
  assert.throws(() => assertStartCommand("pnpm dev; echo hi"), /不对劲/);
  assert.throws(() => assertStartCommand("node $(whoami)"), /不对劲/);
  assert.throws(() => assertStartCommand("   "), /启动命令/);
});

test("http: a project starts, reports its port, opens in browser, and stops", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-run-"));
  const projectDir = await mkdtemp(join(tmpdir(), "lb-wh-proj-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  const port = 47000 + Math.floor(Math.random() * 1000);
  try {
    await writeFile(
      join(projectDir, "server.js"),
      `const http = require("node:http");\n` +
        `http.createServer((q, s) => s.end("ok")).listen(${port}, "127.0.0.1", () => console.log("Local: http://localhost:${port}"));\n`,
    );
    await writeFile(
      join(projectDir, "package.json"),
      JSON.stringify({ name: "demo", scripts: { serve: "node server.js" } }),
    );
    const { warehouse, runtime, call } = setup(store);
    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "project", locator: projectDir },
    });
    const id: string = added.value.source.id;
    const scanned = await warehouse.refresh(id);
    assert.equal(scanned.status, "ok");
    assert.equal(scanned.meta.startCommand, "npm run serve");

    const started = await call("POST", `/api/warehouse/sources/${id}/run`, {
      token: APP_TOKEN,
      body: {},
    });
    assert.ok(["starting", "running"].includes(started.value.runtime.state));

    let view = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      view = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
      if (view.value.sources[0].runtime.state === "running") break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(view.value.sources[0].runtime.state, "running");
    assert.equal(view.value.sources[0].runtime.port, port);

    const browser = await call("POST", `/api/warehouse/sources/${id}/action`, {
      token: APP_TOKEN,
      body: { action: "browser" },
    });
    assert.equal(browser.value.url, `http://localhost:${port}`);

    const stopped = await call("POST", `/api/warehouse/sources/${id}/stop`, {
      token: APP_TOKEN,
      body: {},
    });
    assert.equal(stopped.value.runtime.state, "stopped");
    const after = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.equal(after.value.sources[0].runtime.state, "stopped");
    await runtime.stopAll();
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(projectDir, { recursive: true, force: true });
  }
});

test("http: curator proposes, human confirms inline, and settings pick the curator", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-org-"));
  const sourceDir = await mkdtemp(join(tmpdir(), "lb-wh-org-src-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await mkdir(join(sourceDir, "docs"), { recursive: true });
    await mkdir(join(sourceDir, "cache"), { recursive: true });
    await writeFile(join(sourceDir, "docs", "readme.md"), "# 文档\n说明");
    await writeFile(join(sourceDir, "cache", "tmp.bin"), "x");
    const admin = store.createBot({ name: "超级管理员", agentId: "system-super-admin" });
    const other = store.createBot({ name: "小王", agentId: "xiaowang" });
    const requests: Array<{ sourceId: string; reason?: string; feedback?: string }> = [];
    let curatorId = admin.id;
    const curator: WarehouseCurator = {
      isCurator: (botId) => botId === curatorId,
      settings: () => ({
        curatorBotId: curatorId,
        bots: [
          { id: admin.id, name: admin.name },
          { id: other.id, name: other.name },
        ],
      }),
      setCurator: (botId) => {
        curatorId = botId;
        return { curatorBotId: botId, bots: [] };
      },
      reconcile: () => {},
      backfill: () => {},
      request: async (sourceId, options) => {
        requests.push({
          sourceId,
          ...(options?.reason ? { reason: options.reason } : {}),
          ...(options?.feedback ? { feedback: options.feedback } : {}),
        });
        return { taskId: "task-1" };
      },
    };
    const { warehouse, call } = setup(store, curator);

    const settings = await call("GET", "/api/warehouse/settings", { token: APP_TOKEN });
    assert.equal(settings.value.curatorBotId, admin.id);
    const switched = await call("PUT", "/api/warehouse/settings", {
      token: APP_TOKEN,
      body: { curatorBotId: other.id },
    });
    assert.equal(switched.value.curatorBotId, other.id);
    // Switch back so the super admin curates the rest of the test.
    await call("PUT", "/api/warehouse/settings", {
      token: APP_TOKEN,
      body: { curatorBotId: admin.id },
    });

    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "local_dir", locator: sourceDir },
    });
    const id: string = added.value.source.id;
    await warehouse.refresh(id);
    const listed = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.equal(listed.value.sources[0].organize.status, "organizing");

    // Humans can ask the curator to look again (with optional feedback).
    const asked = await call("POST", `/api/warehouse/sources/${id}/organize`, {
      token: APP_TOKEN,
      body: { feedback: "多说说 docs 里有什么" },
    });
    assert.equal(asked.status, 200);
    assert.deepEqual(requests.at(-1), {
      sourceId: id,
      reason: "feedback",
      feedback: "多说说 docs 里有什么",
    });

    // Curator tools: a non-curator Bot is refused; the curator can sample and propose.
    await assert.rejects(
      () =>
        call("POST", "/api/kernel/warehouse", {
          token: TOOL_TOKEN,
          body: {
            operation: "propose",
            source: id,
            pitch: "p",
            guide: "g",
            agentId: "xiaowang",
            sessionKey: "s",
            runId: "r",
          },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 403,
    );
    const sampled = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "sample",
        source: id,
        path: "docs/",
        agentId: "system-super-admin",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.ok(sampled.value.entries.includes("docs/readme.md"));
    assert.ok(sampled.value.samples[0].excerpt.includes("说明"));
    const proposed = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "propose",
        source: id,
        title: "项目文档",
        tags: ["文档", "团队"],
        pitch: "项目说明文档",
        guide: "## 内容\n- 团队文档",
        highlights: [{ path: "docs", note: "正式文档" }],
        bots: ["小王"],
        agentId: "system-super-admin",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.equal(proposed.value.status, "review");

    const pending = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.equal(pending.value.sources[0].organize.proposal.pitch, "项目说明文档");
    assert.equal(pending.value.sources[0].organize.proposal.title, "项目文档");
    assert.deepEqual(pending.value.sources[0].organize.proposal.tags, ["文档", "团队"]);
    assert.equal(pending.value.sources[0].organize.active, undefined);

    const confirmed = await call("POST", `/api/warehouse/sources/${id}/organize/confirm`, {
      token: APP_TOKEN,
      body: { title: "项目资料", tags: ["#文档", " 团队 "], pitch: "项目的说明文档" },
    });
    assert.equal(confirmed.value.source.organize.status, "ok");
    assert.equal(confirmed.value.source.organize.active.pitch, "项目的说明文档");
    assert.equal(confirmed.value.source.organize.active.title, "项目资料");
    assert.deepEqual(confirmed.value.source.organize.active.tags, ["文档", "团队"]);
    assert.ok(confirmed.value.source.botIds.includes(other.id));
    const map = await call("GET", `/api/warehouse/sources/${id}/map`, { token: APP_TOKEN });
    assert.equal(
      map.value.nodes.find((node: { path: string }) => node.path === "docs/").summary,
      "正式文档",
    );
    assert.equal(
      "hiddenFor" in map.value.nodes.find((node: { path: string }) => node.path === "cache/"),
      false,
    );
    const botMap = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: { operation: "map", source: id, agentId: "xiaowang", sessionKey: "s", runId: "r" },
    });
    assert.ok(botMap.value.nodes.some((node: { path: string }) => node.path.startsWith("cache/")));

    // Direct human edits update the active result, including title and tags.
    const edited = await call("PUT", `/api/warehouse/sources/${id}/organize`, {
      token: APP_TOKEN,
      body: { title: "人工标题", tags: ["人工", "归档"], pitch: "人工改过的定位" },
    });
    assert.equal(edited.value.source.organize.active.pitch, "人工改过的定位");
    assert.equal(edited.value.source.organize.active.title, "人工标题");
    assert.deepEqual(edited.value.source.organize.active.tags, ["人工", "归档"]);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("http: super admin reads every source and stays out of grants, proposals and settings", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-super-"));
  const sourceDir = await mkdtemp(join(tmpdir(), "lb-wh-super-src-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
    const admin = store.createBot({ name: "超级管理员", agentId: "system-super-admin" });
    const other = store.createBot({ name: "小王", agentId: "xiaowang" });
    const curator: WarehouseCurator = {
      isCurator: (botId) => botId === admin.id,
      settings: () => ({
        curatorBotId: admin.id,
        bots: [{ id: other.id, name: other.name }],
        superAdminBotId: null,
      }),
      setCurator: () => ({ curatorBotId: admin.id, bots: [] }),
      reconcile: () => {},
      backfill: () => {},
      request: async () => ({ taskId: "task-1" }),
    };
    const { warehouse, call } = setup(store, curator);

    // The settings payload tells the UI which Bot is the super admin so pickers can skip it.
    const settings = await call("GET", "/api/warehouse/settings", { token: APP_TOKEN });
    assert.equal(settings.value.superAdminBotId, admin.id);

    // Granting the super admin on create leaves it out of the stored grant list.
    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "local_dir", locator: sourceDir, botIds: [admin.id] },
    });
    const id: string = added.value.source.id;
    assert.deepEqual(added.value.source.botIds, []);
    await warehouse.refresh(id);

    // Without any grant, the super admin still lists, maps and opens the source.
    const listed = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: { operation: "list", agentId: "system-super-admin", sessionKey: "s", runId: "r" },
    });
    assert.ok(listed.value.sources.some((entry: { id: string }) => entry.id === id));
    const botMap = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "map",
        source: id,
        agentId: "system-super-admin",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.ok(botMap.value.nodes.some((node: { path: string }) => node.path === "a.md"));
    const opened = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "open",
        source: id,
        ref: "a.md",
        agentId: "system-super-admin",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.equal(opened.value.location, join(sourceDir, "a.md"));

    // A proposal that names the super admin drops it before storing.
    const proposed = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "propose",
        source: id,
        pitch: "p",
        guide: "g",
        bots: ["超级管理员", "小王"],
        agentId: "system-super-admin",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.equal(proposed.value.status, "review");
    const pending = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.deepEqual(pending.value.sources[0].organize.proposal.botIds, [other.id]);

    // Manual grant edits cannot add the super admin either.
    const patched = await call("PATCH", `/api/warehouse/sources/${id}`, {
      token: APP_TOKEN,
      body: { botIds: [admin.id, other.id] },
    });
    assert.deepEqual(patched.value.source.botIds, [other.id]);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("http: private chat context pins warehouse sources, grants the bot and cleans up", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-ctx-"));
  const sourceDir = await mkdtemp(join(tmpdir(), "lb-wh-ctx-src-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
    const bot = store.createBot({ name: "测试员", agentId: "tester" });
    const conversation = store.privateConversation(bot.id);
    const group = store.createConversation("group", [bot.id], "合成群");
    const { call } = setup(store);

    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "local_dir", locator: sourceDir, name: "资料夹" },
    });
    const id: string = added.value.source.id;
    assert.deepEqual(added.value.source.botIds, []);

    const initial = await call("GET", `/api/warehouse/conversations/${conversation.id}/context`, {
      token: APP_TOKEN,
    });
    assert.deepEqual(initial.value.sourceIds, []);

    // Unknown ids are dropped and duplicates collapse; the picked source is granted to the Bot.
    const saved = await call("PUT", `/api/warehouse/conversations/${conversation.id}/context`, {
      token: APP_TOKEN,
      body: { sourceIds: [id, "src_missing", id] },
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.value.sourceIds, [id]);
    const listed = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.deepEqual(listed.value.sources[0].botIds, [bot.id]);
    assert.deepEqual(
      store.get<{ contextSourceIds?: string[] }>("conversations", conversation.id)
        ?.contextSourceIds,
      [id],
    );

    // Group chats never take composer context.
    await assert.rejects(
      () =>
        call("PUT", `/api/warehouse/conversations/${group.id}/context`, {
          token: APP_TOKEN,
          body: { sourceIds: [id] },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 404,
    );

    // Clearing the selection leaves the source in the warehouse and keeps the grant.
    const cleared = await call("PUT", `/api/warehouse/conversations/${conversation.id}/context`, {
      token: APP_TOKEN,
      body: { sourceIds: [] },
    });
    assert.deepEqual(cleared.value.sourceIds, []);
    assert.deepEqual(
      store.get<{ contextSourceIds?: string[] }>("conversations", conversation.id)
        ?.contextSourceIds,
      undefined,
    );

    await call("PUT", `/api/warehouse/conversations/${conversation.id}/context`, {
      token: APP_TOKEN,
      body: { sourceIds: [id] },
    });
    await call("DELETE", `/api/warehouse/sources/${id}`, { token: APP_TOKEN });
    assert.equal(
      store.get<{ contextSourceIds?: string[] }>("conversations", conversation.id)
        ?.contextSourceIds,
      undefined,
    );
    const after = await call("GET", `/api/warehouse/conversations/${conversation.id}/context`, {
      token: APP_TOKEN,
    });
    assert.deepEqual(after.value.sourceIds, []);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("http: Feishu OAuth routes, warehouse_read and its private-chat fence", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-read-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    const bot = store.createBot({ name: "测试员", agentId: "tester" });
    const respond = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      });
    let apiError: { status: number; code?: number; msg?: string } | null = null;
    const recordSearches: string[] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === "accounts.feishu.cn") {
        return respond({
          code: 0,
          access_token: "u-http",
          refresh_token: "r-http",
          expires_in: 7200,
        });
      }
      if (url.pathname === "/open-apis/authen/v1/user_info") {
        return respond({ code: 0, data: { name: "张三" } });
      }
      if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
        return respond({ code: 0, tenant_access_token: "t-http", expire: 7200 });
      }
      if (apiError) {
        return respond({ code: apiError.code ?? 0, msg: apiError.msg ?? "error" }, apiError.status);
      }
      if (url.pathname.endsWith("/tables")) {
        return respond({
          code: 0,
          data: { items: [{ table_id: "tbl_http", name: "明细" }], has_more: false },
        });
      }
      if (url.pathname.endsWith("/fields")) {
        return respond({
          code: 0,
          data: { items: [{ field_name: "名称" }, { field_name: "金额" }], has_more: false },
        });
      }
      if (url.pathname.endsWith("/records")) {
        recordSearches.push(url.search);
        return respond({
          code: 0,
          data: {
            items: [
              { record_id: "r1", fields: { 名称: "项目A", 金额: 100 } },
              { record_id: "r2", fields: { 名称: "项目B", 金额: 200 } },
            ],
            total: 2,
            has_more: false,
          },
        });
      }
      return respond({ code: 404, msg: `unhandled ${url.pathname}` }, 404);
    }) as typeof fetch;

    let onCallback: ((query: FeishuOAuthCallback) => Promise<FeishuOAuthReply>) | undefined;
    const oauthHost: FeishuOAuthHost = {
      start: async (options) => {
        onCallback = options.onCallback;
        return { redirectUri: "http://127.0.0.1:17890/callback" };
      },
      stop: () => {
        onCallback = undefined;
      },
      active: () => Boolean(onCallback),
    };

    const { warehouse, call } = setup(store, undefined, {
      fetch: fakeFetch,
      oauthHost,
      readKernelConfig: () => ({}),
    });

    const before = await call("GET", "/api/warehouse/integrations", { token: APP_TOKEN });
    assert.deepEqual(before.value.feishu.user, { connected: false, status: "none" });
    assert.equal(before.value.feishu.canAuthorize, false);
    assert.equal(before.value.feishu.identity, "app");

    await assert.rejects(
      () => call("POST", "/api/warehouse/feishu/oauth/start", { token: APP_TOKEN }),
      (error: unknown) =>
        error instanceof HttpError && error.status === 400 && error.code === "feishu_app_missing",
    );

    const saved = await call("PUT", "/api/warehouse/integrations/feishu", {
      token: APP_TOKEN,
      body: { appId: "cli_http", appSecret: "secret-http" },
    });
    assert.equal(saved.value.feishu.canAuthorize, true);
    assert.equal(saved.value.feishu.identity, "app");

    // App identity cannot see the base: the source lands partial with a machine code.
    apiError = { status: 403, code: 131006, msg: "permission denied" };
    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { link: "https://acme.feishu.cn/base/AbC123", botIds: [bot.id] },
    });
    assert.equal(added.status, 201);
    const sourceId: string = added.value.source.id;
    await warehouse.refresh(sourceId);
    const list = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.equal(list.value.sources[0].status, "partial");
    assert.equal(list.value.sources[0].meta.feishuError, "feishu_no_permission");

    // OAuth start → Feishu callback → user connected → source was re-scanned.
    const started = await call("POST", "/api/warehouse/feishu/oauth/start", { token: APP_TOKEN });
    const state = new URL(started.value.authorizeUrl).searchParams.get("state") ?? "";
    assert.ok(state);
    apiError = null;
    const reply = await onCallback?.({ code: "http-code", state });
    assert.equal(reply?.ok, true);
    await warehouse.waitForFeishuRescan();
    const connected = await call("GET", "/api/warehouse/integrations", { token: APP_TOKEN });
    assert.equal(connected.value.feishu.user.connected, true);
    assert.equal(connected.value.feishu.user.name, "张三");
    assert.equal(connected.value.feishu.identity, "user");
    const serialized = JSON.stringify(connected.value);
    assert.ok(!serialized.includes("u-http"));
    assert.ok(!serialized.includes("r-http"));
    assert.ok(!serialized.includes("secret-http"));

    const after = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    assert.equal(after.value.sources[0].status, "ok");
    assert.equal(after.value.sources[0].meta.feishuError, undefined);

    // warehouse_read through the kernel endpoint returns the records as the user.
    const read = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "read",
        source: sourceId,
        fields: ["名称"],
        limit: 10,
        agentId: "tester",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.equal(read.status, 200);
    assert.equal(read.value.kind, "feishu_bitable");
    assert.deepEqual(read.value.readAs, { via: "user", name: "张三" });
    assert.deepEqual(read.value.records[0], { recordId: "r1", fields: { 名称: "项目A" } });
    assert.equal(recordSearches[recordSearches.length - 1], "?page_size=10");

    // Group chats and shared groups cannot borrow the human's Feishu identity.
    for (const sessionKey of [
      "agent:tester:livingbot:group:conv-1",
      "agent:tester:livingbot:shared:grp-1:bot-1:e1",
    ]) {
      await assert.rejects(
        () =>
          call("POST", "/api/kernel/warehouse", {
            token: TOOL_TOKEN,
            body: {
              operation: "read",
              source: sourceId,
              agentId: "tester",
              sessionKey,
              runId: "r",
            },
          }),
        (error: unknown) =>
          error instanceof HttpError && error.status === 403 && error.code === "group_forbidden",
      );
    }

    // Invalid inputs and missing grants keep their HTTP status and machine code.
    await assert.rejects(
      () =>
        call("POST", "/api/kernel/warehouse", {
          token: TOOL_TOKEN,
          body: {
            operation: "read",
            source: sourceId,
            limit: "ten",
            agentId: "tester",
            sessionKey: "s",
            runId: "r",
          },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 400,
    );
    await assert.rejects(
      () =>
        call("POST", "/api/kernel/warehouse", {
          token: TOOL_TOKEN,
          body: {
            operation: "read",
            source: "missing-source",
            agentId: "tester",
            sessionKey: "s",
            runId: "r",
          },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 404,
    );

    // Opening a Feishu source points the Bot at warehouse_read instead of its own tools.
    const opened = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "open",
        source: sourceId,
        ref: "明细",
        agentId: "tester",
        sessionKey: "s",
        runId: "r",
      },
    });
    assert.match(opened.value.hint, /warehouse_read/);

    // Disconnecting drops the token and reads explain that Feishu is not connected.
    const dropped = await call("DELETE", "/api/warehouse/feishu/oauth", { token: APP_TOKEN });
    assert.equal(dropped.value.feishu.user.connected, false);
    await assert.rejects(
      () =>
        call("POST", "/api/kernel/warehouse", {
          token: TOOL_TOKEN,
          body: {
            operation: "read",
            source: sourceId,
            agentId: "tester",
            sessionKey: "s",
            runId: "r",
          },
        }),
      (error: unknown) =>
        error instanceof HttpError && error.status === 409 && error.code === "feishu_not_connected",
    );
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("http: notes stay guide-only, edits respect the optimistic lock, and Bots need warehouse_guide for the full text", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-note-"));
  const sourceDir = await mkdtemp(join(tmpdir(), "lb-wh-note-src-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
    const admin = store.createBot({ name: "超级管理员", agentId: "system-super-admin" });
    const other = store.createBot({ name: "小王", agentId: "xiaowang" });
    const stranger = store.createBot({ name: "路人", agentId: "luren" });
    const curator: WarehouseCurator = {
      isCurator: (botId) => botId === admin.id,
      settings: () => ({
        curatorBotId: admin.id,
        bots: [{ id: other.id, name: other.name }],
      }),
      setCurator: () => ({ curatorBotId: admin.id, bots: [] }),
      reconcile: () => {},
      backfill: () => {},
      request: async () => ({ taskId: "task-1" }),
    };
    const { warehouse, call } = setup(store, curator);
    const longNote = `背景口径：${"重点说明".repeat(90)}`;
    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "local_dir", locator: sourceDir, name: "合同", note: longNote },
    });
    const id: string = added.value.source.id;
    assert.equal(added.value.source.organize.active.guide, longNote);
    assert.equal(added.value.source.organize.active.guideOnly, true);
    assert.equal(added.value.source.organize.active.pitch, "");
    await warehouse.refresh(id);

    // Curator and Bot lists only carry a brief; the full guide takes warehouse_guide.
    const curatorList = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: { operation: "list", agentId: "system-super-admin", sessionKey: "s", runId: "r" },
    });
    const brief = curatorList.value.sources[0];
    assert.equal(brief.guide, undefined);
    assert.equal(brief.guideChars, longNote.length);
    assert.equal(brief.guideBrief.length, 301);
    assert.ok(brief.guideBrief.endsWith("…"));

    await assert.rejects(
      () =>
        call("POST", "/api/kernel/warehouse", {
          token: TOOL_TOKEN,
          body: { operation: "guide", source: id, agentId: "luren", sessionKey: "s", runId: "r" },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 404,
    );
    await call("PATCH", `/api/warehouse/sources/${id}`, {
      token: APP_TOKEN,
      body: { botIds: [other.id] },
    });
    const botGuide = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: { operation: "guide", source: id, agentId: "xiaowang", sessionKey: "s", runId: "r" },
    });
    assert.equal(botGuide.value.guide, longNote);
    const botList = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: { operation: "list", agentId: "xiaowang", sessionKey: "s", runId: "r" },
    });
    assert.equal(botList.value.sources[0].guide, undefined);
    assert.equal(botList.value.sources[0].guideChars, longNote.length);
    assert.equal(botList.value.sources[0].guideBrief.endsWith("…"), true);
    const curatorGuide = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: { operation: "guide", source: id, agentId: "system-super-admin", sessionKey: "s", runId: "r" },
    });
    assert.equal(curatorGuide.value.guide, longNote);

    // Optimistic lock: a stale baseUpdatedAt is refused with 409.
    const current = (await call("GET", "/api/warehouse/sources", { token: APP_TOKEN })).value
      .sources[0];
    await assert.rejects(
      () =>
        call("PUT", `/api/warehouse/sources/${id}/note`, {
          token: APP_TOKEN,
          body: { note: "改一下", baseUpdatedAt: "1999-01-01T00:00:00.000Z" },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 409,
    );
    const saved = await call("PUT", `/api/warehouse/sources/${id}/note`, {
      token: APP_TOKEN,
      body: { note: "新备注", baseUpdatedAt: current.organize.updatedAt },
    });
    assert.equal(saved.value.source.organize.active.guide, "新备注");
    assert.equal(saved.value.source.organize.active.guideOnly, true);

    // Over-long notes are rejected; clearing a guide-only note drops the active slot.
    await assert.rejects(
      () =>
        call("PUT", `/api/warehouse/sources/${id}/note`, {
          token: APP_TOKEN,
          body: { note: "长".repeat(20_001) },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 400,
    );
    const cleared = await call("PUT", `/api/warehouse/sources/${id}/note`, {
      token: APP_TOKEN,
      body: { note: "   " },
    });
    assert.equal(cleared.value.source.organize.active, undefined);

    // A human can still edit a note-only active result without filling a pitch.
    await call("PUT", `/api/warehouse/sources/${id}/note`, {
      token: APP_TOKEN,
      body: { note: "只写备注" },
    });
    const edited = await call("PUT", `/api/warehouse/sources/${id}/organize`, {
      token: APP_TOKEN,
      body: { guide: "只写备注，改过", pitch: "", guideOnly: true },
    });
    assert.equal(edited.value.source.organize.active.guide, "只写备注，改过");
    assert.equal(edited.value.source.organize.active.guideOnly, true);
    // Normal sources (with a pitch) still require one.
    await assert.rejects(
      () =>
        call("PUT", `/api/warehouse/sources/${id}/organize`, {
          token: APP_TOKEN,
          body: { guide: "x", pitch: "定位" },
        }).then(() =>
          call("PUT", `/api/warehouse/sources/${id}/organize`, {
            token: APP_TOKEN,
            body: { guide: "x", pitch: "" },
          }),
        ),
      (error: unknown) => error instanceof HttpError && error.status === 400,
    );
    assert.equal(stranger.name, "路人");
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("http: explore runs in its own slot, asks questions, cancels, adopts the guide without touching grants", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "lb-wh-explore-"));
  const sourceDir = await mkdtemp(join(tmpdir(), "lb-wh-explore-src-"));
  const otherDir = await mkdtemp(join(tmpdir(), "lb-wh-explore-other-"));
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
    await writeFile(join(otherDir, "b.md"), "# B");
    const admin = store.createBot({ name: "超级管理员", agentId: "system-super-admin" });
    const other = store.createBot({ name: "小王", agentId: "xiaowang" });
    let exploreSeq = 0;
    let warehouse!: WarehouseService;
    const exploreCalls: Array<{ sourceId: string; compare?: string[] }> = [];
    const curator: WarehouseCurator = {
      isCurator: (botId) => botId === admin.id,
      settings: () => ({
        curatorBotId: admin.id,
        bots: [{ id: other.id, name: other.name }],
      }),
      setCurator: () => ({ curatorBotId: admin.id, bots: [] }),
      reconcile: () => {},
      backfill: () => {},
      request: async () => ({ taskId: "task-1" }),
      requestExplore: async (sourceId, options) => {
        exploreSeq += 1;
        exploreCalls.push({ sourceId, ...(options?.compareSourceIds ? { compare: options.compareSourceIds } : {}) });
        warehouse.beginExplore(sourceId, options?.compareSourceIds);
        const taskId = `explore-task-${exploreSeq}`;
        warehouse.attachExploreTask(sourceId, taskId);
        return { taskId };
      },
      cancelExplore: async (sourceId) => {
        const { taskId } = warehouse.cancelExplore(sourceId);
        return { ...(taskId ? { taskId } : {}) };
      },
    };
    const setupResult = setup(store, curator);
    warehouse = setupResult.warehouse;
    const { call } = setupResult;

    const added = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "local_dir", locator: sourceDir, name: "合同", botIds: [other.id] },
    });
    const id: string = added.value.source.id;
    const otherAdded = await call("POST", "/api/warehouse/sources", {
      token: APP_TOKEN,
      body: { kind: "local_dir", locator: otherDir, name: "报价单" },
    });
    const otherId: string = otherAdded.value.source.id;
    await warehouse.refresh(id);
    await warehouse.refresh(otherId);
    warehouse.resetOrganize(id);
    warehouse.resetOrganize(otherId);

    const started = await call("POST", `/api/warehouse/sources/${id}/explore`, {
      token: APP_TOKEN,
      body: { compareSourceIds: [id, otherId, "missing-id"] },
    });
    assert.equal(started.status, 200);
    assert.equal(started.value.source.organize.explore.status, "running");
    assert.equal(started.value.source.organize.explore.taskId, "explore-task-1");
    assert.deepEqual(started.value.source.organize.explore.compare, [
      { id: otherId, title: "报价单" },
    ]);
    assert.deepEqual(exploreCalls[0], { sourceId: id, compare: [id, otherId, "missing-id"] });

    // A second explore while one is running is refused.
    await assert.rejects(
      () => call("POST", `/api/warehouse/sources/${id}/explore`, { token: APP_TOKEN, body: {} }),
      (error: unknown) => error instanceof HttpError && error.status === 409,
    );

    // A pending question shows up as waiting with the question attached; organize stays untouched.
    store.put<Interaction>("interactions", {
      id: "question:one",
      engineId: "native",
      kind: "question",
      taskId: "explore-task-1",
      conversationId: "c1",
      sessionKey: "s",
      runId: "run-explore",
      generation: 1,
      title: "问一下",
      questions: [
        {
          id: "q1",
          header: "口径",
          question: "合同里哪一版金额算数？",
          multiSelect: false,
          allowOther: true,
          options: [
            { label: "最新版", value: "latest" },
            { label: "旧版", value: "old" },
          ],
        },
      ],
      decisions: [],
      status: "pending",
      createdAt: 1000,
      expiresAt: 2000,
    });
    const waiting = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    const waitingSource = waiting.value.sources.find((entry: { id: string }) => entry.id === id);
    assert.equal(waitingSource.organize.explore.status, "waiting");
    assert.equal(waitingSource.organize.explore.pendingQuestion.id, "question:one");
    assert.equal(
      waitingSource.organize.explore.pendingQuestion.questions[0].question,
      "合同里哪一版金额算数？",
    );
    assert.equal(waitingSource.organize.proposal, undefined);

    // The bot propose tool routes into the explore slot by the run's task id.
    store.put<Run>("runs", {
      id: "run-explore",
      taskId: "explore-task-1",
      sessionKey: "s",
      generation: 1,
      state: "running",
      lastSequence: -1,
      createdAt: Date.now(),
    });
    const proposed = await call("POST", "/api/kernel/warehouse", {
      token: TOOL_TOKEN,
      body: {
        operation: "propose",
        source: id,
        title: "合同口径",
        pitch: "给合同用的最新版说明",
        guide: "## 新说明书\n- 以最新版为准",
        agentId: "system-super-admin",
        sessionKey: "s",
        runId: "run-explore",
      },
    });
    assert.equal(proposed.value.kind, "explore");
    assert.equal(proposed.value.status, "review");
    const reviewed = await call("GET", "/api/warehouse/sources", { token: APP_TOKEN });
    const reviewedSource = reviewed.value.sources.find((entry: { id: string }) => entry.id === id);
    assert.equal(reviewedSource.organize.explore.status, "review");
    assert.ok(reviewedSource.organize.explore.proposal.guide.includes("以最新版为准"));
    assert.equal(reviewedSource.organize.proposal, undefined);

    // An unknown run cannot propose into a source that is neither organizing nor exploring.
    await assert.rejects(
      () =>
        call("POST", "/api/kernel/warehouse", {
          token: TOOL_TOKEN,
          body: {
            operation: "propose",
            source: otherId,
            pitch: "p",
            guide: "g",
            agentId: "system-super-admin",
            sessionKey: "s",
            runId: "unknown-run",
          },
        }),
      (error: unknown) => error instanceof HttpError && error.status === 409,
    );

    const adopted = await call("POST", `/api/warehouse/sources/${id}/explore/adopt`, {
      token: APP_TOKEN,
      body: {},
    });
    assert.equal(adopted.value.source.organize.active.guide, "## 新说明书\n- 以最新版为准");
    assert.equal(adopted.value.source.organize.active.pitch, "给合同用的最新版说明");
    assert.deepEqual(adopted.value.source.organize.active.botIds, [other.id]);
    assert.equal(adopted.value.source.organize.explore, undefined);

    // Cancel closes the open question so it can no longer be answered.
    await call("POST", `/api/warehouse/sources/${id}/explore`, { token: APP_TOKEN, body: {} });
    const cancelled = await call("POST", `/api/warehouse/sources/${id}/explore/cancel`, {
      token: APP_TOKEN,
      body: {},
    });
    assert.equal(cancelled.value.source.organize.explore.status, "cancelled");
    assert.equal(cancelled.value.source.organize.explore.taskId, undefined);
    assert.equal(store.get<Interaction>("interactions", "question:one")?.status, "pending");
    // Retry a cancelled explore, answer with a fresh pending question, then cancel it again.
    const retried = await call("POST", `/api/warehouse/sources/${id}/explore/retry`, {
      token: APP_TOKEN,
      body: {},
    });
    const retriedTask: string = retried.value.source.organize.explore.taskId;
    assert.equal(retried.value.source.organize.explore.status, "running");
    store.put<Interaction>("interactions", {
      ...store.get<Interaction>("interactions", "question:one")!,
      id: "question:two",
      taskId: retriedTask,
      status: "pending",
    });
    const cancelledAgain = await call("POST", `/api/warehouse/sources/${id}/explore/cancel`, {
      token: APP_TOKEN,
      body: {},
    });
    assert.equal(cancelledAgain.value.source.organize.explore.status, "cancelled");
    assert.equal(store.get<Interaction>("interactions", "question:two")?.status, "cancelled");

    // Starting again and discarding drops the explore slot without touching the active guide.
    await call("POST", `/api/warehouse/sources/${id}/explore`, { token: APP_TOKEN, body: {} });
    const discarded = await call("POST", `/api/warehouse/sources/${id}/explore/discard`, {
      token: APP_TOKEN,
      body: {},
    });
    assert.equal(discarded.value.source.organize.explore, undefined);
    assert.equal(discarded.value.source.organize.active.guide, "## 新说明书\n- 以最新版为准");
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
    await rm(otherDir, { recursive: true, force: true });
  }
});
