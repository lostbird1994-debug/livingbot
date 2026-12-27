import type { Bot, Conversation, Message, Run, Task } from "../../../packages/workbench/src/contracts.ts";
import type { Routine } from "../../../packages/workbench/src/routines.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { IDLE_REVIEW_LABEL } from "../../../packages/workbench/src/idle-review.ts";
import { loadInsightKernel, type KernelUsage } from "./insights-kernel.ts";

/** Usage of one run as the task board shows it. */
export type RunActivityUsage = KernelUsage & { toolCalls: number };

export type RunActivityOrigin = "manual" | "routine" | "idle_review" | "delegation";

/** What the task board shows about one run beyond its bare status. */
export type RunActivityMeta = {
  startedAt?: number;
  completedAt?: number;
  summary?: string;
  error?: string;
  origin: RunActivityOrigin;
  routineName?: string;
  artifacts?: string[];
  usage?: RunActivityUsage;
  retryable?: boolean;
};

const TERMINAL: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"]);
const SUMMARY_LIMIT = 140;
const ARTIFACT_LIMIT = 6;

function clip(text: string, limit = SUMMARY_LIMIT): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= limit ? oneLine : `${oneLine.slice(0, limit - 1)}…`;
}

function replySummary(messages: Message[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "assistant" || message.removedAt !== undefined) continue;
    const text = message.blocks
      .flatMap((block) => (block.kind === "text" ? [block.text] : []))
      .join(" ")
      .trim();
    if (text) return clip(text);
  }
  return undefined;
}

function replyArtifacts(messages: Message[]): string[] {
  const names: string[] = [];
  for (const message of messages) {
    if (message.role !== "assistant" || message.removedAt !== undefined) continue;
    for (const block of message.blocks) {
      if (block.kind !== "file" || !block.name || names.includes(block.name)) continue;
      names.push(block.name);
      if (names.length >= ARTIFACT_LIMIT) return names;
    }
  }
  return names;
}

function tokenUsage(runIds: readonly string[], input: {
  bots: Bot[];
  kernelStateRoot?: string;
  cacheFile?: string;
}): Map<string, RunActivityUsage> {
  const result = new Map<string, RunActivityUsage>();
  if (!input.kernelStateRoot || runIds.length === 0) return result;
  const wanted = new Set(runIds);
  const snapshot = loadInsightKernel({
    kernelStateRoot: input.kernelStateRoot,
    bots: input.bots,
    cacheFile: input.cacheFile,
  });
  for (const row of snapshot.runs) {
    if (!wanted.has(row.runId)) continue;
    const usage = result.get(row.runId) ?? {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      total: 0,
      calls: 0,
      cost: 0,
      toolCalls: 0,
    };
    usage.input += row.input;
    usage.output += row.output;
    usage.cacheRead += row.cacheRead;
    usage.cacheWrite += row.cacheWrite;
    usage.reasoning += row.reasoning;
    usage.total += row.total;
    usage.calls += row.calls;
    usage.cost += row.cost;
    usage.toolCalls += row.toolCalls;
    result.set(row.runId, usage);
  }
  return result;
}

function hasUsage(usage: RunActivityUsage | undefined): usage is RunActivityUsage {
  return Boolean(usage && (usage.total > 0 || usage.calls > 0 || usage.toolCalls > 0));
}

/**
 * Builds the task board's per-run details: start/finish times, outcome excerpt, delivered
 * files, where the run came from, whether it can be retried in place, and kernel usage.
 */
export function describeRunActivity(input: {
  store: WorkbenchStore;
  runs: Run[];
  tasks: Task[];
  bots: Bot[];
  kernelStateRoot?: string;
  cacheFile?: string;
}): Record<string, RunActivityMeta> {
  const { store, runs, tasks, bots } = input;
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const routineNames = new Map(
    store.list<Routine>("routines", -1).map((routine) => [routine.id, routine.name]),
  );
  const usageByRun = tokenUsage(
    runs.map((run) => run.id),
    { bots, kernelStateRoot: input.kernelStateRoot, cacheFile: input.cacheFile },
  );
  const messagesByConversation = new Map<string, Message[]>();
  const messagesOf = (conversationId: string): Message[] => {
    const cached = messagesByConversation.get(conversationId);
    if (cached) return cached;
    const messages = store.messages(conversationId);
    messagesByConversation.set(conversationId, messages);
    return messages;
  };
  const result: Record<string, RunActivityMeta> = {};
  for (const run of runs) {
    const task = taskById.get(run.taskId);
    const state = task?.status ?? run.state;
    const terminal = TERMINAL.has(state);
    const meta: RunActivityMeta = {
      startedAt: run.createdAt,
      origin: "manual",
    };
    if (terminal) meta.completedAt = run.endedAt ?? task?.updatedAt ?? run.createdAt;
    if (task) {
      if (task.idleReview) {
        meta.origin = "idle_review";
        meta.routineName = IDLE_REVIEW_LABEL;
      } else if (task.routine) {
        meta.origin = "routine";
        meta.routineName = routineNames.get(task.routine.id) ?? task.title;
      } else if (task.delegation) {
        meta.origin = "delegation";
      }
      const messages = messagesOf(task.conversationId).filter(
        (message) => message.taskId === task.id,
      );
      const summary = replySummary(messages);
      if (summary) meta.summary = summary;
      const artifacts = replyArtifacts(messages);
      if (artifacts.length > 0) meta.artifacts = artifacts;
      if (task.error) meta.error = task.error;
      const conversation = store.get<Conversation>("conversations", task.conversationId);
      if (
        task.status === "failed" &&
        conversation?.kind === "private" &&
        messages.some((message) => message.removedAt === undefined)
      ) {
        meta.retryable = true;
      }
    }
    const usage = usageByRun.get(run.id);
    if (hasUsage(usage)) meta.usage = usage;
    result[run.id] = meta;
  }
  return result;
}
