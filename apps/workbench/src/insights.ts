import { existsSync, readFileSync } from "node:fs";
import type {
  Ability,
  Bot,
  InsightsAbilitiesResponse,
  InsightsAbilityConnectorRow,
  InsightsAbilitySkillRow,
  InsightsActivityDay,
  InsightsActivityResponse,
  InsightsAux,
  InsightsBreakdownRow,
  InsightsConnectorToolRow,
  InsightsDetail,
  InsightsDigest,
  InsightsFeedback,
  InsightsFeedbackEntry,
  InsightsMetrics,
  InsightsModelSummary,
  InsightsOtherBreakdownRow,
  InsightsOtherKind,
  InsightsOutcomeCounts,
  InsightsOutputSpeed,
  InsightsPoint,
  InsightsRareTool,
  InsightsRunOutcome,
  InsightsRunRow,
  InsightsRunsResponse,
  InsightsSessionTokenRow,
  InsightsSource,
  InsightsSourceBucket,
  InsightsSpeed,
  InsightsSummary,
  InsightsTokenBreakdownRow,
  InsightsTokenDayPoint,
  InsightsTokenSlice,
  InsightsTokenSummary,
  InsightsTokensResponse,
  InsightsToolBoardRow,
  InsightsToolCategory,
  InsightsToolInstalled,
  InsightsToolRow,
  InsightsToolsResponse,
  InsightsToolsSummary,
  Message,
  Run,
  StoredFeedback,
  SubmissionRecord,
  Task,
  ToolUsageRecord,
} from "../../../packages/workbench/src/contracts.ts";
import type { ModelRequestUsage } from "../../../packages/workbench/src/model-usage.ts";
import type { Routine } from "../../../packages/workbench/src/routines.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import {
  buildInsightsCatalog,
  type CatalogConnector,
  type InsightsCatalog,
  mcpServersOf,
} from "./insights-catalog.ts";
import {
  emptyKernelSnapshot,
  emptyTokenSummary,
  type InsightsKernelSnapshot,
  type InsightsTokenRow,
  type KernelRunModelRow,
  type KernelSessionInfo,
  type KernelUsage,
  loadInsightKernel,
  localDayKey,
  sumTokenRows,
} from "./insights-kernel.ts";

export type InsightsSourceFilter = InsightsSource;

export type InsightsFilters = {
  botId?: string | null;
  routineId?: string | null;
  source?: InsightsSourceFilter | null;
};

/** Everything the board reads, loaded once per request so every view uses one snapshot. */
export type InsightsWorld = {
  bots: Bot[];
  tasks: Task[];
  runs: Run[];
  routines: Routine[];
  submissions: SubmissionRecord[];
  messages: Message[];
  feedback: StoredFeedback[];
  modelRequests: ModelRequestUsage[];
  tokens: InsightsTokenRow[];
  kernel: InsightsKernelSnapshot;
  abilities: Ability[];
  catalog: InsightsCatalog;
  toolUsage: ToolUsageRecord[];
};

const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
const MAX_RANGE_MS = 366 * 24 * 60 * 60_000;
const SEP = "\u0000";

function readKernelConfig(file: string | undefined): unknown {
  if (!file || !existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Loads the input snapshot; callers that only need a window pass that window's timestamps. */
export function loadInsightsWorld(
  store: WorkbenchStore,
  kernelStateRoot: string | undefined,
  window: { from: number; to: number; tokenCacheFile?: string; kernelConfigPath?: string },
): InsightsWorld {
  const bots = store.list<Bot>("bots", -1);
  const kernel = loadInsightKernel({
    kernelStateRoot,
    bots,
    from: window.from,
    to: window.to,
    cacheFile: window.tokenCacheFile,
  });
  const tokenRows = new Map<string, InsightsTokenRow>();
  for (const row of kernel.tokenDays) {
    const key = `${row.agentId}${SEP}${row.day}`;
    const target = tokenRows.get(key);
    if (target) {
      target.input += row.input;
      target.output += row.output;
      target.cacheRead += row.cacheRead;
      target.cacheWrite += row.cacheWrite;
      target.total += row.total;
      target.calls += row.calls;
      target.cost += row.cost;
    } else {
      tokenRows.set(key, {
        botId: row.botId,
        agentId: row.agentId,
        day: row.day,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite: row.cacheWrite,
        total: row.total,
        calls: row.calls,
        cost: row.cost,
      });
    }
  }
  const abilities = store.list<Ability>("abilities", -1);
  const config = readKernelConfig(window.kernelConfigPath);
  const toolUsage = store.listWithIdPrefix<ToolUsageRecord>("toolUsage", "tool-usage:");
  return {
    bots,
    tasks: store.list<Task>("tasks", -1),
    runs: store.list<Run>("runs", -1),
    routines: store.list<Routine>("routines", -1),
    submissions: store.list<SubmissionRecord>("submissions", -1),
    messages: store.list<Message>("messages", -1),
    feedback: store.list<StoredFeedback>("feedback", -1),
    modelRequests: store.listWithIdPrefix<ModelRequestUsage>("settings", "model-request:"),
    tokens: [...tokenRows.values()].sort(
      (a, b) => a.day.localeCompare(b.day) || a.agentId.localeCompare(b.agentId),
    ),
    kernel,
    abilities,
    catalog: buildInsightsCatalog(abilities, mcpServersOf(config)),
    toolUsage,
  };
}

export function periodOf(from: number, to: number) {
  const span = to - from;
  return { from, to, previousFrom: from - span, previousTo: from };
}

/**
 * Daily trend charts keep at least a week of context when the selected range is
 * shorter (today / yesterday / 3 days). The padding only extends `series` and
 * `previousSeries`; headline metrics and breakdown stay on the selected range.
 */
function trendPeriodOf(
  range: { from: number; to: number },
  trendFrom: number | null | undefined,
): { from: number; to: number; previousFrom: number; previousTo: number } | null {
  if (typeof trendFrom !== "number" || !Number.isFinite(trendFrom)) return null;
  if (trendFrom <= 0 || trendFrom >= range.from || range.to - trendFrom > MAX_RANGE_MS) return null;
  return periodOf(trendFrom, range.to);
}

export function insightsRangesValid(from: number, to: number): boolean {
  return (
    Number.isFinite(from) &&
    Number.isFinite(to) &&
    from < to &&
    to - from <= MAX_RANGE_MS &&
    from > 0
  );
}

/** Local calendar day bounds for a YYYY-MM-DD key, or null for an invalid key. */
export function dayBounds(day: string): { from: number; to: number; day: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const start = new Date(year, month - 1, date);
  if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== date)
    return null;
  const end = new Date(year, month - 1, date + 1);
  return { from: start.getTime(), to: end.getTime(), day };
}

function percentile(values: number[], q: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return Math.round(sorted[0]!);
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const value = sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
  return Math.round(value);
}

/** Percentile that keeps one decimal, used for throughput (Tok/S). */
function percentileFloat(values: number[], q: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return Math.round(sorted[0]! * 10) / 10;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const value = sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
  return Math.round(value * 10) / 10;
}

export function speedSummary(values: number[]): InsightsSpeed {
  return { p50: percentileFloat(values, 0.5), p90: percentileFloat(values, 0.9), n: values.length };
}

type ToolUse = { calls: number; failed: number };

type RunFact = {
  run: Run;
  task: Task;
  botId: string;
  agentId: string;
  botName: string;
  routineId?: string;
  routineName?: string;
  source: "chat" | "routine" | "delegation";
  outcome: InsightsRunOutcome;
  durationMs: number | null;
  queueMs: number | null;
  firstResponseMs: number | null;
  toolCalls: number;
  toolFailed: number;
  tools: Map<string, ToolUse>;
  model: { calls: number; failed: number; durations: number[]; ttfb: number[] };
};

type FeedbackFact = {
  feedback: StoredFeedback;
  botId?: string;
  routineId?: string;
  source: "chat" | "routine" | "delegation";
};

export type InsightsIndex = {
  world: InsightsWorld;
  facts: RunFact[];
  /** Run facts by workbench run id, for matching kernel run facts. */
  factByRunId: Map<string, RunFact>;
  feedbackFacts: FeedbackFact[];
  botName: Map<string, string>;
};

function buildIndex(world: InsightsWorld): InsightsIndex {
  const botName = new Map(world.bots.map((bot) => [bot.id, bot.name]));
  const botAgent = new Map(world.bots.map((bot) => [bot.id, bot.agentId]));
  const taskById = new Map(world.tasks.map((task) => [task.id, task]));
  const routineName = new Map(world.routines.map((routine) => [routine.id, routine.name]));
  const runById = new Map(world.runs.map((run) => [run.id, run]));

  // Task → earliest visible user submission and earliest assistant reply (first response time).
  const submissionAt = new Map<string, number>();
  for (const submission of world.submissions) {
    if (!submission.taskId || submission.hiddenInput) continue;
    const current = submissionAt.get(submission.taskId);
    if (current === undefined || submission.createdAt < current)
      submissionAt.set(submission.taskId, submission.createdAt);
  }
  const firstReplyAt = new Map<string, number>();
  for (const message of world.messages) {
    if (message.role !== "assistant" || !message.taskId || message.removedAt !== undefined)
      continue;
    const current = firstReplyAt.get(message.taskId);
    if (current === undefined || message.createdAt < current)
      firstReplyAt.set(message.taskId, message.createdAt);
  }
  // Tool calls come from the kernel aggregates: one entry per deduplicated call,
  // with dispatch shells already resolved to their real tool names.
  const toolUsesByRun = new Map<string, Map<string, ToolUse>>();
  for (const row of world.kernel.runTools) {
    const uses = toolUsesByRun.get(row.runId) ?? new Map<string, ToolUse>();
    const use = uses.get(row.tool) ?? { calls: 0, failed: 0 };
    use.calls += row.calls;
    use.failed += row.failed;
    uses.set(row.tool, use);
    toolUsesByRun.set(row.runId, uses);
  }

  const modelByRun = new Map<
    string,
    { calls: number; failed: number; durations: number[]; ttfb: number[] }
  >();
  for (const request of world.modelRequests) {
    if (!runById.has(request.runId)) continue;
    const entry = modelByRun.get(request.runId) ?? { calls: 0, failed: 0, durations: [], ttfb: [] };
    entry.calls += 1;
    if (request.outcome === "error") entry.failed += 1;
    if (Number.isFinite(request.durationMs)) entry.durations.push(request.durationMs);
    if (typeof request.timeToFirstByteMs === "number" && Number.isFinite(request.timeToFirstByteMs))
      entry.ttfb.push(request.timeToFirstByteMs);
    modelByRun.set(request.runId, entry);
  }

  const facts: RunFact[] = [];
  const factByRunId = new Map<string, RunFact>();
  for (const run of world.runs) {
    const task = taskById.get(run.taskId);
    if (!task) continue;
    const botId = task.botId;
    const name = botName.get(botId) ?? "未命名 Bot";
    const routineId = task.routine?.id;
    const source: RunFact["source"] = routineId
      ? "routine"
      : task.delegation || task.parentTaskId
        ? "delegation"
        : "chat";
    const outcome: InsightsRunOutcome = TERMINAL.has(run.state)
      ? (run.state as InsightsRunOutcome)
      : "active";
    const durationMs =
      outcome !== "active" && typeof run.endedAt === "number"
        ? Math.max(0, run.endedAt - run.createdAt)
        : null;
    const queueMs = Math.max(0, run.createdAt - task.createdAt);
    const submittedAt = submissionAt.get(task.id);
    const repliedAt = firstReplyAt.get(task.id);
    const firstResponseMs =
      submittedAt !== undefined && repliedAt !== undefined && repliedAt >= submittedAt
        ? repliedAt - submittedAt
        : null;
    const uses = toolUsesByRun.get(run.id);
    let toolCalls = 0;
    let toolFailed = 0;
    if (uses) {
      for (const use of uses.values()) {
        toolCalls += use.calls;
        toolFailed += use.failed;
      }
    }
    const fact: RunFact = {
      run,
      task,
      botId,
      agentId: botAgent.get(botId) ?? "",
      botName: name,
      ...(routineId
        ? { routineId, routineName: routineName.get(routineId) ?? "已移除的例程" }
        : {}),
      source,
      outcome,
      durationMs,
      queueMs,
      firstResponseMs,
      toolCalls,
      toolFailed,
      tools: uses ?? new Map(),
      model: modelByRun.get(run.id) ?? { calls: 0, failed: 0, durations: [], ttfb: [] },
    };
    facts.push(fact);
    factByRunId.set(run.id, fact);
  }

  const messageById = new Map(world.messages.map((message) => [message.id, message]));
  const feedbackFacts: FeedbackFact[] = [];
  for (const feedback of world.feedback) {
    const message = messageById.get(feedback.messageId);
    const task = message?.taskId ? taskById.get(message.taskId) : undefined;
    const target =
      task ?? world.tasks.find((entry) => entry.conversationId === feedback.conversationId);
    feedbackFacts.push({
      feedback,
      botId: target?.botId,
      ...(target?.routine?.id ? { routineId: target.routine.id } : {}),
      source: target?.routine?.id
        ? "routine"
        : target?.delegation || target?.parentTaskId
          ? "delegation"
          : "chat",
    });
  }

  return { world, facts, factByRunId, feedbackFacts, botName };
}

export type { RunFact };
export { buildIndex as insightsIndex };

function factInRange(fact: RunFact, range: { from: number; to: number }): boolean {
  return fact.run.createdAt >= range.from && fact.run.createdAt < range.to;
}

function factMatches(fact: RunFact, filters: InsightsFilters): boolean {
  if (filters.botId && fact.botId !== filters.botId) return false;
  if (filters.routineId && fact.routineId !== filters.routineId) return false;
  const source = filters.source ?? "all";
  if (source !== "all" && fact.source !== source) return false;
  return true;
}

// ---- Kernel token engine ----------------------------------------------------

type TokenSources = Record<"chat" | "routine" | "delegation", InsightsTokenSlice>;

function emptySlice(): InsightsTokenSlice {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 };
}

function sliceFromUsage(row: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  calls: number;
}): InsightsTokenSlice {
  return {
    input: row.input,
    output: row.output,
    cacheRead: row.cacheRead,
    cacheWrite: row.cacheWrite,
    total: row.total,
    calls: row.calls,
  };
}

function addSlice(target: InsightsTokenSlice, delta: InsightsTokenSlice): void {
  target.input += delta.input;
  target.output += delta.output;
  target.cacheRead += delta.cacheRead;
  target.cacheWrite += delta.cacheWrite;
  target.total += delta.total;
  target.calls += delta.calls;
}

function remainderSlice(row: InsightsTokenSlice, deducted: InsightsTokenSlice): InsightsTokenSlice {
  return {
    input: Math.max(0, row.input - deducted.input),
    output: Math.max(0, row.output - deducted.output),
    cacheRead: Math.max(0, row.cacheRead - deducted.cacheRead),
    cacheWrite: Math.max(0, row.cacheWrite - deducted.cacheWrite),
    total: Math.max(0, row.total - deducted.total),
    calls: Math.max(0, row.calls - deducted.calls),
  };
}

function bumpSlice<T extends InsightsTokenSlice>(
  map: Record<string, T>,
  key: string,
  delta: InsightsTokenSlice,
): void {
  const current = map[key] ?? (emptySlice() as T);
  addSlice(current, delta);
  map[key] = current;
}

function sliceTotal(slices: Record<string, InsightsTokenSlice>): InsightsTokenSlice {
  const total = emptySlice();
  for (const slice of Object.values(slices)) addSlice(total, slice);
  return total;
}

export function emptyTokenDayPoint(day: string): InsightsTokenDayPoint {
  return {
    day,
    ...emptySlice(),
    models: {},
    sources: {
      chat: emptySlice(),
      routine: emptySlice(),
      delegation: emptySlice(),
      other: emptySlice(),
      unassigned: emptySlice(),
    },
    bots: {},
  };
}

function dayWindow(range: { from: number; to: number }): { fromDay: string; toDay: string } {
  return { fromDay: localDayKey(range.from), toDay: localDayKey(range.to - 1) };
}

/** Kernel day rows; synthetic worlds that only fill `tokens` still aggregate as model "unknown". */
function kernelTokenRows(world: InsightsWorld) {
  if (world.kernel.tokenDays.length > 0) return world.kernel.tokenDays;
  return world.tokens.map((row) => ({ ...row, model: "unknown" }));
}

/** One run's model usage on one day. `day` is empty on older synthetic fixtures. */
export type RunModelSlice = { model: string; day: string; usage: KernelUsage };

/** Run id → per-day model usage, so token and model views can be split by run source. */
export function runModelsByRun(world: InsightsWorld): Map<string, RunModelSlice[]> {
  const map = new Map<string, RunModelSlice[]>();
  for (const row of world.kernel.runModels) {
    const list = map.get(row.runId) ?? [];
    list.push({
      model: row.model,
      day: row.day ?? "",
      usage: {
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite: row.cacheWrite,
        reasoning: row.reasoning,
        total: row.total,
        calls: row.calls,
        cost: row.cost,
      },
    });
    map.set(row.runId, list);
  }
  return map;
}

/** Takes up to `want` from the remaining slice, field by field, and deducts what was taken. */
function takeSlice(remaining: InsightsTokenSlice, want: InsightsTokenSlice): InsightsTokenSlice {
  const taken: InsightsTokenSlice = {
    input: Math.min(remaining.input, want.input),
    output: Math.min(remaining.output, want.output),
    cacheRead: Math.min(remaining.cacheRead, want.cacheRead),
    cacheWrite: Math.min(remaining.cacheWrite, want.cacheWrite),
    total: Math.min(remaining.total, want.total),
    calls: Math.min(remaining.calls, want.calls),
  };
  remaining.input -= taken.input;
  remaining.output -= taken.output;
  remaining.cacheRead -= taken.cacheRead;
  remaining.cacheWrite -= taken.cacheWrite;
  remaining.total -= taken.total;
  remaining.calls -= taken.calls;
  return taken;
}

/**
 * Daily token points for a range and filter set. Source "all" splits each kernel
 * day/model row into chat / routine / delegation by the runs whose usage happened
 * on that day, with the remainder marked "other"; a concrete source reads the
 * matched runs directly.
 */
export function collectTokenDays(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
  runModels: Map<string, RunModelSlice[]> = runModelsByRun(world),
): InsightsTokenDayPoint[] {
  const points = new Map<string, InsightsTokenDayPoint>();
  for (const entry of minutesDays(range.from, range.to)) {
    points.set(entry.day, emptyTokenDayPoint(entry.day));
  }
  const first = points.keys().next().value as string | undefined;
  if (!first) return [];
  const last = [...points.keys()].at(-1)!;
  const sourceFilter = filters.source ?? "all";
  const botFilter = filters.botId ?? null;

  if (sourceFilter === "all") {
    const split = new Map<
      string,
      Partial<Record<"chat" | "routine" | "delegation", InsightsTokenSlice>>
    >();
    for (const fact of index.facts) {
      if (botFilter && fact.botId !== botFilter) continue;
      const factDay = localDayKey(fact.run.createdAt);
      const slices = runModels.get(fact.run.id);
      if (!slices) continue;
      for (const { model, day: sliceDay, usage } of slices) {
        const day = sliceDay || factDay;
        if (day < first || day > last) continue;
        const key = [fact.agentId, day, model].join(SEP);
        const bySource = split.get(key) ?? {};
        const slice = sliceFromUsage(usage);
        const current = bySource[fact.source] ?? emptySlice();
        addSlice(current, slice);
        bySource[fact.source] = current;
        split.set(key, bySource);
      }
    }
    for (const row of kernelTokenRows(world)) {
      const point = points.get(row.day);
      if (!point) continue;
      const slice = sliceFromUsage(row);
      if (row.botId === null) {
        addSlice(point.sources.unassigned, slice);
        continue;
      }
      if (botFilter && row.botId !== botFilter) continue;
      addSlice(point, slice);
      bumpSlice(point.models, row.model, slice);
      bumpSlice(point.bots, row.botId, slice);
      const bySource = split.get([row.agentId, row.day, row.model].join(SEP)) ?? {};
      const remaining = sliceFromUsage(row);
      for (const source of ["chat", "routine", "delegation"] as const) {
        const part = bySource[source];
        if (!part) continue;
        addSlice(point.sources[source], takeSlice(remaining, part));
      }
      addSlice(point.sources.other, remaining);
    }
  } else {
    for (const fact of index.facts) {
      if (!factMatches(fact, { botId: botFilter, source: sourceFilter })) continue;
      const factDay = localDayKey(fact.run.createdAt);
      const slices = runModels.get(fact.run.id);
      if (!slices) continue;
      for (const { model, day: sliceDay, usage } of slices) {
        const point = points.get(sliceDay || factDay);
        if (!point) continue;
        const slice = sliceFromUsage(usage);
        addSlice(point, slice);
        addSlice(point.sources[sourceFilter], slice);
        bumpSlice(point.models, model, slice);
        bumpSlice(point.bots, fact.botId, slice);
      }
    }
  }
  return [...points.values()];
}

const OTHER_KIND_LABEL: Record<InsightsOtherKind, string> = {
  voice: "语音助手后台",
  cron: "定时任务内部",
  subagent: "子代理",
  other: "其他内核会话",
};

function otherKindOf(info: KernelSessionInfo | undefined): InsightsOtherKind {
  const key = info?.sessionKey ?? "";
  if (key.includes(":qwen-audio-agent:")) return "voice";
  if (key.includes(":cron:")) return "cron";
  if (key.includes(":subagent:") || (info?.spawnedBy ?? "").length > 0) return "subagent";
  return "other";
}

function subSlice(a: InsightsTokenSlice, b: InsightsTokenSlice): InsightsTokenSlice {
  return {
    input: Math.max(0, a.input - b.input),
    output: Math.max(0, a.output - b.output),
    cacheRead: Math.max(0, a.cacheRead - b.cacheRead),
    cacheWrite: Math.max(0, a.cacheWrite - b.cacheWrite),
    total: Math.max(0, a.total - b.total),
    calls: Math.max(0, a.calls - b.calls),
  };
}

/**
 * Splits the "other" source bucket by the kernel session that produced it:
 * voice assistant backend, cron, subagents, then everything else. Session rows
 * cover whole models per day, so run-attributed usage of the same session is
 * subtracted before classification; the residual keeps the rows equal to `otherTotal`.
 */
function otherBreakdownFor(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
  runModels: Map<string, RunModelSlice[]>,
  otherTotal: number,
): InsightsOtherBreakdownRow[] {
  if ((filters.source ?? "all") !== "all" || otherTotal <= 0) return [];
  const { fromDay, toDay } = dayWindow(range);
  const infoByKey = new Map<string, KernelSessionInfo>();
  for (const info of world.kernel.sessionInfo) {
    infoByKey.set(`${info.agentId}${SEP}${info.sessionId}`, info);
  }
  const runSession = new Map<string, string>();
  for (const row of world.kernel.runs) {
    if (row.sessionId) runSession.set(row.runId, row.sessionId);
  }
  const covered = new Map<string, InsightsTokenSlice>();
  for (const fact of index.facts) {
    if (filters.botId && fact.botId !== filters.botId) continue;
    const sessionId = runSession.get(fact.run.id);
    if (!sessionId) continue;
    const slices = runModels.get(fact.run.id);
    if (!slices) continue;
    const factDay = localDayKey(fact.run.createdAt);
    for (const slice of slices) {
      const day = slice.day || factDay;
      if (day < fromDay || day > toDay) continue;
      const key = [fact.agentId, day, sessionId].join(SEP);
      let bucket = covered.get(key);
      if (!bucket) {
        bucket = emptySlice();
        covered.set(key, bucket);
      }
      addSlice(bucket, sliceFromUsage(slice.usage));
    }
  }
  const buckets = new Map<InsightsOtherKind, InsightsTokenSlice>();
  for (const row of world.kernel.sessions) {
    if (row.botId === null) continue;
    if (row.day < fromDay || row.day > toDay) continue;
    if (filters.botId && row.botId !== filters.botId) continue;
    const key = [row.agentId, row.day, row.sessionId].join(SEP);
    const used = covered.get(key);
    const remainder = used ? subSlice(sliceFromUsage(row), used) : sliceFromUsage(row);
    if (remainder.total <= 0) continue;
    const kind = otherKindOf(infoByKey.get(`${row.agentId}${SEP}${row.sessionId}`));
    let bucket = buckets.get(kind);
    if (!bucket) {
      bucket = emptySlice();
      buckets.set(kind, bucket);
    }
    addSlice(bucket, remainder);
  }
  const rows: InsightsOtherBreakdownRow[] = [];
  let sum = 0;
  for (const [key, slice] of buckets) {
    if (slice.total <= 0) continue;
    sum += slice.total;
    rows.push({ key, label: OTHER_KIND_LABEL[key], slice });
  }
  const residual = otherTotal - sum;
  if (residual > 0) {
    const rest = rows.find((row) => row.key === "other");
    if (rest) rest.slice.total += residual;
    else {
      const slice = emptySlice();
      slice.total = residual;
      rows.push({ key: "other", label: OTHER_KIND_LABEL.other, slice });
    }
  } else if (residual < 0) {
    // Trim from the largest rows so the breakdown never exceeds the source bucket.
    let excess = -residual;
    for (const row of [...rows].sort((a, b) => b.slice.total - a.slice.total)) {
      if (excess <= 0) break;
      const cut = Math.min(row.slice.total, excess);
      row.slice.total -= cut;
      excess -= cut;
    }
  }
  return rows
    .filter((row) => row.slice.total > 0)
    .sort((a, b) => b.slice.total - a.slice.total || a.key.localeCompare(b.key));
}

/** Cost (and whether any model returned pricing) for the same slices as collectTokenDays. */
function tokenCostFor(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
  runModels: Map<string, RunModelSlice[]>,
): number {
  const { fromDay, toDay } = dayWindow(range);
  const botFilter = filters.botId ?? null;
  const source = filters.source ?? "all";
  let cost = 0;
  if (source === "all") {
    for (const row of kernelTokenRows(world)) {
      if (row.botId === null) continue;
      if (row.day < fromDay || row.day > toDay) continue;
      if (botFilter && row.botId !== botFilter) continue;
      cost += row.cost;
    }
    return cost;
  }
  for (const fact of index.facts) {
    if (!factMatches(fact, { botId: botFilter, source })) continue;
    const factDay = localDayKey(fact.run.createdAt);
    const slices = runModels.get(fact.run.id);
    if (!slices) continue;
    for (const slice of slices) {
      const day = slice.day || factDay;
      if (day < fromDay || day > toDay) continue;
      cost += slice.usage.cost;
    }
  }
  return cost;
}

function summaryFromSlice(slice: InsightsTokenSlice, cost: number): InsightsTokenSummary {
  return { ...slice, cost, priced: cost > 0 };
}

export function tokensFor(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
  options: { runModels?: Map<string, RunModelSlice[]> } = {},
): InsightsTokenSummary {
  const runModels = options.runModels ?? runModelsByRun(world);
  const points = collectTokenDays(world, index, range, filters, runModels);
  const slice = emptySlice();
  for (const point of points) addSlice(slice, point);
  return summaryFromSlice(slice, tokenCostFor(world, index, range, filters, runModels));
}

/** Kernel usage for sessions that belong to no current Bot; shown apart from Bot totals. */
function unassignedTokensFor(
  world: InsightsWorld,
  range: { from: number; to: number },
): InsightsTokenSummary {
  const fromDay = localDayKey(range.from);
  const toDay = localDayKey(range.to - 1);
  return sumTokenRows(
    kernelTokenRows(world).filter(
      (row) => row.botId === null && row.day >= fromDay && row.day <= toDay,
    ),
  );
}

/** Kernel usage over the whole day window, including rows that map to no Bot. */
export function kernelTokenTotalFor(
  world: InsightsWorld,
  range: { from: number; to: number },
): InsightsTokenSummary {
  const { fromDay, toDay } = dayWindow(range);
  const summary = emptyTokenSummary();
  for (const row of kernelTokenRows(world)) {
    if (row.day < fromDay || row.day > toDay) continue;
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

function modelSummary(facts: RunFact[]): InsightsModelSummary {
  const durations: number[] = [];
  const ttfb: number[] = [];
  let calls = 0;
  let failed = 0;
  for (const fact of facts) {
    calls += fact.model.calls;
    failed += fact.model.failed;
    durations.push(...fact.model.durations);
    ttfb.push(...fact.model.ttfb);
  }
  return {
    calls,
    failed,
    durationP50Ms: percentile(durations, 0.5),
    ttfbP50Ms: percentile(ttfb, 0.5),
  };
}

function metricsFrom(facts: RunFact[], tokens: InsightsTokenSummary): InsightsMetrics {
  let completed = 0;
  let failed = 0;
  let cancelled = 0;
  let interrupted = 0;
  let active = 0;
  const durations: number[] = [];
  const firstResponses: number[] = [];
  const queues: number[] = [];
  let toolCalls = 0;
  let toolFailed = 0;
  let retries = 0;
  for (const fact of facts) {
    if (fact.run.id.startsWith("retry:engine:")) retries += 1;
    if (fact.outcome === "completed") completed += 1;
    else if (fact.outcome === "failed") failed += 1;
    else if (fact.outcome === "cancelled") cancelled += 1;
    else if (fact.outcome === "interrupted") interrupted += 1;
    else active += 1;
    if (fact.durationMs !== null) durations.push(fact.durationMs);
    if (fact.firstResponseMs !== null) firstResponses.push(fact.firstResponseMs);
    if (fact.queueMs !== null) queues.push(fact.queueMs);
    toolCalls += fact.toolCalls;
    toolFailed += fact.toolFailed;
  }
  const finished = completed + failed;
  return {
    runs: facts.length,
    completed,
    failed,
    cancelled,
    interrupted,
    active,
    successRate: finished > 0 ? completed / finished : null,
    durationSamples: durations.length,
    durationP50Ms: percentile(durations, 0.5),
    durationP90Ms: percentile(durations, 0.9),
    firstResponseSamples: firstResponses.length,
    firstResponseP50Ms: percentile(firstResponses, 0.5),
    queueSamples: queues.length,
    queueP50Ms: percentile(queues, 0.5),
    toolCalls,
    toolFailed,
    retries,
    model: modelSummary(facts),
    tokens,
  };
}

// ---- Tools and run throughput -----------------------------------------------

export type ToolAggregateRow = {
  tool: string;
  target: string;
  category: InsightsToolCategory;
  calls: number;
  failed: number;
  lastAt: number | null;
  bots: Map<string, { calls: number; failed: number }>;
  days: Map<string, { calls: number; failed: number }>;
};

export function toolKeyOf(tool: string, target: string, category: string): string {
  return [tool, target, category].join(SEP);
}

/** Tool calls (deduplicated, dispatch shells resolved) for a range and filter set. */
export function aggregateTools(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
): Map<string, ToolAggregateRow> {
  const { fromDay, toDay } = dayWindow(range);
  const botFilter = filters.botId ?? null;
  const source = filters.source ?? "all";
  const out = new Map<string, ToolAggregateRow>();
  const add = (
    tool: string,
    target: string,
    category: InsightsToolCategory,
    calls: number,
    failed: number,
    lastAt: number | null,
    day: string,
    botId: string | null,
  ) => {
    const key = toolKeyOf(tool, target, category);
    let row = out.get(key);
    if (!row) {
      row = {
        tool,
        target,
        category,
        calls: 0,
        failed: 0,
        lastAt: null,
        bots: new Map(),
        days: new Map(),
      };
      out.set(key, row);
    }
    row.calls += calls;
    row.failed += failed;
    if (lastAt !== null && (row.lastAt === null || lastAt > row.lastAt)) row.lastAt = lastAt;
    if (botId) {
      const entry = row.bots.get(botId) ?? { calls: 0, failed: 0 };
      entry.calls += calls;
      entry.failed += failed;
      row.bots.set(botId, entry);
    }
    const dayEntry = row.days.get(day) ?? { calls: 0, failed: 0 };
    dayEntry.calls += calls;
    dayEntry.failed += failed;
    row.days.set(day, dayEntry);
  };

  if (source === "all" && !filters.routineId) {
    for (const row of world.kernel.tools) {
      if (row.day < fromDay || row.day > toDay) continue;
      if (botFilter && row.botId !== botFilter) continue;
      add(
        row.tool,
        row.target,
        row.category,
        row.calls,
        row.failed,
        row.lastAt,
        row.day,
        row.botId,
      );
    }
    return out;
  }

  const byRun = new Map<string, typeof world.kernel.runTools>();
  for (const row of world.kernel.runTools) {
    const list = byRun.get(row.runId) ?? [];
    list.push(row);
    byRun.set(row.runId, list);
  }
  for (const fact of index.facts) {
    if (!factMatches(fact, { botId: botFilter, source })) continue;
    const day = localDayKey(fact.run.createdAt);
    if (day < fromDay || day > toDay) continue;
    for (const row of byRun.get(fact.run.id) ?? []) {
      add(
        row.tool,
        row.target,
        row.category,
        row.calls,
        row.failed,
        fact.run.createdAt,
        day,
        fact.botId,
      );
    }
  }
  return out;
}

/** Aggregated tool calls by tool name (skills merged), for compact summaries. */
export function summaryToolsFrom(aggregate: Map<string, ToolAggregateRow>): InsightsToolRow[] {
  const totals = new Map<string, { calls: number; failed: number }>();
  let all = 0;
  for (const row of aggregate.values()) {
    const entry = totals.get(row.tool) ?? { calls: 0, failed: 0 };
    entry.calls += row.calls;
    entry.failed += row.failed;
    totals.set(row.tool, entry);
    all += row.calls;
  }
  return [...totals.entries()]
    .map(([name, entry]) => ({
      name,
      calls: entry.calls,
      failed: entry.failed,
      share: all > 0 ? entry.calls / all : 0,
    }))
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
}

export type ToolDurationRow = { samples: number; sumMs: number; avgMs: number };

export type ToolDurationIndex = {
  byKey: Map<string, ToolDurationRow>;
  byTool: Map<string, ToolDurationRow>;
  byTarget: Map<string, ToolDurationRow>;
};

/** Duration samples reported by the after_tool_call hook, summed by tool, key and target. */
export function aggregateToolDurations(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
): ToolDurationIndex {
  const { fromDay, toDay } = dayWindow(range);
  const botByAgent = new Map(world.bots.map((bot) => [bot.agentId, bot.id]));
  const byKey = new Map<string, ToolDurationRow>();
  const byTool = new Map<string, ToolDurationRow>();
  const byTarget = new Map<string, ToolDurationRow>();
  const bump = (map: Map<string, ToolDurationRow>, key: string, durationMs: number) => {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    const row = map.get(key) ?? { samples: 0, sumMs: 0, avgMs: 0 };
    row.samples += 1;
    row.sumMs += durationMs;
    row.avgMs = Math.round(row.sumMs / row.samples);
    map.set(key, row);
  };
  const source = filters.source ?? "all";
  for (const record of world.toolUsage) {
    const day = localDayKey(record.at);
    if (day < fromDay || day > toDay) continue;
    const botId = botByAgent.get(record.agentId) ?? null;
    if (filters.botId && botId !== filters.botId) continue;
    if (source !== "all") {
      const fact = record.runId ? index.factByRunId.get(record.runId) : undefined;
      if (!fact || fact.source !== source) continue;
      if (filters.botId && fact.botId !== filters.botId) continue;
    }
    const category = record.category ?? "builtin";
    const target = record.target ?? "";
    bump(byKey, toolKeyOf(record.toolName, target, category), record.durationMs);
    bump(byTool, record.toolName, record.durationMs);
    if (target) bump(byTarget, target, record.durationMs);
  }
  return { byKey, byTool, byTarget };
}

/** Output tokens per workbench run id, from the kernel usage folded by runId. */
export function runOutputByRun(world: InsightsWorld): Map<string, number> {
  return new Map(world.kernel.runs.map((row) => [row.runId, row.output]));
}

export function runSpeedValues(runOutput: Map<string, number>, facts: RunFact[]): number[] {
  const values: number[] = [];
  for (const fact of facts) {
    if (fact.outcome !== "completed") continue;
    if (fact.durationMs === null || fact.durationMs <= 0) continue;
    const output = runOutput.get(fact.run.id) ?? 0;
    if (output <= 0) continue;
    values.push((output / fact.durationMs) * 1000);
  }
  return values;
}

export function runSpeedOf(runOutput: Map<string, number>, facts: RunFact[]): InsightsSpeed {
  return speedSummary(runSpeedValues(runOutput, facts));
}

function outcomeCounts(facts: RunFact[]): InsightsOutcomeCounts {
  const counts: InsightsOutcomeCounts = {
    runs: facts.length,
    completed: 0,
    failed: 0,
    cancelled: 0,
    interrupted: 0,
    active: 0,
  };
  for (const fact of facts) {
    if (fact.outcome === "completed") counts.completed += 1;
    else if (fact.outcome === "failed") counts.failed += 1;
    else if (fact.outcome === "cancelled") counts.cancelled += 1;
    else if (fact.outcome === "interrupted") counts.interrupted += 1;
    else counts.active += 1;
  }
  return counts;
}

function minutesDays(from: number, to: number): { day: string; from: number; to: number }[] {
  const start = new Date(from);
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const days: { day: string; from: number; to: number }[] = [];
  while (cursor.getTime() < to && days.length < 400) {
    const next = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1);
    days.push({
      day: localDayKey(cursor.getTime()),
      from: cursor.getTime(),
      to: next.getTime(),
    });
    cursor.setTime(next.getTime());
  }
  return days;
}

function seriesOf(
  facts: RunFact[],
  range: { from: number; to: number },
  tokenTotals: Map<string, number>,
  runOutput: Map<string, number>,
  outputSpeedByDay?: Map<string, { speed: number | null; n: number }>,
): InsightsPoint[] {
  const days = minutesDays(range.from, range.to);
  const byDay = new Map<string, RunFact[]>();
  for (const fact of facts) {
    if (!factInRange(fact, range)) continue;
    const day = localDayKey(fact.run.createdAt);
    const list = byDay.get(day) ?? [];
    list.push(fact);
    byDay.set(day, list);
  }
  return days.map((entry) => {
    const list = byDay.get(entry.day) ?? [];
    const metrics = metricsFrom(list, emptyTokenSummary());
    const speed = speedSummary(runSpeedValues(runOutput, list));
    const output = outputSpeedByDay?.get(entry.day);
    return {
      day: entry.day,
      from: entry.from,
      to: entry.to,
      runs: metrics.runs,
      completed: metrics.completed,
      failed: metrics.failed,
      cancelled: metrics.cancelled,
      interrupted: metrics.interrupted,
      active: metrics.active,
      durationP50Ms: metrics.durationP50Ms,
      durationP90Ms: metrics.durationP90Ms,
      firstResponseP50Ms: metrics.firstResponseP50Ms,
      queueP50Ms: metrics.queueP50Ms,
      toolCalls: metrics.toolCalls,
      tokensTotal: tokenTotals.get(entry.day) ?? 0,
      runSpeedP50: speed.p50,
      runSpeedN: speed.n,
      outputSpeed: output?.speed ?? null,
      outputSpeedN: output?.n ?? 0,
      sources: {
        chat: outcomeCounts(list.filter((fact) => fact.source === "chat")),
        routine: outcomeCounts(list.filter((fact) => fact.source === "routine")),
        delegation: outcomeCounts(list.filter((fact) => fact.source === "delegation")),
      },
    };
  });
}

/** Attributed (non-unassigned) token total per day for the filtered slices. */
function tokenTotalsByDay(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
  runModels: Map<string, RunModelSlice[]>,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const point of collectTokenDays(world, index, range, filters, runModels)) {
    totals.set(point.day, point.total);
  }
  return totals;
}

type ModelBucket = { slice: InsightsTokenSlice; cost: number; runs: Set<string> };

function modelBuckets(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
  runModels: Map<string, RunModelSlice[]>,
): Map<string, ModelBucket> {
  const buckets = new Map<string, ModelBucket>();
  for (const point of collectTokenDays(world, index, range, filters, runModels)) {
    for (const [model, slice] of Object.entries(point.models)) {
      let bucket = buckets.get(model);
      if (!bucket) {
        bucket = { slice: emptySlice(), cost: 0, runs: new Set() };
        buckets.set(model, bucket);
      }
      addSlice(bucket.slice, slice);
    }
  }
  const { fromDay, toDay } = dayWindow(range);
  if ((filters.source ?? "all") === "all") {
    for (const row of kernelTokenRows(world)) {
      if (row.botId === null) continue;
      if (row.day < fromDay || row.day > toDay) continue;
      if (filters.botId && row.botId !== filters.botId) continue;
      const bucket = buckets.get(row.model);
      if (bucket) bucket.cost += row.cost;
    }
  } else {
    for (const fact of index.facts) {
      if (!factMatches(fact, filters)) continue;
      const factDay = localDayKey(fact.run.createdAt);
      const slices = runModels.get(fact.run.id);
      if (!slices) continue;
      for (const { model, day: sliceDay, usage } of slices) {
        const day = sliceDay || factDay;
        if (day < fromDay || day > toDay) continue;
        const bucket = buckets.get(model);
        if (bucket) bucket.cost += usage.cost;
      }
    }
  }
  for (const fact of index.facts) {
    if (!factInRange(fact, range) || !factMatches(fact, filters)) continue;
    const slices = runModels.get(fact.run.id);
    if (!slices) continue;
    for (const { model } of slices) buckets.get(model)?.runs.add(fact.run.id);
  }
  return buckets;
}

function breakdownRows(
  buckets: Map<string, ModelBucket>,
  previous: Map<string, ModelBucket>,
  total: number,
): InsightsTokenBreakdownRow[] {
  return [...buckets.entries()]
    .map(([model, bucket]) => {
      const prevTotal = previous.get(model)?.slice.total ?? 0;
      const runs = bucket.runs.size;
      return {
        key: model,
        label: model,
        slice: bucket.slice,
        share: total > 0 ? bucket.slice.total / total : 0,
        runs,
        avgPerRun: runs > 0 ? bucket.slice.total / runs : null,
        previousTotal: prevTotal > 0 ? prevTotal : null,
        change: prevTotal > 0 ? (bucket.slice.total - prevTotal) / prevTotal : null,
        priced: bucket.cost > 0,
      };
    })
    .sort((a, b) => b.slice.total - a.slice.total || a.key.localeCompare(b.key));
}

function breakdownOf(
  index: InsightsIndex,
  facts: RunFact[],
  range: { from: number; to: number },
  filters: InsightsFilters,
  runModels: Map<string, RunModelSlice[]>,
  runOutput: Map<string, number>,
): InsightsBreakdownRow[] {
  const botFacts = new Map<string, RunFact[]>();
  const routineFacts = new Map<string, RunFact[]>();
  for (const fact of facts) {
    const key = fact.source === "routine" && fact.routineId ? fact.routineId : fact.botId;
    const bucket = fact.source === "routine" && fact.routineId ? routineFacts : botFacts;
    const list = bucket.get(key) ?? [];
    list.push(fact);
    bucket.set(key, list);
  }
  const rows: InsightsBreakdownRow[] = [];
  for (const [botId, list] of botFacts) {
    const bot = index.world.bots.find((entry) => entry.id === botId);
    rows.push({
      kind: "bot",
      id: botId,
      name: bot?.name ?? list[0]?.botName ?? "未命名 Bot",
      botId,
      botName: bot?.name ?? list[0]?.botName ?? "未命名 Bot",
      type: "chat",
      metrics: metricsFrom(
        list,
        tokensFor(index.world, index, range, { ...filters, botId }, { runModels }),
      ),
      runSpeed: runSpeedOf(runOutput, list),
    });
  }
  for (const [routineId, list] of routineFacts) {
    const first = list[0]!;
    rows.push({
      kind: "routine",
      id: routineId,
      name: first.routineName ?? "已移除的例程",
      botId: first.botId,
      botName: first.botName,
      routineId,
      type: "routine",
      metrics: metricsFrom(
        list,
        tokensFor(index.world, index, range, { ...filters, botId: first.botId }, { runModels }),
      ),
      runSpeed: runSpeedOf(runOutput, list),
    });
  }
  return rows.sort((a, b) => b.metrics.runs - a.metrics.runs || a.name.localeCompare(b.name));
}

function attachPrevious(
  rows: InsightsBreakdownRow[],
  previousRows: InsightsBreakdownRow[],
): InsightsBreakdownRow[] {
  const byKey = new Map(previousRows.map((row) => [`${row.kind}:${row.id}`, row.metrics]));
  return rows.map((row) => {
    const prev = byKey.get(`${row.kind}:${row.id}`);
    return {
      ...row,
      previous: {
        runs: prev?.runs ?? 0,
        failed: prev?.failed ?? 0,
        durationP50Ms: prev?.durationP50Ms ?? null,
      },
    };
  });
}

function toRunRow(fact: RunFact): InsightsRunRow {
  return {
    runId: fact.run.id,
    taskId: fact.task.id,
    conversationId: fact.task.conversationId,
    botId: fact.botId,
    botName: fact.botName,
    ...(fact.routineId ? { routineId: fact.routineId, routineName: fact.routineName } : {}),
    source: fact.source,
    title: fact.task.title || "（未命名）",
    outcome: fact.outcome,
    createdAt: fact.run.createdAt,
    ...(fact.run.endedAt === undefined ? {} : { endedAt: fact.run.endedAt }),
    durationMs: fact.durationMs,
    queueMs: fact.queueMs,
    firstResponseMs: fact.firstResponseMs,
    toolCalls: fact.toolCalls,
    ...(fact.task.error ? { error: fact.task.error } : {}),
  };
}

function feedbackOf(
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
): InsightsFeedback {
  const entries: InsightsFeedbackEntry[] = [];
  let up = 0;
  let down = 0;
  for (const fact of index.feedbackFacts) {
    const at = fact.feedback.createdAt;
    if (at < range.from || at >= range.to) continue;
    if (filters.botId && fact.botId !== filters.botId) continue;
    if (filters.routineId && fact.routineId !== filters.routineId) continue;
    const source = filters.source ?? "all";
    if (source !== "all" && fact.source !== source) continue;
    if (fact.feedback.sentiment === "up") up += 1;
    else down += 1;
    entries.push({
      sentiment: fact.feedback.sentiment,
      reasons: [...fact.feedback.reasons],
      ...(fact.feedback.note ? { note: fact.feedback.note } : {}),
      createdAt: fact.feedback.createdAt,
      ...(fact.botId ? { botId: fact.botId } : {}),
      ...(fact.botId && index.botName.has(fact.botId)
        ? { botName: index.botName.get(fact.botId)! }
        : {}),
    });
  }
  entries.sort((a, b) => b.createdAt - a.createdAt);
  return { up, down, recent: entries.slice(0, 10) };
}

function auxOf(
  index: InsightsIndex,
  facts: RunFact[],
  range: { from: number; to: number },
  filters: InsightsFilters,
  tokens: InsightsTokenSummary,
): InsightsAux {
  const failures = facts
    .filter((fact) => fact.outcome === "failed")
    .sort((a, b) => (b.run.endedAt ?? b.run.createdAt) - (a.run.endedAt ?? a.run.createdAt))
    .slice(0, 10)
    .map(toRunRow);
  const slowest = facts
    .filter((fact) => fact.durationMs !== null)
    .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
    .slice(0, 5)
    .map(toRunRow);
  const notes: string[] = [];
  if (tokens.total > 0 && !tokens.priced) notes.push("模型未返回计费金额，费用显示为「未计价」。");
  if (tokens.calls === 0) notes.push("所选区间没有可读取的模型 token 记录。");
  return {
    tools: summaryToolsFrom(aggregateTools(index.world, index, range, filters)),
    feedback: feedbackOf(index, range, filters),
    failures,
    slowest,
    notes,
  };
}

export function insightsSummary(
  world: InsightsWorld,
  query: {
    from: number;
    to: number;
    botId?: string | null;
    source?: InsightsSourceFilter | null;
    /** Optional YYYY-MM-DD inside the range: breakdown and aux focus on that day. */
    day?: string | null;
    /** Optional earlier start for the daily series only (at least a 7-day chart window). */
    trendFrom?: number | null;
  },
): InsightsSummary {
  const index = buildIndex(world);
  const range = periodOf(query.from, query.to);
  const previousRange = { from: range.previousFrom, to: range.previousTo };
  const trendRange = trendPeriodOf(range, query.trendFrom);
  const seriesRange = trendRange ?? range;
  const seriesPreviousRange = trendRange
    ? { from: trendRange.previousFrom, to: trendRange.previousTo }
    : previousRange;
  const filters: InsightsFilters = { botId: query.botId ?? null, source: query.source ?? "all" };
  const runModels = runModelsByRun(world);
  const runOutput = runOutputByRun(world);
  const paired = callOutputTokens(world);
  const seriesCalls = validSpeedCalls(world, index, seriesRange, filters, paired);
  const previousSeriesCalls = validSpeedCalls(world, index, seriesPreviousRange, filters, paired);
  const rangeCalls = trendRange
    ? seriesCalls.filter((call) => call.at >= range.from && call.at < range.to)
    : seriesCalls;
  const inRange = index.facts.filter(
    (fact) => factInRange(fact, range) && factMatches(fact, filters),
  );
  const previousFacts = index.facts.filter(
    (fact) => factInRange(fact, previousRange) && factMatches(fact, filters),
  );
  const tokens = tokensFor(world, index, range, filters, { runModels });
  const previousTokens = tokensFor(world, index, previousRange, filters, { runModels });
  const unassignedTokens = unassignedTokensFor(world, range);
  const rawFocus = query.day ? dayBounds(query.day) : null;
  const focus =
    rawFocus && rawFocus.from >= range.from && rawFocus.to <= range.to ? rawFocus : null;
  const focusFacts = focus
    ? index.facts.filter((fact) => factInRange(fact, focus) && factMatches(fact, filters))
    : inRange;
  const focusTokens = focus ? tokensFor(world, index, focus, filters, { runModels }) : tokens;
  const toolAggregate = aggregateTools(world, index, range, filters);
  const toolNames = new Set<string>();
  for (const row of toolAggregate.values()) toolNames.add(row.tool);
  const bySource = (["chat", "routine", "delegation"] as const).map((source) => ({
    source,
    metrics: metricsFrom(
      inRange.filter((fact) => fact.source === source),
      tokensFor(world, index, range, { botId: filters.botId ?? null, source }, { runModels }),
    ),
  }));
  // Non-routine sections always show both ordinary chat and delegation, so they
  // respect the Bot filter but not the source filter.
  const scopedFacts = index.facts.filter(
    (fact) =>
      factInRange(fact, range) &&
      factMatches(fact, { botId: filters.botId ?? null, source: "all" }),
  );
  const chatFacts = scopedFacts.filter((fact) => fact.source === "chat");
  const chatTaskIds = new Set(chatFacts.map((fact) => fact.task.id));
  const chatConversations = new Set(chatFacts.map((fact) => fact.task.conversationId));
  const chatSubmissions = world.submissions.filter(
    (submission) =>
      !submission.hiddenInput &&
      chatTaskIds.has(submission.taskId) &&
      submission.createdAt >= range.from &&
      submission.createdAt < range.to,
  ).length;
  const chatFeedback = { up: 0, down: 0 };
  for (const fact of index.feedbackFacts) {
    if (fact.feedback.createdAt < range.from || fact.feedback.createdAt >= range.to) continue;
    if (filters.botId && fact.botId !== filters.botId) continue;
    if (fact.source !== "chat") continue;
    if (fact.feedback.sentiment === "up") chatFeedback.up += 1;
    else chatFeedback.down += 1;
  }
  const chatByBot = (() => {
    const grouped = new Map<string, RunFact[]>();
    for (const fact of chatFacts) {
      const list = grouped.get(fact.botId) ?? [];
      list.push(fact);
      grouped.set(fact.botId, list);
    }
    return [...grouped.entries()]
      .map(([botId, list]) => {
        const metrics = metricsFrom(
          list,
          tokensFor(world, index, range, { botId, source: "chat" }, { runModels }),
        );
        return {
          botId,
          botName: index.botName.get(botId) ?? "未命名 Bot",
          runs: metrics.runs,
          successRate: metrics.successRate,
          firstResponseP50Ms: metrics.firstResponseP50Ms,
          firstResponseSamples: metrics.firstResponseSamples,
          tokensTotal: metrics.tokens.total,
        };
      })
      .sort((a, b) => b.runs - a.runs || a.botName.localeCompare(b.botName));
  })();
  const delegationFacts = scopedFacts.filter((fact) => fact.source === "delegation");
  const executors = new Map<
    string,
    { executor: string; runs: number; completed: number; failed: number }
  >();
  for (const fact of delegationFacts) {
    const executor = fact.task.delegation?.executor || "未知执行器";
    const row = executors.get(executor) ?? { executor, runs: 0, completed: 0, failed: 0 };
    row.runs += 1;
    if (fact.outcome === "completed") row.completed += 1;
    if (fact.outcome === "failed") row.failed += 1;
    executors.set(executor, row);
  }
  const chatMetrics = metricsFrom(
    chatFacts,
    tokensFor(world, index, range, { botId: filters.botId ?? null, source: "chat" }, { runModels }),
  );
  const nonRoutine: InsightsSummary["nonRoutine"] = {
    chat: {
      conversations: chatConversations.size,
      runs: chatFacts.length,
      submissions: chatSubmissions,
      avgTurnsPerConversation:
        chatConversations.size > 0 ? chatSubmissions / chatConversations.size : null,
      feedback: chatFeedback,
      successRate: chatMetrics.successRate,
      firstResponseSamples: chatMetrics.firstResponseSamples,
      firstResponseP50Ms: chatMetrics.firstResponseP50Ms,
      toolCalls: chatMetrics.toolCalls,
      tokensTotal: chatMetrics.tokens.total,
      runSpeed: runSpeedOf(runOutput, chatFacts),
      byBot: chatByBot,
    },
    delegation: {
      runs: delegationFacts.length,
      bots: new Set(delegationFacts.map((fact) => fact.botId)).size,
      executors: [...executors.values()]
        .map((row) => {
          const finished = row.completed + row.failed;
          return {
            ...row,
            successRate: finished > 0 ? row.completed / finished : null,
          };
        })
        .sort((a, b) => b.runs - a.runs || a.executor.localeCompare(b.executor)),
    },
  };
  return {
    range,
    filters: { botId: filters.botId ?? null, source: filters.source ?? "all" },
    options: {
      bots: world.bots.map((bot) => ({ id: bot.id, name: bot.name, color: bot.color ?? "" })),
      routines: world.routines.map((routine) => ({
        id: routine.id,
        name: routine.name,
        botId: routine.botId,
      })),
    },
    metrics: metricsFrom(inRange, tokens),
    previous: metricsFrom(previousFacts, previousTokens),
    series: seriesOf(
      trendRange
        ? index.facts.filter((fact) => factInRange(fact, seriesRange) && factMatches(fact, filters))
        : inRange,
      seriesRange,
      tokenTotalsByDay(world, index, seriesRange, filters, runModels),
      runOutput,
      outputSpeedByDay(seriesCalls),
    ),
    previousSeries: seriesOf(
      trendRange
        ? index.facts.filter(
            (fact) => factInRange(fact, seriesPreviousRange) && factMatches(fact, filters),
          )
        : previousFacts,
      seriesPreviousRange,
      tokenTotalsByDay(world, index, seriesPreviousRange, filters, runModels),
      runOutput,
      outputSpeedByDay(previousSeriesCalls),
    ),
    breakdown: attachPrevious(
      breakdownOf(index, focusFacts, focus ?? range, filters, runModels, runOutput),
      breakdownOf(index, previousFacts, previousRange, filters, runModels, runOutput),
    ),
    aux: (() => {
      const aux = auxOf(index, focusFacts, focus ?? range, filters, focusTokens);
      return unassignedTokens.total > 0
        ? {
            ...aux,
            notes: [
              ...aux.notes,
              "未归属 Token 来自对应不上现有 Bot 的内核会话，已单列不并入合计。",
            ],
          }
        : aux;
    })(),
    unassignedTokens,
    bySource,
    byModel: breakdownRows(
      modelBuckets(world, index, range, filters, runModels),
      modelBuckets(world, index, previousRange, filters, runModels),
      tokens.total,
    ),
    toolSummary: {
      calls: inRange.reduce((sum, fact) => sum + fact.toolCalls, 0),
      failed: inRange.reduce((sum, fact) => sum + fact.toolFailed, 0),
      toolCount: toolNames.size,
      runsWithTools: inRange.filter((fact) => fact.toolCalls > 0).length,
    },
    runSpeed: runSpeedOf(runOutput, inRange),
    outputSpeed: outputSpeedOf(rangeCalls),
    nonRoutine,
    focus: focus ? { day: focus.day, from: focus.from, to: focus.to } : null,
  };
}

export function insightsDetail(
  world: InsightsWorld,
  kind: "bot" | "routine",
  id: string,
  query: { from: number; to: number; source?: InsightsSourceFilter | null },
): InsightsDetail | null {
  const index = buildIndex(world);
  const range = periodOf(query.from, query.to);
  const previousRange = { from: range.previousFrom, to: range.previousTo };
  const runModels = runModelsByRun(world);
  const runOutput = runOutputByRun(world);
  let filters: InsightsFilters;
  let target: InsightsDetail["target"];
  if (kind === "bot") {
    const bot = world.bots.find((entry) => entry.id === id);
    if (!bot) return null;
    filters = { botId: bot.id, source: query.source ?? "all" };
    target = { kind: "bot", id: bot.id, name: bot.name, botId: bot.id, botName: bot.name };
  } else {
    const routine = world.routines.find((entry) => entry.id === id);
    const owner = routine ?? index.facts.find((fact) => fact.routineId === id);
    if (!owner) return null;
    const routineFact = "routineId" in owner ? owner : undefined;
    const botId = "botId" in owner ? owner.botId : routineFact!.botId;
    const name = routine?.name ?? routineFact?.routineName ?? "已移除的例程";
    const botNameValue = index.botName.get(botId) ?? routineFact?.botName ?? "未命名 Bot";
    filters = { botId, routineId: id, source: query.source ?? "all" };
    target = { kind: "routine", id, name, botId, botName: botNameValue, routineId: id };
  }
  const inRange = index.facts.filter(
    (fact) => factInRange(fact, range) && factMatches(fact, filters),
  );
  const previousFacts = index.facts.filter(
    (fact) => factInRange(fact, previousRange) && factMatches(fact, filters),
  );
  const paired = callOutputTokens(world);
  const detailCalls = validSpeedCalls(world, index, range, filters, paired);
  const previousDetailCalls = validSpeedCalls(world, index, previousRange, filters, paired);
  const botScope: InsightsFilters = { botId: target.botId, source: "all" };
  const tokens = tokensFor(world, index, range, botScope, { runModels });
  const previousTokens = tokensFor(world, index, previousRange, botScope, { runModels });
  const unassignedTokens = unassignedTokensFor(world, range);
  const notes = [...auxOf(index, inRange, range, filters, tokens).notes];
  if (kind === "routine") notes.push("Token 用量为所属 Bot 的当日总量，无法拆分到单个例程。");
  if (unassignedTokens.total > 0)
    notes.push("未归属 Token 来自对应不上现有 Bot 的内核会话，已单列不并入合计。");
  const aux = { ...auxOf(index, inRange, range, filters, tokens), notes };
  const rowsWithPrevious = attachPrevious(
    breakdownOf(index, inRange, range, filters, runModels, runOutput),
    breakdownOf(index, previousFacts, previousRange, filters, runModels, runOutput),
  );
  return {
    range,
    filters: { botId: filters.botId ?? null, source: filters.source ?? "all" },
    target,
    metrics: metricsFrom(inRange, tokens),
    previous: metricsFrom(previousFacts, previousTokens),
    series: seriesOf(
      inRange,
      range,
      tokenTotalsByDay(world, index, range, botScope, runModels),
      runOutput,
      outputSpeedByDay(detailCalls),
    ),
    previousSeries: seriesOf(
      previousFacts,
      previousRange,
      tokenTotalsByDay(world, index, previousRange, botScope, runModels),
      runOutput,
      outputSpeedByDay(previousDetailCalls),
    ),
    routines: kind === "bot" ? rowsWithPrevious.filter((row) => row.kind === "routine") : [],
    chat: kind === "bot" ? (rowsWithPrevious.find((row) => row.kind === "bot") ?? null) : null,
    runs: [...inRange]
      .sort((a, b) => b.run.createdAt - a.run.createdAt)
      .slice(0, 20)
      .map(toRunRow),
    aux,
    runSpeed: runSpeedOf(runOutput, inRange),
    outputSpeed: outputSpeedOf(detailCalls),
    unassignedTokens,
  };
}

export function insightsRuns(
  world: InsightsWorld,
  query: {
    from: number;
    to: number;
    botId?: string | null;
    routineId?: string | null;
    source?: InsightsSourceFilter | null;
    outcome?: InsightsRunOutcome | null;
    sort?: "recent" | "duration" | "failed";
    limit?: number;
  },
): InsightsRunsResponse {
  const index = buildIndex(world);
  const filters: InsightsFilters = {
    botId: query.botId ?? null,
    routineId: query.routineId ?? null,
    source: query.source ?? "all",
  };
  let facts = index.facts.filter((fact) => factInRange(fact, query) && factMatches(fact, filters));
  if (query.outcome) facts = facts.filter((fact) => fact.outcome === query.outcome);
  if (query.sort === "duration")
    facts = [...facts].sort((a, b) => (b.durationMs ?? -1) - (a.durationMs ?? -1));
  else if (query.sort === "failed")
    facts = [...facts].sort(
      (a, b) =>
        Number(b.outcome === "failed") - Number(a.outcome === "failed") ||
        b.run.createdAt - a.run.createdAt,
    );
  else facts = [...facts].sort((a, b) => b.run.createdAt - a.run.createdAt);
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), 200);
  return { runs: facts.slice(0, limit).map(toRunRow), total: facts.length };
}

export function insightsDigest(
  world: InsightsWorld,
  bounds: { from: number; to: number; day: string },
): InsightsDigest {
  const index = buildIndex(world);
  const filters: InsightsFilters = {};
  const runModels = runModelsByRun(world);
  const runOutput = runOutputByRun(world);
  const inRange = index.facts.filter((fact) => factInRange(fact, bounds));
  const tokens = tokensFor(world, index, bounds, filters, { runModels });
  const unassignedTokens = unassignedTokensFor(world, bounds);
  const breakdown = breakdownOf(index, inRange, bounds, filters, runModels, runOutput).map((row) => ({
    kind: row.kind,
    name: row.name,
    botName: row.botName,
    metrics: row.metrics,
  }));
  const aux = auxOf(index, inRange, bounds, filters, tokens);
  return {
    date: bounds.day,
    from: bounds.from,
    to: bounds.to,
    metrics: metricsFrom(inRange, tokens),
    breakdown,
    tools: aux.tools,
    failures: aux.failures,
    slowest: aux.slowest,
    notes: aux.notes,
    unassignedTokens,
  };
}

// ---- Board v2 endpoints -----------------------------------------------------

const SOURCE_LABEL: Record<InsightsSourceBucket, string> = {
  chat: "普通对话",
  routine: "定时任务",
  delegation: "委派",
  other: "其他内核调用",
  unassigned: "未归属 Bot",
};

const TOOL_CATEGORY_ORDER: InsightsToolCategory[] = ["builtin", "connector", "skill", "action"];

/** Last year of daily activity for the heatmap; ignores from/to but honors Bot and source filters. */
export function insightsActivity(
  world: InsightsWorld,
  query: {
    botId?: string | null;
    source?: InsightsSourceFilter | null;
    days?: number;
    /** Override for deterministic tests. */
    now?: number;
  },
): InsightsActivityResponse {
  const index = buildIndex(world);
  const count = Math.min(Math.max(Math.trunc(query.days ?? 365), 1), 366);
  const now = query.now ?? Date.now();
  const today = new Date(now);
  const lastBounds = dayBounds(localDayKey(now));
  const startDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (count - 1));
  const startBounds = dayBounds(localDayKey(startDate.getTime()));
  if (!lastBounds || !startBounds) return { days: [] };
  const range = { from: startBounds.from, to: lastBounds.to };
  const filters: InsightsFilters = { botId: query.botId ?? null, source: query.source ?? "all" };
  const runModels = runModelsByRun(world);
  const facts = index.facts.filter(
    (fact) => factInRange(fact, range) && factMatches(fact, filters),
  );
  const factsByDay = new Map<string, RunFact[]>();
  for (const fact of facts) {
    const day = localDayKey(fact.run.createdAt);
    const list = factsByDay.get(day) ?? [];
    list.push(fact);
    factsByDay.set(day, list);
  }
  const tokensByDay = new Map<string, number>();
  for (const point of collectTokenDays(world, index, range, filters, runModels)) {
    tokensByDay.set(point.day, point.total);
  }
  const toolsByDay = new Map<string, { calls: number; failed: number }>();
  for (const row of aggregateTools(world, index, range, filters).values()) {
    for (const [day, entry] of row.days) {
      const current = toolsByDay.get(day) ?? { calls: 0, failed: 0 };
      current.calls += entry.calls;
      current.failed += entry.failed;
      toolsByDay.set(day, current);
    }
  }
  const days: InsightsActivityDay[] = minutesDays(range.from, range.to).map((entry) => {
    const list = factsByDay.get(entry.day) ?? [];
    const tools = toolsByDay.get(entry.day);
    return {
      day: entry.day,
      runs: list.length,
      failed: list.filter((fact) => fact.outcome === "failed").length,
      tokens: tokensByDay.get(entry.day) ?? 0,
      toolCalls: tools?.calls ?? 0,
      toolsFailed: tools?.failed ?? 0,
    };
  });
  return { days };
}

type SpeedCall = {
  at: number;
  day: string;
  speed: number;
  ttfb: number | null;
  /** Time from first byte to the end of the call; the streaming window behind output speed. */
  decodeMs: number | null;
  outputTokens: number;
  model: string;
  source: "chat" | "routine" | "delegation";
  fact: RunFact;
};

/**
 * Generation-phase output speed: total output tokens ÷ total streaming time.
 * Each call contributes `durationMs − timeToFirstByteMs` as its streaming time,
 * so first-token wait and tool execution are excluded. Pooled across calls, so
 * long generations weigh more — the same definition as the harness readout.
 * Calls without a first-byte timestamp or with no positive decode time are left out.
 */
export function outputSpeedOf(
  calls: { outputTokens: number; decodeMs: number | null }[],
): InsightsOutputSpeed {
  let outputTokens = 0;
  let decodeMs = 0;
  let n = 0;
  for (const call of calls) {
    if (call.decodeMs === null || call.decodeMs <= 0 || call.outputTokens <= 0) continue;
    outputTokens += call.outputTokens;
    decodeMs += call.decodeMs;
    n += 1;
  }
  return {
    speed: decodeMs > 0 ? (outputTokens / decodeMs) * 1000 : null,
    outputTokens,
    decodeMs,
    n,
  };
}

/** Per-day generation-phase speed for the trend chart, keyed by local day. */
function outputSpeedByDay(calls: SpeedCall[]): Map<string, { speed: number | null; n: number }> {
  const grouped = new Map<string, SpeedCall[]>();
  for (const call of calls) {
    const list = grouped.get(call.day) ?? [];
    list.push(call);
    grouped.set(call.day, list);
  }
  const out = new Map<string, { speed: number | null; n: number }>();
  for (const [day, list] of grouped) {
    const summary = outputSpeedOf(list);
    if (summary.n === 0) continue;
    out.set(day, { speed: summary.speed, n: summary.n });
  }
  return out;
}

/**
 * Output tokens per model call, keyed by model-request record id.
 *
 * The kernel's plugin hooks report each call's duration when it ends, while its
 * transcript stores each call's output tokens on the assistant message it wrote.
 * When a request carries its own `outputTokens` that value wins. Otherwise the
 * call is paired with the run's transcript calls in order, and only when the
 * counts line up exactly (calls by `:model:<n>` suffix against transcript calls);
 * anything ambiguous is left out rather than estimated.
 */
function callOutputTokens(
  world: InsightsWorld,
): Map<string, { outputTokens: number; model: string }> {
  const paired = new Map<string, { outputTokens: number; model: string }>();
  const transcript = new Map<string, { outputTokens: number; model: string }[]>();
  for (const row of world.kernel.runCalls ?? []) {
    let list = transcript.get(row.runId);
    if (!list) {
      list = [];
      transcript.set(row.runId, list);
    }
    list.push({ outputTokens: row.outputTokens, model: row.model });
  }
  const byRun = new Map<string, ModelRequestUsage[]>();
  const totalByRun = new Map<string, number>();
  for (const request of world.modelRequests) {
    totalByRun.set(request.runId, (totalByRun.get(request.runId) ?? 0) + 1);
    if (typeof request.outputTokens === "number") continue;
    let list = byRun.get(request.runId);
    if (!list) {
      list = [];
      byRun.set(request.runId, list);
    }
    list.push(request);
  }
  for (const [runId, requests] of byRun) {
    const calls = transcript.get(runId);
    if (!calls || calls.length === 0) continue;
    const total = totalByRun.get(runId) ?? requests.length;
    if (calls.length !== total) continue;
    const indexed: { request: ModelRequestUsage; sequence: number }[] = [];
    let aligned = true;
    for (const request of requests) {
      const match = /:model:(\d+)$/.exec(request.callId);
      if (!match) {
        aligned = false;
        break;
      }
      indexed.push({ request, sequence: Number(match[1]) });
    }
    if (!aligned) continue;
    indexed.sort((a, b) => a.sequence - b.sequence);
    for (const entry of indexed) {
      const call = calls[entry.sequence - 1];
      if (!call || call.outputTokens <= 0) continue;
      paired.set(entry.request.id, {
        outputTokens: call.outputTokens,
        model: call.model || entry.request.model?.trim() || "unknown",
      });
    }
  }
  return paired;
}

/**
 * Call-level speed samples: completed calls with an output token count and at
 * least 100ms duration. Calls without output tokens are ignored, never estimated.
 */
function validSpeedCalls(
  world: InsightsWorld,
  index: InsightsIndex,
  range: { from: number; to: number },
  filters: InsightsFilters,
  paired: Map<string, { outputTokens: number; model: string }> = callOutputTokens(world),
): SpeedCall[] {
  const calls: SpeedCall[] = [];
  for (const request of world.modelRequests) {
    if (request.outcome !== "completed") continue;
    const twin = typeof request.outputTokens === "number" ? undefined : paired.get(request.id);
    const output =
      typeof request.outputTokens === "number" ? request.outputTokens : twin?.outputTokens;
    if (typeof output !== "number" || !Number.isFinite(output) || output <= 0) continue;
    if (!Number.isFinite(request.durationMs) || request.durationMs < 100) continue;
    const fact = index.factByRunId.get(request.runId);
    if (!fact) continue;
    if (!factInRange(fact, range)) continue;
    if (!factMatches(fact, filters)) continue;
    const ttfb =
      typeof request.timeToFirstByteMs === "number" && Number.isFinite(request.timeToFirstByteMs)
        ? request.timeToFirstByteMs
        : null;
    calls.push({
      at: fact.run.createdAt,
      day: localDayKey(fact.run.createdAt),
      speed: (output / request.durationMs) * 1000,
      ttfb,
      decodeMs: ttfb !== null && request.durationMs > ttfb ? request.durationMs - ttfb : null,
      outputTokens: output,
      model: request.model?.trim() || twin?.model?.trim() || "unknown",
      source: fact.source,
      fact,
    });
  }
  return calls;
}

export function insightsTokens(
  world: InsightsWorld,
  query: {
    from: number;
    to: number;
    botId?: string | null;
    source?: InsightsSourceFilter | null;
    split?: "model" | "source" | "bot" | null;
    /** Optional earlier start for the daily trend series only (at least a 7-day chart window). */
    trendFrom?: number | null;
  },
): InsightsTokensResponse {
  const index = buildIndex(world);
  const range = periodOf(query.from, query.to);
  const previousRange = { from: range.previousFrom, to: range.previousTo };
  const trendRange = trendPeriodOf(range, query.trendFrom);
  const trendPreviousRange = trendRange
    ? { from: trendRange.previousFrom, to: trendRange.previousTo }
    : null;
  const filters: InsightsFilters = { botId: query.botId ?? null, source: query.source ?? "all" };
  const runModels = runModelsByRun(world);
  const runOutput = runOutputByRun(world);
  const inRange = index.facts.filter(
    (fact) => factInRange(fact, range) && factMatches(fact, filters),
  );
  const summary = tokensFor(world, index, range, filters, { runModels });
  const previous = tokensFor(world, index, previousRange, filters, { runModels });
  const series = collectTokenDays(world, index, range, filters, runModels);
  const previousSeries = collectTokenDays(world, index, previousRange, filters, runModels);
  const unassigned = unassignedTokensFor(world, range);
  const { fromDay, toDay } = dayWindow(range);
  const sourceFilter = filters.source ?? "all";

  const byModel = breakdownRows(
    modelBuckets(world, index, range, filters, runModels),
    modelBuckets(world, index, previousRange, filters, runModels),
    summary.total,
  );

  const sliceOf = (
    points: InsightsTokenDayPoint[],
    pick: (point: InsightsTokenDayPoint) => InsightsTokenSlice,
  ) => {
    const slice = emptySlice();
    for (const point of points) addSlice(slice, pick(point));
    return slice;
  };
  const sourceCost = new Map<string, number>();
  for (const fact of inRange) {
    const slices = runModels.get(fact.run.id);
    if (!slices) continue;
    let cost = 0;
    for (const slice of slices) cost += slice.usage.cost;
    sourceCost.set(fact.source, (sourceCost.get(fact.source) ?? 0) + cost);
  }
  const bySource: InsightsTokenBreakdownRow[] = [];
  for (const key of ["chat", "routine", "delegation", "other"] as const) {
    const slice = sliceOf(series, (point) => point.sources[key]);
    const prevTotal = sliceOf(previousSeries, (point) => point.sources[key]).total;
    const runs = key === "other" ? undefined : inRange.filter((fact) => fact.source === key).length;
    if (slice.total === 0 && (runs ?? 0) === 0) continue;
    bySource.push({
      key,
      label: SOURCE_LABEL[key],
      slice,
      share: summary.total > 0 ? slice.total / summary.total : 0,
      ...(runs === undefined ? {} : { runs }),
      avgPerRun: runs && runs > 0 ? slice.total / runs : null,
      previousTotal: prevTotal > 0 ? prevTotal : null,
      change: prevTotal > 0 ? (slice.total - prevTotal) / prevTotal : null,
      priced: (sourceCost.get(key) ?? 0) > 0,
    });
  }

  const botCost = new Map<string, number>();
  if (sourceFilter === "all") {
    for (const row of kernelTokenRows(world)) {
      if (row.botId === null) continue;
      if (row.day < fromDay || row.day > toDay) continue;
      if (filters.botId && row.botId !== filters.botId) continue;
      botCost.set(row.botId, (botCost.get(row.botId) ?? 0) + row.cost);
    }
  } else {
    for (const fact of inRange) {
      const slices = runModels.get(fact.run.id);
      if (!slices) continue;
      let cost = 0;
      for (const slice of slices) cost += slice.usage.cost;
      botCost.set(fact.botId, (botCost.get(fact.botId) ?? 0) + cost);
    }
  }
  const botRuns = new Map<string, number>();
  for (const fact of inRange) botRuns.set(fact.botId, (botRuns.get(fact.botId) ?? 0) + 1);
  const botSlices = new Map<string, InsightsTokenSlice>();
  for (const point of series) {
    for (const [botId, slice] of Object.entries(point.bots)) {
      const current = botSlices.get(botId) ?? emptySlice();
      addSlice(current, slice);
      botSlices.set(botId, current);
    }
  }
  const prevBotTotals = new Map<string, number>();
  for (const point of previousSeries) {
    for (const [botId, slice] of Object.entries(point.bots)) {
      prevBotTotals.set(botId, (prevBotTotals.get(botId) ?? 0) + slice.total);
    }
  }
  const byBot: InsightsTokenBreakdownRow[] = [...botSlices.entries()]
    .map(([botId, slice]) => {
      const runs = botRuns.get(botId) ?? 0;
      const prevTotal = prevBotTotals.get(botId) ?? 0;
      return {
        key: botId,
        label: index.botName.get(botId) ?? "未命名 Bot",
        botId,
        slice,
        share: summary.total > 0 ? slice.total / summary.total : 0,
        runs,
        avgPerRun: runs > 0 ? slice.total / runs : null,
        previousTotal: prevTotal > 0 ? prevTotal : null,
        change: prevTotal > 0 ? (slice.total - prevTotal) / prevTotal : null,
        priced: (botCost.get(botId) ?? 0) > 0,
      };
    })
    .sort((a, b) => b.slice.total - a.slice.total || a.key.localeCompare(b.key));

  // Sessions: kernel session usage in range, source split through runModels.
  const sessionTotals = new Map<
    string,
    { botId: string; agentId: string; sessionId: string; slice: InsightsTokenSlice }
  >();
  for (const row of world.kernel.sessions) {
    if (row.botId === null) continue;
    if (row.day < fromDay || row.day > toDay) continue;
    if (filters.botId && row.botId !== filters.botId) continue;
    const key = `${row.agentId}${SEP}${row.sessionId}`;
    let entry = sessionTotals.get(key);
    if (!entry) {
      entry = {
        botId: row.botId,
        agentId: row.agentId,
        sessionId: row.sessionId,
        slice: emptySlice(),
      };
      sessionTotals.set(key, entry);
    }
    addSlice(entry.slice, sliceFromUsage(row));
  }
  const runSession = new Map<string, string>();
  for (const row of world.kernel.runs) {
    if (row.sessionId) runSession.set(row.runId, row.sessionId);
  }
  const sessionFacts = new Map<string, RunFact[]>();
  for (const fact of index.facts) {
    if (!factInRange(fact, range)) continue;
    if (filters.botId && fact.botId !== filters.botId) continue;
    const sessionId = runSession.get(fact.run.id);
    if (!sessionId) continue;
    const key = `${fact.agentId}${SEP}${sessionId}`;
    const list = sessionFacts.get(key) ?? [];
    list.push(fact);
    sessionFacts.set(key, list);
  }
  const infoByKey = new Map<string, KernelSessionInfo>();
  const infoBySessionKey = new Map<string, KernelSessionInfo>();
  for (const info of world.kernel.sessionInfo) {
    infoByKey.set(`${info.agentId}${SEP}${info.sessionId}`, info);
    if (info.sessionKey && !infoBySessionKey.has(info.sessionKey)) {
      infoBySessionKey.set(info.sessionKey, info);
    }
  }
  const paired = callOutputTokens(world);
  const callsInRange = validSpeedCalls(world, index, range, filters, paired);
  const callsPrevious = validSpeedCalls(world, index, previousRange, filters, paired);
  const sessionCalls = new Map<string, number[]>();
  for (const call of callsInRange) {
    const info = call.fact.run.sessionKey
      ? infoBySessionKey.get(call.fact.run.sessionKey)
      : undefined;
    if (!info) continue;
    const key = `${call.fact.agentId}${SEP}${info.sessionId}`;
    const list = sessionCalls.get(key) ?? [];
    list.push(call.speed);
    sessionCalls.set(key, list);
  }

  const topSessions: InsightsSessionTokenRow[] = [];
  for (const [key, entry] of sessionTotals) {
    const facts = sessionFacts.get(key) ?? [];
    const sourceSlices = {
      chat: emptySlice(),
      routine: emptySlice(),
      delegation: emptySlice(),
    };
    for (const fact of facts) {
      const slices = runModels.get(fact.run.id);
      if (!slices) continue;
      for (const slice of slices) {
        addSlice(sourceSlices[fact.source], sliceFromUsage(slice.usage));
      }
    }
    let slice: InsightsTokenSlice;
    let source: InsightsSourceBucket;
    if (sourceFilter === "all") {
      slice = entry.slice;
      const covered = emptySlice();
      for (const key2 of ["chat", "routine", "delegation"] as const) {
        addSlice(covered, sourceSlices[key2]);
      }
      const other = remainderSlice(entry.slice, covered);
      const candidates: { source: InsightsSourceBucket; total: number }[] = [
        { source: "chat", total: sourceSlices.chat.total },
        { source: "routine", total: sourceSlices.routine.total },
        { source: "delegation", total: sourceSlices.delegation.total },
        { source: "other", total: other.total },
      ];
      candidates.sort((a, b) => b.total - a.total);
      source = candidates[0]!.total > 0 ? candidates[0]!.source : "other";
    } else {
      slice = sourceSlices[sourceFilter];
      if (slice.total <= 0) continue;
      source = sourceFilter;
    }
    if (slice.total <= 0) continue;
    const ordered = [...facts].sort((a, b) => b.run.createdAt - a.run.createdAt);
    const latest = ordered[0];
    const earliest = ordered[ordered.length - 1];
    const info = infoByKey.get(key);
    const speedValues = sessionCalls.get(key) ?? [];
    const speedFacts =
      sourceFilter === "all" ? facts : facts.filter((fact) => fact.source === sourceFilter);
    const runSpeed = runSpeedOf(runOutput, speedFacts);
    const startedAt =
      info && info.firstAt > 0 ? info.firstAt : (earliest?.run.createdAt ?? range.from);
    const endedAt =
      info && info.lastAt > 0
        ? info.lastAt
        : (latest?.run.endedAt ?? latest?.run.createdAt ?? range.to);
    topSessions.push({
      sessionId: entry.sessionId,
      botId: entry.botId,
      botName: index.botName.get(entry.botId) ?? "未命名 Bot",
      source,
      title: latest?.task.title || info?.displayName || info?.sessionKey || entry.sessionId,
      startedAt,
      endedAt,
      slice,
      speedP50: speedValues.length ? percentileFloat(speedValues, 0.5) : null,
      speedN: speedValues.length,
      runSpeedP50: runSpeed.p50,
      runSpeedN: runSpeed.n,
      ...(latest ? { taskId: latest.task.id, runId: latest.run.id } : {}),
    });
  }
  topSessions.sort((a, b) => b.slice.total - a.slice.total);
  const sessionCount = topSessions.length;

  const callSpeeds = callsInRange.map((call) => call.speed);
  const callTtfb = callsInRange
    .map((call) => call.ttfb)
    .filter((value): value is number => value !== null);
  const speedSeriesOf = (start: number, end: number, calls: SpeedCall[]) => {
    const byDay = new Map<string, SpeedCall[]>();
    for (const call of calls) {
      const list = byDay.get(call.day) ?? [];
      list.push(call);
      byDay.set(call.day, list);
    }
    return minutesDays(start, end).map((entry) => {
      const values = (byDay.get(entry.day) ?? []).map((call) => call.speed);
      return {
        day: entry.day,
        p50: percentileFloat(values, 0.5),
        p90: percentileFloat(values, 0.9),
        n: values.length,
      };
    });
  };
  const callModelGroups = new Map<string, SpeedCall[]>();
  for (const call of callsInRange) {
    const list = callModelGroups.get(call.model) ?? [];
    list.push(call);
    callModelGroups.set(call.model, list);
  }
  const modelNames = new Set<string>([...byModel.map((row) => row.key), ...callModelGroups.keys()]);
  const outputByModel = new Map(byModel.map((row) => [row.key, row.slice.output]));
  const speedByModel = [...modelNames]
    .map((model) => {
      const list = callModelGroups.get(model) ?? [];
      const values = list.map((call) => call.speed);
      const ttfb = list.map((call) => call.ttfb).filter((value): value is number => value !== null);
      return {
        model,
        p50: percentileFloat(values, 0.5),
        p90: percentileFloat(values, 0.9),
        calls: list.length,
        outputTokens:
          outputByModel.get(model) ?? list.reduce((sum, call) => sum + call.outputTokens, 0),
        ttfbP50: percentile(ttfb, 0.5),
      };
    })
    .sort(
      (a, b) =>
        b.calls - a.calls || b.outputTokens - a.outputTokens || a.model.localeCompare(b.model),
    );
  const speedBySource = (["chat", "routine", "delegation", "other"] as const)
    .map((source) => {
      const list = callsInRange.filter((call) => call.source === source);
      const values = list.map((call) => call.speed);
      return {
        source,
        p50: percentileFloat(values, 0.5),
        p90: percentileFloat(values, 0.9),
        calls: list.length,
        outputTokens: list.reduce((sum, call) => sum + call.outputTokens, 0),
      };
    })
    .filter((row) => row.calls > 0);

  const notes: string[] = [
    "Token 取自内核每次模型调用的 usage，按本地自然日归档；未归属 Bot 的 Token 单列不计入合计。",
    "调用级 Tok/S 自模型调用埋点上线起开始统计，历史调用不回填、不估算。",
    "轮次吞吐 = 该次运行输出 token 之和 ÷ 运行耗时，含工具执行等待，历史数据可用。",
    "输出速度 = 输出 token 之和 ÷ 吐字耗时之和（单次调用耗时减去首字等待），与 harness 输入框下方的 Tok/S 同口径，不含首字等待与工具执行。",
  ];
  if (summary.total > 0 && !summary.priced)
    notes.push("模型未返回计费金额，费用显示为「未计价」。");
  if (callSpeeds.length === 0) notes.push("自埋点上线后开始统计调用级 Tok/S。");
  const otherBreakdown = otherBreakdownFor(
    world,
    index,
    range,
    filters,
    runModels,
    sliceOf(series, (point) => point.sources.other).total,
  );
  if (summary.total === 0 && unassigned.total > 0) {
    notes.push("所选区间仅有未归属 Bot 的内核用量，已单列展示。");
  }

  return {
    range,
    filters: { botId: filters.botId ?? null, source: filters.source ?? "all" },
    summary,
    previous,
    sessions: sessionCount,
    series:
      trendRange && trendPreviousRange
        ? collectTokenDays(world, index, trendRange, filters, runModels)
        : series,
    previousSeries:
      trendRange && trendPreviousRange
        ? collectTokenDays(world, index, trendPreviousRange, filters, runModels)
        : previousSeries,
    byModel,
    bySource,
    otherBreakdown,
    byBot,
    topSessions: topSessions.slice(0, 10),
    speed: {
      calls: {
        p50: percentileFloat(callSpeeds, 0.5),
        p90: percentileFloat(callSpeeds, 0.9),
        ttfbP50: percentile(callTtfb, 0.5),
        n: callSpeeds.length,
        hasData: callSpeeds.length > 0,
      },
      runs: runSpeedOf(runOutput, inRange),
      output: outputSpeedOf(callsInRange),
      series: trendRange
        ? speedSeriesOf(
            trendRange.from,
            trendRange.to,
            validSpeedCalls(world, index, trendRange, filters, paired),
          )
        : speedSeriesOf(range.from, range.to, callsInRange),
      previousSeries:
        trendRange && trendPreviousRange
          ? speedSeriesOf(
              trendPreviousRange.from,
              trendPreviousRange.to,
              validSpeedCalls(world, index, trendPreviousRange, filters, paired),
            )
          : speedSeriesOf(previousRange.from, previousRange.to, callsPrevious),
      byModel: speedByModel,
      bySource: speedBySource,
    },
    unassigned,
    notes,
  };
}

// ---- Tools page helpers -----------------------------------------------------

type MergedTool = {
  tool: string;
  category: InsightsToolCategory;
  targets: Set<string>;
  calls: number;
  failed: number;
  lastAt: number | null;
  bots: Map<string, { calls: number; failed: number }>;
  days: Map<string, { calls: number; failed: number }>;
};

function mergeByTool(aggregate: Map<string, ToolAggregateRow>): Map<string, MergedTool> {
  const merged = new Map<string, MergedTool>();
  for (const row of aggregate.values()) {
    let entry = merged.get(row.tool);
    if (!entry) {
      entry = {
        tool: row.tool,
        category: row.category,
        targets: new Set(),
        calls: 0,
        failed: 0,
        lastAt: null,
        bots: new Map(),
        days: new Map(),
      };
      merged.set(row.tool, entry);
    }
    entry.targets.add(row.target);
    entry.calls += row.calls;
    entry.failed += row.failed;
    if (row.lastAt !== null && (entry.lastAt === null || row.lastAt > entry.lastAt)) {
      entry.lastAt = row.lastAt;
    }
    for (const [botId, use] of row.bots) {
      const current = entry.bots.get(botId) ?? { calls: 0, failed: 0 };
      current.calls += use.calls;
      current.failed += use.failed;
      entry.bots.set(botId, current);
    }
    for (const [day, use] of row.days) {
      const current = entry.days.get(day) ?? { calls: 0, failed: 0 };
      current.calls += use.calls;
      current.failed += use.failed;
      entry.days.set(day, current);
    }
  }
  return merged;
}

function matchConnector(catalog: InsightsCatalog, target: string): CatalogConnector | null {
  if (!target) return null;
  const lower = target.toLowerCase();
  for (const connector of catalog.connectors) {
    const id = connector.id.toLowerCase();
    const name = connector.name.toLowerCase();
    if (
      lower === id ||
      lower === name ||
      lower.includes(id) ||
      lower.includes(name) ||
      id.includes(lower) ||
      name.includes(lower)
    ) {
      return connector;
    }
  }
  return null;
}

function toolsSummaryFrom(
  aggregate: Map<string, ToolAggregateRow>,
  durations: ToolDurationIndex,
  facts: RunFact[],
): InsightsToolsSummary {
  let calls = 0;
  let failed = 0;
  const names = new Set<string>();
  for (const row of aggregate.values()) {
    calls += row.calls;
    failed += row.failed;
    names.add(row.tool);
  }
  let samples = 0;
  let sumMs = 0;
  for (const row of durations.byKey.values()) {
    samples += row.samples;
    sumMs += row.sumMs;
  }
  const runs = facts.length;
  return {
    calls,
    failed,
    failureRate: calls > 0 ? failed / calls : 0,
    toolCount: names.size,
    avgToolsPerRun: runs > 0 ? calls / runs : 0,
    runsWithToolsShare: runs > 0 ? facts.filter((fact) => fact.toolCalls > 0).length / runs : null,
    avgDurationMs: samples > 0 ? Math.round(sumMs / samples) : null,
    durationSamples: samples,
  };
}

export function insightsTools(
  world: InsightsWorld,
  query: {
    from: number;
    to: number;
    botId?: string | null;
    source?: InsightsSourceFilter | null;
    /** Override for deterministic tests. */
    now?: number;
    /** Optional earlier start for the daily trend series only (at least a 7-day chart window). */
    trendFrom?: number | null;
  },
): InsightsToolsResponse {
  const index = buildIndex(world);
  const range = periodOf(query.from, query.to);
  const previousRange = { from: range.previousFrom, to: range.previousTo };
  const trendRange = trendPeriodOf(range, query.trendFrom);
  const filters: InsightsFilters = { botId: query.botId ?? null, source: query.source ?? "all" };
  const now = query.now ?? Date.now();
  const catalog = world.catalog;
  const inRange = index.facts.filter(
    (fact) => factInRange(fact, range) && factMatches(fact, filters),
  );
  const previousFacts = index.facts.filter(
    (fact) => factInRange(fact, previousRange) && factMatches(fact, filters),
  );
  const aggregate = aggregateTools(world, index, range, filters);
  const previousAggregate = aggregateTools(world, index, previousRange, filters);
  const durations = aggregateToolDurations(world, index, range, filters);
  const previousDurations = aggregateToolDurations(world, index, previousRange, filters);
  const summary = toolsSummaryFrom(aggregate, durations, inRange);
  const previous = toolsSummaryFrom(previousAggregate, previousDurations, previousFacts);
  const merged = mergeByTool(aggregate);
  const trendAggregate = trendRange
    ? aggregateTools(world, index, trendRange, filters)
    : aggregate;
  const days = minutesDays(trendRange ? trendRange.from : range.from, range.to);

  const trendTools = [...merged.values()]
    .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool))
    .slice(0, 5)
    .map((row) => row.tool);
  const trendSet = new Set(trendTools);
  const series = days.map((entry) => {
    const categories: Record<InsightsToolCategory, number> = {
      builtin: 0,
      connector: 0,
      skill: 0,
      action: 0,
    };
    const top: Record<string, number> = {};
    let calls = 0;
    let failed = 0;
    let topSum = 0;
    for (const row of trendAggregate.values()) {
      const dayEntry = row.days.get(entry.day);
      if (!dayEntry) continue;
      calls += dayEntry.calls;
      failed += dayEntry.failed;
      categories[row.category] += dayEntry.calls;
      if (trendSet.has(row.tool)) {
        top[row.tool] = (top[row.tool] ?? 0) + dayEntry.calls;
        topSum += dayEntry.calls;
      }
    }
    return {
      day: entry.day,
      calls,
      failed,
      categories,
      top,
      other: Math.max(0, calls - topSum),
    };
  });

  const categoryTotals: Record<InsightsToolCategory, { calls: number; failed: number }> = {
    builtin: { calls: 0, failed: 0 },
    connector: { calls: 0, failed: 0 },
    skill: { calls: 0, failed: 0 },
    action: { calls: 0, failed: 0 },
  };
  for (const row of aggregate.values()) {
    categoryTotals[row.category].calls += row.calls;
    categoryTotals[row.category].failed += row.failed;
  }
  const byCategory = TOOL_CATEGORY_ORDER.map((category) => ({
    category,
    calls: categoryTotals[category].calls,
    failed: categoryTotals[category].failed,
    share: summary.calls > 0 ? categoryTotals[category].calls / summary.calls : 0,
  }));

  const board: InsightsToolBoardRow[] = [...merged.values()]
    .map((row) => {
      const installed = catalog.toolByKey.get(row.tool);
      const duration = durations.byTool.get(row.tool);
      const target = row.targets.size === 1 ? [...row.targets][0]! : "";
      const matched = row.category === "connector" ? matchConnector(catalog, target) : null;
      const connector =
        row.category === "connector"
          ? (installed?.connector ?? matched?.id ?? (target || null))
          : null;
      const bots = [...row.bots.entries()]
        .map(([botId, use]) => ({
          botId,
          botName: index.botName.get(botId) ?? "未命名 Bot",
          calls: use.calls,
          failed: use.failed,
        }))
        .sort((a, b) => b.calls - a.calls || a.botId.localeCompare(b.botId));
      return {
        tool: row.tool,
        alias: installed?.alias ?? row.tool,
        target,
        category: row.category,
        connector,
        calls: row.calls,
        failed: row.failed,
        failureRate: row.calls > 0 ? row.failed / row.calls : 0,
        share: summary.calls > 0 ? row.calls / summary.calls : 0,
        avgDurationMs: duration?.avgMs ?? null,
        durationSamples: duration?.samples ?? 0,
        botCount: row.bots.size,
        lastAt: row.lastAt,
        bots,
        trend: days.map((entry) => ({
          day: entry.day,
          calls: row.days.get(entry.day)?.calls ?? 0,
        })),
      };
    })
    .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));

  const lastUsed = new Map<string, number>();
  for (const row of world.kernel.toolLastUsed) {
    if (row.lastAt > (lastUsed.get(row.tool) ?? 0)) lastUsed.set(row.tool, row.lastAt);
  }
  for (const row of merged.values()) {
    if (row.lastAt !== null && row.lastAt > (lastUsed.get(row.tool) ?? 0)) {
      lastUsed.set(row.tool, row.lastAt);
    }
  }
  const daysSince = (at: number | null): number | null =>
    at === null ? null : Math.max(0, Math.floor((now - at) / 86_400_000));
  const connectorOfRow = (row: MergedTool, installed?: InsightsToolInstalled): string | null => {
    if (row.category !== "connector") return null;
    if (installed?.connector) return installed.connector;
    const target = row.targets.size === 1 ? [...row.targets][0]! : "";
    return matchConnector(catalog, target)?.id ?? (target || null);
  };

  const never: InsightsRareTool[] = [];
  for (const [tool, installed] of catalog.toolByKey) {
    if ((merged.get(tool)?.calls ?? 0) > 0) continue;
    const last = lastUsed.get(tool) ?? null;
    never.push({
      tool,
      alias: installed.alias,
      category: installed.category,
      connector: installed.connector,
      source: installed.source,
      calls: 0,
      lastAt: last,
      daysSince: daysSince(last),
      installed: true,
    });
  }
  for (const connector of catalog.connectors) {
    let calls = 0;
    for (const row of aggregate.values()) {
      if (row.category !== "connector") continue;
      const matched = matchConnector(catalog, row.target);
      if (matched?.id === connector.id) calls += row.calls;
    }
    if (calls > 0) continue;
    never.push({
      tool: connector.id,
      alias: connector.name,
      category: "connector",
      connector: connector.id,
      source: "MCP",
      calls: 0,
      lastAt: null,
      daysSince: null,
      installed: true,
    });
  }
  const categoryRank = new Map(TOOL_CATEGORY_ORDER.map((category, i) => [category, i]));
  never.sort(
    (a, b) =>
      (categoryRank.get(a.category) ?? 9) - (categoryRank.get(b.category) ?? 9) ||
      a.alias.localeCompare(b.alias) ||
      a.tool.localeCompare(b.tool),
  );

  const seldom: InsightsRareTool[] = [...merged.values()]
    .filter((row) => row.category !== "skill" && row.calls >= 1 && row.calls <= 5)
    .map((row) => {
      const installed = catalog.toolByKey.get(row.tool);
      const last = lastUsed.get(row.tool) ?? row.lastAt;
      return {
        tool: row.tool,
        alias: installed?.alias ?? row.tool,
        category: row.category,
        connector: connectorOfRow(row, installed),
        ...(installed ? { source: installed.source } : {}),
        calls: row.calls,
        lastAt: last,
        daysSince: daysSince(last),
        installed: Boolean(installed),
      };
    })
    .sort((a, b) => a.calls - b.calls || a.tool.localeCompare(b.tool));

  const stale: InsightsRareTool[] = [];
  const seenStale = new Set<string>();
  for (const [tool, installed] of catalog.toolByKey) {
    const last = lastUsed.get(tool) ?? null;
    const age = daysSince(last);
    if (last === null || age === null || age <= 30) continue;
    seenStale.add(tool);
    stale.push({
      tool,
      alias: installed.alias,
      category: installed.category,
      connector: installed.connector,
      source: installed.source,
      calls: merged.get(tool)?.calls ?? 0,
      lastAt: last,
      daysSince: age,
      installed: true,
    });
  }
  for (const row of merged.values()) {
    if (row.category === "skill" || seenStale.has(row.tool)) continue;
    const last = lastUsed.get(row.tool) ?? null;
    const age = daysSince(last);
    if (last === null || age === null || age <= 30) continue;
    const installed = catalog.toolByKey.get(row.tool);
    seenStale.add(row.tool);
    stale.push({
      tool: row.tool,
      alias: installed?.alias ?? row.tool,
      category: row.category,
      connector: connectorOfRow(row, installed),
      ...(installed ? { source: installed.source } : {}),
      calls: row.calls,
      lastAt: last,
      daysSince: age,
      installed: Boolean(installed),
    });
  }
  stale.sort((a, b) => (b.daysSince ?? 0) - (a.daysSince ?? 0) || a.tool.localeCompare(b.tool));

  const notes: string[] = [
    "工具调用按 toolCallId 去重；dispatch_action 分发壳已归并到真实工具名，不再单独计数。",
    "失败取自内核 toolResult 的错误标记。",
    "冷门工具按已安装库存（abilities 工具 + MCP 连接器）与本期内核记录合并计算。",
  ];
  if (summary.durationSamples > 0) {
    notes.push("耗时来自 after_tool_call 埋点，上线前的调用不估算，显示为「—」。");
  } else {
    notes.push("耗时自 after_tool_call 埋点上线起采集，当前所选区间暂无耗时样本。");
  }

  return {
    range,
    filters: { botId: filters.botId ?? null, source: filters.source ?? "all" },
    summary,
    previous,
    series,
    trendTools,
    byCategory,
    tools: board,
    rare: { never, seldom, stale },
    catalog: {
      tools: catalog.toolByKey.size,
      connectors: catalog.connectors.length,
      skills: catalog.skills.length,
    },
    notes,
  };
}

export function insightsAbilities(
  world: InsightsWorld,
  query: {
    from: number;
    to: number;
    botId?: string | null;
    source?: InsightsSourceFilter | null;
  },
): InsightsAbilitiesResponse {
  const index = buildIndex(world);
  const range = periodOf(query.from, query.to);
  const filters: InsightsFilters = { botId: query.botId ?? null, source: query.source ?? "all" };
  const catalog = world.catalog;
  const aggregate = aggregateTools(world, index, range, filters);
  const durations = aggregateToolDurations(world, index, range, filters);

  type ConnectorAcc = {
    entry?: CatalogConnector;
    calls: number;
    failed: number;
    samples: number;
    sumMs: number;
    bots: Set<string>;
    lastAt: number | null;
    tools: Map<
      string,
      { calls: number; failed: number; samples: number; sumMs: number; alias: string }
    >;
  };
  const connectorAcc = new Map<string, ConnectorAcc>();
  const ensureConnector = (id: string, entry?: CatalogConnector): ConnectorAcc => {
    let acc = connectorAcc.get(id);
    if (!acc) {
      acc = {
        entry,
        calls: 0,
        failed: 0,
        samples: 0,
        sumMs: 0,
        bots: new Set(),
        lastAt: null,
        tools: new Map(),
      };
      connectorAcc.set(id, acc);
    } else if (!acc.entry && entry) {
      acc.entry = entry;
    }
    return acc;
  };
  for (const connector of catalog.connectors) ensureConnector(connector.id, connector);
  for (const row of aggregate.values()) {
    if (row.category !== "connector") continue;
    const matched = matchConnector(catalog, row.target);
    const id = matched?.id ?? (row.target || "unknown");
    const acc = ensureConnector(id, matched ?? undefined);
    const duration = durations.byKey.get(toolKeyOf(row.tool, row.target, row.category));
    acc.calls += row.calls;
    acc.failed += row.failed;
    if (duration) {
      acc.samples += duration.samples;
      acc.sumMs += duration.sumMs;
    }
    for (const botId of row.bots.keys()) acc.bots.add(botId);
    if (row.lastAt !== null && (acc.lastAt === null || row.lastAt > acc.lastAt)) {
      acc.lastAt = row.lastAt;
    }
    const alias = catalog.toolByKey.get(row.tool)?.alias ?? row.tool;
    const tool = acc.tools.get(row.tool) ?? {
      calls: 0,
      failed: 0,
      samples: 0,
      sumMs: 0,
      alias,
    };
    tool.calls += row.calls;
    tool.failed += row.failed;
    if (duration) {
      tool.samples += duration.samples;
      tool.sumMs += duration.sumMs;
    }
    acc.tools.set(row.tool, tool);
  }
  const connectors: InsightsAbilityConnectorRow[] = [...connectorAcc.entries()]
    .map(([id, acc]) => {
      const entry = acc.entry;
      const tools: InsightsConnectorToolRow[] = [...acc.tools.entries()]
        .map(([tool, value]) => ({
          tool,
          alias: value.alias,
          calls: value.calls,
          failed: value.failed,
          avgDurationMs: value.samples > 0 ? Math.round(value.sumMs / value.samples) : null,
        }))
        .sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
      const botIds = [...acc.bots].sort();
      return {
        id,
        name: entry?.name ?? id,
        enabled: entry?.enabled ?? false,
        connected: entry?.connected ?? false,
        state: entry?.state ?? "unknown",
        ...(entry?.reason ? { reason: entry.reason } : {}),
        calls: acc.calls,
        failed: acc.failed,
        failureRate: acc.calls > 0 ? acc.failed / acc.calls : 0,
        avgDurationMs: acc.samples > 0 ? Math.round(acc.sumMs / acc.samples) : null,
        durationSamples: acc.samples,
        botCount: botIds.length,
        botIds,
        lastAt: acc.lastAt,
        topTools: tools.slice(0, 3),
        tools,
      };
    })
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));

  type SkillAcc = {
    name: string;
    calls: number;
    failed: number;
    bots: Set<string>;
    lastAt: number | null;
    samples: number;
    sumMs: number;
  };
  const skillAcc = new Map<string, SkillAcc>();
  for (const row of aggregate.values()) {
    if (row.category !== "skill") continue;
    const name = row.target || "未命名技能";
    let acc = skillAcc.get(name);
    if (!acc) {
      acc = { name, calls: 0, failed: 0, bots: new Set(), lastAt: null, samples: 0, sumMs: 0 };
      skillAcc.set(name, acc);
    }
    acc.calls += row.calls;
    acc.failed += row.failed;
    for (const botId of row.bots.keys()) acc.bots.add(botId);
    if (row.lastAt !== null && (acc.lastAt === null || row.lastAt > acc.lastAt)) {
      acc.lastAt = row.lastAt;
    }
    const duration = durations.byKey.get(toolKeyOf(row.tool, row.target, row.category));
    if (duration) {
      acc.samples += duration.samples;
      acc.sumMs += duration.sumMs;
    }
  }
  const skillSource = new Map(catalog.skills.map((skill) => [skill.name, skill.source]));
  const usedSkills: InsightsAbilitySkillRow[] = [...skillAcc.values()]
    .map((acc) => {
      const installed = skillSource.has(acc.name);
      return {
        name: acc.name,
        alias: acc.name,
        ...(installed ? { source: skillSource.get(acc.name)! } : {}),
        installed,
        calls: acc.calls,
        failed: acc.failed,
        failureRate: acc.calls > 0 ? acc.failed / acc.calls : 0,
        botCount: acc.bots.size,
        lastAt: acc.lastAt,
        avgDurationMs: acc.samples > 0 ? Math.round(acc.sumMs / acc.samples) : null,
        durationSamples: acc.samples,
      };
    })
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
  const usedSkillNames = new Set(usedSkills.map((row) => row.name));
  const matchedSkills = usedSkills.filter((row) => row.installed);
  const unlistedSkills = usedSkills.filter((row) => !row.installed).map((row) => row.name);
  const unusedSkills = catalog.skills
    .filter((skill) => !usedSkillNames.has(skill.name))
    .map((skill) => ({ name: skill.name, alias: skill.name, source: skill.source }))
    .sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));

  const usedToolNames = new Set<string>();
  const usedBots = new Set<string>();
  let uses = 0;
  for (const row of aggregate.values()) {
    if (row.calls <= 0) continue;
    uses += row.calls;
    for (const botId of row.bots.keys()) usedBots.add(botId);
    if (row.category === "skill") continue;
    usedToolNames.add(row.tool);
  }
  const installedTools = catalog.toolByKey.size;
  const usedConnectors = connectors.filter((connector) => connector.calls > 0).length;
  const installed = {
    skills: catalog.skills.length,
    connectors: catalog.connectors.length,
    tools: installedTools,
    total: catalog.skills.length + catalog.connectors.length + installedTools,
  };
  const used = {
    skills: matchedSkills.length,
    connectors: usedConnectors,
    tools: usedToolNames.size,
    total: matchedSkills.length + usedConnectors + usedToolNames.size,
  };
  const notes: string[] = [
    "技能按 skills_read 计次，技能被读取即认为被使用。",
    "连接状态来自 abilities 服务状态与内核 MCP 配置，只读展示。",
    "耗时与精确成败来自 after_tool_call 埋点，上线后开始累积；此前次数来自内核会话记录回填。",
  ];
  if (unlistedSkills.length > 0) {
    notes.push(
      `有 ${unlistedSkills.length} 个技能读取目标不在当前技能库存中（${unlistedSkills.join("、")}），在技能榜展示但不计入覆盖率。`,
    );
  }
  return {
    range,
    filters: { botId: filters.botId ?? null, source: filters.source ?? "all" },
    summary: {
      installed,
      used,
      coverage: installed.total > 0 ? used.total / installed.total : null,
      zeroUsed: Math.max(0, installed.total - used.total),
      uses,
      bots: usedBots.size,
    },
    connectors,
    skills: {
      used: usedSkills,
      unused: unusedSkills,
      installed: catalog.skills.length,
      usedCount: matchedSkills.length,
    },
    tools: { installed: installedTools, used: usedToolNames.size },
    notes,
  };
}
