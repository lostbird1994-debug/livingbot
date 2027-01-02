import * as z from "zod";
import { Id, IsoDate, RunStatus } from "./ids.js";

/** The computer provider refused a request at its own rate limit; the run tells the user to wait. */
export const COMPUTER_RATE_LIMIT_ERROR = "Too many computer requests. Try again later.";

/** The organization spent this month's computer allowance; computers start again next month. */
export const COMPUTER_ALLOWANCE_USED_ERROR = "This month's computer allowance is used up.";

export const RUN_TRIGGERS = [
  "user",
  "routine",
  "resume",
  "follow_up",
  "reaction",
  "call_end",
  "spawn",
  "skill",
  "bot_message",
  "webhook",
  "messaging",
  "cloud_agent",
  "purchase",
  "created",
  "tickets",
] as const;
export const RunTriggerSchema = z.enum(RUN_TRIGGERS);
export type RunTrigger = z.infer<typeof RunTriggerSchema>;

/**
 * Whose problem a failed run is. Every kind except "output" is the user's provider account,
 * key, plan or model choice; "output" is a model that returned nothing usable.
 */
export const RUN_ERROR_KINDS = [
  "key",
  "credit",
  "spending",
  "rate",
  "auth",
  "access",
  "model",
  "context",
  "output",
] as const;
export type RunErrorKind = (typeof RUN_ERROR_KINDS)[number];

/** A limit that resets later than this is a quota to wait out, not a rate limit to retry. */
const PROVIDER_QUOTA_MIN_RESET_MS = 60 * 60_000;

/**
 * When a provider error says its exhausted limit resets, if that is over an hour away. Gateways
 * copy the response's `X-RateLimit-Reset` (an epoch in seconds or milliseconds) or `Retry-After`
 * (seconds) headers into the error body, which is all a model runtime passes on.
 */
export function providerQuotaResetAt(text: string, now = Date.now()): number | undefined {
  const epoch = text.match(/\bx-ratelimit-reset\\?"?\s*[:=]\s*\\?"?(\d{10,13})(?!\d)/i)?.[1];
  const delay = text.match(/\bretry-after\\?"?\s*[:=]\s*\\?"?(\d+)(?![\d.])/i)?.[1];
  const resetAt = epoch
    ? Number(epoch) * (epoch.length > 10 ? 1 : 1000)
    : delay
      ? now + Number(delay) * 1000
      : undefined;
  return resetAt !== undefined && resetAt - now > PROVIDER_QUOTA_MIN_RESET_MS ? resetAt : undefined;
}

export const RoutineRunSchema = z.object({
  id: Id,
  botId: Id,
  groupId: Id.nullable(),
  status: RunStatus,
  error: z.string().nullable(),
  createdAt: IsoDate,
  startedAt: IsoDate.nullable(),
  completedAt: IsoDate.nullable(),
  messageId: Id.nullable(),
});
export type RoutineRun = z.infer<typeof RoutineRunSchema>;

export const RoutineRunCursorSchema = z.object({ id: Id, createdAt: IsoDate });
export type RoutineRunCursor = z.infer<typeof RoutineRunCursorSchema>;
/** Runs per history page; the first page a screen shows is shorter. */
export const ROUTINE_HISTORY_PAGE_SIZE = 20;
export const ROUTINE_HISTORY_FIRST_PAGE_SIZE = 5;
export const RoutineHistorySchema = z.object({
  runs: z.array(RoutineRunSchema),
  nextCursor: RoutineRunCursorSchema.nullable(),
});
export type RoutineHistory = z.infer<typeof RoutineHistorySchema>;

/** Token and tool usage of one run, summed across its model calls. */
export const RunUsageSchema = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  cacheWrite: z.number(),
  reasoning: z.number(),
  total: z.number(),
  /** Model calls (agent steps) and tool calls made during the run. */
  calls: z.number(),
  toolCalls: z.number(),
});
export type RunUsage = z.infer<typeof RunUsageSchema>;

/** Where a run came from, for the task board's one-line source label. */
export const RUN_ORIGINS = ["manual", "routine", "idle_review", "delegation", "background"] as const;
export const RunOriginSchema = z.enum(RUN_ORIGINS);
export type RunOrigin = z.infer<typeof RunOriginSchema>;

export const RunActivityRowSchema = z.object({
  runId: Id,
  botId: Id,
  botName: z.string(),
  groupId: Id.nullable(),
  groupName: z.string().nullable(),
  threadId: Id,
  status: RunStatus,
  trigger: RunTriggerSchema,
  notificationsEnabled: z.boolean(),
  promptSnippet: z.string(),
  agentMessage: z
    .discriminatedUnion("kind", [
      z.strictObject({
        fromBotName: z.string(),
        kind: z.enum(["update", "request"]),
        text: z.string().max(120),
      }),
      z.strictObject({ kind: z.literal("unknown") }),
    ])
    .nullable(),
  updatedAt: z.string(),
  /** When the run record was created (its start) and when it reached a terminal state. */
  startedAt: z.string().nullable().optional(),
  completedAt: z.string().nullable().optional(),
  /** One-line outcome: the last reply excerpt, or null while there is none. */
  summary: z.string().nullable().optional(),
  /** Failure reason when the task failed. */
  error: z.string().nullable().optional(),
  origin: RunOriginSchema.optional(),
  /** Routine name for routine-triggered runs. */
  routineName: z.string().nullable().optional(),
  /** Names of files the run delivered. */
  artifacts: z.array(z.string()).optional(),
  usage: RunUsageSchema.nullable().optional(),
  /** Whether the board can retry this failed run in place. */
  retryable: z.boolean().optional(),
});
export type RunActivityRow = z.infer<typeof RunActivityRowSchema>;

export const RunsListOutputSchema = z.object({
  runs: z.array(RunActivityRowSchema),
});
export type RunsListOutput = z.infer<typeof RunsListOutputSchema>;

/** What one scheduled item runs on. Idle review has no clock; it waits for the system to be idle. */
export const RoutineOverviewScheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cron"), expr: z.string(), tz: z.string() }),
  z.object({ kind: z.literal("at"), at: z.string() }),
  z.object({ kind: z.literal("every"), everyMs: z.number() }),
  z.object({
    kind: z.literal("idle"),
    idleThresholdMinutes: z.number(),
    minGapHours: z.number(),
  }),
]);
export type RoutineOverviewSchedule = z.infer<typeof RoutineOverviewScheduleSchema>;

export const RoutineLastOutcomeSchema = z.object({
  outcome: z.enum(["completed", "failed", "cancelled"]),
  at: z.number(),
  startedAt: z.number().nullable(),
  completedAt: z.number().nullable(),
  error: z.string().nullable(),
  summary: z.string().nullable(),
  usage: RunUsageSchema.nullable(),
});
export type RoutineLastOutcome = z.infer<typeof RoutineLastOutcomeSchema>;

export const RoutineOverviewEntrySchema = z.object({
  id: z.string(),
  kind: z.enum(["routine", "idle-review"]),
  botId: z.string(),
  botName: z.string(),
  name: z.string(),
  /** "system" is built in and maintained by the product; "user" was created by the user. */
  source: z.enum(["system", "user"]),
  builtinKind: z.string().nullable(),
  enabled: z.boolean(),
  running: z.boolean(),
  /** False when the product does not allow toggling it from the board (e.g. a managed audit). */
  toggleable: z.boolean(),
  schedule: RoutineOverviewScheduleSchema,
  nextRunAt: z.number().nullable(),
  lastRunAt: z.number().nullable(),
  last: RoutineLastOutcomeSchema.nullable(),
  disabledReason: z.string().nullable(),
});
export type RoutineOverviewEntry = z.infer<typeof RoutineOverviewEntrySchema>;

export const RoutinesOverviewOutputSchema = z.object({
  routines: z.array(RoutineOverviewEntrySchema),
});
export type RoutinesOverviewOutput = z.infer<typeof RoutinesOverviewOutputSchema>;
