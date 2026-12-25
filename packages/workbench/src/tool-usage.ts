import type { InsightsToolCategory, ToolUsageRecord } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";

/** Tool call durations reported by the native after_tool_call hook are statistics only. */
export const TOOL_USAGE_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const CATEGORIES: readonly InsightsToolCategory[] = ["builtin", "connector", "skill", "action"];
const lastPruned = new WeakMap<WorkbenchStore, number>();

export type ToolUsageInput = {
  toolCallId: unknown;
  toolName: unknown;
  target?: unknown;
  category?: unknown;
  agentId: unknown;
  sessionKey?: unknown;
  runId?: unknown;
  durationMs: unknown;
  error?: unknown;
  input?: unknown;
  at?: unknown;
};

function requiredText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max)
    throw new Error(`Invalid tool usage ${name}`);
  return value;
}

function optionalText(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max)
    throw new Error(`Invalid tool usage ${name}`);
  return value.length > 0 ? value : undefined;
}

function pruneToolUsage(store: WorkbenchStore, now: number): void {
  const previous = lastPruned.get(store);
  if (previous !== undefined && now - previous < PRUNE_INTERVAL_MS) return;
  lastPruned.set(store, now);
  const cutoff = now - TOOL_USAGE_RETENTION_MS;
  for (const record of store.listWithIdPrefix<ToolUsageRecord>("toolUsage", "tool-usage:")) {
    if (record.at < cutoff) store.remove("toolUsage", record.id);
  }
}

/** Idempotent per toolCallId: a repeated report replaces the earlier one. */
export function recordToolUsage(
  store: WorkbenchStore,
  input: ToolUsageInput,
  now = Date.now(),
): ToolUsageRecord {
  const toolCallId = requiredText(input.toolCallId, "toolCallId", 512);
  const toolName = requiredText(input.toolName, "toolName", 300);
  const agentId = requiredText(input.agentId, "agentId", 200);
  if (
    typeof input.durationMs !== "number" ||
    !Number.isFinite(input.durationMs) ||
    input.durationMs < 0
  )
    throw new Error("Invalid tool usage duration");
  if (input.category !== undefined) {
    if (
      typeof input.category !== "string" ||
      !(CATEGORIES as readonly string[]).includes(input.category)
    )
      throw new Error("Invalid tool usage category");
  }
  if (
    input.at !== undefined &&
    (typeof input.at !== "number" || !Number.isFinite(input.at) || input.at <= 0)
  )
    throw new Error("Invalid tool usage time");
  const target = optionalText(input.target, "target", 300);
  const sessionKey = optionalText(input.sessionKey, "sessionKey", 512);
  const runId = optionalText(input.runId, "runId", 512);
  const error = optionalText(input.error, "error", 1000);
  const callInput = optionalText(input.input, "input", 400);
  const record: ToolUsageRecord = {
    id: `tool-usage:${toolCallId}`,
    toolCallId,
    toolName,
    ...(target === undefined ? {} : { target }),
    ...(input.category === undefined ? {} : { category: input.category as InsightsToolCategory }),
    agentId,
    ...(sessionKey === undefined ? {} : { sessionKey }),
    ...(runId === undefined ? {} : { runId }),
    durationMs: input.durationMs,
    ...(error === undefined ? {} : { error }),
    ...(callInput === undefined ? {} : { input: callInput }),
    at: input.at === undefined ? now : (input.at as number),
    recordedAt: now,
  };
  const saved = store.put("toolUsage", record, "usage.recorded");
  pruneToolUsage(store, now);
  return saved;
}
