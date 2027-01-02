// 提示词库的 Bot 工具接口：走真实服务表面 + 真实 store，只把内核换成静默桩。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Prompt } from "../../../packages/workbench/src/prompts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { createWorkbenchApi } from "./http.ts";

class QuietKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  async request<T>(): Promise<T> {
    return {} as T;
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
}

async function fixture() {
  const store = new WorkbenchStore(":memory:");
  const kernel = new QuietKernel();
  const service = new WorkbenchService(store, kernel as never);
  const dataRoot = await mkdtemp(join(tmpdir(), "lb-prompts-kernel-"));
  const token = randomBytes(32).toString("hex");
  const nativeToolToken = randomBytes(32).toString("hex");
  const api = createWorkbenchApi({
    service,
    token,
    nativeToolToken,
    kernelConfigPath: join(dataRoot, "kernel-config.json"),
  });
  const url = await api.listen();
  const bot = store.createBot({ name: "Example Bot" });
  const conversation = store.privateConversation(bot.id);
  const sessionKey = store.engineSessionKey(conversation.id, bot.id);
  const raw = (authToken: string | undefined, body: unknown) =>
    fetch(`${url}/api/kernel/prompts`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
  const call = async (body: Record<string, unknown>, overrides: Record<string, unknown> = {}) => {
    const response = await raw(nativeToolToken, {
      agentId: bot.agentId,
      sessionKey,
      runId: "run-test",
      ...body,
      ...overrides,
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const cleanup = async () => {
    await api.close();
    service.detach();
    store.close();
    await rm(dataRoot, { recursive: true, force: true });
  };
  return { store, bot, conversation, sessionKey, raw, call, cleanup };
}

test("prompts kernel HTTP: only a Bot's own private chat can list, create, read, update and delete", async () => {
  const f = await fixture();
  try {
    assert.deepEqual((await f.call({ operation: "list" })).body, { prompts: [] });

    // 没有原生工具 token 进不来；群聊、别人的私聊、共享群都不认。
    assert.equal((await f.raw(undefined, { operation: "list" })).status, 401);
    const group = f.store.createConversation("group", [f.bot.id], "普通群");
    const groupKey = f.store.engineSessionKey(group.id, f.bot.id);
    assert.equal((await f.call({ operation: "list" }, { sessionKey: groupKey })).status, 403);
    const other = f.store.createBot({ name: "Other Bot" });
    const otherConversation = f.store.privateConversation(other.id);
    const otherKey = f.store.engineSessionKey(otherConversation.id, other.id);
    assert.equal((await f.call({ operation: "list" }, { agentId: other.agentId })).status, 403);
    assert.equal((await f.call({ operation: "list" }, { sessionKey: otherKey })).status, 403);
    assert.equal((await f.call({ operation: "list" }, { sessionKey: "garbage" })).status, 403);

    // 新建：不给标题按正文开头起名，直接落库。
    const created = await f.call({ operation: "create", body: "帮我把这段周报润色一下，保留原意和数字。" });
    assert.equal(created.status, 201);
    const first = created.body.prompt as Prompt;
    assert.equal(first.name, "帮我把这段周报润色一下，…");
    assert.equal(first.pinned, false);
    assert.equal(first.uses, 0);
    assert.ok(first.id);
    assert.equal(f.store.get<Prompt>("prompts", first.id)?.body, "帮我把这段周报润色一下，保留原意和数字。");

    const named = await f.call({
      operation: "create", name: "  审稿  ", body: "用批判性视角审一遍这篇稿子。", pinned: true,
    });
    assert.equal(named.status, 201);
    const second = named.body.prompt as Prompt;
    assert.equal(second.name, "审稿");
    assert.equal(second.pinned, true);

    // 列表只给摘要，置顶在前，query 同时匹配标题和正文。
    const listed = await f.call({ operation: "list" });
    assert.equal(listed.status, 200);
    const summary = listed.body.prompts as Array<{ id: string; preview: string; body?: string }>;
    assert.equal(summary.length, 2);
    assert.equal(summary[0]!.id, second.id);
    assert.equal(summary[0]!.body, undefined);
    assert.equal(summary[1]!.preview, "帮我把这段周报润色一下，保留原意和数字。");
    assert.deepEqual((await f.call({ operation: "list", query: "周报" })).body.prompts[0].id, first.id);
    assert.deepEqual((await f.call({ operation: "list", query: "批判" })).body.prompts[0].id, second.id);
    assert.equal((await f.call({ operation: "list", query: "不存在" })).body.prompts.length, 0);

    // 读全文。
    const got = await f.call({ operation: "get", promptId: first.id });
    assert.equal(got.status, 200);
    assert.equal(got.body.prompt.body, first.body);
    assert.equal((await f.call({ operation: "get" })).status, 400);
    assert.equal((await f.call({ operation: "get", promptId: "missing" })).status, 404);

    // 修改只动给了的字段。
    const renamed = await f.call({ operation: "update", promptId: first.id, name: "周报润色" });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.prompt.name, "周报润色");
    assert.equal(renamed.body.prompt.body, first.body);
    const repinned = await f.call({ operation: "update", promptId: first.id, pinned: true, body: "新正文" });
    assert.equal(repinned.status, 200);
    assert.equal(repinned.body.prompt.pinned, true);
    assert.equal(repinned.body.prompt.body, "新正文");
    assert.equal(repinned.body.prompt.name, "周报润色");
    assert.equal((await f.call({ operation: "update", promptId: "missing", name: "x" })).status, 404);
    assert.equal((await f.call({ operation: "update", name: "x" })).status, 400);

    // 输入校验。
    assert.equal((await f.call({ operation: "create", body: "   " })).status, 400);
    assert.equal((await f.call({ operation: "create", name: "x" })).body.error, "正文不能为空");
    assert.equal((await f.call({ operation: "create", body: "x", pinned: "yes" })).status, 400);
    assert.equal((await f.call({ operation: "update", promptId: first.id, body: "" })).status, 400);
    assert.equal((await f.call({ operation: "nope" })).status, 400);

    // 删除是直接删，再删同一条 404。
    assert.equal((await f.call({ operation: "delete", promptId: first.id })).status, 200);
    assert.equal(f.store.get<Prompt>("prompts", first.id), undefined);
    assert.equal((await f.call({ operation: "delete", promptId: first.id })).status, 404);
    assert.equal((await f.call({ operation: "list" })).body.prompts.length, 1);
  } finally {
    await f.cleanup();
  }
});

test("prompts kernel HTTP is unavailable without a native tool token", async () => {
  const store = new WorkbenchStore(":memory:");
  const service = new WorkbenchService(store, new QuietKernel() as never);
  const dataRoot = await mkdtemp(join(tmpdir(), "lb-prompts-kernel-off-"));
  const api = createWorkbenchApi({
    service,
    token: randomBytes(32).toString("hex"),
    kernelConfigPath: join(dataRoot, "kernel-config.json"),
  });
  const url = await api.listen();
  try {
    const response = await fetch(`${url}/api/kernel/prompts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 404);
  } finally {
    await api.close();
    service.detach();
    store.close();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
