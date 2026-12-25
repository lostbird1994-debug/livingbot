import type { Conversation, Run, Task } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";

type Spawn = {
  id: string;
  executor: string;
  title: string;
  parentRunId?: string;
  toolCallId?: string;
  acp?: boolean;
  runtime?: string;
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const helperRuntimes = new Set(["acp", "subagent", undefined]);
const helperIdPrefix = "native-delegation:";

/** One hidden task conversation per Bot for its built-in sub-agent helpers. */
export function helperConversation(store: WorkbenchStore, botId: string): Conversation {
  const existing = store.list<Conversation>("conversations", -1).find((conversation) =>
    conversation.kind === "private" && conversation.botIds.length === 1 && conversation.botIds[0] === botId &&
    conversation.helperFor === botId);
  if (existing) return existing;
  const main = store.privateConversation(botId);
  const created = store.createConversation("private", [botId], "后台任务", `${main.id}-helpers`);
  if (created.helperFor === botId) return created;
  return store.put("conversations", { ...created, helperFor: botId }, "conversations.main");
}

function helperTitle(args: Record<string, unknown>, existing?: string): string {
  const label = typeof args.label === "string" ? args.label.trim() : "";
  if (label) return label.slice(0, 160);
  const task = typeof args.task === "string" ? args.task.trim() : "";
  if (task) return task.slice(0, 160);
  return existing ?? "后台任务";
}

function helperExecutor(args: Record<string, unknown>): string {
  if (args.runtime === "subagent") return "内置子代理";
  if (args.runtime === "acp") return typeof args.agentId === "string" && args.agentId ? args.agentId.slice(0, 100) : "外部执行器";
  return "外部执行器";
}

function conflict(store: WorkbenchStore, parent: Task): undefined {
  store.recordEvent("operation.failed", parent.id, {
    stage: "delegation", message: "Native child ownership conflicts with its recorded receipt",
  });
  return undefined;
}

/** The child task a native helper already owns for this exact tool call, whichever key first named it. */
function ownedChild(store: WorkbenchStore, parent: Task, run: Run, toolCallId: string): Task | undefined {
  return store.list<Task>("tasks", -1).find((task) => task.parentTaskId === parent.id &&
    task.delegation?.parentRunId === run.id && task.delegation?.toolCallId === toolCallId);
}

function bindHelper(
  store: WorkbenchStore, parent: Task, run: Run, generation: number, toolCallId: string,
  receipt: Record<string, unknown>, args: Record<string, unknown>,
): string | undefined {
  const runId = typeof receipt.runId === "string" && receipt.runId ? receipt.runId : undefined;
  const childKey = typeof receipt.childSessionKey === "string" && receipt.childSessionKey ? receipt.childSessionKey : undefined;
  if (!childKey || childKey === run.sessionKey || runId === run.id) return;
  const existing = ownedChild(store, parent, run, toolCallId);
  const childId = existing?.id ?? (runId ? `${helperIdPrefix}${runId}` : `${helperIdPrefix}${run.id}:${toolCallId}`);
  const knownRun = runId ? store.get<Run>("runs", runId) : undefined;
  if (existing && existing.delegation?.sessionKey !== childKey) return conflict(store, parent);
  if (knownRun && (knownRun.taskId !== childId || knownRun.sessionKey !== childKey)) return conflict(store, parent);
  // The ACP child keeps the parent's conversation. A built-in sub-agent's transcript is
  // not a LivingBot conversation, so it lives in a hidden task conversation (not the Bot's
  // home chat) and reports its final into the parent's conversation.
  const acp = run.sessionKey.includes(":acp:") || childKey.includes(":acp:") ||
    args.runtime === "acp" || (args.runtime === undefined && args.agentId !== undefined);
  const conversationId = acp ? parent.conversationId : helperConversation(store, parent.botId).id;
  const title = helperTitle(args, existing?.title);
  if (existing && existing.title !== title) store.put("tasks", { ...existing, title, updatedAt: Date.now() });
  if (!existing) {
    const now = Date.now();
    store.put<Task>("tasks", {
      id: childId, botId: parent.botId, conversationId,
      reportConversationId: parent.reportConversationId, parentTaskId: parent.id,
      title: helperTitle(args), status: parent.stopRequestedAt === undefined ? "queued" : "stopping",
      turnSeq: conversationId === parent.conversationId && parent.turnSeq !== undefined
        ? parent.turnSeq
        : store.nextTurnSeq(conversationId),
      ...(parent.stopRequestedAt !== undefined ? { stopRequestedAt: parent.stopRequestedAt } : {}),
      delegation: { executor: helperExecutor(args), sessionKey: childKey, parentRunId: run.id, toolCallId },
      createdAt: now, updatedAt: now,
    });
  }
  if (runId) store.ensureRun(runId, childKey, generation, childId);
  return runId;
}

/**
 * Adopt a native `sessions_spawn` (ACP harness or built-in sub-agent) belonging to a known parent.
 * As soon as the exact acceptance receipt arrives the child session gets durable ownership, so it
 * can be listed, stopped after a restart, and its final can be mirrored before the parent reads it.
 */
export function recordNativeDelegation(
  store: WorkbenchStore, parent: Task, run: Run, generation: number, data: Record<string, unknown>,
): string | undefined {
  if (data.name !== "sessions_spawn" || typeof data.toolCallId !== "string") return;
  const id = `native-spawn:${run.id}:${data.toolCallId}`;
  if (data.phase === "start") {
    const args = object(data.args);
    if (!helperRuntimes.has(args.runtime as string | undefined) || typeof args.task !== "string" || !args.task.trim()) return;
    store.put<Spawn>("settings", {
      id, executor: helperExecutor(args), title: helperTitle(args), parentRunId: run.id, toolCallId: data.toolCallId,
      runtime: args.runtime === "subagent" ? "subagent" : "acp",
    });
    return;
  }
  if (data.phase !== "result" || data.isError === true) return;
  const receipt = object(object(data.result).details);
  if (receipt.status !== "accepted") return;
  const spawn = store.get<Spawn>("settings", id);
  if (!spawn) return;
  const args = object(data.args);
  return bindHelper(store, parent, run, generation, data.toolCallId, receipt, {
    ...args,
    ...(args.task ? {} : { task: spawn.title }),
    runtime: args.runtime ?? spawn.runtime,
    ...(args.agentId === undefined && spawn.runtime === "acp" && spawn.executor !== "外部执行器"
      ? { agentId: spawn.executor } : {}),
  });
}
