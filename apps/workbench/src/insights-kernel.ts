import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdDecompressSync } from "node:zlib";
import type { Bot, InsightsTokenSummary } from "../../../packages/workbench/src/contracts.ts";

/** One kernel agent's token usage summed per local calendar day. */
export type InsightsTokenRow = {
  /** null when the kernel agent folder belongs to no current Bot. */
  botId: string | null;
  agentId: string;
  day: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  calls: number;
  cost: number;
};

export type KernelToolCategory = "builtin" | "connector" | "skill" | "action";

export type KernelUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  total: number;
  calls: number;
  cost: number;
};

export type KernelTokenDayRow = KernelUsage & {
  botId: string | null;
  agentId: string;
  day: string;
  model: string;
};

export type KernelSessionDayRow = KernelUsage & {
  botId: string | null;
  agentId: string;
  day: string;
  sessionId: string;
};

export type KernelSessionInfo = {
  botId: string | null;
  agentId: string;
  sessionId: string;
  sessionKey?: string;
  chatType?: string;
  spawnedBy?: string;
  scope?: string;
  displayName?: string;
  /** First and last usage timestamps seen in the kernel transcripts. */
  firstAt: number;
  lastAt: number;
};

export type KernelToolRow = {
  botId: string | null;
  agentId: string;
  day: string;
  tool: string;
  target: string;
  category: KernelToolCategory;
  calls: number;
  failed: number;
  lastAt: number;
};

export type KernelToolLastUsedRow = {
  botId: string | null;
  agentId: string;
  tool: string;
  target: string;
  category: KernelToolCategory;
  /** Latest use across all history, regardless of the requested window. */
  lastAt: number;
};

export type KernelRunRow = KernelUsage & {
  botId: string | null;
  agentId: string;
  runId: string;
  sessionId?: string;
  toolCalls: number;
  toolFailed: number;
};

/** Tool calls of one run, so tool and ability views can honor the source filter. */
export type KernelRunToolRow = {
  botId: string | null;
  agentId: string;
  runId: string;
  tool: string;
  target: string;
  category: KernelToolCategory;
  calls: number;
  failed: number;
};

/** Per-model token usage of one run on one day, so model views can honor the source filter. */
export type KernelRunModelRow = KernelUsage & {
  botId: string | null;
  agentId: string;
  runId: string;
  model: string;
  /** Local day of the usage event; absent on older synthetic fixtures. */
  day?: string;
};

/**
 * Output tokens of one model call (one assistant transcript message) inside a run,
 * in transcript order. Call-level Tok/S pairs these with the recorded call durations.
 */
export type KernelRunCallRow = {
  botId: string | null;
  agentId: string;
  runId: string;
  outputTokens: number;
  model: string;
};

/** Kernel facts folded from the per-agent transcript stores for one query window. */
export type InsightsKernelSnapshot = {
  tokenDays: KernelTokenDayRow[];
  sessions: KernelSessionDayRow[];
  sessionInfo: KernelSessionInfo[];
  tools: KernelToolRow[];
  toolLastUsed: KernelToolLastUsedRow[];
  runs: KernelRunRow[];
  runTools: KernelRunToolRow[];
  runModels: KernelRunModelRow[];
  runCalls: KernelRunCallRow[];
};

type UsageFields = {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  reasoningTokens?: unknown;
  totalTokens?: unknown;
  cost?: { total?: unknown };
};

type KernelMessage = {
  role?: unknown;
  timestamp?: unknown;
  model?: unknown;
  usage?: UsageFields;
  content?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  isError?: unknown;
  __openclaw?: { runId?: unknown };
};

type KernelEvent = {
  type?: unknown;
  timestamp?: unknown;
  message?: KernelMessage;
  toolCallId?: unknown;
  isError?: unknown;
};

type SessionMeta = {
  key?: string;
  chatType?: string;
  spawnedBy?: string;
  scope?: string;
  displayName?: string;
  firstAt: number;
  lastAt: number;
};

type ToolBucket = {
  day: string;
  tool: string;
  target: string;
  category: KernelToolCategory;
  calls: number;
  failed: number;
  lastAt: number;
};

type RunBucket = KernelUsage & { toolCalls: number; toolFailed: number; sessionId?: string };

type PendingTool = { key: string; toolKey?: string; runId?: string };

type KernelRunCall = { output: number; model: string };

type AgentKernelCache = {
  /** Size and mtime of the store file and its WAL; any change triggers an incremental read. */
  signature: string;
  /** Highest rowid already folded into the aggregates, so appends only decode new events. */
  lastRowId: number;
  tokens: Map<string, KernelUsage>;
  sessions: Map<string, KernelUsage>;
  sessionMeta: Map<string, SessionMeta>;
  tools: Map<string, ToolBucket>;
  runs: Map<string, RunBucket>;
  /** runId -> toolKey -> counts, for filtering tool and ability views by run source. */
  runTools: Map<string, Map<string, { calls: number; failed: number }>>;
  /** runId -> day\0model -> usage, for filtering model views by run source and day. */
  runModels: Map<string, Map<string, KernelUsage>>;
  /** runId -> per-call output tokens and model, in transcript order. */
  runCalls: Map<string, KernelRunCall[]>;
  /** Tool calls whose result has not arrived yet, so a later scan can mark failures. */
  pending: Map<string, PendingTool>;
};

const SEP = "\u0000";
const CACHE_VERSION = 5;

/**
 * Per-agent aggregates kept across requests. Ranges and Bot filters slice
 * this snapshot instead of re-scanning every kernel store on each query.
 */
const agentCache = new Map<string, AgentKernelCache>();
const loadedCacheFiles = new Set<string>();

type UsageTuple = [number, number, number, number, number, number, number, number];
type RunTuple = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  string?,
];

type PersistedAgent = {
  signature: string;
  lastRowId: number;
  tokens: Record<string, UsageTuple>;
  sessions: Record<string, UsageTuple>;
  sessionMeta: Record<string, SessionMeta>;
  tools: Record<string, [number, number, number]>;
  runs: Record<string, RunTuple>;
  runTools: Record<string, Record<string, [number, number]>>;
  runModels: Record<string, Record<string, UsageTuple>>;
  runCalls: Record<string, [number, string][]>;
  pending: Record<string, PendingTool>;
};

function emptyUsage(): KernelUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    total: 0,
    calls: 0,
    cost: 0,
  };
}

function emptyRunBucket(): RunBucket {
  return { ...emptyUsage(), toolCalls: 0, toolFailed: 0 };
}

function usageTuple(usage: KernelUsage): UsageTuple {
  return [
    usage.input,
    usage.output,
    usage.cacheRead,
    usage.cacheWrite,
    usage.reasoning,
    usage.total,
    usage.calls,
    usage.cost,
  ];
}

function usageFromTuple(value: unknown): KernelUsage {
  const tuple = Array.isArray(value) ? value : [];
  return {
    input: finite(tuple[0]),
    output: finite(tuple[1]),
    cacheRead: finite(tuple[2]),
    cacheWrite: finite(tuple[3]),
    reasoning: finite(tuple[4]),
    total: finite(tuple[5]),
    calls: finite(tuple[6]),
    cost: finite(tuple[7]),
  };
}

function cloneCache(cached: AgentKernelCache): AgentKernelCache {
  const tokens = new Map<string, KernelUsage>();
  for (const [key, usage] of cached.tokens) tokens.set(key, { ...usage });
  const sessions = new Map<string, KernelUsage>();
  for (const [key, usage] of cached.sessions) sessions.set(key, { ...usage });
  const sessionMeta = new Map<string, SessionMeta>();
  for (const [key, meta] of cached.sessionMeta) sessionMeta.set(key, { ...meta });
  const tools = new Map<string, ToolBucket>();
  for (const [key, bucket] of cached.tools) tools.set(key, { ...bucket });
  const runs = new Map<string, RunBucket>();
  for (const [key, bucket] of cached.runs) runs.set(key, { ...bucket });
  const runTools = new Map<string, Map<string, { calls: number; failed: number }>>();
  for (const [runId, tools] of cached.runTools) {
    const copy = new Map<string, { calls: number; failed: number }>();
    for (const [toolKey, counts] of tools) copy.set(toolKey, { ...counts });
    runTools.set(runId, copy);
  }
  const runModels = new Map<string, Map<string, KernelUsage>>();
  for (const [runId, models] of cached.runModels) {
    const copy = new Map<string, KernelUsage>();
    for (const [model, usage] of models) copy.set(model, { ...usage });
    runModels.set(runId, copy);
  }
  const runCalls = new Map<string, KernelRunCall[]>();
  for (const [runId, calls] of cached.runCalls)
    runCalls.set(
      runId,
      calls.map((call) => ({ ...call })),
    );
  const pending = new Map<string, PendingTool>();
  for (const [key, entry] of cached.pending) pending.set(key, { ...entry });
  return {
    signature: cached.signature,
    lastRowId: cached.lastRowId,
    tokens,
    sessions,
    sessionMeta,
    tools,
    runs,
    runTools,
    runModels,
    runCalls,
    pending,
  };
}

/** Restores aggregates saved by a previous process so the first query skips old transcripts. */
function loadPersistedCache(cacheFile: string): void {
  if (loadedCacheFiles.has(cacheFile)) return;
  loadedCacheFiles.add(cacheFile);
  let parsed: { version?: number; agents?: Record<string, PersistedAgent> };
  try {
    if (!existsSync(cacheFile)) return;
    parsed = JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object" || parsed.version !== CACHE_VERSION) return;
  if (!parsed.agents || typeof parsed.agents !== "object") return;
  for (const [file, entry] of Object.entries(parsed.agents)) {
    if (agentCache.has(file)) continue;
    if (!entry || typeof entry.signature !== "string" || typeof entry.lastRowId !== "number")
      continue;
    const tokens = new Map<string, KernelUsage>();
    for (const [key, tuple] of Object.entries(entry.tokens ?? {})) {
      tokens.set(key, usageFromTuple(tuple));
    }
    const sessions = new Map<string, KernelUsage>();
    for (const [key, tuple] of Object.entries(entry.sessions ?? {})) {
      sessions.set(key, usageFromTuple(tuple));
    }
    const sessionMeta = new Map<string, SessionMeta>();
    for (const [key, meta] of Object.entries(entry.sessionMeta ?? {})) {
      if (!meta || typeof meta !== "object") continue;
      sessionMeta.set(key, {
        ...(typeof meta.key === "string" ? { key: meta.key } : {}),
        ...(typeof meta.chatType === "string" ? { chatType: meta.chatType } : {}),
        ...(typeof meta.spawnedBy === "string" ? { spawnedBy: meta.spawnedBy } : {}),
        ...(typeof meta.scope === "string" ? { scope: meta.scope } : {}),
        ...(typeof meta.displayName === "string" ? { displayName: meta.displayName } : {}),
        firstAt: finiteNumber(meta.firstAt),
        lastAt: finiteNumber(meta.lastAt),
      });
    }
    const tools = new Map<string, ToolBucket>();
    for (const [key, tuple] of Object.entries(entry.tools ?? {})) {
      const parts = key.split(SEP);
      if (parts.length !== 4) continue;
      const [day, tool, target, category] = parts as [string, string, string, string];
      if (
        category !== "builtin" &&
        category !== "connector" &&
        category !== "skill" &&
        category !== "action"
      )
        continue;
      const values = Array.isArray(tuple) ? tuple : [];
      tools.set(key, {
        day,
        tool,
        target,
        category,
        calls: finite(values[0]),
        failed: finite(values[1]),
        lastAt: finiteNumber(values[2]),
      });
    }
    const runs = new Map<string, RunBucket>();
    for (const [runId, tuple] of Object.entries(entry.runs ?? {})) {
      const values = Array.isArray(tuple) ? tuple : [];
      runs.set(runId, {
        ...usageFromTuple(values.slice(0, 8)),
        toolCalls: finite(values[8]),
        toolFailed: finite(values[9]),
        ...(typeof values[10] === "string" && values[10] ? { sessionId: values[10] } : {}),
      });
    }
    const runTools = new Map<string, Map<string, { calls: number; failed: number }>>();
    for (const [runId, tools] of Object.entries(entry.runTools ?? {})) {
      if (!tools || typeof tools !== "object") continue;
      const counts = new Map<string, { calls: number; failed: number }>();
      for (const [toolKey, value] of Object.entries(tools)) {
        const values = Array.isArray(value) ? value : [];
        counts.set(toolKey, { calls: finite(values[0]), failed: finite(values[1]) });
      }
      runTools.set(runId, counts);
    }
    const runModels = new Map<string, Map<string, KernelUsage>>();
    for (const [runId, models] of Object.entries(entry.runModels ?? {})) {
      if (!models || typeof models !== "object") continue;
      const usageByModel = new Map<string, KernelUsage>();
      for (const [model, tuple] of Object.entries(models)) {
        usageByModel.set(model, usageFromTuple(tuple));
      }
      runModels.set(runId, usageByModel);
    }
    const runCalls = new Map<string, KernelRunCall[]>();
    for (const [runId, calls] of Object.entries(entry.runCalls ?? {})) {
      if (!Array.isArray(calls)) continue;
      const parsed: KernelRunCall[] = [];
      for (const value of calls) {
        if (!Array.isArray(value)) continue;
        parsed.push({
          output: finite(value[0]),
          model: typeof value[1] === "string" ? value[1] : "",
        });
      }
      if (parsed.length) runCalls.set(runId, parsed);
    }
    const pending = new Map<string, PendingTool>();
    for (const [callId, pendingEntry] of Object.entries(entry.pending ?? {})) {
      if (!pendingEntry || typeof pendingEntry.key !== "string") continue;
      pending.set(callId, {
        key: pendingEntry.key,
        ...(typeof pendingEntry.toolKey === "string" ? { toolKey: pendingEntry.toolKey } : {}),
        ...(typeof pendingEntry.runId === "string" ? { runId: pendingEntry.runId } : {}),
      });
    }
    agentCache.set(file, {
      signature: entry.signature,
      lastRowId: entry.lastRowId,
      tokens,
      sessions,
      sessionMeta,
      tools,
      runs,
      runTools,
      runModels,
      runCalls,
      pending,
    });
  }
}

function persistCache(cacheFile: string, agentsDir: string): void {
  const agents: Record<string, PersistedAgent> = {};
  for (const [file, entry] of agentCache) {
    if (!file.startsWith(agentsDir)) continue;
    const tokens: Record<string, UsageTuple> = {};
    for (const [key, usage] of entry.tokens) tokens[key] = usageTuple(usage);
    const sessions: Record<string, UsageTuple> = {};
    for (const [key, usage] of entry.sessions) sessions[key] = usageTuple(usage);
    const tools: Record<string, [number, number, number]> = {};
    for (const [key, bucket] of entry.tools)
      tools[key] = [bucket.calls, bucket.failed, bucket.lastAt];
    const runs: Record<string, RunTuple> = {};
    for (const [runId, bucket] of entry.runs) {
      const tuple = usageTuple(bucket);
      runs[runId] = [
        tuple[0],
        tuple[1],
        tuple[2],
        tuple[3],
        tuple[4],
        tuple[5],
        tuple[6],
        tuple[7],
        bucket.toolCalls,
        bucket.toolFailed,
        bucket.sessionId ?? "",
      ];
    }
    const runTools: Record<string, Record<string, [number, number]>> = {};
    for (const [runId, tools] of entry.runTools) {
      const record: Record<string, [number, number]> = {};
      for (const [toolKey, counts] of tools) record[toolKey] = [counts.calls, counts.failed];
      runTools[runId] = record;
    }
    const runModels: Record<string, Record<string, UsageTuple>> = {};
    for (const [runId, models] of entry.runModels) {
      const record: Record<string, UsageTuple> = {};
      for (const [model, usage] of models) record[model] = usageTuple(usage);
      runModels[runId] = record;
    }
    const runCalls: Record<string, [number, string][]> = {};
    for (const [runId, calls] of entry.runCalls) {
      runCalls[runId] = calls.map((call) => [call.output, call.model]);
    }
    agents[file] = {
      signature: entry.signature,
      lastRowId: entry.lastRowId,
      tokens,
      sessions,
      sessionMeta: Object.fromEntries(entry.sessionMeta),
      tools,
      runs,
      runTools,
      runModels,
      runCalls,
      pending: Object.fromEntries(entry.pending),
    };
  }
  try {
    const temporary = `${cacheFile}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: CACHE_VERSION, agents }), "utf8");
    renameSync(temporary, cacheFile);
  } catch {
    // A cache that cannot be written only costs a slower next start.
  }
}

/** Local calendar day of a timestamp as YYYY-MM-DD. */
export function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function messageTimestamp(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function decodeEvent(json: string | null, zstd: Uint8Array | null): unknown {
  if (json) {
    try {
      return JSON.parse(json);
    } catch {
      return null;
    }
  }
  if (!zstd) return null;
  try {
    return JSON.parse(zstdDecompressSync(zstd).toString("utf8"));
  } catch {
    return null;
  }
}

function storeSignature(file: string): string | null {
  let signature = "";
  for (const suffix of ["", "-wal"]) {
    try {
      const info = statSync(file + suffix);
      signature += `${info.size}:${info.mtimeMs};`;
    } catch {
      if (suffix === "") return null;
      signature += "-;";
    }
  }
  return signature;
}

function addUsage(target: Map<string, KernelUsage>, key: string, usage: UsageFields): KernelUsage {
  const row = target.get(key) ?? emptyUsage();
  accumulateUsage(row, usage);
  target.set(key, row);
  return row;
}

function runBucket(target: Map<string, RunBucket>, runId: string, sessionId?: string): RunBucket {
  const row = target.get(runId) ?? emptyRunBucket();
  if (sessionId && !row.sessionId) row.sessionId = sessionId;
  target.set(runId, row);
  return row;
}

function addRunUsage(
  target: Map<string, RunBucket>,
  runId: string,
  usage: UsageFields,
  sessionId?: string,
): void {
  accumulateUsage(runBucket(target, runId, sessionId), usage);
}

function accumulateUsage(row: KernelUsage, usage: UsageFields): void {
  row.input += finite(usage.input);
  row.output += finite(usage.output);
  row.cacheRead += finite(usage.cacheRead);
  row.cacheWrite += finite(usage.cacheWrite);
  row.reasoning += finite(usage.reasoningTokens);
  row.total += finite(usage.totalTokens);
  row.cost += finite(usage.cost?.total);
  row.calls += 1;
}

// ---- Tool name normalization ------------------------------------------------

export const UNNAMED_SKILL_TARGET = "未命名技能";

const CONNECTOR_PREFIXES: [string, string][] = [
  ["mcp---IMA__", "腾讯IMA"],
  ["QQ---__", "QQ 邮箱"],
  ["local_office__", "local_office"],
  ["miniskydive__", "miniskydive"],
];

const CONNECTOR_SERVERS: Record<string, string> = {
  "mcp---IMA": "腾讯IMA",
  "QQ---": "QQ 邮箱",
  local_office: "local_office",
  miniskydive: "miniskydive",
};

const ACTION_TOOLS = new Set([
  "ask_user",
  "show_figure",
  "show_widget",
  "widget_guidelines",
  "end_call",
  "record_result",
  "github_publish",
  "github_identity_status",
  "conversations_list",
  "agents_list",
  "sessions_send",
  "sessions_spawn",
  "sessions_list",
  "sessions_search",
  "sessions_history",
  "dispatch_action",
]);

export type NormalizedKernelTool = {
  tool: string;
  target: string;
  category: KernelToolCategory;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Maps a raw kernel tool call to the board's canonical tool name, target and
 * category. `dispatch_action` is a dispatch shell: the real action id becomes
 * the tool, and `skills_read` carries the skill name as its target.
 */
export function normalizeKernelToolCall(rawName: string, rawArgs?: unknown): NormalizedKernelTool {
  let name = rawName.trim() || "unknown";
  let args = asRecord(rawArgs);
  if (name === "dispatch_action") {
    const inner = asRecord(args?.args);
    const id = nonEmpty(args?.id);
    if (id) {
      name = id;
      args = inner;
    }
  }
  if (name.startsWith("openclaw:")) {
    const parts = name.split(":");
    if (parts.length >= 3) name = parts.slice(2).join(":");
  }
  if (name.startsWith("mcp:")) {
    const parts = name.split(":");
    const server = parts[1] ?? "";
    const rest = parts.slice(2).join(":");
    if (rest) {
      const connector = CONNECTOR_SERVERS[server] ?? (server || "mcp");
      return { tool: rest, target: connector, category: "connector" };
    }
  }
  for (const [prefix, connector] of CONNECTOR_PREFIXES) {
    if (name.startsWith(prefix)) return { tool: name, target: connector, category: "connector" };
  }
  if (name.startsWith("ima_")) return { tool: name, target: "腾讯IMA", category: "connector" };
  if (name === "skills_read" || name === "skill_read") {
    const skill = nonEmpty(args?.name) ?? nonEmpty(args?.skill);
    return { tool: "skills_read", target: skill ?? UNNAMED_SKILL_TARGET, category: "skill" };
  }
  if (name.startsWith("livingbot_") || ACTION_TOOLS.has(name)) {
    return { tool: name, target: "", category: "action" };
  }
  return { tool: name, target: "", category: "builtin" };
}

// ---- Transcript folding -----------------------------------------------------

function toolBucketKey(day: string, normalized: NormalizedKernelTool): string {
  return [day, normalized.tool, normalized.target, normalized.category].join(SEP);
}

function applySessionWindows(db: DatabaseSync, cache: AgentKernelCache): void {
  let rows: Record<string, unknown>[];
  try {
    rows = db.prepare("SELECT * FROM session_windows").all() as Record<string, unknown>[];
  } catch {
    return;
  }
  for (const row of rows) {
    const sessionId = nonEmpty(row.session_id);
    if (!sessionId) continue;
    const meta = cache.sessionMeta.get(sessionId) ?? { firstAt: 0, lastAt: 0 };
    const key = nonEmpty(row.session_key);
    if (key) meta.key = key;
    const chatType = nonEmpty(row.chat_type);
    if (chatType) meta.chatType = chatType;
    const spawnedBy = nonEmpty(row.spawned_by);
    if (spawnedBy) meta.spawnedBy = spawnedBy;
    const scope = nonEmpty(row.session_scope);
    if (scope) meta.scope = scope;
    const displayName = nonEmpty(row.display_name);
    if (displayName) meta.displayName = displayName;
    cache.sessionMeta.set(sessionId, meta);
  }
}

function foldEvent(
  cache: AgentKernelCache,
  event: KernelEvent,
  row: { session_id?: string | null; created_at: number },
  batchSeen: Set<string>,
): void {
  const message = event.message;
  if (!message || typeof message !== "object") return;
  const timestamp = messageTimestamp(message.timestamp ?? event.timestamp, row.created_at);
  const day = localDayKey(timestamp);
  const sessionId = nonEmpty(row.session_id);

  const usage = message.usage;
  if (usage && typeof usage === "object") {
    const hasUsage =
      finite(usage.totalTokens) > 0 || finite(usage.input) > 0 || finite(usage.output) > 0;
    const model = nonEmpty(message.model) ?? "unknown";
    if (hasUsage) {
      addUsage(cache.tokens, `${day}${SEP}${model}`, usage);
      if (sessionId) {
        addUsage(cache.sessions, `${day}${SEP}${sessionId}`, usage);
        const meta = cache.sessionMeta.get(sessionId) ?? { firstAt: 0, lastAt: 0 };
        if (meta.firstAt <= 0 || timestamp < meta.firstAt) meta.firstAt = timestamp;
        if (timestamp > meta.lastAt) meta.lastAt = timestamp;
        cache.sessionMeta.set(sessionId, meta);
      }
    }
    const runId = nonEmpty(message.__openclaw?.runId);
    // Every assistant reply occupies one slot in the run's model-call order, including
    // failed attempts whose usage is all zero, so the transcript stays aligned with the
    // recorded `:model:<n>` call sequence. Delivery mirrors are not model calls.
    if (runId && message.role === "assistant" && model !== "delivery-mirror") {
      if (hasUsage) {
        addRunUsage(cache.runs, runId, usage, sessionId);
        let models = cache.runModels.get(runId);
        if (!models) {
          models = new Map();
          cache.runModels.set(runId, models);
        }
        addUsage(models, [day, model].join(SEP), usage);
      }
      let calls = cache.runCalls.get(runId);
      if (!calls) {
        calls = [];
        cache.runCalls.set(runId, calls);
      }
      calls.push({ output: finite(usage.output), model });
    }
  }

  const content = message.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      const entry = asRecord(block);
      if (entry?.type !== "toolCall") continue;
      const callId = nonEmpty(entry.id);
      if (!callId) continue;
      if (batchSeen.has(callId)) continue;
      batchSeen.add(callId);
      if (cache.pending.has(callId)) continue;
      const normalized = normalizeKernelToolCall(
        typeof entry.name === "string" ? entry.name : "unknown",
        entry.arguments,
      );
      const key = toolBucketKey(day, normalized);
      const toolKey = [normalized.tool, normalized.target, normalized.category].join(SEP);
      let bucket = cache.tools.get(key);
      if (!bucket) {
        bucket = {
          day,
          tool: normalized.tool,
          target: normalized.target,
          category: normalized.category,
          calls: 0,
          failed: 0,
          lastAt: 0,
        };
        cache.tools.set(key, bucket);
      }
      bucket.calls += 1;
      if (timestamp > bucket.lastAt) bucket.lastAt = timestamp;
      const runId = nonEmpty(message.__openclaw?.runId);
      if (runId) {
        const run = runBucket(cache.runs, runId, sessionId);
        run.toolCalls += 1;
        let tools = cache.runTools.get(runId);
        if (!tools) {
          tools = new Map();
          cache.runTools.set(runId, tools);
        }
        const counts = tools.get(toolKey) ?? { calls: 0, failed: 0 };
        counts.calls += 1;
        tools.set(toolKey, counts);
      }
      cache.pending.set(callId, { key, toolKey, ...(runId ? { runId } : {}) });
    }
  }

  const role = message.role ?? event.type;
  if (role === "toolResult") {
    const callId = nonEmpty(message.toolCallId ?? event.toolCallId);
    if (!callId) return;
    const pending = cache.pending.get(callId);
    if (!pending) return;
    const isError = Boolean(message.isError ?? event.isError);
    if (isError) {
      const bucket = cache.tools.get(pending.key);
      if (bucket) bucket.failed += 1;
      const runId = pending.runId ?? nonEmpty(message.__openclaw?.runId);
      if (runId) {
        runBucket(cache.runs, runId, sessionId).toolFailed += 1;
        if (pending.toolKey) {
          const counts = cache.runTools.get(runId)?.get(pending.toolKey);
          if (counts) counts.failed += 1;
        }
      }
    }
    cache.pending.delete(callId);
  }
}

/**
 * Folds newly appended transcript events into an agent's aggregates. The first
 * call reads the whole store; later calls only decode rows after the last rowid.
 */
function syncAgentKernel(
  file: string,
  signature: string,
  cached: AgentKernelCache | undefined,
): AgentKernelCache | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const cache: AgentKernelCache = cached
      ? cloneCache(cached)
      : {
          signature,
          lastRowId: 0,
          tokens: new Map(),
          sessions: new Map(),
          sessionMeta: new Map(),
          tools: new Map(),
          runs: new Map(),
          runTools: new Map(),
          runModels: new Map(),
          runCalls: new Map(),
          pending: new Map(),
        };
    let after = cache.lastRowId;
    const maxRow = (
      db.prepare("SELECT COALESCE(MAX(rowid), 0) AS maxRowId FROM transcript_events").get() as {
        maxRowId: number;
      }
    ).maxRowId;
    if (maxRow < after) {
      // The store was rebuilt or trimmed; start over rather than trusting stale counts.
      cache.tokens.clear();
      cache.sessions.clear();
      cache.sessionMeta.clear();
      cache.tools.clear();
      cache.runs.clear();
      cache.runTools.clear();
      cache.runModels.clear();
      cache.runCalls.clear();
      cache.pending.clear();
      after = 0;
    }
    applySessionWindows(db, cache);
    if (maxRow > after) {
      const statement = db.prepare(
        "SELECT rowid AS rowId, session_id, event_json, event_zstd, created_at FROM transcript_events WHERE rowid > ? ORDER BY rowid",
      );
      const batchSeen = new Set<string>();
      for (const row of statement.iterate(after) as Iterable<{
        rowId: number;
        session_id: string | null;
        event_json: string | null;
        event_zstd: Uint8Array | null;
        created_at: number;
      }>) {
        if (row.rowId > after) after = row.rowId;
        // Plain JSON rows without usage or tool blocks cannot change any aggregate.
        if (
          row.event_json &&
          !row.event_json.includes('"usage"') &&
          !row.event_json.includes('"toolCall"') &&
          !row.event_json.includes('"toolResult"')
        )
          continue;
        const event = decodeEvent(row.event_json, row.event_zstd) as KernelEvent | null;
        if (!event || typeof event !== "object") continue;
        foldEvent(cache, event, row, batchSeen);
      }
    }
    cache.signature = signature;
    cache.lastRowId = after;
    return cache;
  } catch {
    // A kernel store that is missing, locked or mid-migration keeps its last good snapshot.
    return cached;
  } finally {
    db?.close();
  }
}

export function emptyKernelSnapshot(): InsightsKernelSnapshot {
  return {
    tokenDays: [],
    sessions: [],
    sessionInfo: [],
    tools: [],
    toolLastUsed: [],
    runs: [],
    runTools: [],
    runModels: [],
    runCalls: [],
  };
}

function splitKey(key: string): [string, string] {
  const index = key.indexOf(SEP);
  if (index < 0) return [key, ""];
  return [key.slice(0, index), key.slice(index + 1)];
}

/**
 * Reads token, session, tool and run aggregates from the kernel's per-agent
 * session stores. `kernelStateRoot` is the LivingBot `kernel-state` directory;
 * a missing directory yields an empty snapshot so the board still renders.
 * When `from`/`to` are given, day-bucketed rows are limited to that local-day
 * window; `toolLastUsed` and `runs` always cover full history.
 */
export function loadInsightKernel(input: {
  kernelStateRoot?: string;
  bots: Pick<Bot, "id" | "agentId">[];
  from?: number;
  to?: number;
  /** Optional JSON file that keeps per-agent aggregates across process restarts. */
  cacheFile?: string;
  /** The task-board worker shares the saved cache as a reader, never a second writer. */
  readOnlyCache?: boolean;
}): InsightsKernelSnapshot {
  const snapshot = emptyKernelSnapshot();
  const { kernelStateRoot, bots, from, to, cacheFile } = input;
  if (!kernelStateRoot) return snapshot;
  const agentsDir = join(kernelStateRoot, "agents");
  if (!existsSync(agentsDir)) return snapshot;
  let dirs: string[] = [];
  try {
    dirs = readdirSync(agentsDir);
  } catch {
    return snapshot;
  }
  if (cacheFile) loadPersistedCache(cacheFile);
  const fromDay = typeof from === "number" ? localDayKey(from) : null;
  const toDay = typeof to === "number" ? localDayKey(to - 1) : null;
  const inWindow = (day: string): boolean =>
    (fromDay === null || day >= fromDay) && (toDay === null || day <= toDay);
  const botByAgent = new Map(bots.map((bot) => [bot.agentId, bot.id]));
  const seen = new Set<string>();
  let changed = false;
  for (const agentId of dirs) {
    const file = join(agentsDir, agentId, "agent", "openclaw-agent.sqlite");
    const signature = storeSignature(file);
    if (!signature) continue;
    seen.add(file);
    const cached = agentCache.get(file);
    let entry = cached;
    if (!entry || entry.signature !== signature) {
      entry = syncAgentKernel(file, signature, cached);
      if (entry) {
        agentCache.set(file, entry);
        changed = true;
      }
    }
    if (!entry) continue;
    const botId = botByAgent.get(agentId) ?? null;

    for (const [key, usage] of entry.tokens) {
      const [day, model] = splitKey(key);
      if (!inWindow(day)) continue;
      snapshot.tokenDays.push({ botId, agentId, day, model, ...usage });
    }
    for (const [key, usage] of entry.sessions) {
      const [day, sessionId] = splitKey(key);
      if (!inWindow(day)) continue;
      snapshot.sessions.push({ botId, agentId, day, sessionId, ...usage });
    }
    for (const [sessionId, meta] of entry.sessionMeta) {
      snapshot.sessionInfo.push({
        botId,
        agentId,
        sessionId,
        ...(meta.key ? { sessionKey: meta.key } : {}),
        ...(meta.chatType ? { chatType: meta.chatType } : {}),
        ...(meta.spawnedBy ? { spawnedBy: meta.spawnedBy } : {}),
        ...(meta.scope ? { scope: meta.scope } : {}),
        ...(meta.displayName ? { displayName: meta.displayName } : {}),
        firstAt: meta.firstAt,
        lastAt: meta.lastAt,
      });
    }
    const lastUsed = new Map<string, KernelToolLastUsedRow>();
    for (const bucket of entry.tools.values()) {
      const lastKey = [bucket.tool, bucket.target, bucket.category].join(SEP);
      const current = lastUsed.get(lastKey);
      if (!current || bucket.lastAt > current.lastAt) {
        lastUsed.set(lastKey, {
          botId,
          agentId,
          tool: bucket.tool,
          target: bucket.target,
          category: bucket.category,
          lastAt: bucket.lastAt,
        });
      }
      if (!inWindow(bucket.day)) continue;
      snapshot.tools.push({
        botId,
        agentId,
        day: bucket.day,
        tool: bucket.tool,
        target: bucket.target,
        category: bucket.category,
        calls: bucket.calls,
        failed: bucket.failed,
        lastAt: bucket.lastAt,
      });
    }
    for (const row of lastUsed.values()) snapshot.toolLastUsed.push(row);
    for (const [runId, tools] of entry.runTools) {
      for (const [toolKey, counts] of tools) {
        const parts = toolKey.split(SEP);
        if (parts.length !== 3) continue;
        const [tool, target, category] = parts as [string, string, string];
        if (
          category !== "builtin" &&
          category !== "connector" &&
          category !== "skill" &&
          category !== "action"
        )
          continue;
        snapshot.runTools.push({
          botId,
          agentId,
          runId,
          tool,
          target,
          category,
          calls: counts.calls,
          failed: counts.failed,
        });
      }
    }
    for (const [runId, models] of entry.runModels) {
      for (const [key, usage] of models) {
        const [day, model] = splitKey(key);
        snapshot.runModels.push({ botId, agentId, runId, day, model, ...usage });
      }
    }
    for (const [runId, calls] of entry.runCalls) {
      for (const call of calls) {
        snapshot.runCalls.push({
          botId,
          agentId,
          runId,
          outputTokens: call.output,
          model: call.model,
        });
      }
    }
    for (const [runId, bucket] of entry.runs) {
      snapshot.runs.push({
        botId,
        agentId,
        runId,
        ...(bucket.sessionId ? { sessionId: bucket.sessionId } : {}),
        input: bucket.input,
        output: bucket.output,
        cacheRead: bucket.cacheRead,
        cacheWrite: bucket.cacheWrite,
        reasoning: bucket.reasoning,
        total: bucket.total,
        calls: bucket.calls,
        cost: bucket.cost,
        toolCalls: bucket.toolCalls,
        toolFailed: bucket.toolFailed,
      });
    }
  }
  let pruned = false;
  for (const file of agentCache.keys()) {
    if (file.startsWith(agentsDir) && !seen.has(file)) {
      agentCache.delete(file);
      pruned = true;
    }
  }
  if (!input.readOnlyCache && cacheFile && (changed || pruned)) persistCache(cacheFile, agentsDir);

  snapshot.tokenDays.sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      a.agentId.localeCompare(b.agentId) ||
      a.model.localeCompare(b.model),
  );
  snapshot.sessions.sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      a.agentId.localeCompare(b.agentId) ||
      a.sessionId.localeCompare(b.sessionId),
  );
  snapshot.sessionInfo.sort(
    (a, b) => a.agentId.localeCompare(b.agentId) || a.sessionId.localeCompare(b.sessionId),
  );
  snapshot.tools.sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      a.agentId.localeCompare(b.agentId) ||
      a.category.localeCompare(b.category) ||
      a.tool.localeCompare(b.tool) ||
      a.target.localeCompare(b.target),
  );
  snapshot.toolLastUsed.sort(
    (a, b) =>
      a.agentId.localeCompare(b.agentId) ||
      a.tool.localeCompare(b.tool) ||
      a.target.localeCompare(b.target),
  );
  snapshot.runs.sort((a, b) => a.runId.localeCompare(b.runId));
  snapshot.runTools.sort(
    (a, b) =>
      a.runId.localeCompare(b.runId) ||
      a.tool.localeCompare(b.tool) ||
      a.target.localeCompare(b.target),
  );
  snapshot.runModels.sort(
    (a, b) => a.runId.localeCompare(b.runId) || a.model.localeCompare(b.model),
  );
  return snapshot;
}

/**
 * Day-level token rows per kernel agent, kept for callers that only need the
 * per-Bot daily totals. Derived from the kernel snapshot so both views always
 * share one scan.
 */
export function loadInsightTokens(input: {
  kernelStateRoot?: string;
  bots: Pick<Bot, "id" | "agentId">[];
  from: number;
  to: number;
  cacheFile?: string;
}): InsightsTokenRow[] {
  const snapshot = loadInsightKernel(input);
  const rows = new Map<string, InsightsTokenRow>();
  for (const row of snapshot.tokenDays) {
    const key = `${row.agentId}${SEP}${row.day}`;
    let target = rows.get(key);
    if (!target) {
      target = {
        botId: row.botId,
        agentId: row.agentId,
        day: row.day,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
        calls: 0,
        cost: 0,
      };
      rows.set(key, target);
    }
    target.input += row.input;
    target.output += row.output;
    target.cacheRead += row.cacheRead;
    target.cacheWrite += row.cacheWrite;
    target.total += row.total;
    target.calls += row.calls;
    target.cost += row.cost;
  }
  return [...rows.values()].sort(
    (a, b) => a.day.localeCompare(b.day) || a.agentId.localeCompare(b.agentId),
  );
}

export function emptyTokenSummary(): InsightsTokenSummary {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
    calls: 0,
    cost: 0,
    priced: false,
  };
}

export function sumTokenRows(rows: InsightsTokenRow[]): InsightsTokenSummary {
  const summary = emptyTokenSummary();
  for (const row of rows) {
    summary.input += row.input;
    summary.output += row.output;
    summary.cacheRead += row.cacheRead;
    summary.cacheWrite += row.cacheWrite;
    summary.total += row.total;
    summary.calls += row.calls;
    summary.cost += row.cost;
    if (row.cost > 0) summary.priced = true;
  }
  return summary;
}
