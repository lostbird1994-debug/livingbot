import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { randomBytes } from "node:crypto";
import type { HistoryPage, Submission } from "../../../packages/kernel-runtime/src/contracts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { createWorkbenchApi } from "./http.ts";
import { randomBytes as random } from "node:crypto";

class TestKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  aborted: { sessionKey: string; runId: string }[] = [];
  async request<T = unknown>(method: string): Promise<T> {
    return (method === "question.list" ? { questions: [] } : []) as T;
  }
  async send(input: Submission) { return { runId: input.idempotencyKey, status: "started" }; }
  async recoverHistory(): Promise<HistoryPage> { return { messages: [] }; }
  async abort(sessionKey: string, runId?: string) { this.aborted.push({ sessionKey, runId: runId ?? "" }); return { aborted: true, runIds: [runId] }; }
}

async function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example Bot", agentId: "example" });
  const conversation = store.privateConversation(bot.id);
  const kernel = new TestKernel();
  const service = new WorkbenchService(store, kernel);
  const token = randomBytes(32).toString("hex");
  const nativeToolToken = randomBytes(32).toString("hex");
  const api = createWorkbenchApi({ service, token, nativeToolToken, kernelConfigPath: "/synthetic/kernel-config.json" });
  const url = await api.listen();
  const sessionKey = store.engineSessionKey(conversation.id, bot.id);
  return { store, bot, conversation, kernel, service, api, url, token, nativeToolToken, sessionKey };
}

function body(f: { token: string }) {
  return { authorization: `Bearer ${f.token}`, "content-type": "application/json" };
}

test("a background tool call lists this Bot's helpers and refuses another Bot's task", async () => {
  const f = await fixture();
  try {
    const other = f.store.createBot({ name: "Other", agentId: "other" });
    const parent = await f.service.submit({
      submissionId: "parent-1", conversationId: f.conversation.id, botId: f.bot.id, message: "EXPLAIN",
    });
    // Simulate a parent that spawned a native child; only the exact receipt creates the helper.
    const spawn = (phase: string, args?: unknown, result?: unknown) => f.kernel.emit("observation", {
      type: "frame", generation: 1, frame: { event: "agent", payload: {
        runId: "parent-1", sessionKey: f.sessionKey, seq: 1, stream: "tool",
        data: { name: "sessions_spawn", phase, toolCallId: "spawn-1", args, ...(result ? { result } : {}) },
      } },
    });
    spawn("start", { runtime: "subagent", task: "Draft the weekly notes", label: "周报草稿" });
    spawn("result", { runtime: "subagent", task: "Draft the weekly notes", label: "周报草稿" }, { details: { status: "accepted", runId: "child-run", childSessionKey: "agent:example:subagent:abc" } });
    const child = f.store.list<{ id: string; parentTaskId?: string }>("tasks").find((task) => task.parentTaskId === parent.id)!;
    assert.ok(child, "the helper task is recorded");
    const post = (input: Record<string, unknown>) => fetch(`${f.url}/api/kernel/background-tasks`, {
      method: "POST",
      headers: { authorization: `Bearer ${f.nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId: "example", sessionKey: f.sessionKey, runId: "parent-1", ...input }),
    });
    const listed = await post({ operation: "list" });
    assert.equal(listed.status, 200);
    const { tasks } = await listed.json() as { tasks: { taskId: string; title: string; executor: string; active: boolean }[] };
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.taskId, child.id);
    assert.equal(tasks[0]!.title, "周报草稿");
    assert.equal(tasks[0]!.executor, "内置子代理");
    assert.equal(tasks[0]!.active, true, "a queued helper is still active");
    // A different Bot's audience may not touch this helper.
    const foreign = await fetch(`${f.url}/api/kernel/background-tasks`, {
      method: "POST",
      headers: { authorization: `Bearer ${f.nativeToolToken}`, "content-type": "application/json" },
      body: JSON.stringify({ agentId: other.agentId, sessionKey: f.store.engineSessionKey(f.store.privateConversation(other.id).id, other.id), runId: "parent-1", operation: "cancel", taskId: child.id }),
    });
    assert.equal(foreign.status, 404);
    // Cancelling asks the native child run to stop and keeps the task "stopping" until
    // the native terminal arrives (an abort receipt is not an execution exit).
    const cancel = await post({ operation: "cancel", taskId: child.id });
    assert.equal(cancel.status, 200);
    assert.equal((await cancel.json() as { task: { status: string } }).task.status, "stopping");
    assert.ok(f.kernel.aborted.some((entry) => entry.runId === "child-run"), "the native child run was asked to stop");
    // The native terminal settles the helper as cancelled and stops owning work.
    f.kernel.emit("observation", { type: "frame", generation: 1, frame: {
      event: "chat", payload: { runId: "child-run", sessionKey: "agent:example:subagent:abc", seq: 3, state: "aborted" },
    } });
    assert.equal(f.store.get<{ status: string }>("tasks", child.id)?.status, "cancelled");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a helper's own early final reaches the parent conversation before the parent reads it", async () => {
  const f = await fixture();
  try {
    const parent = await f.service.submit({ submissionId: "parent-2", conversationId: f.conversation.id, botId: f.bot.id, message: "DELEGATE" });
    const frame = (event: string, payload: Record<string, unknown>) => f.kernel.emit("observation", {
      type: "frame", generation: 1, frame: { event, payload },
    });
    frame("agent", { runId: "parent-2", sessionKey: f.sessionKey, seq: 1, stream: "tool",
      data: { name: "sessions_spawn", phase: "start", toolCallId: "spawn-2", args: { task: "Read the file", runtime: "subagent" } } });
    const childKey = "agent:example:subagent:def";
    frame("chat", { runId: "child-run-2", sessionKey: childKey, seq: 2, state: "final", message: { content: "Child found three items." } });
    frame("agent", { runId: "parent-2", sessionKey: f.sessionKey, seq: 2, stream: "tool",
      data: { name: "sessions_spawn", phase: "result", toolCallId: "spawn-2", args: { task: "Read the file", runtime: "subagent" },
        result: { details: { status: "accepted", runId: "child-run-2", childSessionKey: childKey } } } });
    const child = f.store.find<{ id: string; status: string }>("tasks", "parentTaskId", parent.id)[0]!;
    assert.equal(child.status, "completed");
    const reply = f.store.messages(f.conversation.id).find((message) => message.taskId === child.id && message.final);
    assert.ok(reply, "the child's final is visible in the parent conversation");
    assert.match(JSON.stringify(reply.blocks), /Child found three items\./);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a helper that fails or times out settles and reports its outcome to the parent", async () => {
  const f = await fixture();
  try {
    const parent = await f.service.submit({ submissionId: "parent-3", conversationId: f.conversation.id, botId: f.bot.id, message: "LONG RUN" });
    const send = (event: string, payload: Record<string, unknown>) => f.kernel.emit("observation", {
      type: "frame", generation: 1, frame: { event, payload },
    });
    send("agent", { runId: "parent-3", sessionKey: f.sessionKey, seq: 1, stream: "tool",
      data: { name: "sessions_spawn", phase: "start", toolCallId: "spawn-3", args: { task: "Wait on data", runtime: "subagent" } } });
    const childKey = "agent:example:subagent:ghi";
    send("agent", { runId: "parent-3", sessionKey: f.sessionKey, seq: 2, stream: "tool",
      data: { name: "sessions_spawn", phase: "result", toolCallId: "spawn-3", args: { task: "Wait on data", runtime: "subagent" },
        result: { details: { status: "accepted", runId: "child-run-3", childSessionKey: childKey } } } });
    const child = f.store.find<{ id: string; status: string }>("tasks", "parentTaskId", parent.id)[0]!;
    assert.equal(child.status, "queued");
    // The native runtime reports a timeout as an aborted/error terminal on the child session.
    send("chat", { runId: "child-run-3", sessionKey: childKey, seq: 3, state: "error",
      errorMessage: "subagent run exceeded 3600s", message: { content: "" } });
    assert.equal(f.store.get<{ status: string; error?: string }>("tasks", child.id)?.status, "failed");
    assert.match(f.store.get<{ status: string; error?: string }>("tasks", child.id)?.error ?? "", /3600/);
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("a helper that survives a kernel restart is recovered from its own native history", async () => {
  const f = await fixture();
  try {
    const parent = await f.service.submit({ submissionId: "parent-4", conversationId: f.conversation.id, botId: f.bot.id, message: "RESTART" });
    const childKey = "agent:example:subagent:jkl";
    f.kernel.emit("observation", { type: "frame", generation: 1, frame: { event: "agent", payload: {
      runId: "parent-4", sessionKey: f.sessionKey, seq: 1, stream: "tool",
      data: { name: "sessions_spawn", phase: "start", toolCallId: "spawn-4", args: { task: "Survive", runtime: "subagent" } },
    } } });
    f.kernel.emit("observation", { type: "frame", generation: 1, frame: { event: "agent", payload: {
      runId: "parent-4", sessionKey: f.sessionKey, seq: 2, stream: "tool",
      data: { name: "sessions_spawn", phase: "result", toolCallId: "spawn-4", args: { task: "Survive", runtime: "subagent" },
        result: { details: { status: "accepted", runId: "child-run-4", childSessionKey: childKey } } },
    } } });
    const child = f.store.find<{ id: string }>("tasks", "parentTaskId", parent.id)[0]!;
    // A run that had already started is interrupted by the restart; a queued one keeps its place.
    f.kernel.emit("observation", { type: "frame", generation: 1, frame: { event: "agent", payload: {
      runId: "child-run-4", sessionKey: childKey, stream: "lifecycle", seq: 1, data: { phase: "start" },
    } } });
    assert.equal(f.store.get<{ status: string }>("tasks", child.id)?.status, "running");
    f.kernel.generation = 2;
    f.kernel.emit("observation", { type: "phase", phase: "starting", generation: 2 });
    assert.equal(f.store.get<{ status: string }>("tasks", child.id)?.status, "interrupted");
    f.kernel.recoverHistory = async () => ({ messages: [] });
    await f.service.reconcile();
    // The child still belongs to this Bot and remains addressable through the background tool.
    const view = f.service.backgroundTaskView(f.store.get<{ id: string }>("tasks", child.id) as never);
    assert.equal(view.taskId, child.id);
    assert.equal(view.executor, "内置子代理");
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});

test("the conversation reads its background helpers and stops one through the cancel route", async () => {
  const f = await fixture();
  try {
    const parent = await f.service.submit({ submissionId: "parent-5", conversationId: f.conversation.id, botId: f.bot.id, message: "READ HELPERS" });
    const send = (event: string, payload: Record<string, unknown>) => f.kernel.emit("observation", { type: "frame", generation: 1, frame: { event, payload } });
    send("agent", { runId: "parent-5", sessionKey: f.sessionKey, seq: 1, stream: "tool",
      data: { name: "sessions_spawn", phase: "start", toolCallId: "spawn-5", args: { task: "Summarize", label: "总结报告", runtime: "subagent" } } });
    send("agent", { runId: "parent-5", sessionKey: f.sessionKey, seq: 2, stream: "tool",
      data: { name: "sessions_spawn", phase: "result", toolCallId: "spawn-5", args: { task: "Summarize", label: "总结报告", runtime: "subagent" },
        result: { details: { status: "accepted", runId: "child-run-5", childSessionKey: "agent:example:subagent:mno" } } } });
    const child = f.store.find<{ id: string }>("tasks", "parentTaskId", parent.id)[0]!;
    const response = await fetch(`${f.url}/api/background-tasks?conversationId=${f.conversation.id}`, { headers: body(f) });
    assert.equal(response.status, 200);
    const { tasks } = await response.json() as { tasks: { taskId: string; title: string; active: boolean }[] };
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.taskId, child.id);
    assert.equal(tasks[0]!.title, "总结报告");
    assert.equal(tasks[0]!.active, true);
    assert.equal((await fetch(`${f.url}/api/background-tasks?conversationId=nope`, { headers: body(f) })).status, 404);
    const cancel = await fetch(`${f.url}/api/tasks/${child.id}/cancel`, { method: "POST", headers: body(f), body: "{}" });
    assert.equal(cancel.status, 202);
    assert.ok(f.kernel.aborted.some((entry) => entry.runId === "child-run-5"));
  } finally { await f.api.close(); f.service.detach(); f.store.close(); }
});
