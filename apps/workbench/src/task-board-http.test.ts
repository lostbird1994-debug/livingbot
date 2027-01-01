import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { HistoryPage, Submission } from "../../../packages/kernel-runtime/src/contracts.ts";
import type { NativeRoutine, RoutineProvider } from "../../../packages/kernel-runtime/src/routines.ts";
import type { Message, Run, Task } from "../../../packages/workbench/src/contracts.ts";
import { IDLE_REVIEW_LABEL } from "../../../packages/workbench/src/idle-review.ts";
import type { Routine } from "../../../packages/workbench/src/routines.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import type { RoutinesOverviewOutput } from "../../../packages/contracts/src/runs.ts";
import { createWorkbenchApi } from "./http.ts";

class TestKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  async request<T = unknown>(): Promise<T> {
    return [] as unknown as T;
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

const baseRoutineProvider: RoutineProvider = {
  async list() {
    return [];
  },
  async create() {
    throw new Error("unused");
  },
  async get() {
    throw new Error("unused");
  },
  async setEnabled() {
    throw new Error("unused");
  },
  async update() {
    throw new Error("unused");
  },
  async history() {
    return { entries: [], hasMore: false };
  },
  async remove() {},
  async runNow() {
    return { runId: null };
  },
};

async function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const kernel = new TestKernel();
  const nativeRoutines: NativeRoutine[] = [];
  const lockedNative = new Set<string>();
  const routineProvider: RoutineProvider = {
    ...baseRoutineProvider,
    async list() {
      return nativeRoutines;
    },
    async get(id) {
      const found = nativeRoutines.find((routine) => routine.id === id);
      if (!found) throw new Error("Unknown native schedule");
      return found;
    },
    async setEnabled(id, revision, enabled) {
      const index = nativeRoutines.findIndex((routine) => routine.id === id);
      const found = nativeRoutines[index];
      if (!found) throw new Error("Unknown native schedule");
      if (lockedNative.has(id)) throw new Error("Native schedule is locked");
      if (found.revision !== revision) throw new Error("The schedule changed");
      const next: NativeRoutine = { ...found, enabled, revision: `${revision}-next` };
      nativeRoutines[index] = next;
      return next;
    },
  };
  const service = new WorkbenchService(store, kernel, undefined, undefined, undefined, routineProvider);
  const token = randomBytes(32).toString("hex");
  const configRoot = await mkdtemp(`${tmpdir()}/livingbot-task-board-`);
  const api = createWorkbenchApi({
    service,
    token,
    kernelConfigPath: join(configRoot, "kernel-config.json"),
  });
  const url = await api.listen();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  return { store, service, kernel, bot, conversation, api, url, headers, nativeRoutines, lockedNative };
}

function putMessage(store: WorkbenchStore, message: Omit<Message, "updatedAt" | "final">): void {
  store.put("messages", { ...message, final: true, updatedAt: message.createdAt });
}

test("runs list carries the board's activity details", async () => {
  const f = await fixture();
  try {
    const now = Date.now();
    f.store.put<Task>("tasks", {
      id: "task-1",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      reportConversationId: f.conversation.id,
      title: "导出月报",
      status: "failed",
      error: "模型出错了",
      createdAt: now - 60_000,
      updatedAt: now - 30_000,
    });
    f.store.put<Run>("runs", {
      id: "run-1",
      taskId: "task-1",
      sessionKey: "agent:atlas:explicit:livingbot-x",
      generation: 1,
      state: "failed",
      lastSequence: 1,
      createdAt: now - 60_000,
      endedAt: now - 30_000,
    });
    putMessage(f.store, {
      id: "q1",
      conversationId: f.conversation.id,
      role: "user",
      taskId: "task-1",
      blocks: [{ id: "b-q1", kind: "text", text: "导出月报" }],
      createdAt: now - 60_000,
    });
    putMessage(f.store, {
      id: "a1",
      conversationId: f.conversation.id,
      botId: f.bot.id,
      role: "assistant",
      taskId: "task-1",
      blocks: [{ id: "b-a1", kind: "text", text: "导出失败，请检查表格模板" }],
      createdAt: now - 40_000,
    });
    const response = await fetch(`${f.url}/api/runs?limit=50`, { headers: f.headers });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as {
      activity: Record<string, {
        origin: string;
        summary?: string;
        error?: string;
        retryable?: boolean;
        startedAt?: number;
        completedAt?: number;
      }>;
    };
    const meta = payload.activity["run-1"];
    assert.ok(meta);
    assert.equal(meta.origin, "manual");
    assert.equal(meta.summary, "导出失败，请检查表格模板");
    assert.equal(meta.error, "模型出错了");
    assert.equal(meta.retryable, true);
    assert.equal(meta.startedAt, now - 60_000);
    assert.equal(meta.completedAt, now - 30_000);
  } finally {
    await f.api.close();
    f.service.detach();
    f.store.close();
  }
});

test("tasks/routines lists seeded and built-in routines plus the idle review entry", async () => {
  const f = await fixture();
  try {
    const admin = f.store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
    const adminConversation = f.store.privateConversation(admin.id);
    const now = Date.now();
    const schedule = { kind: "cron" as const, expr: "0 20 * * *", tz: "Asia/Shanghai" };
    f.nativeRoutines.push({
      id: "native-1",
      agentId: "atlas",
      sessionKey: `agent:atlas:explicit:livingbot-${f.conversation.id}`,
      name: "每日复盘",
      message: "复盘今天",
      schedule,
      enabled: true,
      revision: "rev-1",
      nextRunAt: now + 3_600_000,
    });
    f.store.put<Routine>("routines", {
      id: "routine-1",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      name: "每日复盘",
      message: "复盘今天",
      schedule,
      state: "ready",
      enabled: true,
      builtinKind: "daily_review",
      nativeId: "native-1",
      nativeOrigin: true,
      revision: "rev-1",
      nextRunAt: now + 3_600_000,
      createdAt: now - 1000,
      updatedAt: now - 1000,
    });
    f.store.put<Task>("tasks", {
      id: "review-task",
      botId: admin.id,
      conversationId: adminConversation.id,
      reportConversationId: adminConversation.id,
      title: IDLE_REVIEW_LABEL,
      status: "failed",
      error: "超时了",
      idleReview: { reviewId: "r1" },
      createdAt: now - 120_000,
      updatedAt: now - 60_000,
    });
    const response = await fetch(`${f.url}/api/tasks/routines`, { headers: f.headers });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as RoutinesOverviewOutput;
    const byId = new Map(payload.routines.map((entry) => [entry.id, entry]));
    assert.equal(byId.get("routine-1")?.source, "system");
    assert.equal(byId.get("routine-1")?.builtinKind, "daily_review");
    assert.equal(byId.get("routine-1")?.toggleable, true);
    assert.deepEqual(byId.get("routine-1")?.schedule, {
      kind: "cron",
      expr: "0 20 * * *",
      tz: "Asia/Shanghai",
    });
    const idle = byId.get("idle-review");
    assert.ok(idle);
    assert.equal(idle.kind, "idle-review");
    assert.equal(idle.botId, admin.id);
    assert.equal(idle.last?.outcome, "failed");
    assert.equal(idle.last?.error, "超时了");
    assert.equal(idle.schedule.kind, "idle");
  } finally {
    await f.api.close();
    f.service.detach();
    f.store.close();
  }
});

test("bulk routine access toggles many routines at once and reports what it skipped or failed", async () => {
  const f = await fixture();
  try {
    const now = Date.now();
    const schedule = { kind: "cron" as const, expr: "0 9 * * *", tz: "Asia/Shanghai" };
    const seed = (id: string, nativeId: string | undefined) => {
      if (nativeId) {
        f.nativeRoutines.push({
          id: nativeId,
          agentId: "atlas",
          sessionKey: `agent:atlas:explicit:livingbot-${f.conversation.id}`,
          name: `任务 ${id}`,
          message: "做事",
          schedule,
          enabled: true,
          revision: "rev-1",
        });
      }
      f.store.put<Routine>("routines", {
        id,
        botId: f.bot.id,
        conversationId: f.conversation.id,
        name: `任务 ${id}`,
        message: "做事",
        schedule,
        state: nativeId ? "ready" : "pending",
        enabled: true,
        nativeId: nativeId ?? "",
        nativeOrigin: true,
        revision: nativeId ? "rev-1" : undefined,
        createdAt: now - 1000,
        updatedAt: now - 1000,
      });
    };
    seed("r1", "native-1");
    seed("r2", "native-2");
    seed("pending", undefined);
    seed("broken", "native-3");
    f.lockedNative.add("native-3");

    const response = await fetch(`${f.url}/api/routines/bulk-access`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({
        ids: ["r1", "r2", "pending", "broken", "ghost", "idle-review"],
        enabled: false,
      }),
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as {
      changed: string[];
      skipped: Array<{ id: string; reason: string }>;
      failed: Array<{ id: string; reason: string }>;
    };
    assert.deepEqual([...payload.changed].sort(), ["idle-review", "r1", "r2"]);
    assert.deepEqual(payload.skipped.map((entry) => entry.id).sort(), ["ghost", "pending"]);
    assert.deepEqual(payload.failed.map((entry) => entry.id), ["broken"]);
    assert.match(payload.failed[0]!.reason, /locked/);

    // Native schedules really changed side.
    assert.equal(f.nativeRoutines.find((routine) => routine.id === "native-1")?.enabled, false);
    assert.equal(f.nativeRoutines.find((routine) => routine.id === "native-2")?.enabled, false);
    const idle = await fetch(`${f.url}/api/system/idle-review`, { headers: f.headers });
    assert.equal(((await idle.json()) as { enabled: boolean }).enabled, false);

    // Bad requests are rejected before touching anything.
    const bad = await fetch(`${f.url}/api/routines/bulk-access`, {
      method: "POST",
      headers: f.headers,
      body: JSON.stringify({ ids: ["r1"] }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await f.api.close();
    f.service.detach();
    f.store.close();
  }
});

test("idle review run endpoint starts a review and reports when there is nothing to review", async () => {
  const empty = await fixture();
  try {
    const admin = empty.store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
    empty.store.privateConversation(admin.id);
    const response = await fetch(`${empty.url}/api/system/idle-review/run`, {
      method: "POST",
      headers: empty.headers,
      body: "{}",
    });
    assert.equal(response.status, 400);
    assert.match(((await response.json()) as { error: string }).error, /现在没有可复盘的新对话/);
  } finally {
    await empty.api.close();
    empty.service.detach();
    empty.store.close();
  }

  const f = await fixture();
  try {
    const admin = f.store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
    const adminConversation = f.store.privateConversation(admin.id);
    const now = Date.now();
    putMessage(f.store, {
      id: "q1",
      conversationId: f.conversation.id,
      role: "user",
      blocks: [{ id: "b-q1", kind: "text", text: "请导出月报" }],
      createdAt: now - 50 * 60_000,
    });
    f.store.put<Task>("tasks", {
      id: "task-failed",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      reportConversationId: f.conversation.id,
      title: "导出月报",
      status: "failed",
      error: "超时",
      createdAt: now - 49 * 60_000,
      updatedAt: now - 48 * 60_000,
    });
    f.store.put<Run>("runs", {
      id: "run-failed",
      taskId: "task-failed",
      sessionKey: "agent:atlas:explicit:livingbot-x",
      generation: 1,
      state: "failed",
      lastSequence: 1,
      createdAt: now - 49 * 60_000,
      endedAt: now - 48 * 60_000,
    });
    const response = await fetch(`${f.url}/api/system/idle-review/run`, {
      method: "POST",
      headers: f.headers,
      body: "{}",
    });
    assert.equal(response.status, 200);
    const started = (await response.json()) as { result: string; reviewing: boolean };
    assert.equal(started.result, "triggered");
    assert.equal(started.reviewing, true);
    const review = f.store
      .list<Task>("tasks", -1)
      .find((task) => task.botId === admin.id && task.idleReview !== undefined);
    assert.ok(review, "a review task is queued in the super admin's chat");
    assert.equal(review?.conversationId, adminConversation.id);

    // A second click while the first review is active reports it instead of starting another.
    const again = await fetch(`${f.url}/api/system/idle-review/run`, {
      method: "POST",
      headers: f.headers,
      body: "{}",
    });
    assert.equal(again.status, 200);
    assert.equal(((await again.json()) as { result: string }).result, "running");
    assert.equal(
      f.store.list<Task>("tasks", -1).filter((task) => task.botId === admin.id).length,
      1,
    );
  } finally {
    await f.api.close();
    f.service.detach();
    f.store.close();
  }
});

test("run retry explains why a run cannot be retried and retries a failed private turn", async () => {
  const f = await fixture();
  try {
    const missing = await fetch(`${f.url}/api/runs/unknown/retry`, {
      method: "POST",
      headers: f.headers,
      body: "{}",
    });
    assert.equal(missing.status, 404);

    const input = { botId: f.bot.id, conversationId: f.conversation.id };
    await f.service.submit({ ...input, submissionId: "base", message: "再来一次" });
    const task = f.store.list<Task>("tasks", -1).find((entry) => entry.botId === f.bot.id)!;
    const run = f.store.find<Run>("runs", "taskId", task.id)[0]!;

    // A run that did not fail cannot be retried.
    const notFailed = await fetch(`${f.url}/api/runs/${run.id}/retry`, {
      method: "POST",
      headers: f.headers,
      body: "{}",
    });
    assert.equal(notFailed.status, 409);

    f.store.put("tasks", { ...task, status: "failed", error: "超时" });
    const retried = await fetch(`${f.url}/api/runs/${run.id}/retry`, {
      method: "POST",
      headers: f.headers,
      body: "{}",
    });
    assert.equal(retried.status, 202);
    const receipt = (await retried.json()) as { runId: string; messageId: string; seq: number };
    assert.equal(typeof receipt.runId, "string");
    assert.equal(receipt.seq, 0);

    const empty = await fixture();
    try {
      const failed = empty.store.put<Task>("tasks", {
        id: "task-empty",
        botId: empty.bot.id,
        conversationId: empty.conversation.id,
        reportConversationId: empty.conversation.id,
        title: "没有消息",
        status: "failed",
        createdAt: Date.now() - 1000,
        updatedAt: Date.now(),
      });
      empty.store.put<Run>("runs", {
        id: "run-empty",
        taskId: failed.id,
        sessionKey: "agent:atlas:explicit:livingbot-x",
        generation: 1,
        state: "failed",
        lastSequence: 0,
        createdAt: Date.now() - 1000,
      });
      const noMessage = await fetch(`${empty.url}/api/runs/run-empty/retry`, {
        method: "POST",
        headers: empty.headers,
        body: "{}",
      });
      assert.equal(noMessage.status, 400);
      assert.match(((await noMessage.json()) as { error: string }).error, /没有可以重试的提问/);

      const group = empty.store.createConversation("group", [empty.bot.id], "项目群");
      empty.store.put<Task>("tasks", {
        id: "task-group",
        botId: empty.bot.id,
        conversationId: group.id,
        reportConversationId: group.id,
        title: "群任务",
        status: "failed",
        createdAt: Date.now() - 1000,
        updatedAt: Date.now(),
      });
      empty.store.put<Run>("runs", {
        id: "run-group",
        taskId: "task-group",
        sessionKey: "agent:atlas:explicit:livingbot-group",
        generation: 1,
        state: "failed",
        lastSequence: 0,
        createdAt: Date.now() - 1000,
      });
      const groupResponse = await fetch(`${empty.url}/api/runs/run-group/retry`, {
        method: "POST",
        headers: empty.headers,
        body: "{}",
      });
      assert.equal(groupResponse.status, 400);
      assert.match(
        ((await groupResponse.json()) as { error: string }).error,
        /群聊里的任务请打开会话查看/,
      );
    } finally {
      await empty.api.close();
      empty.service.detach();
      empty.store.close();
    }
  } finally {
    await f.api.close();
    f.service.detach();
    f.store.close();
  }
});
