import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import type { HistoryPage, Submission } from "../../../packages/kernel-runtime/src/contracts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { createWorkbenchApi, withBotMentionTokens } from "./http.ts";
import type { CapabilityProvider } from "../../../packages/kernel-runtime/src/capabilities.ts";
import { OpenClawMemory } from "../../../packages/kernel-runtime/src/memory.ts";
import type { MemoryProvider } from "../../../packages/kernel-runtime/src/memory.ts";
import type { Artifact, Bot, Conversation, Message, Run, ScratchpadItem, StoredFeedback, SubmissionRecord } from "../../../packages/workbench/src/contracts.ts";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Files } from "../../../packages/workbench/src/files.ts";
import { Workspaces } from "../../../packages/workbench/src/workspaces.ts";
import type { ServiceConnections } from "../../../packages/kernel-runtime/src/connections.ts";
import type { NativeRoutine, RoutineProvider } from "../../../packages/kernel-runtime/src/routines.ts";
import type { NativeContextPreview } from "../../../packages/kernel-runtime/src/context-preview.ts";
import { Marketplace } from "../../../packages/workbench/src/marketplace.ts";
import { WarehouseService } from "../../../packages/workbench/src/warehouse/index.ts";
import { WarehouseRuntime } from "./warehouse-runtime.ts";

class TestKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  async request<T = unknown>(method: string): Promise<T> {
    return (method === "question.list" ? { questions: [] } : []) as T;
  }
  async send(input: Submission) { return { runId: input.idempotencyKey, status: "started" }; }
  async recoverHistory(): Promise<HistoryPage> { return { messages: [] }; }
  async abort() { return { aborted: true }; }
}

test("conversation snapshots read scoped state without rebuilding global history previews", async () => {
  const f = await fixture();
  try {
    const other = f.store.createBot({ name: "Other", agentId: "other" });
    const conversation = f.store.privateConversation(f.bot.id);
    f.store.privateConversation(other.id);
    const original = f.store.snapshot;
    f.store.snapshot = () => { throw new Error("Global history must not be scanned"); };
    try {
      const shell = await fetch(`${f.url}/api/snapshot?shell=1`, { headers: f.headers });
      assert.equal(shell.status, 200);
      const initial = await shell.json();
      assert.deepEqual(initial.lastMessages, {});
      assert.equal(initial.notifications, undefined);
      assert.equal(initial.fileBatches, undefined);
      assert.equal(initial.conversations.some((item: Conversation) => item.main), true);
      const response = await fetch(`${f.url}/api/snapshot?conversationId=${conversation.id}`, { headers: f.headers });
      assert.equal(response.status, 200);
      const state = await response.json();
      assert.deepEqual(state.bots.map((bot: Bot) => bot.id), [f.bot.id]);
      assert.deepEqual(state.conversations.map((chat: Conversation) => chat.id), [conversation.id]);
      assert.deepEqual(state.tasks, []);
      assert.deepEqual(state.interactions, []);
      assert.equal(state.lastMessages, undefined);
      assert.equal(state.cursor, f.store.cursor());
      const input = { botId: f.bot.id, conversationId: conversation.id };
      await f.service.submit({ ...input, submissionId: "scoped-run", message: "Start" });
      const active = await (await fetch(response.url, { headers: f.headers })).json();
      const run = f.store.activeRuns()[0]!;
      assert.equal(active.cursor, f.store.cursor());
      assert.deepEqual(active.tasks.find((task: { id: string }) => task.id === run.taskId).run, {
        id: run.id, state: run.state, createdAt: run.createdAt,
      });
      assert.equal((await fetch(`${f.url}/api/snapshot?conversationId=missing`, { headers: f.headers })).status, 404);
    } finally { f.store.snapshot = original; }
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("inventory and head reads never project transcripts and retain only the selected Bot", async () => {
  const f = await fixture();
  try {
    const other = f.store.createBot({ name: "Other" });
    f.store.privateConversation(other.id);
    f.store.snapshot = () => { throw new Error("Global snapshot"); };
    f.store.visibleMessages = () => { throw new Error("Transcript projection"); };
    const inventory = await (await fetch(`${f.url}/api/snapshot?inventory=1&botId=${f.bot.id}`, { headers: f.headers })).json();
    assert.deepEqual(inventory.bots.map((bot: Bot) => bot.id), [f.bot.id]);
    assert.deepEqual(inventory.conversations.map((chat: Conversation) => chat.id), [f.conversation.id]);
    assert.equal(inventory.lastMessages, undefined);
    const head = await (await fetch(`${f.url}/api/snapshot?head=1`, { headers: f.headers })).json();
    assert.deepEqual(head, { cursor: f.store.cursor() });
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a result notification is read by id, so a late click never depends on the snapshot page", async () => {
  const f = await fixture();
  try {
    f.store.put("notifications", {
      id: "notice-1", taskId: "task-1", runId: "run-1", botId: f.bot.id,
      conversationId: f.conversation.id, messageId: "message-1", outcome: "completed", createdAt: 1,
    });
    const found = await fetch(`${f.url}/api/notifications/notice-1`, { headers: f.headers });
    assert.equal(found.status, 200);
    assert.equal(((await found.json()) as { conversationId: string }).conversationId, f.conversation.id);
    const missing = await fetch(`${f.url}/api/notifications/unknown`, { headers: f.headers });
    assert.equal(missing.status, 404);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("the shell reads and queues while the kernel starts, then dispatches once", async () => {
  let discoveries = 0;
  const provider: RoutineProvider = {
    async list() { discoveries++; return []; },
    async create() { throw new Error("unused"); },
    async get() { throw new Error("unused"); },
    async setEnabled() { throw new Error("unused"); },
    async update() { throw new Error("unused"); },
    async history() { return { entries: [], hasMore: false }; },
    async remove() {},
    async runNow() { return { runId: null }; },
  };
  const f = await fixture(undefined, undefined, undefined, undefined, undefined, provider);
  try {
    f.kernel.phase = "starting";
    f.store.put("routines", {
      id: "saved-routine", botId: f.bot.id, conversationId: f.conversation.id,
      name: "Saved local routine", message: "Synthetic work", schedule: { kind: "every", everyMs: 60_000 },
      state: "ready", enabled: true, createdAt: 1, updatedAt: 1,
    });
    const snapshot = await fetch(`${f.url}/api/snapshot`, { headers: f.headers });
    assert.equal(snapshot.status, 200);
    assert.deepEqual((await snapshot.json()).kernel, { phase: "starting" });
    const scoped = await fetch(`${f.url}/api/snapshot?conversationId=${f.conversation.id}`, { headers: f.headers });
    assert.equal(scoped.status, 200);
    assert.deepEqual((await scoped.json()).kernel, { phase: "starting" });
    for (const path of [
      "/api/spaces",
      "/api/preferences",
      `/api/conversations/${f.conversation.id}/messages`,
    ]) {
      assert.equal((await fetch(`${f.url}${path}`, { headers: f.headers })).status, 200, path);
    }
    assert.equal((await fetch(`${f.url}/api/model-settings`, { headers: f.headers })).status, 503);

    const routines = await fetch(`${f.url}/api/routines`, { headers: f.headers });
    assert.equal(routines.status, 200);
    assert.deepEqual(
      ((await routines.json()) as { routines: { id: string }[] }).routines.map((routine) => routine.id),
      ["saved-routine"],
    );
    assert.equal(discoveries, 0, "saved routines must not wait for the booting kernel");

    const input = {
      submissionId: "boot-retry",
      conversationId: f.conversation.id,
      botId: f.bot.id,
      message: "FIRST",
    };
    const early = await fetch(`${f.url}/api/submissions`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    assert.equal(early.status, 202);
    assert.equal((await early.json()).queued, true);
    assert.equal(f.store.queueFor(f.conversation.id).length, 1);
    const steer = await fetch(`${f.url}/api/submissions`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ ...input, queueMode: "steer" }),
    });
    assert.equal(steer.status, 503);
    assert.equal(f.store.messages(f.conversation.id).length, 0);
    assert.equal(f.store.list("tasks").length, 0);
    assert.equal(f.store.list("submissions").length, 0);

    f.kernel.phase = "ready";
    await f.service.reconcile();
    assert.equal(f.store.queueFor(f.conversation.id).length, 0);
    const accepted = await fetch(`${f.url}/api/submissions`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    assert.equal(accepted.status, 202);
    const retried = await fetch(`${f.url}/api/submissions`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    assert.equal(retried.status, 202);
    assert.equal(f.store.messages(f.conversation.id).filter((message) => message.role === "user").length, 1);
    assert.equal(f.store.list("submissions").length, 1);
    const readyRoutines = await fetch(`${f.url}/api/routines`, { headers: f.headers });
    assert.equal(readyRoutines.status, 200);
    assert.ok(discoveries > 0, "a ready kernel discovers native schedules on read");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("kernel phase observations publish phase and ready journal events for the shell", async () => {
  const f = await fixture();
  try {
    const cursor = f.store.cursor();
    f.kernel.emit("observation", { type: "phase", phase: "connecting", generation: 1 });
    f.kernel.emit("observation", { type: "phase", phase: "ready", generation: 1 });
    f.kernel.emit("observation", { type: "ready", hello: { server: { version: "test" } }, generation: 1 });
    const events = f.store
      .eventsAfter(cursor)
      .filter((event) => event.type === "kernel.phase" || event.type === "kernel.ready");
    assert.deepEqual(events.map((event) => event.type), ["kernel.phase", "kernel.phase", "kernel.ready"]);
    assert.equal((events[0].data as { phase: string }).phase, "connecting");
    assert.equal((events[1].data as { phase: string }).phase, "ready");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("message deltas reuse idle projections, retain changed replies and reset after clearing", async () => {
  const f = await fixture();
  try {
    const input = { botId: f.bot.id, conversationId: f.conversation.id };
    await f.service.submit({ ...input, submissionId: "delta-first", message: "FIRST" });
    const path = `${f.url}/api/conversations/${f.conversation.id}/messages`;
    const get = async (after?: number) => (await fetch(`${path}${after === undefined ? "" : `?after=${after}`}`, { headers: f.headers })).json();
    const first = await get();
    assert.equal(first.reset, true);
    assert.equal(first.messages.length, 1);
    const original = f.store.visibleMessages.bind(f.store);
    let projections = 0;
    f.store.visibleMessages = (id) => { projections++; return original(id); };
    f.store.recordEvent("runs.changed", "delta-first", { id: "delta-first", botId: f.bot.id });
    const idle = await get(first.cursor);
    assert.equal(idle.reset, false);
    assert.deepEqual(idle.messages, []);
    assert.equal(projections, 0);
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const stream = (seq: number, text: string) => f.kernel.emit("observation", {
      type: "frame", generation: 1, frame: { event: "agent", payload: {
        runId: "delta-first", sessionKey, seq, stream: "assistant", data: { itemId: "answer", text },
      } },
    });
    stream(1, "BEFORE");
    const reply = await get(idle.cursor);
    assert.equal(reply.reset, false);
    assert.equal(reply.messages.length, 1);
    assert.equal(reply.messages[0].role, "assistant");
    const count = projections;
    stream(2, "BEFORE MORE");
    const edit = await get(reply.cursor);
    assert.equal(projections, count);
    assert.equal(edit.messages.length, 1);
    assert.deepEqual(edit.messages, f.store.messages(f.conversation.id).filter((message) => message.role === "assistant"));
    await f.service.submit({ ...input, submissionId: "delta-second", message: "INTERRUPT" });
    stream(3, "BEFORE MOREAFTER");
    const delta = await get(reply.cursor);
    const merged = new Map([...first.messages, ...reply.messages].map((item: { id: string }) => [item.id, item]));
    for (const id of delta.removedMessageIds) merged.delete(id);
    for (const item of delta.messages) merged.set(item.id, item);
    const full = await get();
    assert.deepEqual([...merged.keys()].sort(), full.messages.map((item: { id: string }) => item.id).sort());
    assert.ok(full.messages.some((item: { id: string }) => item.id.startsWith("reply-part:")));
    f.store.clearConversation(f.conversation.id);
    const cleared = await get(full.cursor);
    assert.equal(cleared.reset, true);
    assert.deepEqual(cleared.messages, []);
    assert.equal((await fetch(`${path}?after=-1`, { headers: f.headers })).status, 400);
    const unrelated = f.store.createBot({ name: "Unrelated" });
    f.store.privateConversation(unrelated.id);
    const before = projections;
    await get(cleared.cursor);
    assert.equal(projections, before);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("message deltas remove a now-silent reply and refresh file projections after artifact changes", async () => {
  const f = await fixture();
  try {
    const message: Message = {
      id: "delta-reply", conversationId: f.conversation.id, botId: f.bot.id,
      role: "assistant", blocks: [{ id: "delta-text", kind: "text", text: "VISIBLE" }],
      final: true, createdAt: 1, updatedAt: 1,
    };
    f.store.put("messages", message);
    const path = `${f.url}/api/conversations/${f.conversation.id}/messages`;
    const get = async (after?: number) => (await fetch(`${path}${after === undefined ? "" : `?after=${after}`}`, { headers: f.headers })).json();
    const first = await get();
    f.store.put("messages", { ...message, blocks: [], updatedAt: 2 });
    const hidden = await get(first.cursor);
    assert.equal(hidden.reset, false);
    assert.deepEqual(hidden.messages, []);
    assert.deepEqual(hidden.removedMessageIds, [message.id]);
    f.store.recordEvent("artifacts.changed", "synthetic-file", { conversationId: f.conversation.id });
    const artifact = await get(hidden.cursor);
    assert.equal(artifact.reset, true);
    assert.deepEqual(artifact.messages, []);
    f.store.pruneEvents({ maxEntries: 1, maxBytes: 1 });
    const stale = await get(first.cursor);
    assert.equal(stale.reset, true);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("first workspace assistant opens once, without a visible synthetic user prompt", async () => {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/chief-intro-");
  const store = new WorkbenchStore(":memory:");
  const kernel = new TestKernel();
  const sent: Submission[] = [];
  kernel.send = async (input) => { sent.push(input); return { runId: input.idempotencyKey, status: "started" }; };
  const service = new WorkbenchService(store, kernel);
  const api = createWorkbenchApi({
    service, token: "synthetic-test-token-with-at-least-32-characters",
    botWorkspaces: new Workspaces(resolve(root)),
    agentRegistration: { async ensure() {} },
    modelSettings: {
      async read() { return { configured: true, id: "example", baseUrl: "https://example.invalid", api: "openai-completions",
        model: "example", hasKey: true, input: ["text"] }; },
      async save() { throw new Error("Not used"); },
    },
  });
  const origin = await api.listen();
  const headers = { authorization: "Bearer synthetic-test-token-with-at-least-32-characters", "content-type": "application/json" };
  try {
    const input = { name: "Chief", spawnKey: "onboarding:first" };
    const post = () => fetch(`${origin}/api/bots`, { method: "POST", headers, body: JSON.stringify(input) });
    const first = await post();
    assert.equal(first.status, 201);
    const bot = await first.json() as Bot;
    const retry = await post();
    assert.equal(retry.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(store.messages(store.privateConversation(bot.id).id).filter((message) => message.role === "user").length, 0);
    assert.equal(store.list<{ hiddenInput?: boolean }>("submissions")[0].hiddenInput, true);
  } finally { await api.close(); service.detach(); store.close(); }
});

test("Bot creation registers the native workspace once and archive retains its private history", async () => {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/bot-lifecycle-");
  const store = new WorkbenchStore(":memory:");
  const kernel = new TestKernel();
  const nativeWrites: unknown[] = [];
  kernel.request = async <T>(method: string, params?: unknown): Promise<T> => {
    if (method === "agents.files.set") nativeWrites.push(params);
    return {} as T;
  };
  const service = new WorkbenchService(store, kernel);
  const registered: { agentId: string; workspace: string; identity?: { name?: string } }[] = [];
  const synced: { agentId: string; identity: { name?: string } }[] = [];
  const api = createWorkbenchApi({
    service, token: "synthetic-test-token-with-at-least-32-characters",
    botWorkspaces: new Workspaces(resolve(root, "workspaces")),
    agentRegistration: {
      async ensure(input) { registered.push(input); },
      async syncIdentities(entries) { synced.push(...entries); },
    },
  });
  const origin = await api.listen();
  const headers = { authorization: "Bearer synthetic-test-token-with-at-least-32-characters", "content-type": "application/json" };
  const post = (path: string, input: unknown = {}) =>
    fetch(`${origin}${path}`, { method: "POST", headers, body: JSON.stringify(input) });
  try {
    const input = { name: "Synthetic Bot", identity: "Synthetic persona", spawnKey: "one-created-bot" };
    const created = await post("/api/bots", input);
    assert.equal(created.status, 201);
    const bot = await created.json() as Bot;
    assert.equal(registered.length, 1);
    assert.equal(registered[0]!.identity?.name, "Synthetic Bot");
    assert.equal(nativeWrites.length, 1);
    assert.equal(bot.identity, input.identity);
    const renamed = await fetch(`${origin}/api/bots/${bot.id}`, {
      method: "PATCH", headers, body: JSON.stringify({ name: "Renamed Bot" }),
    });
    assert.equal(renamed.status, 200);
    assert.deepEqual(synced, [{ agentId: bot.agentId, identity: { name: "Renamed Bot" } }]);
    const retry = await (await post("/api/bots", input)).json() as Bot;
    assert.equal(retry.id, bot.id);
    assert.equal(registered.length, 1);
    const conversation = store.privateConversation(bot.id);
    const archived = await (await post(`/api/bots/${bot.id}/archive`)).json() as Bot;
    assert.ok(archived.archivedAt);
    assert.equal(store.privateConversation(bot.id).id, conversation.id);
    assert.throws(() => store.engineSessionKey(conversation.id, bot.id), /已归档/);
    const restored = await (await post(`/api/bots/${bot.id}/restore`)).json() as Bot;
    assert.equal(restored.archivedAt, undefined);
    assert.equal(store.engineSessionKey(conversation.id, bot.id).length > 0, true);
    assert.equal(store.privateConversation(bot.id).id, conversation.id);
    assert.equal(registered.length, 1);
  } finally { await api.close(); service.detach(); store.close(); }
});

async function fixture(capabilityProvider?: CapabilityProvider, nativeToolToken?: string, workspaceRoot?: string, memoryProvider?: MemoryProvider, connections?: ServiceConnections, routineProvider?: RoutineProvider, nativeContextPreview?: (agentId: string, sessionKey?: string) => Promise<NativeContextPreview>, sharedSceneGuidance?: (sessionKey: string) => string | undefined) {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example Bot" });
  const conversation = store.privateConversation(bot.id);
  const kernel = new TestKernel();
  const service = new WorkbenchService(store, kernel, capabilityProvider,
    workspaceRoot ? new Files(store, new Workspaces(workspaceRoot)) : undefined, memoryProvider, routineProvider);
  const token = randomBytes(32).toString("hex");
  const warehouse = new WarehouseService(store);
  const configRoot = await mkdtemp(`${tmpdir()}/livingbot-http-`);
  const api = createWorkbenchApi({
    service, token, nativeToolToken, connections, nativeContextPreview,
    kernelConfigPath: resolve(configRoot, "kernel-config.json"),
    warehouse: { service: warehouse, runtime: new WarehouseRuntime() },
    ...(workspaceRoot ? { botWorkspaces: new Workspaces(workspaceRoot) } : {}),
    ...(sharedSceneGuidance
      ? { remoteGroups: { sharedSceneGuidance } as never }
      : {}),
  });
  const url = await api.listen();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  return { store, service, kernel, bot, conversation, api, url, headers, warehouse, configRoot };
}

test("interrupted reply history, search and a verdict address the displayed continuation", async () => {
  const f = await fixture();
  try {
    const input = { botId: f.bot.id, conversationId: f.conversation.id };
    await f.service.submit({ ...input, submissionId: "first", message: "START" });
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const stream = (seq: number, text: string) => f.kernel.emit("observation", {
      type: "frame", generation: 1, frame: { event: "agent", payload: {
        runId: "first", sessionKey, seq, stream: "assistant", data: { itemId: "answer", text },
      } },
    });
    stream(1, "BEFORE");
    await f.service.submit({ ...input, submissionId: "second", message: "INTERRUPT", queueMode: "steer" });
    stream(3, "BEFORE MOREAFTER");
    const history = await (await fetch(`${f.url}/api/conversations/${f.conversation.id}/messages`, { headers: f.headers })).json();
    assert.deepEqual(history.messages.map((message: { blocks: { kind: string; text?: string }[] }) =>
      message.blocks.flatMap((block) => block.kind === "text" ? [block.text] : []).join("")), ["START", "BEFORE", "INTERRUPT", "AFTER"]);
    const partId = history.messages[3].id;
    const search = await (await fetch(`${f.url}/api/search?q=AFTER&conversationId=${f.conversation.id}`, { headers: f.headers })).json();
    assert.equal(search.hits[0].messageId, partId);
    assert.equal(search.hits[0].seq, 3);
    const verdict = await fetch(`${f.url}/api/messages/${encodeURIComponent(partId)}/feedback`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ sentiment: "up" }),
    });
    assert.equal(verdict.status, 200);
    // A verdict names the message the reader actually sees, and never appends a transcript row.
    assert.equal(f.store.get<{ messageId: string }>("feedback", `feedback:${partId}`)?.messageId, partId);
    assert.equal(f.store.messages(f.conversation.id).length, history.messages.length);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("records non-Bot @ references on the sent message with their display names", async () => {
  const f = await fixture();
  try {
    f.store.put("routines", {
      id: "r1", botId: f.bot.id, name: "月度非经常性损益统计", enabled: true,
    });
    const response = await fetch(`${f.url}/api/submissions`, {
      method: "POST", headers: f.headers,
      body: JSON.stringify({
        submissionId: "refs-1",
        conversationId: f.conversation.id,
        botId: f.bot.id,
        message: "@月度非经常性损益统计 执行一次 @Q4费用明细.xlsx",
        mentions: [
          { kind: "routine", id: "r1" },
          { kind: "artifact", id: "art-1", name: "Q4费用明细.xlsx", mimeType: "application/vnd.ms-excel" },
          { kind: "bot", id: f.bot.id },
        ],
      }),
    });
    assert.equal(response.status, 202);
    const message = f.store.messages(f.conversation.id).find((item) => item.role === "user");
    assert.deepEqual(message?.mentionRefs, [
      { kind: "routine", id: "r1", name: "月度非经常性损益统计" },
      { kind: "artifact", id: "art-1", name: "Q4费用明细.xlsx", mimeType: "application/vnd.ms-excel" },
    ]);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("retry answers the newest question again and delta readers drop the reply it replaced", async () => {
  const f = await fixture();
  try {
    const input = { botId: f.bot.id, conversationId: f.conversation.id };
    await f.service.submit({ ...input, submissionId: "retry-base", message: "QUESTION" });
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    f.kernel.emit("observation", { type: "frame", generation: 1, frame: { event: "chat", payload: {
      runId: "retry-base", sessionKey, seq: 1, state: "final", message: { content: "FIRST ANSWER" },
    } } });
    const path = `${f.url}/api/conversations/${f.conversation.id}/messages`;
    const first = await (await fetch(path, { headers: f.headers })).json();
    assert.deepEqual(first.messages.map((message: Message) => message.role), ["user", "assistant"]);
    const reply = f.store.messages(f.conversation.id).find((message) => message.role === "assistant")!;
    const response = await fetch(`${f.url}/api/conversations/${f.conversation.id}/retry`, {
      method: "POST", headers: f.headers,
      body: JSON.stringify({ botId: f.bot.id, messageId: reply.id }),
    });
    assert.equal(response.status, 202);
    const receipt = await response.json() as { runId: string; messageId: string; seq: number };
    assert.equal(receipt.messageId, "input:retry-base");
    assert.equal(receipt.seq, 0);
    assert.equal(typeof receipt.runId, "string");
    const delta = await (await fetch(`${path}?after=${first.cursor}`, { headers: f.headers })).json();
    assert.equal(delta.reset, false);
    assert.deepEqual(delta.removedMessageIds, [reply.id]);
    assert.deepEqual((await (await fetch(path, { headers: f.headers })).json()).messages.map((message: Message) => message.id),
      ["input:retry-base"]);
    const refused = await fetch(`${f.url}/api/conversations/${f.conversation.id}/retry`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ botId: f.bot.id, messageId: reply.id }),
    });
    assert.equal(refused.status, 400);
    assert.match((await refused.json() as { error: string }).error, /找不到这条消息/);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("approval settings require user credentials and reject invalid modes and scopes before native writes", async () => {
  const f = await fixture();
  const writes: string[] = [];
  f.kernel.request = async <T>(method: string): Promise<T> => {
    if (method === "config.get") return { config: { tools: { exec: { mode: "full" } } } } as T;
    if (method === "exec.approvals.get") return {
      hash: "synthetic", file: { version: 1, defaults: { security: "full", ask: "off" } },
    } as T;
    writes.push(method);
    return {} as T;
  };
  try {
    const read = (path: string, headers = f.headers) => fetch(`${f.url}${path}`, { headers });
    const post = (path: string, input: unknown) => fetch(`${f.url}${path}`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    assert.equal((await read("/api/approval-settings", {} as typeof f.headers)).status, 401);
    const settings = await read("/api/approval-settings");
    assert.equal(settings.status, 200);
    assert.equal((await settings.json()).mode, "never");
    assert.deepEqual(await (await read("/api/approval-rules")).json(), []);
    assert.equal((await post("/api/approval-settings", { mode: "invalid" })).status, 400);
    assert.equal((await post("/api/approval-settings", { scope: "space", mode: "ask" })).status, 400);
    assert.equal((await post("/api/approval-settings?scope=space", { mode: "ask" })).status, 400);
    assert.equal((await post("/api/approval-rules/remove", { id: "unknown" })).status, 400);
    assert.deepEqual(writes, []);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("approval policy changes cannot invalidate active work; reads and individual decisions remain available", async () => {
  const f = await fixture();
  const calls: string[] = [];
  f.kernel.request = async <T>(method: string): Promise<T> => {
    calls.push(method);
    if (method === "config.get") return { config: { tools: { exec: { mode: "auto" } } } } as T;
    if (method === "exec.approvals.get") return { file: { version: 1 } } as T;
    throw new Error(`Unexpected native call: ${method}`);
  };
  const resolutions: unknown[] = [];
  f.service.interactions.resolve = async (id, taskId, answer) => {
    resolutions.push({ id, taskId, answer });
    return { id, taskId, status: "answered" } as any;
  };
  const post = (path: string, input: unknown) => fetch(`${f.url}${path}`, {
    method: "POST", headers: f.headers, body: JSON.stringify(input),
  });
  try {
    for (const status of ["queued", "running", "waiting", "stopping"]) {
      f.store.put("tasks", { id: "busy-task", status });
      const response = await post("/api/approval-settings", { mode: "auto" });
      assert.equal(response.status, 409, status);
      assert.match((await response.json()).error, /等待当前工作结束/);
    }
    f.store.put("tasks", { id: "busy-task", status: "completed", processes: [{ status: "running" }] });
    assert.equal((await post("/api/approval-settings", { mode: "never" })).status, 409);
    assert.deepEqual(calls, []);
    assert.equal((await fetch(`${f.url}/api/approval-settings`, { headers: f.headers })).status, 200);
    for (const decision of ["allow-once", "deny"]) {
      const input = { decision, resolutionId: `synthetic-${decision}` };
      assert.equal((await post("/api/tasks/busy-task/interactions/approval%3Aexample/resolve", input)).status, 200);
      assert.deepEqual(resolutions.at(-1), { id: "approval:example", taskId: "busy-task", answer: input });
    }
    assert.ok((calls as string[]).every((method) => method.endsWith(".get")));
    // Once all work has ended, the request reaches native configuration again.
    // This fixture has no hashes, so the adapter rejects it before any write.
    f.store.put("tasks", { id: "busy-task", status: "completed", processes: [{ status: "completed" }] });
    const idle = await post("/api/approval-settings", { mode: "auto" });
    assert.equal(idle.status, 400);
    assert.match((await idle.json()).error, /原生审批配置版本不可用/);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("local spaces persist, isolate navigation and preserve owned Bot data when removed", async () => {
  const f = await fixture();
  try {
    const post = (path: string, input: unknown) => fetch(`${f.url}${path}`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    const createdResponse = await post("/api/spaces", { name: "  Project  " });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json() as { id: string; name: string };
    assert.equal(created.name, "Project");
    const second = f.store.createBot({ name: "Project Bot", agentId: "project-bot", spaceId: created.id });
    const group = f.store.createConversation("group", [second.id], "Project chat");
    const savedMessage = {
      id: "retained-space-message", conversationId: group.id, botId: second.id, role: "assistant" as const,
      blocks: [{ id: "retained-text", kind: "text" as const, text: "Retained history" }],
      final: true, createdAt: 1, updatedAt: 1,
    };
    f.store.put("messages", savedMessage);
    const hidden = f.store.createConversation("group", [second.id], "Hidden ticket flow");
    f.store.put("conversations", { ...hidden, feedbackTicketFor: "ft_1" });
    const spaces = await (await fetch(`${f.url}/api/spaces`, { headers: f.headers })).json() as {
      spaces: { id: string; bots: Bot[]; groups: Conversation[] }[];
    };
    assert.deepEqual(spaces.spaces.map((space) => space.id), ["local", created.id]);
    assert.deepEqual(spaces.spaces[0]!.bots.map((bot) => bot.id), [f.bot.id]);
    assert.deepEqual(spaces.spaces[1]!.bots.map((bot) => bot.id), [second.id]);
    assert.deepEqual(spaces.spaces[1]!.groups.map((chat) => chat.id), [group.id]);

    const renamed = await fetch(`${f.url}/api/spaces/${created.id}`, {
      method: "PATCH", headers: f.headers, body: JSON.stringify({ name: "Renamed" }),
    });
    assert.equal((await renamed.json()).name, "Renamed");
    const removed = await fetch(`${f.url}/api/spaces/${created.id}`, { method: "DELETE", headers: f.headers });
    assert.equal(removed.status, 200);
    assert.equal(f.store.spaceIdForBot(second.id), "local");
    // Removing a group returns its Bots untouched to the ungrouped list.
    assert.equal(f.store.get<Bot>("bots", second.id)?.archivedAt, undefined);
    assert.equal(f.store.get<Bot>("bots", f.bot.id)?.archivedAt, undefined);
    assert.equal(f.store.get<Conversation>("conversations", group.id)?.spaceId, "local");
    assert.deepEqual(f.store.messages(group.id), [savedMessage]);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("the roster endpoint serves the sidebar refresh without building the full snapshot", async () => {
  const f = await fixture();
  try {
    const space = f.store.createSpace("Project");
    const projectBot = f.store.createBot({ name: "Project Bot", spaceId: space.id });
    const projectChat = f.store.privateConversation(projectBot.id);
    const group = f.store.createConversation("group", [f.bot.id], "项目群");
    const hidden = f.store.createConversation("group", [f.bot.id], "Hidden ticket");
    f.store.put("conversations", { ...hidden, feedbackTicketFor: "ft_1" });
    f.store.put("messages", {
      id: "m-roster",
      conversationId: f.conversation.id,
      botId: f.bot.id,
      role: "assistant",
      blocks: [{ id: "text", kind: "text", text: "x".repeat(5000) }],
      final: true,
      createdAt: 5,
      updatedAt: 5,
    });
    f.store.put("tasks", {
      id: "task-hidden",
      botId: f.bot.id,
      conversationId: hidden.id,
      status: "running",
    });
    // The refresh path must never touch the whole-history snapshot.
    f.store.snapshot = () => {
      throw new Error("The roster must not read the full snapshot");
    };
    const response = await fetch(`${f.url}/api/roster?spaceId=local`, { headers: f.headers });
    assert.equal(response.status, 200);
    const roster = (await response.json()) as {
      spaces: {
        id: string;
        bots: (Bot & { threadId?: string; activity?: { kind: string } })[];
        groups: Conversation[];
      }[];
      tasks: { botId: string; status: string }[];
      lastMessages: Record<string, { text: string }>;
      interactions?: unknown;
      notifications?: unknown;
      peerLetters?: unknown;
    };
    assert.deepEqual(roster.spaces.map((entry) => entry.id), ["local", space.id]);
    const local = roster.spaces[0]!;
    assert.deepEqual(local.bots.map((bot) => bot.id), [f.bot.id]);
    assert.equal(local.bots[0]!.threadId, f.conversation.id);
    assert.equal(local.bots[0]!.identity, f.bot.identity);
    // The sidebar says what a busy Bot is doing: the running task in a hidden room is internal work.
    assert.deepEqual(local.bots[0]!.activity, {
      kind: "internal",
      title: "",
      conversationId: hidden.id,
      startedAt: 0,
    });
    assert.deepEqual(local.groups.map((entry) => entry.id), [group.id]);
    const project = roster.spaces[1]!;
    assert.equal(project.bots[0]!.threadId, projectChat.id);
    assert.equal(project.bots[0]!.description, undefined);
    assert.deepEqual(roster.tasks, [{ botId: f.bot.id, status: "running" }]);
    assert.equal(Object.keys(roster.lastMessages).includes(hidden.id), false);
    assert.equal(roster.lastMessages[f.conversation.id]!.text.length, 2000);
    assert.equal(roster.interactions, undefined);
    assert.equal(roster.notifications, undefined);
    assert.equal(roster.peerLetters, undefined);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("group removal only moves its Bots back to ungrouped without touching schedules", async () => {
  const native = new Map<string, NativeRoutine>();
  const provider: RoutineProvider = {
    async list(agentId) { return [...native.values()].filter((row) => row.agentId === agentId); },
    async create(definition) {
      const job = { ...definition, id: definition.declarationKey, enabled: true, revision: "r1" };
      native.set(job.id, job);
      return job;
    },
    async get(id) { return native.get(id)!; },
    async setEnabled(id, revision, enabled) {
      const job = native.get(id)!;
      assert.equal(revision, job.revision);
      const updated = { ...job, enabled, revision: "r2" };
      native.set(id, updated);
      return updated;
    },
    async update() { throw new Error("Unused"); },
    async history() { return { entries: [], hasMore: false }; },
    async remove() { throw new Error("Schedules must be preserved"); },
    async runNow() { throw new Error("Schedules must not run"); },
  };
  const f = await fixture(undefined, undefined, undefined, undefined, undefined, provider);
  try {
    const space = f.store.createSpace("Disposable group");
    const bot = f.store.createBot({ name: "Retained Bot", spaceId: space.id });
    const chat = f.store.privateConversation(bot.id);
    const scheduled = await f.service.routines!.create({
      id: "retained-routine", botId: bot.id, conversationId: chat.id,
      name: "Retained routine", message: "Synthetic", schedule: { kind: "every", everyMs: 60_000 },
    });
    await f.service.submit({
      submissionId: "group-removal-work", botId: bot.id, conversationId: chat.id, message: "Synthetic",
    });
    const remove = () => fetch(`${f.url}/api/spaces/${space.id}`, { method: "DELETE", headers: f.headers });
    assert.equal((await remove()).status, 200);
    assert.equal(f.store.spaceIdForBot(bot.id), "local");
    assert.equal(f.store.get<Conversation>("conversations", chat.id)?.spaceId, "local");
    assert.equal(f.store.get<Bot>("bots", bot.id)?.archivedAt, undefined);
    assert.equal(native.get(scheduled.nativeId!)?.enabled, true);
    assert.ok(f.store.messages(chat.id).length);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("Bot edits reject model overrides without mutating the saved Bot", async () => {
  const f = await fixture();
  try {
    for (const field of ["modelProvider", "modelId", "thinkingLevel"]) {
      const response = await fetch(`${f.url}/api/bots/${f.bot.id}`, {
        method: "PATCH", headers: f.headers,
        body: JSON.stringify({ name: "Changed", [field]: field === "thinkingLevel" ? "high" : "example" }),
      });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, "本机模型由全局设置统一管理");
      assert.equal(f.store.get<Bot>("bots", f.bot.id)?.name, f.bot.name);
    }
    const response = await fetch(`${f.url}/api/bots/${f.bot.id}`, {
      method: "PATCH", headers: f.headers,
      body: JSON.stringify({ name: "Renamed", modelProvider: null, modelId: null, thinkingLevel: null }),
    });
    assert.equal(response.status, 200);
    assert.equal(f.store.get<Bot>("bots", f.bot.id)?.name, "Renamed");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("Bot edits can move a Bot to another group", async () => {
  const f = await fixture();
  try {
    const group = f.store.createSpace("角色扮演");
    const moved = await fetch(`${f.url}/api/bots/${f.bot.id}`, {
      method: "PATCH", headers: f.headers, body: JSON.stringify({ spaceId: group.id }),
    });
    assert.equal(moved.status, 200);
    assert.equal(f.store.spaceIdForBot(f.bot.id), group.id);
    assert.equal(
      f.store.get<{ spaceId?: string }>("conversations", f.conversation.id)?.spaceId,
      group.id,
    );
    const missing = await fetch(`${f.url}/api/bots/${f.bot.id}`, {
      method: "PATCH", headers: f.headers, body: JSON.stringify({ spaceId: "missing-group" }),
    });
    assert.equal(missing.status, 404);
    assert.equal(f.store.spaceIdForBot(f.bot.id), group.id);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("loaded context is authenticated, Bot-scoped and returned from the native preview", async () => {
  const nativeContext: NativeContextPreview = {
    engine: "openclaw",
    agentId: "native-example",
    workspace: "/synthetic/workspaces/native-example",
    budgets: { document: 12000, total: 60000 },
    fixedContext: {
      systemPrompt: "native system rules", skillsPrompt: "native skill catalog",
      skillCatalog: [{ name: "Native", description: "Rendered description", location: "/synthetic/skills/native/SKILL.md" }],
      tools: "[]", prependContext: "", appendContext: "", alwaysLoadedChars: 21,
      toolDefinitionsChars: 2,
    },
    documents: [{
      path: "/synthetic/workspaces/native-example/AGENTS.md",
      name: "AGENTS.md",
      scope: "bot",
      content: "full",
      excerpt: "loaded by OpenClaw",
      totalChars: 4,
      shownChars: 18,
    }],
  };
  let previewedAgentId: string | undefined;
  let previewedSessionKey: string | undefined;
  const preview = async (agentId: string, sessionKey?: string) => {
    previewedAgentId = agentId;
    previewedSessionKey = sessionKey;
    return nativeContext;
  };
  const f = await fixture(undefined, undefined, undefined, undefined, undefined, undefined, preview);
  try {
    const url = `${f.url}/api/bots/${f.bot.id}/loaded-context`;
    assert.equal((await fetch(url)).status, 401);
    const response = await fetch(url, { headers: f.headers });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { nativeContext, scratchpad: "" });
    assert.equal(previewedAgentId, f.bot.agentId);
    assert.equal(previewedSessionKey, f.store.engineSessionKey(f.conversation.id, f.bot.id));
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("native product guidance injects private to-dos and the scratchpad tool stays Bot-private", async () => {
  const nativeToolToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToolToken);
  try {
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const postNative = (path: string, body: unknown) => fetch(`${f.url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ ...body as object, agentId: f.bot.agentId, sessionKey, runId: "run-test" }),
    });
    const added = await postNative("/api/kernel/scratchpad", { operation: "add", title: "Finish the report" });
    assert.equal(added.status, 200, await added.text());
    const guidance = await postNative("/api/kernel/product-guidance", {});
    const guidedContext = (await guidance.json()).context;
    assert.match(guidedContext, /Finish the report/);
    assert.match(guidedContext, /livingbot_deliver_file/);
    // Each work method carries its own label so a rule can be told apart from a vague reminder;
    // a line that loses its label stops being checkable, so the labels are what this pins down.
    for (const label of [
      "分清确知与猜测", "动手前先自检", "先定完成标准", "长任务先列粗清单",
      "先查清单再动手", "先写预期再动手", "三次不成换方法", "和别的 Bot 协作",
      "目标打架就摊开说", "做不完也要交", "收尾时反推一遍", "记待办",
    ]) assert.ok(guidedContext.includes(label), label);
    assert.match(guidedContext, /livingbot_scratchpad/);
    assert.ok(
      guidedContext.indexOf("记待办") < guidedContext.indexOf("当前待办"),
      "the when-to-record rule comes before the list it applies to",
    );
    // The stop thresholds must stay ordered: the first failure buys a re-read of the spec, and
    // only what fails after that counts toward the three-attempt ceiling.
    assert.match(guidedContext, /第一次失败就停下来[^。]*找出自己哪一步做错了；不要没读规范/);
    assert.match(guidedContext, /读过规范、照它改过之后[^。]*再失败两次/);
    assert.ok(
      guidedContext.indexOf("先查清单再动手") < guidedContext.indexOf("三次不成换方法"),
      "the failure rule has to follow the method rule it continues",
    );
    const items = await postNative("/api/kernel/scratchpad", { operation: "list" });
    assert.equal((await items.json()).items.length, 1);
    const preference = await fetch(`${f.url}/api/preferences`, {
      method: "POST",
      headers: { ...f.headers, "content-type": "application/json" },
      body: JSON.stringify({ "livingbot.conclusionFirst": "off" }),
    });
    assert.equal(preference.status, 200);
    const optedOut = await postNative("/api/kernel/product-guidance", {});
    const optedOutContext = (await optedOut.json()).context;
    assert.doesNotMatch(optedOutContext, /回复规范/);
    assert.match(optedOutContext, /livingbot_deliver_file/);
    // User rules are edited while the app runs, so they are re-read every turn rather than baked
    // into the resident prompt; a bot that misses them silently ignores what the user wrote.
    const rules = await fetch(`${f.url}/api/preferences`, {
      method: "POST",
      headers: { ...f.headers, "content-type": "application/json" },
      body: JSON.stringify({ "livingbot.sharedRules": "  口令只从钥匙串取，不问用户要。  " }),
    });
    assert.equal(rules.status, 200);
    const ruled = await postNative("/api/kernel/product-guidance", {});
    const ruledContext = (await ruled.json()).context;
    assert.match(ruledContext, /口令只从钥匙串取，不问用户要。/);
    assert.doesNotMatch(ruledContext, /^ {2}口令/m, "the section is trimmed");
    // A workspace's own rules ride after the account's rules and reach only that workspace's
    // bots. They are additive, so clearing the field has to return those bots to the account's
    // set — anything else either silently drops the account rules or strands a stale copy.
    const customerSpace = f.store.createSpace("客户项目");
    const customerBot = f.store.createBot({
      name: "客户 Bot", agentId: "bot-customer", spaceId: customerSpace.id,
    });
    const saveSpaceRules = (bySpace: Record<string, string>) => fetch(`${f.url}/api/preferences`, {
      method: "POST",
      headers: { ...f.headers, "content-type": "application/json" },
      body: JSON.stringify({ "livingbot.spaceRules": JSON.stringify(bySpace) }),
    });
    assert.equal((await saveSpaceRules({ [customerSpace.id]: "  只读客户资料，不写入本地文件  " })).status, 200);
    const guidanceFor = async (agentId: string, sessionKey: string, runId: string) => {
      const response = await fetch(`${f.url}/api/kernel/product-guidance`, {
        method: "POST",
        headers: { authorization: `Bearer ${nativeToolToken}`, "content-type": "application/json" },
        body: JSON.stringify({ agentId, sessionKey, runId }),
      });
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).context as string;
    };
    const customerConversation = f.store.privateConversation(customerBot.id).id;
    const customerSession = f.store.engineSessionKey(customerConversation, customerBot.id);
    const customerContext = await guidanceFor(customerBot.agentId, customerSession, "run-customer");
    assert.match(customerContext, /## 本工作区规则（客户项目，[^\n]*）\n只读客户资料，不写入本地文件/);
    assert.ok(customerContext.indexOf("## 共享规则") >= 0, "the account's rules stay in the turn");
    assert.ok(
      customerContext.indexOf("## 共享规则") < customerContext.indexOf("## 本工作区规则"),
      "the workspace narrows the account's rules, so it follows them",
    );
    const elsewhere = await guidanceFor(f.bot.agentId, sessionKey, "run-elsewhere");
    assert.doesNotMatch(elsewhere, /本工作区规则/, "another workspace never receives these rules");
    assert.equal((await saveSpaceRules({})).status, 200);
    const cleared = await guidanceFor(customerBot.agentId, customerSession, "run-cleared");
    assert.doesNotMatch(cleared, /本工作区规则/, "clearing returns the workspace to following");
    assert.match(cleared, /口令只从钥匙串取/, "and keeps the account's rules");
    const group = f.store.createConversation("group", [f.bot.id], "Synthetic group");
    const groupSessionKey = f.store.engineSessionKey(group.id, f.bot.id);
    const groupCall = await fetch(`${f.url}/api/kernel/product-guidance`, {
      method: "POST",
      headers: { authorization: `Bearer ${nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId: f.bot.agentId, sessionKey: groupSessionKey, runId: "run-group" }),
    });
    const groupContext = (await groupCall.json()).context;
    assert.doesNotMatch(groupContext, /Finish the report/);
    // Global means global: a group turn gets the user's rules too.
    assert.match(groupContext, /口令只从钥匙串取/);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a to-do tick reaches the Bot as turn context and an external id keeps one entry", async () => {
  const nativeToolToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToolToken);
  try {
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const native = (path: string, body: unknown) => fetch(`${f.url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ ...body as object, agentId: f.bot.agentId, sessionKey, runId: "run-todo" }),
    });
    const guidance = async () => (await (await native("/api/kernel/product-guidance", {})).json()) as {
      context: string;
      append?: string;
    };
    const web = (path: string, method: string, input: unknown) => fetch(`${f.url}${path}`, {
      method, headers: f.headers, body: JSON.stringify(input),
    });
    // Nothing to report before the user touches anything.
    assert.equal((await guidance()).append, undefined);
    // The user adds a to-do in the panel: the Bot is told at the end of its next turn, not asked
    // to poll, and the open list carries it too.
    const created = await (await web("/api/scratchpad", "POST", {
      botId: f.bot.id, title: "Call the bank",
    })).json() as ScratchpadItem;
    const first = await guidance();
    assert.match(first.append ?? "", /用户自己新增：Call the bank/);
    assert.match(first.context, /当前待办[\s\S]*Call the bank/);
    // The user ticks it off in the panel. Only the user's own act produces this news.
    assert.equal((await web(`/api/scratchpad/${created.id}/update`, "PATCH", { status: "done" })).status, 200);
    const second = await guidance();
    assert.match(second.append ?? "", /已完成（用户勾选）：Call the bank/);
    assert.match(second.append ?? "", /不再催/);
    assert.doesNotMatch(second.context, /Call the bank/, "a done item leaves the open list");
    // Delivered once; the next turn stays quiet instead of repeating the same news.
    assert.equal((await guidance()).append, undefined);
    // An external source's own id keeps repeats as one entry that remembers where it came from.
    const addExternal = async (title: string) => (await (await native("/api/kernel/scratchpad", {
      operation: "add", title, source: "飞书消息值守", sourceRef: "om_123",
    })).json()) as { item: ScratchpadItem; deduped?: boolean };
    const added = await addExternal("Reply to 纪素美");
    assert.equal(added.item.source, "飞书消息值守");
    assert.equal(added.item.sourceRef, "om_123");
    const again = await addExternal("Reply to 纪素美 about the forecast");
    assert.equal(again.deduped, true);
    const open = (await (await native("/api/kernel/scratchpad", { operation: "list" })).json()) as {
      items: ScratchpadItem[];
    };
    assert.equal(open.items.filter((item) => item.sourceRef === "om_123").length, 1);
    assert.equal(
      open.items.find((item) => item.sourceRef === "om_123")?.title,
      "Reply to 纪素美 about the forecast",
    );
    // Ticking it reports the external id, so the Bot can close that side of the item too.
    await web(`/api/scratchpad/${added.item.id}/update`, "PATCH", { status: "done" });
    assert.match(
      (await guidance()).append ?? "",
      /已完成（用户勾选）：Reply to 纪素美 about the forecast（来源编号 om_123）/,
    );
    // The Bot's own tool write is not replayed to it as user news.
    await addExternal("Reply to 纪素美 again");
    assert.equal((await guidance()).append, undefined);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("an external watcher syncs into the one ledger and hears back what the user ticked", async () => {
  const nativeToolToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToolToken);
  try {
    const sync = async (input: Record<string, unknown>) => {
      const response = await fetch(`${f.url}/api/scratchpad/sync`, {
        method: "POST", headers: f.headers, body: JSON.stringify(input),
      });
      assert.equal(response.status, 200);
      return (await response.json()) as {
        items: Array<{ sourceRef: string; id?: string; status: string }>;
      };
    };
    const list = async () =>
      (await (await fetch(`${f.url}/api/scratchpad?botId=${f.bot.id}&includeDone=1`, {
        headers: f.headers,
      })).json()) as ScratchpadItem[];
    // A watcher's first sync creates the item with its own id attached.
    const first = await sync({
      botId: f.bot.id, source: "飞书消息值守",
      open: [{ sourceRef: "om_1", title: "王艳丽：退回给于总处理了", notes: "私聊 12-30 11:08" }],
    });
    assert.equal(first.items[0]?.status, "open");
    const itemId = first.items[0]!.id!;
    const [stored] = await list();
    assert.equal(stored?.source, "飞书消息值守");
    assert.equal(stored?.sourceRef, "om_1");
    assert.equal(stored?.notes, "私聊 12-30 11:08");
    // Seeing the same source id again keeps the one entry and does not churn its text.
    const repeat = await sync({
      botId: f.bot.id, source: "飞书消息值守",
      open: [{ sourceRef: "om_1", title: "Watcher wording", notes: "other" }],
    });
    assert.equal(repeat.items[0]?.id, itemId);
    assert.equal((await list()).length, 1);
    assert.equal((await list())[0]?.title, "王艳丽：退回给于总处理了");
    // The user ticks it in the panel: the watcher is told, and syncing again does not reopen it.
    const tick = await fetch(`${f.url}/api/scratchpad/${itemId}/update`, {
      method: "PATCH", headers: f.headers, body: JSON.stringify({ status: "done" }),
    });
    assert.equal(tick.status, 200);
    const afterTick = await sync({
      botId: f.bot.id, source: "飞书消息值守",
      open: [{ sourceRef: "om_1", title: "王艳丽：退回给于总处理了" }],
    });
    assert.equal(afterTick.items[0]?.status, "done");
    assert.equal((await list())[0]?.status, "done");
    // The watcher closing its side (already replied in Feishu) completes its own entry.
    await sync({
      botId: f.bot.id, source: "飞书消息值守",
      open: [{ sourceRef: "om_2", title: "纪素美：销售预测客户是否待定" }],
    });
    await sync({ botId: f.bot.id, source: "飞书消息值守", done: ["om_2"] });
    assert.equal((await list()).find((item) => item.sourceRef === "om_2")?.status, "done");
    // A deleted item stays deleted instead of reappearing on the next sync.
    const toDelete = (await list()).find((item) => item.sourceRef === "om_2")!;
    await fetch(`${f.url}/api/scratchpad/${toDelete.id}/update`, {
      method: "DELETE", headers: f.headers,
    });
    const afterDelete = await sync({
      botId: f.bot.id, source: "飞书消息值守",
      open: [{ sourceRef: "om_2", title: "纪素美：销售预测客户是否待定" }],
    });
    assert.equal(afterDelete.items[0]?.status, "removed");
    assert.equal((await list()).filter((item) => item.sourceRef === "om_2").length, 0);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("warehouse sources sent with a private message arrive only for that message's turn", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  try {
    const source = await f.warehouse.addSource({
      kind: "local_dir", locator: "/synthetic/notes", name: "随手记",
    });
    const send = async (submissionId: string, contextSourceIds?: string[]) => {
      const response = await fetch(`${f.url}/api/submissions`, {
        method: "POST",
        headers: f.headers,
        body: JSON.stringify({
          submissionId,
          conversationId: f.conversation.id,
          botId: f.bot.id,
          message: "看看这个",
          ...(contextSourceIds ? { contextSourceIds } : {}),
        }),
      });
      if (response.status !== 202) assert.fail(await response.text());
      return (await response.json()) as { runId: string };
    };
    const guidance = async (runId: string, key = f.store.engineSessionKey(f.conversation.id, f.bot.id)) =>
      (await (await fetch(`${f.url}/api/kernel/product-guidance`, {
        method: "POST",
        headers: { authorization: `Bearer ${nativeToken}`, "content-type": "application/json" },
        body: JSON.stringify({ agentId: f.bot.agentId, sessionKey: key, runId }),
      })).json());
    const first = await send("ctx-input", [source.id]);
    const body = await guidance(first.runId);
    assert.match(body.append, /《随手记》（文件夹）：\/synthetic\/notes/);
    assert.match(body.append, /warehouse_map/);
    // Sending with the source granted it to the Bot, so the per-turn list names it in the
    // resident context; the "you are speaking in its context" note stays at the end of the turn.
    assert.match(body.context, /当前授权给你的资料仓库来源（共 1 个）：\n- 《随手记》（文件夹）/);
    assert.doesNotMatch(body.append, /当前授权给你的资料仓库来源/);
    assert.doesNotMatch(body.context, /用户在这条消息里选了/);
    // The pick is spent by that message: the next turn without picks gets no context note.
    const second = await send("ctx-input-2");
    const later = await guidance(second.runId);
    assert.doesNotMatch(later.append ?? "", /随手记/);
    assert.doesNotMatch(later.append ?? "", /资仓库来源作为语境/);
    // Group turns never receive a private chat's picked context.
    const group = f.store.createConversation("group", [f.bot.id], "Synthetic group");
    const groupBody = await guidance(
      first.runId,
      f.store.engineSessionKey(group.id, f.bot.id),
    );
    assert.doesNotMatch(groupBody.append ?? "", /随手记/);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("granted warehouse sources are named up front, except in a shared group", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(
    undefined, nativeToken, undefined, undefined, undefined, undefined, undefined,
    (sessionKey) => (sessionKey.includes(":shared:") ? "共享群场景" : undefined),
  );
  try {
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const guidance = async (key: string, runId: string, agentId = f.bot.agentId) => {
      const response = await fetch(`${f.url}/api/kernel/product-guidance`, {
        method: "POST",
        headers: { authorization: `Bearer ${nativeToken}`, "content-type": "application/json" },
        body: JSON.stringify({ agentId, sessionKey: key, runId }),
      });
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).context as string;
    };
    // Nothing granted: no list at all (the static prompt says the Bot has a warehouse and can
    // ask the user to grant a source).
    assert.doesNotMatch(await guidance(sessionKey, "granted-before"), /当前授权给你的资料仓库来源/);
    const source = await f.warehouse.addSource({
      kind: "local_dir",
      locator: "/synthetic/notes",
      name: "随手记",
      botIds: [f.bot.id],
    });
    f.store.put("warehouseOrganizes", {
      id: source.id,
      sourceId: source.id,
      status: "ok",
      active: {
        title: "项目笔记",
        tags: [],
        pitch: "",
        guide: "",
        highlights: [],
        botIds: [],
      },
    });
    const granted = await guidance(sessionKey, "granted-after");
    assert.match(granted, /当前授权给你的资料仓库来源（共 1 个）：\n- 《项目笔记》（文件夹）/);
    assert.match(granted, /warehouse_map/);
    // A shared-group turn keeps the Bot's rules but never receives its private source list.
    const shared = await guidance(
      `agent:${f.bot.agentId}:livingbot:shared:g1:${f.bot.id}:e1`,
      "granted-shared",
    );
    assert.match(shared, /共享群场景/);
    assert.doesNotMatch(shared, /项目笔记/);
    // Another Bot's private chat never sees a source that is not granted to it.
    const other = f.store.createBot({ name: "Other Bot" });
    const otherConversation = f.store.privateConversation(other.id);
    const otherContext = await guidance(
      f.store.engineSessionKey(otherConversation.id, other.id),
      "granted-other",
      other.agentId,
    );
    assert.doesNotMatch(otherContext, /项目笔记/);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a turn handed a local Office file is told which skill owes it, at the end of the turn", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  try {
    const task = await f.service.submit({
      submissionId: "office-guidance", botId: f.bot.id,
      conversationId: f.conversation.id, message: "把合计补齐，按「补充表.csv」的口径",
    });
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    const source = f.store.get<SubmissionRecord>("submissions", "office-guidance")!;
    f.store.put<Artifact>("artifacts", {
      id: "office-attachment", botId: f.bot.id, conversationId: f.conversation.id,
      name: "费用明细.xlsx", path: "/synthetic/费用明细.xlsx",
      mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      bytes: 2048, digest: "0".repeat(64), createdAt: Date.now(), origin: "attachment",
    });
    f.store.put<SubmissionRecord>("submissions", {
      ...source, engineRunId: "office-run", attachmentIds: ["office-attachment"],
    });
    f.store.put<Run>("runs", {
      id: "office-run", taskId: task.id, sessionKey,
      generation: 1, state: "running", lastSequence: -1, createdAt: Date.now(),
    });
    const body = await (await fetch(`${f.url}/api/kernel/product-guidance`, {
      method: "POST",
      headers: { authorization: `Bearer ${nativeToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId: f.bot.agentId, sessionKey, runId: "office-run" }),
    })).json();
    // The catalogue lists all five Office skills without saying which extension belongs to
    // which, so the turn is told; guessing produced hand-written workbooks that lost formulas.
    assert.match(body.append, /local-office-tables/);
    assert.match(body.append, /费用明细\.xlsx、补充表\.csv/);
    // The work methods stay where they were: this turn's file is added, nothing is replaced.
    assert.match(body.context, /先查清单再动手/);
    assert.doesNotMatch(body.context, /local-office-tables/);
    assert.notEqual(body.placement, "append");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a scheduled daily review gets its batch at the end of the turn, not in the system prompt", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  try {
    const task = await f.service.submit({
      submissionId: "review-guidance", botId: f.bot.id,
      conversationId: f.conversation.id, message: "Ship the invoice set",
    });
    const messages = f.store.visibleMessages(f.conversation.id);
    const covered = messages[messages.length - 1]!;
    f.store.put("tasks", {
      ...task,
      dailyReview: {
        routineId: `builtin:daily-review:${f.bot.id}`, botId: f.bot.id,
        from: { at: 0, id: "" }, to: { at: covered.createdAt, id: covered.id },
        messageIds: [covered.id], truncated: false,
      },
    });
    const response = await fetch(`${f.url}/api/kernel/product-guidance`, {
      method: "POST",
      headers: { authorization: `Bearer ${nativeToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        agentId: f.bot.agentId,
        sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
        runId: "review-guidance",
      }),
    });
    const body = await response.json();
    // Placed in the system prompt, a full batch read as background and the review answered
    // with the empty-batch line; the material belongs next to the routine prompt instead.
    assert.equal(body.placement, "append");
    assert.match(body.context, /本批待复盘内容（1 条）/);
    assert.match(body.context, /Ship the invoice set/);
    assert.doesNotMatch(body.context, /回复规范/);
    // A review run is handed its batch and the review prompt; resident work methods pasted in
    // here would be read as review material and analysed instead of the messages.
    assert.doesNotMatch(body.context, /先查清单再动手|三次不成换方法|目标打架就摊开说/);
    // The user's rules are not review material: they stay in force on the scheduled turn too.
    await fetch(`${f.url}/api/preferences`, {
      method: "POST",
      headers: { ...f.headers, "content-type": "application/json" },
      body: JSON.stringify({ "livingbot.sharedRules": "复盘也只说结论。" }),
    });
    const ruled = await fetch(`${f.url}/api/kernel/product-guidance`, {
      method: "POST",
      headers: { authorization: `Bearer ${nativeToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        agentId: f.bot.agentId,
        sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
        runId: "review-guidance",
      }),
    });
    assert.match((await ruled.json()).context, /复盘也只说结论/);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a stored figure returns to the reply renderer by reference", async () => {
  const f = await fixture(undefined, "native-tool-token-with-at-least-32-characters");
  try {
    const body = {
      title: "Synthetic flow", code: '<svg viewBox="0 0 680 120"><rect width="10" height="10"/></svg>',
      format: "svg", loadingMessages: ["drafting"],
    };
    const denied = await fetch(`${f.url}/api/kernel/figures`, {
      method: "POST", headers: { ...f.headers, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal(denied.status, 401);
    const stored = await fetch(`${f.url}/api/kernel/figures`, {
      method: "POST",
      headers: { authorization: "Bearer native-tool-token-with-at-least-32-characters", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const storedText = await stored.text();
    assert.equal(stored.status, 201, storedText);
    const { id } = JSON.parse(storedText) as { id: string };
    const fetched = await fetch(`${f.url}/api/figures/${id}`, { headers: f.headers });
    assert.equal(fetched.status, 200);
    assert.deepEqual(await fetched.json(), { title: body.title, code: body.code, format: "svg", loadingMessages: ["drafting"] });
    assert.equal((await fetch(`${f.url}/api/figures/00000000-0000-0000-0000-000000000000`, { headers: f.headers })).status, 404);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("local API authenticates, rejects foreign origins and hostile Host headers", async () => {
  const f = await fixture();
  try {
    assert.equal((await fetch(`${f.url}/api/snapshot`)).status, 401);
    assert.equal((await fetch(`${f.url}/api/snapshot`, { headers: { ...f.headers, origin: "https://untrusted.example" } })).status, 403);
    const hostileHost = await new Promise<number | undefined>((resolve, reject) => {
      const call = request(`${f.url}/api/snapshot`, { headers: { ...f.headers, host: "untrusted.example" } }, (response) => {
        response.resume(); resolve(response.statusCode);
      });
      call.on("error", reject); call.end();
    });
    assert.equal(hostileHost, 403);
    const snapshot = await fetch(`${f.url}/api/snapshot`, { headers: f.headers });
    assert.equal(snapshot.status, 200);
    assert.equal((await snapshot.json()).bots[0].name, "Example Bot");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("workspace file browsing reads only the selected Bot's local workspace", async () => {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/workspace-api-");
  const f = await fixture(undefined, undefined, resolve(root, "workspaces"));
  try {
    const path = await new Workspaces(resolve(root, "workspaces")).write(
      f.bot.agentId, "projects", "demo/result.txt", "Synthetic result",
    );
    const listing = await fetch(
      `${f.url}/api/bots/${f.bot.id}/workspace-files?path=projects/demo`,
      { headers: f.headers },
    );
    assert.equal(listing.status, 200);
    assert.deepEqual(await listing.json(), [
      { path: "projects/demo/result.txt", kind: "file", size: 16 },
    ]);
    const other = f.store.createBot({ name: "Other Bot", agentId: "other" });
    assert.deepEqual(await (await fetch(`${f.url}/api/bots/${other.id}/workspace-files?path=projects/demo`, {
      headers: f.headers,
    })).json(), []);
    assert.ok(path.endsWith("/projects/demo/result.txt"));
    assert.equal((await fetch(`${f.url}/api/bots/${f.bot.id}/workspace-files?path=../outside`, {
      headers: f.headers,
    })).status, 400);
    const content = await fetch(
      `${f.url}/api/bots/${f.bot.id}/workspace-files/content?path=projects/demo/result.txt`,
      { headers: f.headers },
    );
    assert.equal(content.status, 200);
    assert.deepEqual(await content.json(), {
      path: "projects/demo/result.txt", content: "Synthetic result",
    });
    assert.equal((await fetch(
      `${f.url}/api/bots/${f.bot.id}/workspace-files/content?path=../outside`,
      { headers: f.headers },
    )).status, 400, "a read stays inside the Bot's own workspace");
    assert.equal((await fetch(
      `${f.url}/api/bots/${other.id}/workspace-files/content?path=projects/demo/result.txt`,
      { headers: f.headers },
    )).status, 400, "another Bot cannot read it by the same relative path");
    const download = await fetch(
      `${f.url}/api/bots/${f.bot.id}/workspace-files/download?path=projects/demo/result.txt`,
      { headers: f.headers },
    );
    assert.equal(download.status, 200);
    assert.deepEqual(await download.json(), {
      path: "projects/demo/result.txt",
      contentBase64: Buffer.from("Synthetic result").toString("base64"),
    });
    assert.equal((await fetch(
      `${f.url}/api/bots/${f.bot.id}/workspace-files/download?path=../outside`,
      { headers: f.headers },
    )).status, 400, "a download stays inside the Bot's own workspace");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("local to-dos persist per Bot, update status and hide removals without deleting records", async () => {
  const f = await fixture();
  try {
    const other = f.store.createBot({ name: "Other Bot" });
    const post = (path: string, input: unknown) => fetch(`${f.url}${path}`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    const createdResponse = await post("/api/scratchpad", { botId: f.bot.id, title: "  Review the plan  " });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json() as ScratchpadItem;
    assert.equal(created.title, "Review the plan");
    assert.deepEqual(await (await fetch(`${f.url}/api/scratchpad?botId=${f.bot.id}`, { headers: f.headers })).json(), [created]);
    assert.deepEqual(await (await fetch(`${f.url}/api/scratchpad?botId=${other.id}`, { headers: f.headers })).json(), []);
    const updated = await (await fetch(`${f.url}/api/scratchpad/${created.id}/update`, {
      method: "PATCH", headers: f.headers, body: JSON.stringify({ status: "done" }),
    })).json() as ScratchpadItem;
    assert.equal(updated.status, "done");
    assert.deepEqual(await (await fetch(`${f.url}/api/scratchpad?botId=${f.bot.id}`, { headers: f.headers })).json(), []);
    assert.deepEqual(await (await fetch(`${f.url}/api/scratchpad?botId=${f.bot.id}&includeDone=1`, { headers: f.headers })).json(), [updated]);
    assert.equal((await fetch(`${f.url}/api/scratchpad/${created.id}/remove`, {
      method: "DELETE", headers: f.headers,
    })).status, 200);
    assert.equal(f.store.get<ScratchpadItem>("scratchpad", created.id)?.removedAt !== undefined, true);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("to-dos group by quadrant, keep creation order inside a group, purge old completed ones and clear on request", async () => {
  const f = await fixture();
  try {
    const post = (path: string, input: unknown) => fetch(`${f.url}${path}`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    const make = async (title: string, quadrant?: string, createdAt?: string) => {
      const created = await (await post("/api/scratchpad", {
        botId: f.bot.id, title, ...(quadrant ? { quadrant } : {}),
      })).json() as ScratchpadItem;
      if (createdAt) {
        const saved = f.store.saveScratchpad({ ...created, createdAt, updatedAt: createdAt });
        return saved;
      }
      return created;
    };
    const defaultItem = await make("default item", undefined, "2026-01-01T10:00:00.000Z");
    assert.equal(defaultItem.quadrant, "not-urgent-not-important");
    const urgentOld = await make("urgent old", "urgent-important", "2026-01-01T08:00:00.000Z");
    const urgentNew = await make("urgent new", "urgent-important", "2026-01-01T09:00:00.000Z");
    const important = await make("important", "important-not-urgent", "2026-01-01T07:00:00.000Z");

    // Editing an older item must not move it above a newer one in the same quadrant.
    await fetch(`${f.url}/api/scratchpad/${urgentOld.id}/update`, {
      method: "PATCH", headers: f.headers, body: JSON.stringify({ notes: "edited later" }),
    });
    const list = await (await fetch(`${f.url}/api/scratchpad?botId=${f.bot.id}`, { headers: f.headers })).json() as ScratchpadItem[];
    assert.deepEqual(list.map((item) => item.id), [urgentNew.id, urgentOld.id, important.id, defaultItem.id]);
    assert.equal((await post("/api/scratchpad", { botId: f.bot.id, title: "bad", quadrant: "nope" })).status, 400);

    // Completed items older than three days are dropped on the next read; newer ones stay.
    const doneOld = await make("done long ago", "urgent-important");
    const doneFresh = await make("done just now", "urgent-important");
    for (const item of [doneOld, doneFresh]) {
      await fetch(`${f.url}/api/scratchpad/${item.id}/update`, {
        method: "PATCH", headers: f.headers, body: JSON.stringify({ status: "done" }),
      });
    }
    const storedOld = f.store.get<ScratchpadItem>("scratchpad", doneOld.id)!;
    f.store.saveScratchpad({
      ...storedOld, updatedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const afterPurge = await (await fetch(`${f.url}/api/scratchpad?botId=${f.bot.id}&includeDone=1`, { headers: f.headers })).json() as ScratchpadItem[];
    assert.equal(afterPurge.some((item) => item.id === doneOld.id), false);
    assert.equal(afterPurge.some((item) => item.id === doneFresh.id), true);

    const cleared = await post("/api/scratchpad/clear-done", { botId: f.bot.id });
    assert.equal(cleared.status, 200);
    assert.deepEqual(await cleared.json(), { ok: true, cleared: 1 });
    const afterClear = await (await fetch(`${f.url}/api/scratchpad?botId=${f.bot.id}&includeDone=1`, { headers: f.headers })).json() as ScratchpadItem[];
    assert.equal(afterClear.some((item) => item.id === doneFresh.id), false);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("group editing preserves membership rules, cancels removed recipients and archives without losing history", async () => {
  const f = await fixture();
  try {
    const second = f.store.createBot({ name: "Second" });
    const third = f.store.createBot({ name: "Third" });
    const group = f.store.createConversation("group", [f.bot.id, second.id], "Project");
    const task = await f.service.submit({
      submissionId: "group-member-running", conversationId: group.id, botId: second.id, message: "Working",
    });
    const edit = (body: unknown) => fetch(`${f.url}/api/conversations/${group.id}`, {
      method: "PATCH", headers: f.headers, body: JSON.stringify(body),
    });
    assert.equal((await edit({ botIds: [f.bot.id, "unknown-bot"] })).status, 400);
    assert.equal((await edit({ botIds: [f.bot.id, third.id], expectedBotIds: [f.bot.id] })).status, 409);
    assert.equal((await edit({ botIds: [f.bot.id] })).status, 400);
    const section = f.store.createBotSection("Project");
    const response = await edit({
      title: "Renamed", botIds: [f.bot.id, third.id], expectedBotIds: group.botIds,
      pinned: true, sectionId: section.id,
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).botIds, [f.bot.id, third.id]);
    assert.equal(f.store.get<{ status: string }>("tasks", task.id)?.status, "stopping");
    const archived = await edit({ archived: true });
    assert.equal(archived.status, 200);
    assert.equal(f.store.messages(group.id).length, 1);
    assert.throws(() => f.store.beginGroup({
      submissionId: "archived-input", conversationId: group.id, botIds: [f.bot.id], message: "No",
    }));
    assert.equal((await edit({ archived: false })).status, 200);
    assert.equal(f.store.get<{ archivedAt?: number }>("conversations", group.id)?.archivedAt, undefined);
    // DELETE removes the group outright: transcript and records go with it.
    await f.service.submit({
      submissionId: "group-delete-running", conversationId: group.id, botId: f.bot.id, message: "Still working",
    });
    const removed = await fetch(`${f.url}/api/conversations/${group.id}`, { method: "DELETE", headers: f.headers });
    assert.equal(removed.status, 200);
    assert.equal(f.store.get("conversations", group.id), undefined);
    assert.equal(f.store.messages(group.id).length, 0);
    assert.equal((await fetch(`${f.url}/api/conversations/${f.conversation.id}`, {
      method: "DELETE", headers: f.headers,
    })).status, 404);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("only the user can share selected messages with a group and revoke future recall", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  try {
    const other = f.store.createBot({ name: "Other" });
    const group = f.store.createConversation("group", [other.id], "Shared project");
    const input = {
      id: "stable-http-sharing-identity", sourceConversationId: f.conversation.id,
      destinationConversationId: group.id, messageIds: ["selected-private-message"],
    };
    f.store.put("messages", {
      id: input.messageIds[0], conversationId: f.conversation.id, role: "user",
      blocks: [{ id: "text", kind: "text", text: "Selected excerpt" }],
      final: true, createdAt: 1, updatedAt: 1,
    });
    const path = "/api/context-shares";
    const post = (value: unknown, headers = f.headers) => fetch(f.url + path, {
      method: "POST", headers, body: JSON.stringify(value),
    });
    assert.equal((await post(input, { ...f.headers, authorization: `Bearer ${nativeToken}` })).status, 401);
    assert.equal((await post({ ...input, destinationConversationId: f.conversation.id })).status, 400);
    assert.equal((await post({ ...input, messageIds: ["unowned-message"] })).status, 400);
    assert.equal((await post(input)).status, 201);
    assert.equal((await post(input)).status, 201);
    assert.equal(f.store.list("contextShares").length, 1);
    const recalled = () => f.service.context.candidates({ botId: other.id, destinationConversationId: group.id });
    assert.deepEqual(recalled().map((passage) => passage.text), ["Selected excerpt"]);
    const list = () => fetch(f.url + path + `?sourceConversationId=${f.conversation.id}`, { headers: f.headers });
    assert.equal((await (await list()).json()).shares.length, 1);
    const revokePath = `${f.url}${path}/${input.id}/revoke`;
    assert.equal((await fetch(revokePath, { method: "POST", headers: { ...f.headers, authorization: `Bearer ${nativeToken}` }, body: "{}" })).status, 401);
    assert.equal((await fetch(revokePath, { method: "POST", headers: f.headers, body: "{}" })).status, 200);
    assert.equal((await post(input)).status, 201);
    assert.deepEqual(recalled(), []);
    assert.equal((await (await list()).json()).shares.length, 0);
    assert.equal(f.store.messages(f.conversation.id).length, 1);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("file batch endpoints require user authentication and validate bounded input", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  const url = `${f.url}/api/file-batches`;
  const body = JSON.stringify({
    id: "file-batch-http-identity", botId: f.bot.id, conversationId: f.conversation.id,
    instruction: "Process files separately", attachmentIds: [],
  });
  try {
    assert.equal((await fetch(url, { method: "POST", body })).status, 401);
    assert.equal((await fetch(url, { method: "POST", headers: {
      ...f.headers, authorization: `Bearer ${nativeToken}`,
    }, body })).status, 401);
    assert.equal((await fetch(url, { method: "POST", headers: f.headers, body })).status, 400);
    assert.equal((await fetch(`${url}/unknown-batch/retry`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ retryId: "file-batch-retry-http-identity" }),
    })).status, 400);
    assert.equal(f.store.snapshot().fileBatches.length, 0);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("widget reads require an authenticated saved message reference and retain its native session", async () => {
  const f = await fixture();
  const calls: unknown[] = [];
  f.kernel.request = async <T>(method: string, input?: unknown): Promise<T> => {
    calls.push({ method, input });
    return { html: "<html>synthetic preview</html>", sandboxPort: 1234 } as T;
  };
  f.store.put("messages", {
    id: "engine:preview", conversationId: f.conversation.id, botId: f.bot.id, role: "assistant",
    blocks: [{ id: "widget:cv_example", kind: "widget", title: "Example", docId: "cv_example", sessionKey: "owned-session" }],
    final: true, createdAt: 1, updatedAt: 1,
  });
  const path = "/api/messages/engine%3Apreview/widgets/widget%3Acv_example";
  try {
    assert.equal((await fetch(f.url + path)).status, 401);
    assert.equal((await fetch(f.url + path.replace("cv_example", "cv_foreign"), { headers: f.headers })).status, 404);
    assert.equal(calls.length, 0);
    const response = await fetch(f.url + path + "?docId=cv_foreign", { headers: f.headers });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { html: "<html>synthetic preview</html>" });
    assert.deepEqual(calls, [{
      method: "canvas.document.view", input: { docId: "cv_example", sessionKey: "owned-session" },
    }]);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("package preview, export and install endpoints require user credentials; reads do not publish Bots", async () => {
  const f = await fixture();
  const nativeToolToken = randomBytes(32).toString("hex");
  let reads = 0;
  const bundle = {
    format: "livingbot-package-v1", id: "example-bot", kind: "bot", name: "Example Bot",
    description: "Synthetic public package", author: "Example author", version: "1.0.0", license: "MIT",
    permissions: [], files: [{ path: "SOUL.md", text: "Synthetic public identity" }],
  };
  const marketplace = new Marketplace(f.store, { read: async () => {
    reads++;
    return { source: { repository: "example/bots", path: "livingbot.json", commit: "a".repeat(40), blob: "b".repeat(40) },
      bytes: Buffer.from(JSON.stringify(bundle)) };
  } });
  const api = createWorkbenchApi({ service: f.service, token: f.headers.authorization.slice(7), nativeToolToken, marketplace });
  const url = await api.listen();
  try {
    for (const path of ["/api/marketplace/preview", "/api/marketplace/export", "/api/marketplace/install", "/api/marketplace/access", "/api/marketplace/update",
      "/api/marketplace/share/files", "/api/marketplace/share/preview", "/api/marketplace/share/export", "/api/marketplace/share/upload",
      "/api/marketplace/catalog/preview", "/api/marketplace/catalog/entry", "/api/marketplace/catalog/submission"]) {
      assert.equal((await fetch(`${url}${path}`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${nativeToolToken}` }, body: "{}",
      })).status, 401);
    }
    assert.equal(reads, 0);
    const response = await fetch(`${url}/api/marketplace/preview`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ repository: "example/bots" }),
    });
    assert.equal(response.status, 201);
    const preview = await response.json();
    assert.equal((await fetch(`${url}/api/marketplace/previews/${preview.id}`, { headers: f.headers })).status, 200);
    const exported = await fetch(`${url}/api/marketplace/export`, { method: "POST", headers: f.headers, body: JSON.stringify(bundle) });
    assert.equal(exported.status, 200);
    assert.equal((await exported.json()).filename, "example-bot-1.0.0.livingbot.json");
    assert.deepEqual(await (await fetch(`${url}/api/marketplace/installations`, { headers: f.headers })).json(), []);
    assert.equal((await fetch(`${url}/api/marketplace/access`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ id: "invalid", enabled: "false" }),
    })).status, 400);
    assert.equal((await fetch(`${url}/api/marketplace/update`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ replaceIdentity: "false" }),
    })).status, 400);
    assert.equal(f.store.list("bots").length, 1);
  } finally { await api.close(); await f.api.close(); f.service.detach(); f.store.close(); }
});

test("result reads require user credentials and preserve one durable read receipt", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  try {
    const task = await f.service.submit({
      submissionId: "notification-input", botId: f.bot.id, conversationId: f.conversation.id, message: "Synthetic result",
    });
    f.kernel.emit("observation", { type: "frame", generation: 1, frame: {
      event: "chat", payload: {
        runId: "notification-input", sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
        state: "final", message: { content: "Synthetic final" },
      },
    } });
    const notification = f.store.snapshot().notifications[0];
    assert.equal(notification.taskId, task.id);
    const endpoint = `${f.url}/api/notifications/${encodeURIComponent(notification.id)}/read`;
    assert.equal((await fetch(endpoint, { method: "POST" })).status, 401);
    assert.equal((await fetch(endpoint, {
      method: "POST", headers: { authorization: `Bearer ${nativeToken}` },
    })).status, 401);
    assert.equal(f.store.snapshot().notifications[0].readAt, undefined);
    const read = await (await fetch(endpoint, { method: "POST", headers: f.headers })).json();
    assert.equal(typeof read.readAt, "number");
    assert.deepEqual(await (await fetch(endpoint, { method: "POST", headers: f.headers })).json(), read);
    assert.equal((await fetch(`${f.url}/api/notifications/unknown/read`, { method: "POST", headers: f.headers })).status, 400);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("only user credentials may authorize continuation of an interrupted task", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  try {
    const task = await f.service.submit({
      submissionId: "interrupted-input", conversationId: f.conversation.id, botId: f.bot.id, message: "Synthetic work",
    });
    f.store.updateTask(task.id, "interrupted");
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    f.service.kernel.recoverHistory = async () => ({ messages: [], sessionInfo: {
      key: sessionKey, sessionId: "synthetic-session", hasActiveRun: false, activeLeafEntryId: null,
    } });
    const endpoint = `${f.url}/api/tasks/${task.id}/continue`;
    const input = JSON.stringify({ submissionId: "authorized-continuation" });
    assert.equal((await fetch(endpoint, { method: "POST", body: input })).status, 401);
    assert.equal((await fetch(endpoint, {
      method: "POST", headers: { ...f.headers, authorization: `Bearer ${nativeToken}` }, body: input,
    })).status, 401);
    assert.equal(f.store.list("submissions").length, 1);
    assert.equal((await fetch(endpoint, { method: "POST", headers: f.headers, body: "{}" })).status, 400);
    const continued = await fetch(endpoint, { method: "POST", headers: f.headers, body: input });
    assert.equal(continued.status, 202);
    assert.equal((await continued.json()).id, task.id);
    assert.equal((await fetch(endpoint, { method: "POST", headers: f.headers, body: input })).status, 202);
    assert.equal(f.store.list("tasks").length, 1);
    assert.equal(f.store.list("submissions").length, 2);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("scheduled work requires user authentication, explicit enabled state and an observed revision", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  let native: NativeRoutine;
  let creates = 0;
  let changes = 0;
  const provider: RoutineProvider = {
    async list(agentId) { return native?.agentId === agentId ? [native] : []; },
    async create(definition) {
      creates++;
      return native = { ...definition, id: "synthetic-native-job", revision: "revision-one", enabled: true };
    },
    async get() { return native; },
    async setEnabled(_id, revision, enabled) {
      assert.equal(revision, native.revision);
      changes++;
      return native = { ...native, enabled, revision: "revision-two" };
    },
    async update(_id, revision, edit) {
      assert.equal(revision, native.revision);
      return native = { ...native, ...edit, revision: "edited-revision" };
    },
    async history() { return { entries: [], hasMore: false }; },
    async remove() {},
    async runNow() { return { runId: null }; },
  };
  const f = await fixture(undefined, nativeToken, undefined, undefined, undefined, provider);
  try {
    const endpoint = `${f.url}/api/routines`;
    const input = {
      id: "synthetic-routine", botId: f.bot.id, conversationId: f.conversation.id,
      name: "Synthetic work", message: "Synthetic scheduled task", schedule: { kind: "every", everyMs: 60_000 },
    };
    const unauthorized: Record<string, string>[] = [{}, { authorization: `Bearer ${nativeToken}`, "content-type": "application/json" }];
    for (const headers of unauthorized) {
      assert.equal((await fetch(endpoint, { headers })).status, 401);
      assert.equal((await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(input) })).status, 401);
    }
    assert.equal(creates, 0);
    const created = await fetch(endpoint, { method: "POST", headers: f.headers, body: JSON.stringify(input) });
    assert.equal(created.status, 201);
    const schedule = await created.json() as { revision: string };
    const access = `${endpoint}/${input.id}/access`;
    for (const enabled of ["false", null, 0, {}]) assert.equal((await fetch(access, {
      method: "POST", headers: f.headers, body: JSON.stringify({ enabled, revision: schedule.revision }),
    })).status, 400);
    assert.equal((await fetch(access, {
      method: "POST", headers: f.headers, body: JSON.stringify({ enabled: false }),
    })).status, 400);
    assert.equal((await fetch(access, {
      method: "POST", headers: { ...f.headers, authorization: `Bearer ${nativeToken}` },
      body: JSON.stringify({ enabled: false, revision: schedule.revision }),
    })).status, 401);
    assert.equal(changes, 0);
    assert.equal((await fetch(access, {
      method: "POST", headers: f.headers, body: JSON.stringify({ enabled: false, revision: schedule.revision }),
    })).status, 200);
    assert.equal(changes, 1);
    const update = `${endpoint}/${input.id}/update`;
    const edit = { name: "Revised scheduled work", message: "Updated task", schedule: input.schedule, revision: "revision-two" };
    assert.equal((await fetch(update, {
      method: "POST", headers: { ...f.headers, authorization: `Bearer ${nativeToken}` }, body: JSON.stringify(edit),
    })).status, 401);
    assert.equal((await fetch(update, {
      method: "POST", headers: f.headers, body: JSON.stringify({ ...edit, revision: "" }),
    })).status, 400);
    const edited = await fetch(update, { method: "POST", headers: f.headers, body: JSON.stringify(edit) });
    assert.equal(edited.status, 200);
    const saved = await edited.json();
    assert.equal(saved.name, edit.name);
    assert.equal(saved.nativeId, "synthetic-native-job");
    assert.equal(saved.enabled, false);
    assert.equal((await fetch(`${endpoint}/${input.id}/history`, { headers: f.headers })).status, 200);
    assert.equal((await fetch(`${endpoint}/${input.id}/refresh`, { method: "POST", headers: f.headers, body: "{}" })).status, 200);
    native = { ...native, id: "bot-created", declarationKey: undefined, revision: "bot-revision" };
    const discovered = await fetch(endpoint, { headers: f.headers });
    assert.equal(discovered.status, 200);
    const imported = (await discovered.json()).routines.find((row: { nativeId: string }) => row.nativeId === "bot-created");
    assert.equal(imported.id, "native:bot-created");
    assert.equal(imported.botId, f.bot.id);
    assert.equal(imported.conversationId, f.conversation.id);
    const cursor = f.store.cursor();
    assert.equal((await fetch(endpoint, { headers: f.headers })).status, 200);
    assert.equal(f.store.cursor(), cursor);
    assert.equal((await fetch(`${endpoint}/${encodeURIComponent(imported.id)}/access`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ enabled: true, revision: imported.revision }),
    })).status, 200);
    assert.equal(native.id, "bot-created");
    assert.equal(native.enabled, true);
    assert.equal(creates, 1, "Discovery and panel operations must retain the Bot's original job");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("input mode is validated before dispatch and steering cannot be changed by retry", async () => {
  const f = await fixture();
  try {
    const input = { submissionId: "steering", conversationId: f.conversation.id, botId: f.bot.id, message: "Synthetic additional requirement" };
    for (const queueMode of ["interrupt", "collect", true, {}, null]) {
      const response = await fetch(`${f.url}/api/submissions`, {
        method: "POST", headers: f.headers, body: JSON.stringify({ ...input, queueMode }),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(f.store.list("submissions").length, 0);
    const response = await fetch(`${f.url}/api/submissions`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ ...input, queueMode: "steer" }),
    });
    assert.equal(response.status, 202);
    assert.equal(f.store.get<{ queueMode: string }>("submissions", input.submissionId)?.queueMode, "steer");
    const changed = await fetch(`${f.url}/api/submissions`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ ...input, queueMode: "followup" }),
    });
    assert.ok(changed.status >= 400);
    assert.equal(f.store.messages(f.conversation.id).length, 1);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("the acceptance receipt carries the run and the message's place", async () => {
  const f = await fixture();
  try {
    const input = { submissionId: "receipt-input", conversationId: f.conversation.id, botId: f.bot.id, message: "Hello" };
    const response = await fetch(`${f.url}/api/submissions`, { method: "POST", headers: f.headers, body: JSON.stringify(input) });
    assert.equal(response.status, 202);
    const receipt = await response.json();
    const submission = f.store.get<{ taskId: string; engineRunId?: string }>("submissions", input.submissionId)!;
    assert.equal(receipt.id, submission.taskId);
    assert.equal(receipt.runId, submission.engineRunId);
    assert.ok(receipt.runId, "A sender needs the run it started without reading the task again");
    assert.equal(receipt.seq, f.store.visibleMessages(f.conversation.id).findIndex((message) => message.id === `input:${input.submissionId}`));
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("submission endpoints retain quoted messages for private and group transcripts", async () => {
  const f = await fixture();
  try {
    const group = f.store.createConversation("group", [f.bot.id], "Example group");
    for (const conversation of [f.conversation, group]) {
      f.store.put<Message>("messages", {
        id: `original-${conversation.id}`, conversationId: conversation.id, role: "assistant",
        botId: f.bot.id, blocks: [{ id: "text", kind: "text", text: "Original" }],
        final: true, createdAt: 1, updatedAt: 1,
      });
      const response = await fetch(`${f.url}/api/${conversation.kind === "group" ? "group-submissions" : "submissions"}`, {
        method: "POST", headers: f.headers, body: JSON.stringify({
          submissionId: `reply-${conversation.id}`, conversationId: conversation.id,
          botId: f.bot.id, botIds: [f.bot.id], message: "Explain",
          replyToMessageId: `original-${conversation.id}`, replyQuote: "Original",
        }),
      });
      assert.equal(response.status, 202);
      const reply = f.store.visibleMessages(conversation.id).at(-1)!;
      assert.equal(reply.replyToMessageId, `original-${conversation.id}`);
      assert.equal(reply.replyQuote, "Original");
    }
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("connection management requires user authentication and explicit boolean global changes", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const changes: unknown[] = [];
  const connections: ServiceConnections = {
    async list() { return [{ name: "example", transport: "stdio", enabled: true, auth: "none" }]; },
    async add(input) { changes.push(input); },
    async setEnabled(name, enabled) { changes.push({ name, enabled }); },
    async update(name, input) { changes.push({ name, input }); },
    async remove(name) { changes.push({ removed: name }); },
  };
  const f = await fixture(undefined, nativeToken, undefined, undefined, connections);
  try {
    const url = `${f.url}/api/connections`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${nativeToken}` } })).status, 401);
    assert.equal((await fetch(url, { method: "POST", headers: {
      ...f.headers, authorization: `Bearer ${nativeToken}`,
    }, body: JSON.stringify({ name: "bad", transport: "stdio", command: "node" }) })).status, 401);
    const listed = await fetch(url, { headers: f.headers });
    assert.deepEqual(await listed.json(), [{ name: "example", transport: "stdio", enabled: true, auth: "none" }]);
    const added = await fetch(url, { method: "POST", headers: f.headers,
      body: JSON.stringify({ name: "new", transport: "stdio", command: "node" }) });
    assert.equal(added.status, 201);
    const toggle = (enabled: unknown) => fetch(`${url}/example/access`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ enabled }),
    });
    assert.equal((await toggle("false")).status, 400);
    assert.equal((await toggle(false)).status, 200);
    assert.equal((await fetch(`${url}/example/update`, {
      method: "POST", headers: { ...f.headers, authorization: `Bearer ${nativeToken}` }, body: '{"args":[]}',
    })).status, 401);
    assert.equal((await fetch(`${url}/example/update`, {
      method: "POST", headers: f.headers, body: '{"args":[]}',
    })).status, 200);
    for (const confirmed of [undefined, false, "true"]) assert.equal((await fetch(`${url}/example/remove`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ confirmed }),
    })).status, 400);
    assert.equal((await fetch(`${url}/example/remove`, {
      method: "POST", headers: f.headers, body: '{"confirmed":true}',
    })).status, 200);
    assert.deepEqual(changes, [
      { name: "new", transport: "stdio", command: "node" }, { name: "example", enabled: false },
      { name: "example", input: { args: [] } }, { removed: "example" },
    ]);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("memory management uses the selected Bot agent and denies native tool credentials", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const reference = { providerId: "memory-core", id: "MEMORY.md" };
  const provider = new OpenClawMemory({
    async request<T>(method: string, params: unknown): Promise<T> {
      const input = params as Record<string, unknown>;
      calls.push({ method, params: input });
      const envelope = { version: 2, agentId: input.agentId, providerId: "memory-core" };
      return (method === "memory.status" ? { ...envelope, status: "ready" } :
        method === "memory.search" ? { ...envelope, hits: [{ reference, excerpt: "Synthetic memory" }] } :
        { ...envelope, status: "ok", reference, text: "Synthetic source" }) as T;
    },
  });
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken, undefined, provider);
  try {
    const other = f.store.createBot({ name: "Second Bot", agentId: "second-agent" });
    const endpoint = `${f.url}/api/bots/${other.id}/memory`;
    assert.equal((await fetch(endpoint)).status, 401);
    assert.equal((await fetch(endpoint, { headers: { authorization: `Bearer ${nativeToken}` } })).status, 401);
    assert.equal(calls.length, 0);
    assert.equal((await fetch(endpoint, { headers: f.headers })).status, 200);
    assert.equal(calls[0].params.agentId, other.agentId);
    const search = (input: unknown) => fetch(`${endpoint}/search`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    const found = await search({ query: "项目" });
    assert.equal(found.status, 200);
    assert.equal((await found.json()).hits[0].reference.id, reference.id);
    const source = await fetch(`${endpoint}/source`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ reference, from: 3 }),
    });
    assert.equal(source.status, 200);
    assert.equal((await source.json()).text, "Synthetic source");
    assert.deepEqual(calls[2].params, { agentId: other.agentId, reference, from: 3, lines: 100 });
    const accepted = calls.length;
    for (const input of [{ query: "" }, { query: "项目", limit: 51 }, { query: "项目", sources: ["invalid"] }]) {
      assert.equal((await search(input)).status, 400);
    }
    assert.equal((await fetch(`${endpoint}/source`, {
      method: "POST", headers: f.headers, body: JSON.stringify({ reference: { id: "MEMORY.md" } }),
    })).status, 400);
    assert.equal((await fetch(`${f.url}/api/bots/missing/memory`, { headers: f.headers })).status, 400);
    assert.equal(calls.length, accepted);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("forgetting preview requires user authentication and refuses conversations belonging to another Bot", async () => {
  const calls: { agentId: string; sessions: string[] }[] = [];
  const provider: MemoryProvider = {
    async health() { throw new Error("Unexpected health"); },
    async search() { throw new Error("Unexpected search"); },
    async get() { throw new Error("Unexpected get"); },
    async previewForget(agentId, sessions) {
      calls.push({ agentId, sessions });
      return {
        agentId, dryRun: true, sessionIds: [], sessionResolutions: [], entryKeys: [],
        mixedLineageEntryKeys: [], untargetableEntryKeys: [], curatedWrites: [], artifacts: {}, refusals: [],
      };
    },
  };
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken, undefined, provider);
  try {
    const endpoint = `${f.url}/api/bots/${f.bot.id}/memory/forget-preview`;
    const unauthenticated: Record<string, string> = { "content-type": "application/json" };
    const asNativeCallback: Record<string, string> = { ...unauthenticated, authorization: `Bearer ${nativeToken}` };
    for (const headers of [unauthenticated, asNativeCallback]) {
      assert.equal((await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ conversationIds: [f.conversation.id] }) })).status, 401);
    }
    assert.equal(calls.length, 0);
    const other = f.store.createBot({ name: "Moss" });
    const foreign = f.store.privateConversation(other.id);
    assert.equal((await fetch(endpoint, {
      method: "POST", headers: f.headers, body: JSON.stringify({ conversationIds: [f.conversation.id] }),
    })).status, 400);
    for (const conversationIds of [[foreign.id], [], undefined, "invalid"]) {
      assert.equal((await fetch(endpoint, {
        method: "POST", headers: f.headers, body: JSON.stringify({ conversationIds, allowKernelPause: true }),
      })).status, 400);
    }
    assert.equal(calls.length, 0);
    const response = await fetch(endpoint, {
      method: "POST", headers: f.headers, body: JSON.stringify({ conversationIds: [f.conversation.id], allowKernelPause: true }),
    });
    assert.equal(response.status, 200);
    const preview = await response.json();
    assert.equal(preview.report.dryRun, true);
    assert.equal(preview.botId, f.bot.id);
    assert.deepEqual(calls, [{ agentId: f.bot.agentId, sessions: [f.store.engineSessionKey(f.conversation.id, f.bot.id)] }]);
    assert.deepEqual(f.store.get("settings", preview.id), preview);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("memory recovery copies require user credentials, explicit pause and the reviewed digest", async () => {
  let preparations = 0;
  const provider: MemoryProvider = {
    async health() { throw new Error("Not called"); }, async search() { throw new Error("Not called"); }, async get() { throw new Error("Not called"); },
    async previewForget(agentId) {
      return { agentId, dryRun: true, sessionIds: [], sessionResolutions: [], entryKeys: [], mixedLineageEntryKeys: [],
        untargetableEntryKeys: [], curatedWrites: [], artifacts: {}, refusals: [] };
    },
    async prepareForget(_agentId, _sessions, digest) {
      preparations++;
      return { id: "memory-recovery-synthetic", createdAt: 1, digest: "a".repeat(64), previewDigest: digest,
        files: 1, bytes: 4, scope: "kernel-and-selected-workspace" };
    },
  };
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken, undefined, provider);
  try {
    const preview = await f.service.memories!.previewForget(f.bot.id, [f.conversation.id]);
    const endpoint = `${f.url}/api/bots/${f.bot.id}/memory/forget-backup`;
    const input = { previewId: preview.id, digest: preview.digest, allowKernelPause: true };
    assert.equal((await fetch(endpoint, { method: "POST", headers: {
      "content-type": "application/json", authorization: `Bearer ${nativeToken}`,
    }, body: JSON.stringify(input) })).status, 401);
    for (const body of [{ ...input, allowKernelPause: false }, { ...input, digest: "b".repeat(64) }, { ...input, previewId: "unknown" }]) {
      assert.equal((await fetch(endpoint, { method: "POST", headers: f.headers, body: JSON.stringify(body) })).status, 400);
    }
    assert.equal(preparations, 0);
    const response = await fetch(endpoint, { method: "POST", headers: f.headers, body: JSON.stringify(input) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.recovery.previewDigest, preview.digest);
    assert.equal(preparations, 1);
    const inventory = `${f.url}/api/bots/${f.bot.id}/memory/recoveries`;
    assert.equal((await fetch(inventory, { headers: { authorization: `Bearer ${nativeToken}` } })).status, 401);
    const listed = await (await fetch(inventory, { headers: f.headers })).json();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].recovery.digest, result.recovery.digest);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a reviewed recovery copy is copied for its own Bot only after explicit confirmation", async () => {
  let restores = 0;
  const provider: MemoryProvider = {
    async health() { throw new Error("Not called"); }, async search() { throw new Error("Not called"); }, async get() { throw new Error("Not called"); },
    async previewForget(agentId) {
      return { agentId, dryRun: true, sessionIds: [], sessionResolutions: [], entryKeys: [], mixedLineageEntryKeys: [],
        untargetableEntryKeys: [], curatedWrites: [], artifacts: {}, refusals: [] };
    },
    async prepareForget(_agentId, _sessions, digest) {
      return { id: "memory-recovery-synthetic", createdAt: 1, digest: "a".repeat(64), previewDigest: digest,
        files: 1, bytes: 4, scope: "kernel-and-selected-workspace" };
    },
    async restoreForget(recoveryId) {
      restores++;
      return { id: "memory-recovery-synthetic", createdAt: 2, target: `/synthetic/restores/${recoveryId}`,
        files: 1, bytes: 4, source: recoveryId };
    },
  };
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken, undefined, provider);
  try {
    const preview = await f.service.memories!.previewForget(f.bot.id, [f.conversation.id]);
    await f.service.memories!.prepareForget(f.bot.id, preview.id, preview.digest);
    const endpoint = `${f.url}/api/bots/${f.bot.id}/memory/forget-restore`;
    const input = { previewId: preview.id, confirmRestore: true };
    assert.equal((await fetch(endpoint, { method: "POST", headers: {
      "content-type": "application/json", authorization: `Bearer ${nativeToken}`,
    }, body: JSON.stringify(input) })).status, 401);
    assert.equal((await fetch(endpoint, { method: "POST", headers: f.headers,
      body: JSON.stringify({ ...input, confirmRestore: false }) })).status, 400);
    assert.equal(restores, 0);
    for (let index = 0; index < 2; index++) {
      const response = await fetch(endpoint, { method: "POST", headers: f.headers, body: JSON.stringify(input) });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).restores.length, 1);
    }
    assert.equal(restores, 1);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("forgetting apply requires explicit user confirmation and returns one reviewed outcome on retry", async () => {
  let applies = 0;
  const provider: MemoryProvider = {
    async health() { throw new Error("Not called"); }, async search() { throw new Error("Not called"); }, async get() { throw new Error("Not called"); },
    async previewForget(agentId) {
      return { agentId, dryRun: true, sessionIds: ["native"], sessionResolutions: [{ sessionId: "native", source: "live" }],
        entryKeys: [], mixedLineageEntryKeys: [], untargetableEntryKeys: [], curatedWrites: [], artifacts: {}, refusals: [] };
    },
    async applyForget(agentId, _sessions, digest) {
      applies++;
      return { id: "memory-forget-synthetic", agentId, createdAt: 1, status: "completed", files: [],
        recovery: { id: "memory-recovery-synthetic", createdAt: 1, digest: "a".repeat(64), previewDigest: digest,
          files: 1, bytes: 4, scope: "kernel-and-selected-workspace" } };
    },
  };
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken, undefined, provider);
  try {
    const preview = await f.service.memories!.previewForget(f.bot.id, [f.conversation.id]);
    const endpoint = `${f.url}/api/bots/${f.bot.id}/memory/forget-apply`;
    const input = { previewId: preview.id, digest: preview.digest, allowKernelPause: true, confirmForget: true };
    assert.equal((await fetch(endpoint, { method: "POST", headers: {
      "content-type": "application/json", authorization: `Bearer ${nativeToken}`,
    }, body: JSON.stringify(input) })).status, 401);
    for (const body of [{ ...input, confirmForget: false }, { ...input, allowKernelPause: false }, { ...input, digest: "b".repeat(64) }]) {
      assert.equal((await fetch(endpoint, { method: "POST", headers: f.headers, body: JSON.stringify(body) })).status, 400);
    }
    assert.equal(applies, 0);
    for (let index = 0; index < 2; index++) {
      const response = await fetch(endpoint, { method: "POST", headers: f.headers, body: JSON.stringify(input) });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).outcome.status, "completed");
    }
    assert.equal(applies, 1);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("native context endpoint requires its separate credential and a live exact Bot run", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  const endpoint = `${f.url}/api/kernel/conversation-context`;
  try {
    const task = await f.service.submit({
      submissionId: "native-context-http", botId: f.bot.id,
      conversationId: f.conversation.id, message: "Recall this conversation",
    });
    const run = f.store.get<Run>("runs", "native-context-http")!;
    f.store.put("runs", { ...run, state: "running" });
    const input = {
      agentId: f.bot.agentId, sessionKey: run.sessionKey, runId: run.id, operation: "list",
    };
    assert.equal((await fetch(endpoint, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    })).status, 401);
    const headers = { ...f.headers, authorization: `Bearer ${nativeToken}` };
    const accepted = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(input) });
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).conversations[0].id, task.conversationId);
    f.store.put("runs", { ...run, state: "completed" });
    assert.equal((await fetch(endpoint, {
      method: "POST", headers, body: JSON.stringify(input),
    })).status, 400);
    assert.equal((await fetch(`${f.url}/api/snapshot`, { headers })).status, 401);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("scheduled execution binding requires host credentials and exact active native ownership", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  let native: NativeRoutine;
  const provider: RoutineProvider = {
    async list(agentId) { return native?.agentId === agentId ? [native] : []; },
    async create(definition) { return native = { ...definition, id: "native-job", enabled: true, revision: "r1", runningAt: 1 }; },
    async get() { return native; },
    async setEnabled(_id, _revision, enabled) { return native = { ...native, enabled }; },
    async update(_id, _revision, edit) { return native = { ...native, ...edit }; },
    async history() { return { entries: [], hasMore: false }; },
    async remove() {},
    async runNow() { return { runId: null }; },
  };
  const f = await fixture(undefined, nativeToken, undefined, undefined, undefined, provider);
  try {
    await f.service.routines!.create({
      id: "product-routine", botId: f.bot.id, conversationId: f.conversation.id,
      name: "Scheduled work", message: "Synthetic task", schedule: { kind: "every", everyMs: 60_000 },
    });
    const input = {
      trigger: "cron", jobId: "native-job", runId: "native-model-run", sessionId: "native-session",
      agentId: f.bot.agentId, sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
    };
    const endpoint = `${f.url}/api/kernel/scheduled-run`;
    const post = (value: unknown, headers = { ...f.headers, authorization: `Bearer ${nativeToken}` }) =>
      fetch(endpoint, { method: "POST", headers, body: JSON.stringify(value) });
    assert.equal((await post(input, f.headers)).status, 401);
    for (const invalid of [
      { ...input, trigger: "user" }, { ...input, runId: "" },
      { ...input, agentId: "other-bot" }, { ...input, sessionKey: "other-session" },
    ]) assert.equal((await post(invalid)).status, 400);
    assert.equal(f.store.list("tasks").length, 0);
    const accepted = await post(input);
    assert.equal(accepted.status, 200);
    const result = await accepted.json();
    assert.equal(result.adopted, true);
    assert.equal((await (await post(input)).json()).taskId, result.taskId);
    assert.equal(f.store.list("tasks").length, 1);
    const context = await fetch(`${f.url}/api/kernel/conversation-context`, {
      method: "POST", headers: { ...f.headers, authorization: `Bearer ${nativeToken}` },
      body: JSON.stringify({ ...input, operation: "list" }),
    });
    assert.equal(context.status, 200);
    assert.equal((await context.json()).conversations[0].id, f.conversation.id);
    f.store.updateTask(result.taskId, "completed");
    assert.equal((await post(input)).status, 400);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("group HTTP dispatch deduplicates input and native reporting cannot use ordinary client credentials", async () => {
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken);
  try {
    const other = f.store.createBot({ name: "Other" });
    const groupResponse = await fetch(`${f.url}/api/conversations`, {
      method: "POST", headers: f.headers,
      body: JSON.stringify({ kind: "group", title: "Project", botIds: [f.bot.id, other.id] }),
    });
    assert.equal(groupResponse.status, 201);
    const group = await groupResponse.json();
    const input = { submissionId: "http-group-assignment", conversationId: group.id, botIds: group.botIds, message: "@Example Bot @Other Report privately" };
    const dispatch = () => fetch(`${f.url}/api/group-submissions`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    const initial = await dispatch();
    assert.equal(initial.status, 202);
    const receipt = await initial.json();
    assert.ok(receipt.outcomes.every((outcome: { accepted: boolean }) => outcome.accepted));
    const run = f.store.list<Run>("runs").find((item) => item.taskId === receipt.outcomes[0].task.id)!;
    assert.equal(receipt.outcomes[0].runId, run.id);
    assert.equal(receipt.seq, 0, "The receipt names the group input's place without a transcript read");
    const bot = f.store.snapshot().bots.find((item) => item.id === receipt.outcomes[0].botId)!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = { agentId: bot.agentId, sessionKey: run.sessionKey, runId: run.id };
    const report = (headers: Record<string, string>) => fetch(`${f.url}/api/kernel/private-report`, {
      method: "POST", headers, body: JSON.stringify(authority),
    });
    assert.equal((await report(f.headers)).status, 401);
    const selected = await report({ ...f.headers, authorization: `Bearer ${nativeToken}` });
    assert.equal(selected.status, 200);
    assert.equal((await selected.json()).conversationId, f.store.privateConversation(bot.id).id);
    assert.equal((await dispatch()).status, 202);
    assert.equal(f.store.messages(group.id).filter((message) => message.role === "user").length, 1);
    assert.equal(f.store.list("tasks").length, 2);
    const assign = (headers: Record<string, string>) => fetch(`${f.url}/api/kernel/group-assignments`, {
      method: "POST", headers, body: JSON.stringify({
        ...authority, toolCallId: "native-http-delegation",
        assignments: [{ botId: group.botIds.find((id: string) => id !== bot.id), message: "Prepare the source notes", report: "private" }],
      }),
    });
    assert.equal((await assign(f.headers)).status, 401);
    const assigned = await assign({ ...f.headers, authorization: `Bearer ${nativeToken}` });
    assert.equal(assigned.status, 202);
    const childReceipt = await assigned.json();
    assert.equal(childReceipt.outcomes.length, 1);
    assert.equal(childReceipt.outcomes[0].accepted, true);
    assert.equal(childReceipt.outcomes[0].task, undefined);
    assert.equal(childReceipt.outcomes[0].reportConversationId, undefined);
    assert.equal(f.service.task(childReceipt.outcomes[0].taskId).parentTaskId, run.taskId);
    assert.equal(f.store.list("tasks").length, 3);
    f.store.updateTask(run.taskId, "stopping");
    assert.equal((await report({ ...f.headers, authorization: `Bearer ${nativeToken}` })).status, 400);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("shared ability HTTP routes return flat arrays, validate access and preserve the last inventory on refresh failure", async () => {
  let enabled = true;
  let refreshes = 0;
  let changes = 0;
  let failRefresh = false;
  const f = await fixture({
    read: async () => { throw new Error("No per-Bot discovery for the shared API"); },
    setEnabled: async () => { throw new Error("No per-Bot writes for the shared API"); },
    async readGlobal() { return [{
      id: "skill:original-key", name: "Original", description: "Native description",
      nativeName: "original-name", skillKey: "original-key", nativeKind: "skill",
      nativeSource: "openclaw-extra", source: "openclaw-extra", kind: "method",
      enabled, ready: false, manageable: true, global: true,
    }]; },
    async refreshGlobal() {
      ++refreshes;
      if (failRefresh) throw new Error("同名技能内容不同，保留原安装并先选择版本");
    },
    async setGlobalEnabled(capability, value) {
      assert.equal(capability.nativeName, "original-name");
      assert.equal(capability.skillKey, "original-key");
      enabled = value; ++changes;
    },
  });
  const endpoint = `${f.url}/api/abilities`;
  try {
    const unauthorized = await fetch(endpoint);
    assert.equal(unauthorized.status, 401);
    const list = await fetch(endpoint, { headers: f.headers });
    assert.equal(list.status, 200);
    const initial = await list.json();
    assert.ok(Array.isArray(initial));
    assert.deepEqual(initial[0].configuration.sharedAccess, { enabled: true, ready: false, manageable: true });
    for (const path of [endpoint, `${endpoint}/refresh`]) {
      const response = await fetch(path, { method: "POST", headers: f.headers, body: "{}" });
      assert.equal(response.status, 200);
      assert.ok(Array.isArray(await response.json()));
    }
    assert.equal(refreshes, 2);
    const path = `${endpoint}/${encodeURIComponent(initial[0].id)}/access`;
    const invalid = await fetch(path, { method: "POST", headers: f.headers, body: '{"enabled":"false"}' });
    assert.equal(invalid.status, 400);
    assert.equal(changes, 0);
    const edited = await fetch(path, { method: "POST", headers: f.headers, body: '{"enabled":false}' });
    assert.equal(edited.status, 200);
    const result = await edited.json();
    assert.ok(Array.isArray(result));
    assert.equal(result[0].configuration.sharedAccess.enabled, false);
    assert.equal(changes, 1);
    failRefresh = true;
    const failed = await fetch(`${endpoint}/refresh`, { method: "POST", headers: f.headers, body: "{}" });
    assert.equal(failed.status, 400);
    assert.match(JSON.stringify(await failed.json()), /同名技能内容不同/);
    const retained = await (await fetch(endpoint, { headers: f.headers })).json();
    assert.equal(retained[0].id, initial[0].id);
    assert.equal(retained[0].configuration.sharedAccess.enabled, false);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("ability HTTP controls decode native identities and reject invalid state before changing configuration", async () => {
  let enabled = true;
  let changes = 0;
  const f = await fixture({
    async read() { return [{
      id: "core:read", name: "Read", description: "Read files", source: "core", kind: "tool",
      enabled, ready: enabled, manageable: true, nativeKind: "tool", nativeName: "read",
    }]; },
    async setEnabled(agentId, capability, value) {
      assert.equal(agentId, f.bot.agentId);
      assert.equal(capability.nativeName, "read");
      enabled = value; changes++;
    },
  });
  const endpoint = `${f.url}/api/bots/${f.bot.id}/abilities`;
  try {
    const refresh = await fetch(`${endpoint}/refresh`, { method: "POST", headers: f.headers, body: "{}" });
    assert.equal(refresh.status, 200);
    const [ability] = await refresh.json();
    const path = `${endpoint}/${encodeURIComponent(ability.id)}/access`;
    const invalid = await fetch(path, { method: "POST", headers: f.headers, body: JSON.stringify({ enabled: "false" }) });
    assert.equal(invalid.status, 400);
    assert.equal(changes, 0);
    const accepted = await fetch(path, { method: "POST", headers: f.headers, body: JSON.stringify({ enabled: false }) });
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json())[0].access[f.bot.id].enabled, false);
    assert.equal(changes, 1);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("HTTP retries persist one input and event replay streams subsequent facts", async () => {
  const f = await fixture();
  const controller = new AbortController();
  try {
    const before = f.store.cursor();
    const events = await fetch(`${f.url}/api/events?after=${before}`, { headers: f.headers, signal: controller.signal });
    const reader = events.body!.getReader();
    await reader.read(); // Initial connected comment.
    const input = { submissionId: "http-input", conversationId: f.conversation.id, botId: f.bot.id, message: "Hello" };
    const send = () => fetch(`${f.url}/api/submissions`, { method: "POST", headers: f.headers, body: JSON.stringify(input) });
    const first = await send();
    assert.equal(first.status, 202);
    const task = await first.json();
    assert.equal((await (await send()).json()).id, task.id);
    assert.equal(f.store.messages(f.conversation.id).length, 1);
    const chunk = new TextDecoder().decode((await reader.read()).value);
    assert.match(chunk, /event: change/);
    assert.match(chunk, /tasks.changed/);
    controller.abort();
    const replay = await fetch(`${f.url}/api/events?after=${before}`, { headers: f.headers, signal: AbortSignal.timeout(1000) });
    const replayReader = replay.body!.getReader();
    let text = "";
    while (!text.includes("http-input")) {
      const chunk = await replayReader.read();
      if (chunk.done) break;
      text += new TextDecoder().decode(chunk.value);
    }
    assert.match(text, /http-input/);
    await replayReader.cancel();
  } finally { controller.abort(); await f.api.close(); f.service.detach(); f.store.close(); }
});

test("event backpressure detaches before the next event in the same transaction", async () => {
  const f = await fixture();
  try {
    const events = await fetch(`${f.url}/api/events?after=${f.store.cursor()}`, {
      headers: f.headers, signal: AbortSignal.timeout(5000),
    });
    const reader = events.body!.getReader();
    await reader.read();
    const listeners = f.store.listenerCount("event");
    f.store.transaction(() => {
      for (let index = 0; index < 3; index++) {
        f.store.recordEvent("large.acceptance", `fixture-${index}`, { text: "x".repeat(256_000) });
      }
    });
    assert.equal(f.store.listenerCount("event"), listeners - 1);
    while (!(await reader.read()).done) { /* Drain the bounded stream to its end. */ }
    assert.equal((await fetch(`${f.url}/api/snapshot`, { headers: f.headers })).status, 200);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a trimmed event cursor receives an explicit reset, then live events on the same connection", async () => {
  const f = await fixture();
  const controller = new AbortController();
  try {
    const after = f.store.cursor();
    for (let index = 0; index < 5; index++) f.store.recordEvent("synthetic", `old-${index}`, { index });
    f.store.pruneEvents({ maxEntries: 1 });
    const head = f.store.cursor();
    const response = await fetch(`${f.url}/api/events?after=${after}`, { headers: f.headers, signal: controller.signal });
    const reader = response.body!.getReader();
    let text = new TextDecoder().decode((await reader.read()).value);
    assert.match(text, /journal.reset/);
    assert.match(text, new RegExp(`id: ${head}\\n`));
    const next = f.store.recordEvent("synthetic.live", "new", {});
    while (!text.includes("synthetic.live")) text += new TextDecoder().decode((await reader.read()).value);
    assert.match(text, new RegExp(`id: ${next.cursor}\\n`));
    assert(!text.includes('"entityId":"old-'));
    await reader.cancel();
  } finally { controller.abort(); await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a connected client falling behind pruning receives reset before further changes", async () => {
  const f = await fixture();
  const controller = new AbortController();
  try {
    const response = await fetch(`${f.url}/api/events?after=${f.store.cursor()}`, { headers: f.headers, signal: controller.signal });
    const reader = response.body!.getReader();
    await reader.read();
    f.store.transaction(() => {
      f.store.recordEvent("synthetic.old", "old", {});
      f.store.pruneEvents({ maxEntries: 0 });
      f.store.recordEvent("synthetic.new", "new", {});
    });
    const text = new TextDecoder().decode((await reader.read()).value);
    assert.match(text, /journal.reset/);
    assert(!text.includes('"type":"synthetic.old"'));
    await reader.cancel();
  } finally { controller.abort(); await f.api.close(); f.service.detach(); f.store.close(); }
});

test("bounded byte replay continues past a short page", async () => {
  const f = await fixture();
  try {
    const before = f.store.cursor();
    for (let index = 0; index < 3; index++)
      f.store.recordEvent("synthetic.large", `page-${index}`, { text: "x".repeat(300_000) });
    const response = await fetch(`${f.url}/api/events?after=${before}`, { headers: f.headers, signal: AbortSignal.timeout(5000) });
    const reader = response.body!.getReader();
    let text = "";
    // A large replay can hit transport backpressure and close; reconnect from
    // the last received cursor must still deliver the remaining page.
    let last = before;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += new TextDecoder().decode(chunk.value);
      if (text.includes(": connected")) break;
    }
    for (const match of text.matchAll(/^id: (\d+)$/gm)) last = Number(match[1]);
    await reader.cancel();
    while (last < f.store.cursor()) {
      const replay = await fetch(`${f.url}/api/events?after=${last}`, { headers: f.headers, signal: AbortSignal.timeout(5000) });
      const more = replay.body!.getReader();
      let part = "";
      for (;;) {
        const chunk = await more.read();
        if (chunk.done) break;
        part += new TextDecoder().decode(chunk.value);
        if (part.includes(": connected")) break;
      }
      for (const match of part.matchAll(/^id: (\d+)$/gm)) last = Number(match[1]);
      text += part;
      await more.cancel();
    }
    for (let index = 0; index < 3; index++) assert(text.includes(`page-${index}`));
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("native document revision requires the host credential and returns the new version", async () => {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/http-revision-");
  const nativeToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToken, resolve(root));
  const endpoint = `${f.url}/api/kernel/revise`;
  const native = { ...f.headers, authorization: `Bearer ${nativeToken}` };
  const source = "# 合成报告\n\n## 结论\n本期保留原结论。\n\n## 附录\n原始数据见附件。\n";
  try {
    const workspaces = new Workspaces(resolve(root));
    await workspaces.write(f.bot.agentId, "projects", "example/report.md", source);
    const task = await f.service.submit({
      submissionId: "revision-http-run", botId: f.bot.id, conversationId: f.conversation.id, message: "修订报告结论",
    });
    const run = f.store.get<Run>("runs", "revision-http-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const input = {
      agentId: f.bot.agentId, sessionKey: run.sessionKey, runId: run.id, toolCallId: "revision-http-call",
      relativePath: "projects/example/report.md", anchor: "本期保留原结论。", replacement: "本期结论已按批注更新。",
    };
    assert.equal((await fetch(endpoint, { method: "POST", headers: f.headers, body: JSON.stringify(input) })).status, 401);
    assert.equal((await fetch(endpoint, { method: "POST", headers: native, body: "{}" })).status, 400);
    const response = await fetch(endpoint, { method: "POST", headers: native, body: JSON.stringify(input) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.name, "report.md");
    assert.equal(result.passage.removed, "本期保留原结论。");
    assert.equal(result.source.relativePath, "projects/example/report.md");
    assert.equal(result.source.bytes, Buffer.byteLength(source));
    assert.notEqual(result.digest, result.source.digest);
    assert.equal((await workspaces.read(f.bot.agentId, "projects/example/report.md", 1_000_000)).toString(), source);
    assert.equal((await (await fetch(`${f.url}/api/files/${result.id}`, { headers: f.headers })).text()), source.replace(input.anchor, input.replacement));
    const delivered = f.store.messages(f.conversation.id).filter((message) =>
      message.blocks.some((block) => block.kind === "file" && block.artifactId === result.id));
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].taskId, task.id);
    const history = await (await fetch(`${f.url}/api/conversations/${f.conversation.id}/messages`, { headers: f.headers })).json();
    assert.equal(history.artifacts.find((file: { id: string }) => file.id === result.id)?.bytes,
      Buffer.byteLength(source.replace(input.anchor, input.replacement)));
    assert.equal((await fetch(endpoint, { method: "POST", headers: native, body: JSON.stringify({ ...input, anchor: "重复不存在" }) })).status, 400);
    f.store.updateTask(task.id, "completed");
    assert.equal((await fetch(endpoint, { method: "POST", headers: native, body: JSON.stringify(input) })).status, 400);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("file HTTP uploads keep stable identity and authenticated downloads preserve exact bytes", async () => {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/http-files-");
  const f = await fixture(undefined, undefined, resolve(root));
  try {
    const query = new URLSearchParams({ botId: f.bot.id, name: "资料.txt", mediaType: "text/plain" });
    const endpoint = `${f.url}/api/conversations/${f.conversation.id}/attachments/http-file-example-1?${query}`;
    const upload = () => fetch(endpoint, {
      method: "POST", headers: { ...f.headers, "content-type": "application/octet-stream" },
      body: "Synthetic bytes",
    });
    const created = await upload();
    assert.equal(created.status, 201);
    const file = await created.json();
    assert.equal(file.path, undefined);
    // "Copy path" needs this Mac's exact file, which the product model still hides as `path`.
    const { localPath, ...metadata } = await (
      await fetch(`${f.url}/api/files/${file.id}?metadata=1`, { headers: f.headers })
    ).json();
    assert.deepEqual(metadata, file);
    assert.ok(localPath.endsWith(`${file.id}/${file.name}`));
    assert.equal((await fetch(`${f.url}/api/bots/${f.bot.id}/files`)).status, 401);
    const inventory = await fetch(`${f.url}/api/bots/${f.bot.id}/files`, { headers: f.headers });
    assert.equal(inventory.status, 200);
    assert.deepEqual((await inventory.json()).files, [file]);
    const other = f.store.createBot({ name: "Other inventory" });
    assert.deepEqual((await (await fetch(`${f.url}/api/bots/${other.id}/files`, { headers: f.headers })).json()).files, []);
    assert.equal((await fetch(`${f.url}/api/bots/${other.id}/files?before=${file.id}`, { headers: f.headers })).status, 400);
    assert.equal((await upload()).status, 201);
    assert.equal(f.store.list("artifacts").length, 1);
    assert.equal((await fetch(`${f.url}/api/files/${file.id}`)).status, 401);
    const downloaded = await fetch(`${f.url}/api/files/${file.id}`, { headers: f.headers });
    assert.match(downloaded.headers.get("content-disposition")!, /attachment;/);
    assert.equal(downloaded.headers.get("x-content-type-options"), "nosniff");
    assert.equal(await downloaded.text(), "Synthetic bytes");
    const submitted = await fetch(`${f.url}/api/submissions`, {
      method: "POST", headers: f.headers,
      body: JSON.stringify({
        submissionId: "http-files-submission", botId: f.bot.id, conversationId: f.conversation.id,
        message: "", attachmentIds: [file.id],
      }),
    });
    assert.equal(submitted.status, 202);
    assert.equal(f.store.messages(f.conversation.id)[0].blocks[0].kind, "file");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("cancelling a sign-in attempt uses its own path and never the wait route", async () => {
  const f = await fixture();
  const calls: string[] = [];
  const attempt = {
    id: "attempt-synthetic", name: "example", state: "pending", createdAt: 1,
    authorizeUrl: "https://example.invalid/authorize",
  };
  const authorizations = {
    async read() { return []; },
    async start() { calls.push("start"); return attempt; },
    async complete() { calls.push("complete"); throw new Error("Not called"); },
    async revoke() { calls.push("revoke"); throw new Error("Not called"); },
    async cancel(id: string) { calls.push(`cancel:${id}`); },
    attempt() { return { ...attempt, state: "cancelled" as const }; },
    async wait() { calls.push("wait"); return attempt; },
    async dispose() { calls.push("dispose"); },
  };
  const api = createWorkbenchApi({
    service: f.service, token: f.headers.authorization.slice(7), authorizations: authorizations as never,
  });
  const url = await api.listen();
  try {
    const cancel = await fetch(`${url}/api/authorizations/attempts/attempt-synthetic/cancel`, {
      method: "POST", headers: { ...f.headers, "content-type": "application/json" }, body: "{}",
    });
    assert.equal(cancel.status, 200);
    assert.equal((await cancel.json()).state, "cancelled");
    assert.deepEqual(calls, ["cancel:attempt-synthetic"]);
    // A GET cannot cancel, and the suffix is not a wait.
    assert.equal((await fetch(`${url}/api/authorizations/attempts/attempt-synthetic/cancel`, {
      headers: f.headers,
    })).status, 404);
    const waited = await fetch(`${url}/api/authorizations/attempts/attempt-synthetic?timeoutMs=0`, {
      headers: f.headers,
    });
    assert.equal(waited.status, 200);
    assert.deepEqual(calls, ["cancel:attempt-synthetic", "wait"]);
    assert.equal((await fetch(`${url}/api/authorizations/attempts/attempt-synthetic`, {
      method: "POST", headers: { ...f.headers, "content-type": "application/json" }, body: "{}",
    })).status, 200);
    assert.deepEqual(calls, ["cancel:attempt-synthetic", "wait", "cancel:attempt-synthetic"]);
  } finally { await api.close(); await f.api.close(); f.service.detach(); f.store.close(); }
});

test("model capability refresh is authenticated and cannot change configuration during unfinished work", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Synthetic" });
  const kernel = new TestKernel();
  const service = new WorkbenchService(store, kernel);
  let refreshes = 0;
  const summary = { configured: true, id: "synthetic", baseUrl: "https://example.invalid/v1",
    api: "openai-completions" as const, model: "synthetic", hasKey: true, input: ["text"] as ("text" | "image")[] };
  const token = "synthetic-test-token-with-at-least-32-characters";
  const api = createWorkbenchApi({ service, token, modelSettings: {
    async read() { return summary; }, async save() { return summary; },
    async discover() { refreshes++; return { ...summary, thinkingLevels: ["low", "high"] }; },
  } });
  try {
    const url = await api.listen();
    const refresh = (auth = true) => fetch(`${url}/api/model-settings/discover`, {
      method: "POST", headers: auth ? { authorization: `Bearer ${token}` } : {},
    });
    assert.equal((await refresh(false)).status, 401);
    assert.equal(refreshes, 0);
    const result = await refresh();
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).thinkingLevels, ["low", "high"]);
    store.put("tasks", { id: "synthetic-busy-task", status: "running" });
    assert.equal((await refresh()).status, 409);
    assert.equal(refreshes, 1);
  } finally { await api.close(); service.detach(); store.close(); }
});

test("scheduled approval URLs decode task identity without weakening ownership or replay checks", async () => {
  const f = await fixture();
  const taskId = "scheduled:synthetic-run";
  const interactionId = "approval:synthetic-request";
  f.store.put("tasks", { id: taskId, botId: f.bot.id, conversationId: f.conversation.id,
    reportConversationId: f.conversation.id, title: "Synthetic scheduled work", status: "waiting", createdAt: 1, updatedAt: 1 });
  f.store.put("interactions", { id: interactionId, engineId: "synthetic-request", kind: "approval", taskId,
    conversationId: f.conversation.id, sessionKey: "synthetic", runId: "synthetic-run", generation: 1,
    title: "printf synthetic", questions: [], decisions: ["allow-once", "deny"], status: "pending", createdAt: 1, expiresAt: Date.now() + 60_000 });
  const calls: unknown[] = [];
  f.kernel.request = async <T>(method: string, params?: unknown): Promise<T> => {
    assert.equal(method, "exec.approval.resolve"); calls.push(params); return { ok: true } as T;
  };
  const post = (id: string, answer: unknown) => fetch(`${f.url}/api/tasks/${encodeURIComponent(id)}/interactions/${encodeURIComponent(interactionId)}/resolve`, {
    method: "POST", headers: f.headers, body: JSON.stringify(answer),
  });
  try {
    const answer = { resolutionId: "synthetic-resolution", decision: "allow-once" };
    const wrong = await post("scheduled:another-task", answer);
    assert.equal(wrong.status, 400); assert.match((await wrong.json()).error, /does not belong/); assert.equal(calls.length, 0);
    const response = await post(taskId, answer);
    assert.equal(response.status, 200); assert.equal((await response.json()).status, "answered");
    assert.deepEqual(calls, [{id:"synthetic-request", decision:"allow-once"}]);
    assert.equal((await post(taskId, answer)).status, 200); assert.equal(calls.length, 1);
    assert.equal((await post(taskId, { ...answer, decision: "deny" })).status, 400); assert.equal(calls.length, 1);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("scheduled task control URLs decode identity before stopping or continuing work", async () => {
  const f = await fixture();
  const taskId = "scheduled:control-example";
  const calls: unknown[] = [];
  f.service.cancel = async (id) => { calls.push({operation:"cancel", id}); return { id } as any; };
  f.service.continueTask = async (id, submissionId) => { calls.push({operation:"continue", id, submissionId}); return { id } as any; };
  try {
    for (const operation of ["cancel", "continue"]) {
      const response = await fetch(`${f.url}/api/tasks/${encodeURIComponent(taskId)}/${operation}`, {method:"POST",headers:f.headers,body:JSON.stringify({submissionId:"synthetic-continuation"})});
      assert.equal(response.status,202);
    }
    assert.deepEqual(calls,[{operation:"cancel",id:taskId},{operation:"continue",id:taskId,submissionId:"synthetic-continuation"}]);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("feedback rates only a bot reply and only the reasons it can aggregate", async () => {
  const root = await mkdtemp("local/test-fixtures/feedback-");
  const store = new WorkbenchStore(":memory:");
  const service = new WorkbenchService(store, new TestKernel());
  const api = createWorkbenchApi({
    service, token: "synthetic-test-token-with-at-least-32-characters",
    botWorkspaces: new Workspaces(resolve(root)),
    agentRegistration: { async ensure() {} },
    kernelConfigPath: resolve(root, "kernel-config.json"),
  });
  const origin = await api.listen();
  const headers = { authorization: "Bearer synthetic-test-token-with-at-least-32-characters", "content-type": "application/json" };
  const rate = (messageId: string, input: unknown) =>
    fetch(`${origin}/api/messages/${messageId}/feedback`, {
      method: "POST", headers, body: JSON.stringify(input),
    });
  try {
    const created = await fetch(`${origin}/api/bots`, {
      method: "POST", headers, body: JSON.stringify({ name: "Synthetic Bot", spawnKey: "feedback-bot" }),
    });
    const bot = await created.json() as Bot;
    const conversation = store.privateConversation(bot.id);
    const now = Date.now();
    store.put("messages", {
      id: "bot-reply", conversationId: conversation.id, botId: bot.id, role: "assistant",
      blocks: [{ id: "b1", kind: "text", text: "Done" }], final: true, createdAt: now, updatedAt: now,
    });
    store.put("messages", {
      id: "user-line", conversationId: conversation.id, role: "user",
      blocks: [{ id: "u1", kind: "text", text: "Hi" }], final: true,
      createdAt: now + 1, updatedAt: now + 1,
    });

    const accepted = await rate("bot-reply", {
      sentiment: "down", reasons: ["repeated_mistake", "repeated_mistake"], note: "  没跑通 ",
    });
    assert.equal(accepted.status, 200);
    const stored = store.get<StoredFeedback>("feedback", "feedback:bot-reply");
    assert.deepEqual(stored?.reasons, ["repeated_mistake"]);
    assert.equal(stored?.note, "没跑通");

    // A reopened transcript reads the verdict and what it blamed back, so the thumbs and
    // the panel it opens both show what the reader already said.
    const snapshot = (await (
      await fetch(`${origin}/api/snapshot?conversationId=${conversation.id}`, { headers })
    ).json()) as {
      feedback?: { messageId: string; sentiment: string; reasons?: string[]; note?: string }[];
    };
    assert.deepEqual(snapshot.feedback, [{
      messageId: "bot-reply", sentiment: "down", reasons: ["repeated_mistake"], note: "没跑通",
    }]);
    // Retired reasons still post, so an older verdict can be resent without rejection.
    assert.equal(
      (await rate("bot-reply", { sentiment: "down", reasons: ["code_error"] })).status,
      200,
    );

    // A reader's own message has no answer quality to judge, exactly as the product API decides.
    const ownMessage = await rate("user-line", { sentiment: "up", reasons: [] });
    assert.equal(ownMessage.status, 400);
    assert.equal(store.get("feedback", "feedback:user-line"), undefined);

    // Free text would be unaggregatable later, so the reason has to be one of the known codes.
    assert.equal((await rate("bot-reply", { sentiment: "down", reasons: ["made_up"] })).status, 400);
    assert.equal((await rate("bot-reply", { sentiment: "meh" })).status, 400);
    assert.equal((await rate("missing-message", { sentiment: "up" })).status, 404);

    // Taking the verdict back removes it rather than leaving a rating nobody still holds.
    const withdrawn = await rate("bot-reply", { sentiment: null });
    assert.equal(withdrawn.status, 200);
    assert.equal(store.get("feedback", "feedback:bot-reply"), undefined);
  } finally { await api.close(); service.detach(); store.close(); }
});

test("messages sent while a bot is busy wait in the conversation queue until sent, edited or removed", async () => {
  const f = await fixture();
  try {
    f.store.put("tasks", {
      id: "busy-task", conversationId: f.conversation.id, botId: f.bot.id, status: "running",
    });
    const messagesBefore = f.store.messages(f.conversation.id).length;
    const post = (path: string, input: unknown) => fetch(`${f.url}${path}`, {
      method: "POST", headers: f.headers, body: JSON.stringify(input),
    });
    const submit = (submissionId: string, message: string) => post("/api/submissions", {
      submissionId, conversationId: f.conversation.id, botId: f.bot.id, message,
      draftText: `${message} @Example`, draftBindings: [{ start: 0, end: 4 }],
      mentions: [f.bot.id], imageHandling: "file",
    });
    const queueOf = async () => (await (await fetch(
      `${f.url}/api/snapshot?conversationId=${f.conversation.id}`, { headers: f.headers },
    )).json()).queue as { items: { id: string; draftText?: string }[]; paused: boolean };

    const first = await submit("wait-1", "First");
    assert.equal(first.status, 202);
    const firstReceipt = await first.json();
    assert.equal(firstReceipt.queued, true);
    assert.equal(firstReceipt.queueItem.id, "wait-1");
    assert.equal(firstReceipt.queueItem.draftText, "First @Example");
    assert.deepEqual(firstReceipt.queueItem.draftBindings, [{ start: 0, end: 4 }]);
    assert.deepEqual(firstReceipt.queueItem.mentions, [f.bot.id]);
    assert.equal(firstReceipt.queueItem.imageHandling, "file");
    assert.equal((await submit("wait-2", "Second")).status, 202);
    assert.equal(f.store.messages(f.conversation.id).length, messagesBefore,
      "waiting messages stay out of the transcript");
    assert.equal(f.store.get<SubmissionRecord>("submissions", "wait-1"), undefined);
    assert.deepEqual((await queueOf()).items.map((item) => item.id), ["wait-1", "wait-2"]);
    assert.equal((await queueOf()).paused, false);

    const reordered = await post(`/api/queues/${f.conversation.id}/reorder`, { ids: ["wait-2", "wait-1"] });
    assert.equal(reordered.status, 200);
    assert.deepEqual((await reordered.json()).items.map((item: { id: string }) => item.id), ["wait-2", "wait-1"]);

    const edited = await post(`/api/queues/${f.conversation.id}/messages/wait-1/withdraw`, {});
    assert.equal(edited.status, 200);
    assert.equal((await edited.json()).item.draftText, "First @Example");
    assert.deepEqual((await queueOf()).items.map((item) => item.id), ["wait-2"]);

    const sent = await post(`/api/queues/${f.conversation.id}/messages/wait-2/send`, {});
    assert.equal(sent.status, 202);
    assert.deepEqual(await sent.json(), { ok: true, sent: true });
    assert.equal(f.store.get<SubmissionRecord>("submissions", "wait-2")?.queueMode, "steer");
    assert.deepEqual((await queueOf()).items, []);

    await submit("wait-3", "Third");
    const removed = await fetch(`${f.url}/api/queues/${f.conversation.id}/messages/wait-3`, {
      method: "DELETE", headers: f.headers,
    });
    assert.equal(removed.status, 200);
    assert.deepEqual((await queueOf()).items, []);

    // A group whose target Bot is busy waits the same way and keeps its recipients.
    const group = f.store.createConversation("group", [f.bot.id], "Example group");
    f.store.put("tasks", {
      id: "group-busy", conversationId: group.id, botId: f.bot.id, status: "running",
    });
    const grouped = await post("/api/group-submissions", {
      submissionId: "wait-group", conversationId: group.id, botIds: [f.bot.id], message: "@Example Bot Group wait",
    });
    assert.equal(grouped.status, 202);
    const groupedReceipt = await grouped.json();
    assert.equal(groupedReceipt.queued, true);
    assert.deepEqual(groupedReceipt.queueItem.botIds, [f.bot.id]);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("private submissions store chosen Bot mentions as stable tokens", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const legal = store.createBot({ name: "法务 Bot" });
    const ops = store.createBot({ name: "Ops" });
    const text = withBotMentionTokens(store, "请 @法务 Bot 看一下，再同步 @Ops 和 @法务 Bot2", [
      { kind: "bot", id: legal.id },
      { kind: "bot", id: ops.id },
    ]);
    assert.equal(
      text,
      `请 [Bot: 法务 Bot](bot:${legal.id}) 看一下，再同步 [Bot: Ops](bot:${ops.id}) 和 @法务 Bot2`,
    );
    assert.equal(withBotMentionTokens(store, "请 @法务 Bot 看一下", undefined), "请 @法务 Bot 看一下");
    assert.equal(withBotMentionTokens(store, "请 @法务 Bot 看一下", ["not-a-bot"]), "请 @法务 Bot 看一下");
    const plus = store.createBot({ name: "C++ 顾问" });
    assert.equal(
      withBotMentionTokens(store, "问 @C++ 顾问", [{ kind: "bot", id: plus.id }]),
      `问 [Bot: C++ 顾问](bot:${plus.id})`,
    );
  } finally { store.close(); }
});

test("plain group HTTP messages mention nobody, @ wakes only the named Bot, and peer letters are readable", async () => {
  const f = await fixture(undefined, randomBytes(32).toString("hex"));
  try {
    const other = f.store.createBot({ name: "Other" });
    const groupResponse = await fetch(`${f.url}/api/conversations`, {
      method: "POST", headers: f.headers,
      body: JSON.stringify({ kind: "group", title: "Project", botIds: [f.bot.id, other.id] }),
    });
    assert.equal(groupResponse.status, 201);
    const group = await groupResponse.json();
    const post = (body: Record<string, unknown>) => fetch(`${f.url}/api/group-submissions`, {
      method: "POST", headers: f.headers, body: JSON.stringify(body),
    });
    const chat = await post({
      submissionId: "http-chat-only", conversationId: group.id, botIds: group.botIds, message: "大家看看这个",
    });
    assert.equal(chat.status, 202);
    assert.deepEqual((await chat.json()).outcomes, []);
    assert.equal(f.store.messages(group.id).filter((message) => message.role === "user").length, 1);
    assert.equal(f.store.list("tasks").length, 0);

    const mentioned = await post({
      submissionId: "http-mention-one", conversationId: group.id, botIds: group.botIds, message: "@Other 看一下",
    });
    assert.equal(mentioned.status, 202);
    const receipt = await mentioned.json();
    assert.equal(receipt.outcomes.length, 1);
    assert.equal(receipt.outcomes[0].botId, other.id);

    const letter = {
      id: "letter:http", fromBotId: f.bot.id, fromBotName: f.bot.name, toBotId: other.id, toBotName: other.name,
      type: "question", subject: "主题", body: "正文", roomId: group.id, rootRequestId: "root",
      source: "tool", hop: 0, operationId: "op", status: "sent", createdAt: 1, updatedAt: 2,
    };
    f.store.put("peerLetters", letter);
    const listed = await fetch(`${f.url}/api/peer-letters?roomId=${group.id}`, { headers: f.headers });
    assert.equal(listed.status, 200);
    assert.deepEqual((await listed.json()).letters, [letter]);
    const denied = await fetch(`${f.url}/api/kernel/peer-letters`, {
      method: "POST", headers: f.headers, body: "{}",
    });
    assert.equal(denied.status, 401);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a person can withdraw a waiting letter and ask the peer again over HTTP", async () => {
  const f = await fixture(undefined, randomBytes(32).toString("hex"));
  try {
    const other = f.store.createBot({ name: "Other" });
    const room = f.store.privateConversation(f.bot.id);
    const letter = {
      id: "letter:http-action", fromBotId: f.bot.id, fromBotName: f.bot.name, toBotId: other.id, toBotName: other.name,
      type: "question", subject: "主题", body: "正文", roomId: room.id, rootRequestId: "root-http",
      source: "tool", hop: 0, operationId: "op", status: "sent", createdAt: 1, updatedAt: 2,
    };
    f.store.put("peerLetters", letter);
    const post = (action: string) => fetch(`${f.url}/api/peer-letters/${letter.id}/${action}`, {
      method: "POST", headers: f.headers, body: "{}",
    });

    const cancelled = await post("cancel");
    assert.equal(cancelled.status, 200);
    const withdrawn = (await cancelled.json()).letter;
    assert.equal(withdrawn.id, letter.id);
    assert.equal(withdrawn.status, "cancelled");
    assert.equal(typeof withdrawn.withdrawnAt, "number");

    const retried = await post("retry");
    assert.equal(retried.status, 202);
    const fresh = (await retried.json()).letter;
    assert.notEqual(fresh.id, letter.id);
    assert.equal(fresh.status, "sent");
    assert.equal(fresh.subject, "主题");
    assert.equal(fresh.rootRequestId, `peer-retry:${letter.id}:${fresh.createdAt}`);

    const listed = await fetch(`${f.url}/api/peer-letters?roomId=${room.id}`, { headers: f.headers });
    assert.equal(listed.status, 200);
    assert.deepEqual((await listed.json()).letters.map((item: { id: string }) => item.id).sort(),
      [letter.id, fresh.id].sort());

    const unknown = await post("explode");
    assert.equal(unknown.status, 404);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("group and Bot layers override the reply style and add Bot rules in product guidance", async () => {
  const token = "native-tool-token-with-at-least-32-characters";
  const f = await fixture(undefined, token);
  try {
    const actorGroup = f.store.createSpace("角色扮演");
    const workGroup = f.store.createSpace("工作");
    const actor = f.store.createBot({ name: "演员", agentId: "bot-actor", spaceId: actorGroup.id });
    const actorOwn = f.store.createBot({
      name: "演员二",
      agentId: "bot-actor-2",
      spaceId: actorGroup.id,
    });
    const coder = f.store.createBot({ name: "工程师", agentId: "bot-coder", spaceId: workGroup.id });
    const saved = await fetch(`${f.url}/api/preferences`, {
      method: "POST",
      headers: { ...f.headers, "content-type": "application/json" },
      body: JSON.stringify({
        "livingbot.groupSettings": { [actorGroup.id]: { conclusionFirst: false } },
        "livingbot.botSettings": {
          [actorOwn.id]: { conclusionFirst: true, rules: "扮演时不要说术语" },
          [actor.id]: { rules: "角色扮演时保持人设" },
        },
      }),
    });
    assert.equal(saved.status, 200);
    const guidanceFor = async (bot: { agentId: string; id: string }) => {
      const conversation = f.store.privateConversation(bot.id);
      const response = await fetch(`${f.url}/api/kernel/product-guidance`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          agentId: bot.agentId,
          sessionKey: f.store.engineSessionKey(conversation.id, bot.id),
          runId: `guidance-${bot.id}`,
        }),
      });
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).context as string;
    };

    // The group turned conclusion-first off for its Bots.
    const actorGuidance = await guidanceFor(actor);
    assert.doesNotMatch(actorGuidance, /回复规范/);
    assert.match(actorGuidance, /## 本 Bot 的补充规则/);
    assert.match(actorGuidance, /角色扮演时保持人设/);

    // This Bot's own switch outranks its group.
    const ownGuidance = await guidanceFor(actorOwn);
    assert.match(ownGuidance, /回复规范/);
    assert.match(ownGuidance, /扮演时不要说术语/);

    // A Bot in another group keeps the global default and sees no other Bot's rules.
    const coderGuidance = await guidanceFor(coder);
    assert.match(coderGuidance, /回复规范/);
    assert.doesNotMatch(coderGuidance, /本 Bot 的补充规则/);
  } finally {
    await f.api.close();
    f.service.detach();
    f.store.close();
  }
});

test("conversation web search switch is applied to the native session before it is stored", async () => {
  const applied: { agentId: string; sessionKey: string; enabled: boolean }[] = [];
  let refuse = false;
  const f = await fixture({
    async read() { return []; },
    async setEnabled() {},
    async prepareWebSearch(agentId, sessionKey, enabled) {
      if (refuse) throw new Error("kernel unavailable");
      applied.push({ agentId, sessionKey, enabled });
    },
  });
  const path = `${f.url}/api/conversations/${f.conversation.id}/web-search`;
  try {
    assert.deepEqual(await (await fetch(path, { headers: f.headers })).json(), { enabled: true });
    const off = await fetch(path, { method: "POST", headers: f.headers, body: JSON.stringify({ enabled: false }) });
    assert.equal(off.status, 200);
    assert.equal((await off.json() as Conversation).webSearch, false);
    assert.deepEqual(applied, [{
      agentId: f.bot.agentId,
      sessionKey: f.store.engineSessionKey(f.conversation.id, f.bot.id),
      enabled: false,
    }]);
    assert.deepEqual(await (await fetch(path, { headers: f.headers })).json(), { enabled: false });

    const invalid = await fetch(path, { method: "POST", headers: f.headers, body: JSON.stringify({ enabled: "no" }) });
    assert.equal(invalid.status, 400);
    assert.equal(applied.length, 1);

    refuse = true;
    const failed = await fetch(path, { method: "POST", headers: f.headers, body: JSON.stringify({ enabled: true }) });
    assert.ok(failed.status >= 400);
    assert.deepEqual(await (await fetch(path, { headers: f.headers })).json(), { enabled: false });

    assert.equal((await fetch(`${f.url}/api/conversations/missing/web-search`, { headers: f.headers })).status, 404);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("preferences saved under the upstream prefix are read back under the LivingBot prefix", async () => {
  const f = await fixture();
  try {
    const save = (body: unknown) => fetch(`${f.url}/api/preferences`, {
      method: "POST",
      headers: { ...f.headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal((await save({
      "rakazo.uiAppearance": "dark",
      "rakazo.conclusionFirst": "off",
      "rakazo:bot-voice:bot-1": { wakeEnabled: true, notifyEnabled: false, aliases: ["小助"] },
      "rakazo:voice-defaults": { replies: true },
    })).status, 200);
    const read = await (await fetch(`${f.url}/api/preferences`, { headers: f.headers })).json();
    assert.equal(read["livingbot.uiAppearance"], "dark");
    assert.equal(read["livingbot.conclusionFirst"], "off");
    assert.deepEqual(read["livingbot:bot-voice:bot-1"], {
      wakeEnabled: true,
      notifyEnabled: false,
      aliases: ["小助"],
    });
    assert.deepEqual(read["livingbot:voice-defaults"], { replies: true });
    assert.equal("rakazo.uiAppearance" in read, false);
    assert.equal("rakazo.conclusionFirst" in read, false);
    assert.equal("rakazo:bot-voice:bot-1" in read, false);

    // A value already saved under the new name wins over the stale legacy copy.
    assert.equal((await save({ "livingbot.uiAppearance": "light", "rakazo.uiAppearance": "dark" })).status, 200);
    const updated = await (await fetch(`${f.url}/api/preferences`, { headers: f.headers })).json();
    assert.equal(updated["livingbot.uiAppearance"], "light");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a bot created from a template copies its kept skills, makes its schedules switched off, and gets its first turn", async () => {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/template-bot-");
  const store = new WorkbenchStore(":memory:");
  const kernel = new TestKernel();
  const sent: Submission[] = [];
  kernel.send = async (input) => { sent.push(input); return { runId: input.idempotencyKey, status: "started" }; };
  const native = new Map<string, NativeRoutine>();
  const provider: RoutineProvider = {
    async list(agentId) { return [...native.values()].filter((row) => row.agentId === agentId); },
    async create(definition) {
      const job = { ...definition, id: definition.declarationKey, enabled: true, revision: "r1" };
      native.set(job.id, job);
      return job;
    },
    async get(id) { return native.get(id)!; },
    async setEnabled(id, revision, enabled) {
      const job = native.get(id)!;
      assert.equal(revision, job.revision);
      const updated = { ...job, enabled, revision: "r2" };
      native.set(id, updated);
      return updated;
    },
    async update() { throw new Error("Unused"); },
    async history() { return { entries: [], hasMore: false }; },
    async remove() { throw new Error("Unused"); },
    async runNow() { throw new Error("Unused"); },
  };
  const service = new WorkbenchService(store, kernel, undefined, undefined, undefined, provider);
  const workspaces = new Workspaces(resolve(root, "workspaces"));
  const api = createWorkbenchApi({
    service, token: "synthetic-test-token-with-at-least-32-characters",
    botWorkspaces: workspaces,
    agentRegistration: { async ensure() {} },
    modelSettings: {
      async read() { return { configured: true, id: "example", baseUrl: "https://example.invalid", api: "openai-completions",
        model: "example", hasKey: true, input: ["text"] }; },
      async save() { throw new Error("Not used"); },
    },
  });
  const origin = await api.listen();
  const headers = { authorization: "Bearer synthetic-test-token-with-at-least-32-characters", "content-type": "application/json" };
  try {
    const post = (input: unknown) => fetch(`${origin}/api/bots`, { method: "POST", headers, body: JSON.stringify(input) });
    const created = await post({
      name: "依赖观察", identity: "盯住依赖更新。", templateId: "dependency-updates", keptSkills: ["dependency-upgrade"],
    });
    assert.equal(created.status, 201);
    const bot = await created.json() as Bot;
    const agentId = `bot-${bot.id.replaceAll("-", "").toLowerCase()}`;
    const skill = await readFile(resolve(root, "workspaces", agentId, "skills", "dependency-upgrade", "SKILL.md"), "utf8");
    assert.match(skill, /name: dependency-upgrade/);
    // The bot's four system routines are made too; the template's own schedule is the one switched off.
    const jobs = [...native.values()].filter((job) => job.name.includes("依赖更新"));
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.enabled, false);
    const schedule = jobs[0]!.schedule;
    assert.equal(schedule.kind, "cron");
    if (schedule.kind === "cron") assert.equal(schedule.expr, "0 9 * * 1");
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.message, /依赖更新/);
    assert.match(sent[0]!.message, /dependency-upgrade/);
    assert.equal((await post({ name: "未知模板", templateId: "no-such-template" })).status, 400);
  } finally { await api.close(); service.detach(); store.close(); }
});

test("a companion Bot is seeded from a persona template and gets its own opening", async () => {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/companion-create-");
  const store = new WorkbenchStore(":memory:");
  const kernel = new TestKernel();
  const sent: Submission[] = [];
  kernel.send = async (input) => { sent.push(input); return { runId: input.idempotencyKey, status: "started" }; };
  const nativeWrites: { name?: string; content?: string }[] = [];
  kernel.request = async <T>(method: string, params?: unknown): Promise<T> => {
    if (method === "agents.files.set") nativeWrites.push(params as { name?: string; content?: string });
    return {} as T;
  };
  const service = new WorkbenchService(store, kernel);
  const api = createWorkbenchApi({
    service, token: "synthetic-test-token-with-at-least-32-characters",
    botWorkspaces: new Workspaces(resolve(root, "workspaces")),
    agentRegistration: { async ensure() {} },
    modelSettings: {
      async read() { return { configured: true, id: "example", baseUrl: "https://example.invalid", api: "openai-completions",
        model: "example", hasKey: true, input: ["text"] }; },
      async save() { throw new Error("Not used"); },
    },
  });
  const origin = await api.listen();
  const headers = { authorization: "Bearer synthetic-test-token-with-at-least-32-characters", "content-type": "application/json" };
  try {
    const response = await fetch(`${origin}/api/bots`, {
      method: "POST", headers,
      body: JSON.stringify({ name: "阿澈", kind: "companion", personaId: "ache" }),
    });
    assert.equal(response.status, 201, await response.clone().text());
    const bot = await response.json() as Bot;
    assert.equal(bot.kind, "companion");
    assert.equal(bot.personaId, "ache");
    assert.match(bot.identity, /# 阿澈/);
    assert.equal(bot.description, "话少、慢热，偶尔冷幽默");
    const named = nativeWrites.map((write) => write.name);
    for (const file of ["SOUL.md", "IDENTITY.md", "USER.md", "MEMORY.md"]) {
      assert.ok(named.includes(file), file);
    }
    assert.match(nativeWrites.find((write) => write.name === "IDENTITY.md")!.content!, /Name: 阿澈/);
    // The opening is the companion's own, and it is a hidden creation event like any other intro.
    assert.equal(sent.length, 1);
    assert.equal(store.list<{ hiddenInput?: boolean }>("submissions")[0]!.hiddenInput, true);
    assert.match(sent[0]!.message, /第一次见面/);
    assert.doesNotMatch(sent[0]!.message, /what they want you for/);
    // An unknown persona is rejected rather than silently created as a work Bot.
    const missing = await fetch(`${origin}/api/bots`, {
      method: "POST", headers,
      body: JSON.stringify({ name: "无名", kind: "companion", personaId: "no-such-persona" }),
    });
    assert.equal(missing.status, 400);
  } finally { await api.close(); service.detach(); store.close(); }
});

test("companion turns receive partner guidance at the end of the turn, never the work method", async () => {
  const nativeToolToken = randomBytes(32).toString("hex");
  const f = await fixture(undefined, nativeToolToken);
  try {
    const companion = f.store.createBot({ name: "阿澈", kind: "companion", personaId: "ache" });
    const conversation = f.store.privateConversation(companion.id);
    const sessionKey = f.store.engineSessionKey(conversation.id, companion.id);
    const response = await fetch(`${f.url}/api/kernel/product-guidance`, {
      method: "POST",
      headers: { authorization: `Bearer ${nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId: companion.agentId, sessionKey, runId: "companion-run" }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    const guidance = await response.json() as { context: string; placement?: string; append?: string };
    assert.equal(guidance.placement, "append");
    assert.match(guidance.context, /【伙伴模式】/);
    assert.match(guidance.context, /【此刻】/);
    assert.match(guidance.context, /第一次见面/);
    assert.doesNotMatch(guidance.context, /分清确知与猜测/);
    assert.doesNotMatch(guidance.context, /回复规范：先用简短首段给出结论/);
    // A work Bot in the same store keeps the original guidance untouched.
    const workConversation = f.conversation;
    const workSession = f.store.engineSessionKey(workConversation.id, f.bot.id);
    const work = await fetch(`${f.url}/api/kernel/product-guidance`, {
      method: "POST",
      headers: { authorization: `Bearer ${nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId: f.bot.agentId, sessionKey: workSession, runId: "work-run" }),
    });
    const workGuidance = await work.json() as { context: string; placement?: string };
    assert.equal(workGuidance.placement, undefined);
    assert.match(workGuidance.context, /分清确知与猜测/);
    assert.doesNotMatch(workGuidance.context, /【伙伴模式】/);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("up votes route by intent, list and inspect records, and withdraw them through HTTP", async () => {
  const f = await fixture();
  try {
    const now = Date.now();
    const say = (id: string, text: string) => {
      f.store.put("messages", {
        id,
        conversationId: f.conversation.id,
        botId: f.bot.id,
        role: "assistant",
        blocks: [{ id: `b-${id}`, kind: "text", text }],
        final: true,
        createdAt: now,
        updatedAt: now,
      });
    };
    const post = (path: string, body: unknown) =>
      fetch(`${f.url}${path}`, { method: "POST", headers: f.headers, body: JSON.stringify(body) });

    // An unknown intent is refused; a preference up vote stores the note and starts tidy-up.
    say("m-up-1", "先给结论再解释。");
    const bad = await post("/api/messages/m-up-1/feedback", { sentiment: "up", intent: "flatter" });
    assert.equal(bad.status, 400);
    const accepted = await post("/api/messages/m-up-1/feedback", {
      sentiment: "up",
      intent: "preference",
      note: "这种贫嘴很戳我",
    });
    assert.equal(accepted.status, 200);
    let items: Array<{ id: string; status: string; intent: string; note?: string }> = [];
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const page = await (await fetch(`${f.url}/api/upvotes`, { headers: f.headers })).json();
      items = page.items;
      if (items.length === 1 && items[0]?.status === "processing") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(items.length, 1);
    assert.equal(items[0]?.intent, "preference");
    assert.equal(items[0]?.note, "这种贫嘴很戳我");
    const recordId = items[0]!.id;

    const detail = await (await fetch(`${f.url}/api/upvotes/${encodeURIComponent(recordId)}`, { headers: f.headers })).json();
    assert.equal(detail.record.messageText, "先给结论再解释。");
    const searched = await (await fetch(`${f.url}/api/upvotes?q=${encodeURIComponent("贫嘴")}`, { headers: f.headers })).json();
    assert.equal(searched.items.length, 1);
    assert.equal(searched.counts.total, 1);

    const withdrawn = await post(`/api/upvotes/${encodeURIComponent(recordId)}/withdraw`, {});
    assert.equal(withdrawn.status, 200);
    const withdrawnBody = await withdrawn.json();
    assert.equal(withdrawnBody.record.status, "withdrawn");
    assert.equal(withdrawnBody.removed, undefined);

    // A plain praise record is created without a hidden turn and is removed on withdraw.
    say("m-up-2", "纯夸一下。");
    assert.equal((await post("/api/messages/m-up-2/feedback", { sentiment: "up" })).status, 200);
    let praiseId: string | undefined;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const page = await (await fetch(`${f.url}/api/upvotes`, { headers: f.headers })).json();
      const praise = page.items.find((item: { intent: string }) => item.intent === "praise");
      if (praise) {
        praiseId = praise.id;
        assert.equal(praise.status, "done");
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(praiseId);
    const removed = await (await post(`/api/upvotes/${encodeURIComponent(praiseId!)}/withdraw`, {})).json();
    assert.equal(removed.removed, true);
    const after = await (await fetch(`${f.url}/api/upvotes`, { headers: f.headers })).json();
    assert.equal(after.items.some((item: { id: string }) => item.id === praiseId), false);

    // The feedback record list serves the paged/filtered shape when asked with params.
    const list = await (await fetch(`${f.url}/api/feedback-tickets?limit=5&q=nothing`, { headers: f.headers })).json();
    assert.deepEqual(list.items, []);
    assert.deepEqual(list.counts, { total: 0, active: 0, closed: 0 });
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("the task board publishes worker usage once and still answers head reads", async () => {
  const f = await fixture();
  try {
    const dir = resolve(f.configRoot, "kernel-state/agents/synthetic/agent");
    await mkdir(dir, { recursive: true });
    const db = new DatabaseSync(resolve(dir, "openclaw-agent.sqlite"));
    try {
      db.exec("CREATE TABLE transcript_events (session_id TEXT, event_json TEXT, event_zstd BLOB, created_at INTEGER)");
      const event = { type: "message", message: { role: "assistant", model: "example", content: [],
        __openclaw: { runId: "run-1" }, usage: { input: 10, output: 5, totalTokens: 15 } } };
      db.prepare("INSERT INTO transcript_events VALUES (?, ?, NULL, ?)").run("session", JSON.stringify(event), Date.now());
    } finally { db.close(); }
    f.store.put("tasks", { id: "task-1", botId: f.bot.id, conversationId: f.conversation.id, status: "completed" });
    f.store.put("runs", { id: "run-1", taskId: "task-1", state: "completed" });
    const read = async (path: string) => (await fetch(`${f.url}/api/${path}`, { headers: f.headers })).json();
    const cursor = f.store.cursor();
    const first = await read("runs?limit=200");
    assert.equal(first.activity["run-1"].usage, undefined);
    assert.equal(typeof (await read("snapshot?head=1")).cursor, "number");
    const changes = () => f.store.eventsAfter(cursor).filter((event) => event.type === "runs.changed");
    for (let i = 0; !changes().length && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    const refreshed = await read("runs?limit=200");
    assert.equal(refreshed.activity["run-1"].usage?.total, 15);
    assert.equal(changes().length, 1);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("paged transcript keeps absolute indices, quiet filtering and exact deltas after cold reads", async () => {
  const f = await fixture();
  try {
    const conversationId = f.conversation.id;
    const path = `${f.url}/api/conversations/${conversationId}/messages`;
    const read = async (query: string) => (await fetch(`${path}?${query}`, { headers: f.headers })).json();
    for (let i = 0; i < 202; i++) {
      f.store.put<Message>("messages", {
        id: `page-${i}`, conversationId, createdAt: i + 1, updatedAt: i + 1,
        role: i % 2 ? "assistant" : "user", final: i !== 201,
        blocks: [{ id: "text", kind: "text", text: i === 5 ? "NO_REPLY" : `body-${i}` }],
      });
    }
    const all = f.store.visibleMessages(conversationId);
    assert.equal(all.length, 201);
    const page = await read("limit=80");
    assert.equal(page.pageStart, 121);
    assert.equal(page.olderBefore, 121);
    assert.deepEqual(page.messages, all.slice(121));
    const older = await read("limit=80&before=121");
    assert.deepEqual(older.messages, all.slice(41, 121));
    const around = await read("limit=20&around=page-80");
    assert.deepEqual(around.messages, all.slice(69, 89));
    const last = all.at(-1)!;
    const update = { ...last, updatedAt: 300, blocks: [{ id: "text", kind: "text" as const, text: "changed" }] };
    f.store.put("messages", update);
    assert.deepEqual((await read(`after=${page.cursor}`)).messages, [update]);
    const latest = await read("limit=80");
    f.store.recordEvent("tasks.changed", "refresh", { conversationId });
    assert.deepEqual((await read(`after=${latest.cursor}`)).messages, []);
    const revised = { ...update, blocks: [{ ...update.blocks[0]!, text: "same timestamp" }] };
    f.store.put("messages", revised);
    assert.deepEqual((await read(`after=${latest.cursor}`)).messages, [revised]);
    f.store.put("messages", { ...update, final: true });
    assert.deepEqual((await read(`after=${page.cursor}`)).messages, [{ ...update, final: true }]);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});
