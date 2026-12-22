import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { HistoryPage, Submission } from "../../../packages/kernel-runtime/src/contracts.ts";
import type { Bot, Message, Run, Task } from "../../../packages/workbench/src/contracts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { createWorkbenchApi } from "./http.ts";

class InsightKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  async request<T = unknown>(): Promise<T> {
    return {} as T;
  }
  async send(input: Submission) {
    return { runId: input.idempotencyKey, status: "started" };
  }
  async recoverHistory(): Promise<HistoryPage> {
    return { messages: [] };
  }
  async abort() {
    return { aborted: true };
  }
}

const DAY = 24 * 60 * 60_000;

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "insights-http-"));
  const kernelConfigPath = join(root, "kernel-config.json");
  const agentDir = join(root, "kernel-state", "agents", "agent-b1", "agent");
  mkdirSync(agentDir, { recursive: true });
  const kernelDb = new DatabaseSync(join(agentDir, "openclaw-agent.sqlite"));
  kernelDb.exec(
    "CREATE TABLE transcript_events (session_id TEXT, event_json TEXT, event_zstd BLOB, created_at INTEGER)",
  );

  const store = new WorkbenchStore(":memory:");
  const kernel = new InsightKernel();
  const service = new WorkbenchService(store, kernel);
  const token = "synthetic-insights-test-token-at-least-32-chars";
  const api = createWorkbenchApi({ service, token, kernelConfigPath });
  const origin = await api.listen();

  const bot: Bot = store.createBot({ name: "Synthetic Bot" });
  // The created Bot's agentId is assigned by the store; align the kernel folder with it.
  const kernelDir = join(root, "kernel-state", "agents", bot.agentId, "agent");
  mkdirSync(kernelDir, { recursive: true });
  const dayStart = new Date(2026, 11, 10, 0, 0, 0).getTime();
  const createdAt = dayStart + 12 * 60 * 60_000;
  const task: Task = {
    id: "task-1",
    botId: bot.id,
    conversationId: store.privateConversation(bot.id).id,
    reportConversationId: store.privateConversation(bot.id).id,
    title: "Synthetic task",
    status: "completed",
    createdAt,
    updatedAt: createdAt + 5000,
  };
  store.put("tasks", task);
  const run: Run = {
    id: "run-1",
    taskId: task.id,
    sessionKey: store.engineSessionKey(task.conversationId, bot.id),
    generation: 1,
    state: "completed",
    lastSequence: 1,
    createdAt: createdAt + 1000,
    endedAt: createdAt + 5000,
  };
  store.put("runs", run);
  store.put(
    "submissions",
    {
      id: "sub-1",
      taskId: task.id,
      sessionKey: run.sessionKey,
      message: "hello",
      state: "accepted",
      createdAt,
    },
    "submissions.changed",
  );
  const reply: Message = {
    id: "msg-1",
    conversationId: task.conversationId,
    botId: bot.id,
    role: "assistant",
    taskId: task.id,
    runId: run.id,
    blocks: [
      { id: "tool:a", kind: "tool", name: "exec", title: "Exec", phase: "start" },
      { id: "tool:b", kind: "tool", name: "exec", title: "Exec", phase: "error" },
    ] as never,
    final: true,
    createdAt: createdAt + 3000,
    updatedAt: createdAt + 3000,
  };
  store.put("messages", reply);
  store.put("feedback", {
    id: "fb-1",
    conversationId: task.conversationId,
    messageId: reply.id,
    sentiment: "up",
    reasons: ["helpful"],
    createdAt: createdAt + 9000,
    updatedAt: createdAt + 9000,
  });
  const db = new DatabaseSync(join(kernelDir, "openclaw-agent.sqlite"));
  db.exec(
    "CREATE TABLE transcript_events (session_id TEXT, event_json TEXT, event_zstd BLOB, created_at INTEGER)",
  );
  db.prepare("INSERT INTO transcript_events VALUES (?, ?, ?, ?)").run(
    "s1",
    JSON.stringify({
      message: {
        role: "assistant",
        timestamp: createdAt + 2000,
        model: "model-a",
        __openclaw: { runId: "run-1" },
        usage: {
          input: 10,
          output: 2,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 12,
          cost: { total: 0 },
        },
        content: [
          { type: "toolCall", id: "call-a", name: "exec", arguments: {} },
          { type: "toolCall", id: "call-b", name: "exec", arguments: {} },
        ],
      },
    }),
    null,
    createdAt + 2000,
  );
  db.prepare("INSERT INTO transcript_events VALUES (?, ?, ?, ?)").run(
    "s1",
    JSON.stringify({
      message: {
        role: "toolResult",
        timestamp: createdAt + 2400,
        toolCallId: "call-a",
        toolName: "exec",
        isError: false,
        __openclaw: { runId: "run-1" },
      },
    }),
    null,
    createdAt + 2400,
  );
  db.prepare("INSERT INTO transcript_events VALUES (?, ?, ?, ?)").run(
    "s1",
    JSON.stringify({
      message: {
        role: "toolResult",
        timestamp: createdAt + 2600,
        toolCallId: "call-b",
        toolName: "exec",
        isError: true,
        __openclaw: { runId: "run-1" },
      },
    }),
    null,
    createdAt + 2600,
  );
  db.close();
  kernelDb.close();

  const get = async (path: string) => {
    const response = await fetch(`${origin}${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const close = async () => {
    await api.close();
    service.detach();
    store.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { get, close, createdAt, dayStart, bot, token, origin };
}

test("insights summary endpoint returns metrics, tools, feedback and kernel tokens", async () => {
  const f = await fixture();
  try {
    const from = f.createdAt - 60_000;
    const to = f.createdAt + 3600_000;
    const { status, body } = await f.get(
      `/api/insights/summary?from=${from}&to=${to}&botId=${f.bot.id}&source=chat`,
    );
    assert.equal(status, 200);
    assert.equal(body.metrics.runs, 1);
    assert.equal(body.metrics.completed, 1);
    assert.equal(body.metrics.successRate, 1);
    assert.equal(body.metrics.queueP50Ms, 1000);
    assert.equal(body.metrics.firstResponseP50Ms, 3000);
    assert.equal(body.metrics.toolCalls, 2);
    assert.equal(body.metrics.toolFailed, 1);
    assert.equal(body.metrics.tokens.total, 12);
    assert.equal(body.metrics.tokens.priced, false);
    assert.equal(body.aux.feedback.up, 1);
    assert.equal(body.aux.tools[0].name, "exec");
    assert.equal(body.breakdown[0].kind, "bot");
    assert.equal(body.series.length, 1);
    assert.ok(body.range.previousFrom < body.range.from);
  } finally {
    await f.close();
  }
});

test("insights endpoints validate input and answer 404 for unknown targets", async () => {
  const f = await fixture();
  try {
    const badRange = await f.get("/api/insights/summary?from=10&to=5");
    assert.equal(badRange.status, 400);
    const badSource = await f.get(
      `/api/insights/summary?from=${f.createdAt - 1000}&to=${f.createdAt + 1000}&source=nope`,
    );
    assert.equal(badSource.status, 400);
    const missingDetail = await f.get(
      `/api/insights/detail?kind=bot&id=missing&from=${f.createdAt - 1000}&to=${f.createdAt + 1000}`,
    );
    assert.equal(missingDetail.status, 404);
    const badKind = await f.get(
      `/api/insights/detail?kind=user&id=x&from=${f.createdAt - 1000}&to=${f.createdAt + 1000}`,
    );
    assert.equal(badKind.status, 400);
    const badOutcome = await f.get(
      `/api/insights/runs?outcome=weird&from=${f.createdAt - 1000}&to=${f.createdAt + 1000}`,
    );
    assert.equal(badOutcome.status, 400);
    const badDate = await f.get("/api/insights/digest?date=2026-02-30");
    assert.equal(badDate.status, 400);
    const unknown = await f.get("/api/insights/nope");
    assert.equal(unknown.status, 404);
    const unauthorized = await fetch(`${f.origin}/api/insights/summary`, { headers: {} });
    assert.equal(unauthorized.status, 401);
  } finally {
    await f.close();
  }
});

test("insights detail, runs and digest endpoints answer with the snapshot", async () => {
  const f = await fixture();
  try {
    const day = "2026-12-10";
    const digest = await f.get(`/api/insights/digest?date=${day}`);
    assert.equal(digest.status, 200);
    assert.equal(digest.body.date, day);
    assert.equal(digest.body.metrics.runs, 1);
    assert.equal(digest.body.breakdown[0].name, "Synthetic Bot");

    const from = f.dayStart;
    const to = f.dayStart + DAY;
    const detail = await f.get(
      `/api/insights/detail?kind=bot&id=${f.bot.id}&from=${from}&to=${to}`,
    );
    assert.equal(detail.status, 200);
    assert.equal(detail.body.target.name, "Synthetic Bot");
    assert.equal(detail.body.runs.length, 1);
    assert.equal(detail.body.runs[0].title, "Synthetic task");

    const runs = await f.get(`/api/insights/runs?from=${from}&to=${to}&outcome=completed&limit=1`);
    assert.equal(runs.status, 200);
    assert.equal(runs.body.total, 1);
    assert.equal(runs.body.runs[0].runId, "run-1");
  } finally {
    await f.close();
  }
});

test("insights summary validates and applies the optional day focus", async () => {
  const f = await fixture();
  try {
    const from = f.dayStart;
    const to = f.dayStart + DAY;
    const focused = await f.get(`/api/insights/summary?from=${from}&to=${to}&day=2026-12-10`);
    assert.equal(focused.status, 200);
    assert.equal(focused.body.focus.day, "2026-12-10");
    assert.equal(focused.body.breakdown.length, 1);

    const outside = await f.get(`/api/insights/summary?from=${from}&to=${to}&day=2026-12-11`);
    assert.equal(outside.status, 400);
    const invalid = await f.get(`/api/insights/summary?from=${from}&to=${to}&day=bad`);
    assert.equal(invalid.status, 400);
  } finally {
    await f.close();
  }
});

test("insights board v2 endpoints answer and validate input", async () => {
  const f = await fixture();
  try {
    const from = f.dayStart;
    const to = f.dayStart + DAY;
    const tokens = await f.get(`/api/insights/tokens?from=${from}&to=${to}&split=model`);
    assert.equal(tokens.status, 200);
    assert.equal(tokens.body.summary.total, 12);
    assert.equal(tokens.body.byModel[0].key, "model-a");
    assert.equal(tokens.body.speed.calls.hasData, false);
    assert.equal(tokens.body.topSessions.length, 1);
    assert.equal(tokens.body.topSessions[0].slice.total, 12);
    assert.equal(tokens.body.topSessions[0].title, "Synthetic task");
    assert.equal(tokens.body.topSessions[0].source, "chat");

    const tools = await f.get(`/api/insights/tools?from=${from}&to=${to}`);
    assert.equal(tools.status, 200);
    assert.equal(tools.body.summary.calls, 2);
    assert.equal(tools.body.tools[0].tool, "exec");
    assert.equal(tools.body.tools[0].failed, 1);
    assert.equal(tools.body.byCategory.find((row: any) => row.category === "builtin").calls, 2);

    const abilities = await f.get(`/api/insights/abilities?from=${from}&to=${to}`);
    assert.equal(abilities.status, 200);
    assert.ok(abilities.body.summary.uses >= 2);
    assert.ok(Array.isArray(abilities.body.connectors));
    assert.ok(abilities.body.skills.usedCount >= 0);

    const activity = await f.get(`/api/insights/activity?days=366&botId=${f.bot.id}`);
    assert.equal(activity.status, 200);
    assert.equal(activity.body.days.length, 366);
    const day = activity.body.days.find((row: any) => row.day === "2026-12-10");
    assert.ok(day);
    assert.equal(day.runs, 1);
    assert.equal(day.tokens, 12);
    assert.equal(day.toolCalls, 2);
    assert.equal(day.toolsFailed, 1);

    assert.equal((await f.get(`/api/insights/tokens?from=${from}&to=${to}&split=bad`)).status, 400);
    assert.equal((await f.get("/api/insights/activity?days=0")).status, 400);
    assert.equal((await f.get("/api/insights/activity?days=abc")).status, 400);
    assert.equal((await f.get("/api/insights/tools?from=10&to=5")).status, 400);
    assert.equal(
      (await f.get(`/api/insights/abilities?from=${from}&to=${to}&source=nope`)).status,
      400,
    );
  } finally {
    await f.close();
  }
});
