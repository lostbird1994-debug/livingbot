import type { GatewayRequests } from "./contracts.ts";
import { validateAgentId } from "./config.ts";
import {
  CHINA_WORKDAY_CRON_PREFIX,
  isChinaWorkdayCron,
  nextChinaWorkdayRun,
} from "../../core/src/china-workdays.ts";

export type RoutineSchedule =
  | { kind: "at"; at: string }
  | { kind: "every"; everyMs: number }
  | { kind: "cron"; expr: string; tz: string };
export type RoutineDefinition = {
  declarationKey: string; agentId: string; sessionKey: string;
  name: string; message: string; schedule: RoutineSchedule;
  /** Wait for the agent to be idle instead of consuming an occurrence while a turn is running. */
  idleOnly?: boolean;
};
export type RoutineEdit = Pick<RoutineDefinition, "name" | "message" | "schedule"> & {
  idleOnly?: boolean;
  /** Arm or pause a schedule the kernel stores as a single re-armed occurrence. */
  enabled?: boolean;
  /** Clear a previously stored "China workdays" marker when the schedule is no longer one. */
  clearWorkday?: true;
};
export type NativeRoutine = Omit<RoutineDefinition, "declarationKey"> & {
  declarationKey?: string;
  id: string; enabled: boolean; revision: string;
  nextRunAt?: number; lastRunAt?: number; runningAt?: number; disabledReason?: string;
  /** A "China workdays" schedule armed as a one-shot: the instant the kernel will fire. */
  armedAt?: number;
  /** The armed occurrence already ran; the next workday still has to be armed. */
  pendingRearm?: true;
};
export type RoutineOutcome = {
  occurrenceKey: string; runId?: string; occurrenceId?: string; jobId: string; timestamp: number; startedAt?: number;
  status: "ok" | "error" | "skipped" | "unknown"; completion?: "succeeded" | "failed" | "unknown";
  summary?: string; error?: string; delivery: "delivered" | "not-delivered" | "unknown" | "not-requested";
  sessionKey?: string; sessionId?: string;
};
export interface RoutineProvider {
  list(agentId: string): Promise<NativeRoutine[]>;
  /**
   * Schedules of this agent that the panel could run but cannot adopt yet, because they are
   * not bound to one of its conversations. Rebinding them is what makes `list` return them.
   */
  listUnbound?(agentId: string): Promise<{ id: string; revision: string; schedule?: RoutineSchedule }[]>;
  rebind?(id: string, revision: string, sessionKey: string, schedule?: RoutineSchedule): Promise<void>;
  create(definition: RoutineDefinition): Promise<NativeRoutine>;
  get(id: string): Promise<NativeRoutine>;
  setEnabled(id: string, revision: string, enabled: boolean): Promise<NativeRoutine>;
  update(id: string, revision: string, changes: RoutineEdit): Promise<NativeRoutine>;
  history(id: string, offset?: number): Promise<{ entries: RoutineOutcome[]; hasMore: boolean }>;
  /** Delete the native schedule; its past runs stay in the history. */
  remove(id: string, revision: string): Promise<void>;
  /** Run the schedule once, now, without changing its next occurrence. */
  runNow(id: string): Promise<{ runId: string | null }>;
}
/** Pinned native cron uses this stable ID for its committed conversation result. */
export function routineExecutionId(jobId: string, startedAt: number): string {
  if (!jobId || !Number.isSafeInteger(startedAt) || startedAt < 0) throw new Error("Invalid native occurrence identity");
  return `cron:${jobId}:${startedAt}`;
}
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Invalid native automation response");
  return value;
}
function timestamp(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
export function routineSchedule(value: unknown): RoutineSchedule {
  const schedule = object(value);
  if (schedule.kind === "at") {
    if (typeof schedule.at !== "string" || !/^\d{4}-\d\d-\d\dT/.test(schedule.at) ||
      !Number.isFinite(Date.parse(schedule.at))) throw new Error("Choose a valid date and time");
    return { kind: "at", at: new Date(schedule.at).toISOString() };
  }
  if (schedule.kind === "every" && typeof schedule.everyMs === "number" &&
    Number.isSafeInteger(schedule.everyMs) && schedule.everyMs >= 60_000 && schedule.everyMs <= 365 * 86_400_000) {
    return { kind: "every", everyMs: schedule.everyMs };
  }
  if (schedule.kind === "cron" && typeof schedule.expr === "string" &&
    schedule.expr.trim().length > 0 && schedule.expr.length <= 256 && typeof schedule.tz === "string") {
    try { new Intl.DateTimeFormat("en", { timeZone: schedule.tz }); } catch { throw new Error("Choose a valid time zone"); }
    return { kind: "cron", expr: schedule.expr.trim(), tz: schedule.tz };
  }
  throw new Error("Choose a valid schedule");
}
function job(value: unknown): NativeRoutine {
  const raw = object(value);
  const record = object(raw.job ?? raw);
  const payload = object(record.payload);
  const state = object(record.state);
  if (payload.kind !== "agentTurn" || typeof record.enabled !== "boolean") throw new Error("Unsupported native automation");
  if (record.sessionTarget !== `session:${record.sessionKey}` && record.sessionTarget !== "current")
    throw new Error("Schedule execution session differs from its destination");
  const delivery = object(record.delivery);
  if (delivery.mode !== "none" && !(delivery.mode === "announce" && !delivery.channel && !delivery.to))
    throw new Error("Schedule delivery differs from its conversation-only definition");
  const agentId = text(record.agentId);
  validateAgentId(agentId);
  const nativeSchedule = routineSchedule(record.schedule);
  // A "China workdays" schedule is kept by the kernel as a single `at` occurrence plus a
  // description marker; read it back as the recurring schedule the product understands.
  const storedWorkday = parseChinaWorkdayMarker(record.description);
  const workday = storedWorkday && nativeSchedule.kind === "at"
    ? { ...storedWorkday, armedAt: Date.parse(nativeSchedule.at) }
    : undefined;
  const lastRunAt = timestamp(state.lastRunAtMs);
  const armedAt = workday?.armedAt;
  const pendingRearm = workday !== undefined && armedAt !== undefined && lastRunAt !== undefined && armedAt <= lastRunAt;
  return {
    id: text(record.id), ...(record.declarationKey ? { declarationKey: text(record.declarationKey) } : {}), agentId,
    sessionKey: text(record.sessionKey), name: text(record.name), message: text(payload.message),
    schedule: workday
      ? { kind: "cron", expr: `${CHINA_WORKDAY_CRON_PREFIX} ${workday.expr}`, tz: workday.tz }
      : nativeSchedule,
    enabled: record.enabled, revision: text(record.configRevision),
    ...(record.idleOnly === true ? { idleOnly: true } : {}),
    ...(workday ? { armedAt, ...(pendingRearm ? { pendingRearm: true as const } : {}) } : {}),
    nextRunAt: timestamp(state.nextRunAtMs), lastRunAt,
    runningAt: timestamp(state.runningAtMs),
    ...(typeof object(state.autoDisabled).reason === "string" ? { disabledReason: String(object(state.autoDisabled).reason) } : {}),
  };
}

type ChinaWorkday = { expr: string; tz: string };
const CHINA_WORKDAY_MARKER = "livingbot:cn-workday:";
const CHINA_WORKDAY_PREFIX = `${CHINA_WORKDAY_CRON_PREFIX} `;

/** How the kernel runs a "China workdays" schedule: one `at` occurrence for the next workday time. */
function chinaWorkday(schedule: RoutineSchedule): ChinaWorkday | undefined {
  if (schedule.kind !== "cron" || !isChinaWorkdayCron(schedule.expr)) return undefined;
  return { expr: schedule.expr.trim().slice(CHINA_WORKDAY_PREFIX.length).trim(), tz: schedule.tz };
}

function chinaWorkdayMarker(workday: ChinaWorkday): string {
  return `${CHINA_WORKDAY_MARKER}${workday.expr}|${workday.tz}`;
}

function parseChinaWorkdayMarker(value: unknown): ChinaWorkday | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith(CHINA_WORKDAY_MARKER)) return undefined;
  const body = trimmed.slice(CHINA_WORKDAY_MARKER.length);
  const split = body.lastIndexOf("|");
  if (split <= 0) return undefined;
  const expr = body.slice(0, split).trim();
  const tz = body.slice(split + 1).trim();
  if (!tz || !expr) return undefined;
  const stored = expr.startsWith(CHINA_WORKDAY_CRON_PREFIX) ? expr.slice(CHINA_WORKDAY_PREFIX.length).trim() : expr;
  return isChinaWorkdayCron(`${CHINA_WORKDAY_PREFIX}${stored}`) ? { expr: stored, tz } : undefined;
}

function kernelSchedule(workday: ChinaWorkday): { kind: "at"; at: string } {
  return { kind: "at", at: nextChinaWorkdayRun(`${CHINA_WORKDAY_PREFIX}${workday.expr}`, workday.tz).toISOString() };
}

/** Native cron owns timers, catch-up, execution and delivery. This adapter only controls it. */
export class OpenClawRoutines implements RoutineProvider {
  private readonly gateway: GatewayRequests;
  constructor(gateway: GatewayRequests) { this.gateway = gateway; }

  async list(agentId: string): Promise<NativeRoutine[]> {
    validateAgentId(agentId);
    const result: NativeRoutine[] = [];
    for (let offset = 0;;) {
      const page = object(await this.gateway.request("cron.list", {
        agentId, includeDisabled: true, includeDeliveryPreviews: false, limit: 100, offset,
      }));
      if (!Array.isArray(page.jobs)) throw new Error("Invalid native schedule inventory");
      for (const value of page.jobs) {
        const record = object(value);
        // System maintenance and detached jobs do not belong to a product conversation.
        if (record.agentId !== agentId || object(record.payload).kind !== "agentTurn" ||
          !(record.sessionTarget === "current" || record.sessionTarget === `session:${record.sessionKey}`)) continue;
        // One malformed schedule must not take the whole inventory — and the panel — down.
        try { result.push(job(record)); } catch { continue; }
      }
      if (page.hasMore !== true) return result;
      if (!page.jobs.length) throw new Error("Native schedule inventory did not advance");
      offset += page.jobs.length;
    }
  }

  /**
   * Agent turns this agent scheduled without binding them to a conversation. The panel can run
   * them, but has no way to adopt them until `rebind` gives them a destination.
   */
  async listUnbound(agentId: string): Promise<{ id: string; revision: string; schedule?: RoutineSchedule }[]> {
    validateAgentId(agentId);
    const result: { id: string; revision: string; schedule?: RoutineSchedule }[] = [];
    for (let offset = 0;;) {
      const page = object(await this.gateway.request("cron.list", {
        agentId, includeDisabled: true, includeDeliveryPreviews: false, limit: 100, offset,
      }));
      if (!Array.isArray(page.jobs)) throw new Error("Invalid native schedule inventory");
      for (const value of page.jobs) {
        const record = object(value);
        if (record.agentId !== agentId || object(record.payload).kind !== "agentTurn") continue;
        if (record.sessionTarget === "current" || record.sessionTarget === `session:${record.sessionKey}`) continue;
        // A destination the panel cannot reproduce is not ours to take over.
        const delivery = object(record.delivery);
        if (delivery.mode !== "none" && !(delivery.mode === "announce" && !delivery.channel && !delivery.to)) continue;
        if (typeof record.id !== "string" || typeof record.configRevision !== "string") continue;
        // A cron without a zone cannot be read back as a product schedule; the machine's zone is
        // what the person who asked for "每天 7 点" means.
        const schedule = object(record.schedule);
        const missingZone = schedule.kind === "cron" && typeof schedule.expr === "string" && typeof schedule.tz !== "string";
        result.push({
          id: record.id, revision: record.configRevision,
          ...(missingZone
            ? { schedule: { kind: "cron" as const, expr: String(schedule.expr), tz: Intl.DateTimeFormat().resolvedOptions().timeZone } }
            : {}),
        });
      }
      if (page.hasMore !== true) return result;
      if (!page.jobs.length) throw new Error("Native schedule inventory did not advance");
      offset += page.jobs.length;
    }
  }

  /** Point a detached schedule at an existing conversation so the panel can adopt it. */
  async rebind(id: string, revision: string, sessionKey: string, schedule?: RoutineSchedule): Promise<void> {
    if (!sessionKey) throw new Error("Choose the conversation this schedule runs in");
    await this.gateway.request("cron.update", {
      id, expectedConfigRevision: revision,
      patch: { sessionTarget: `session:${sessionKey}`, sessionKey, ...(schedule ? { schedule } : {}) },
    });
  }

  async create(definition: RoutineDefinition): Promise<NativeRoutine> {
    validateAgentId(definition.agentId);
    const schedule = routineSchedule(definition.schedule);
    const workday = chinaWorkday(schedule);
    await this.gateway.request("sessions.create", {
      agentId: definition.agentId, key: definition.sessionKey,
      idempotencyKey: `livingbot-session:${definition.sessionKey}`,
    });
    for (let offset = 0;;) {
      const page = object(await this.gateway.request("cron.list", {
        sessionKey: definition.sessionKey, sessionAgentId: definition.agentId, includeDisabled: true,
        limit: 100, offset,
      }));
      if (!Array.isArray(page.jobs)) throw new Error("Invalid native schedule inventory");
      const existing = page.jobs.find((value) => object(value).declarationKey === definition.declarationKey);
      if (existing) {
        const selected = job(existing);
        if (selected.agentId !== definition.agentId || selected.sessionKey !== definition.sessionKey ||
          selected.name !== definition.name || selected.message !== definition.message ||
          JSON.stringify(selected.schedule) !== JSON.stringify(schedule)) throw new Error("The saved schedule differs from this request");
        // A job created before the idle rule shipped keeps its content and gets the rule added.
        if (definition.idleOnly === true && selected.idleOnly !== true) {
          return job(await this.gateway.request("cron.update", {
            id: selected.id, expectedConfigRevision: selected.revision, patch: { idleOnly: true },
          }));
        }
        return selected;
      }
      if (page.hasMore !== true) break;
      if (!page.jobs.length) throw new Error("Native schedule inventory did not advance");
      offset += page.jobs.length;
    }
    const { message, ...attributes } = definition;
    return job(await this.gateway.request("cron.add", {
      ...attributes, schedule: workday ? kernelSchedule(workday) : schedule, enabled: true, deleteAfterRun: false,
      ...(workday ? { description: chinaWorkdayMarker(workday) } : {}),
      // A direct operator-created detached job does not inherit session MCP
      // denials. Execute in the actual destination session so its current
      // native policy, workspace and conversation are authoritative.
      sessionTarget: `session:${definition.sessionKey}`, wakeMode: "now",
      payload: { kind: "agentTurn", message },
      // The persistent session owns its final result. Native cron commits it
      // there; an announce would request an additional external delivery.
      delivery: { mode: "none" },
    }));
  }
  async get(id: string): Promise<NativeRoutine> { return job(await this.gateway.request("cron.get", { id })); }
  async setEnabled(id: string, revision: string, enabled: boolean): Promise<NativeRoutine> {
    if (typeof enabled !== "boolean") throw new Error("Choose whether this schedule is enabled");
    return job(await this.gateway.request("cron.update", { id, expectedConfigRevision: revision, patch: { enabled } }));
  }
  async update(id: string, revision: string, changes: RoutineEdit): Promise<NativeRoutine> {
    const schedule = routineSchedule(changes.schedule);
    const workday = chinaWorkday(schedule);
    return job(await this.gateway.request("cron.update", {
      id, expectedConfigRevision: revision, patch: {
        name: text(changes.name),
        // A China workday schedule is armed as the next workday occurrence; the marker in
        // `description` keeps the recurring schedule the product stores.
        schedule: workday ? kernelSchedule(workday) : schedule,
        ...(workday
          ? { description: chinaWorkdayMarker(workday), deleteAfterRun: false }
          : changes.clearWorkday
            ? { description: "" }
            : {}),
        payload: { kind: "agentTurn", message: text(changes.message) },
        ...(typeof changes.idleOnly === "boolean" ? { idleOnly: changes.idleOnly } : {}),
        ...(typeof changes.enabled === "boolean" ? { enabled: changes.enabled } : {}),
      },
    }));
  }
  async history(id: string, offset = 0): Promise<{ entries: RoutineOutcome[]; hasMore: boolean }> {    const page = object(await this.gateway.request("cron.runs", { id, limit: 100, offset, view: "summary", sortDir: "asc" }));
    if (!Array.isArray(page.entries) || page.entries.length > 100) throw new Error("Invalid native automation history");
    return {
      entries: page.entries.map((value) => {
        const entry = object(value);
        const status = entry.status ?? "unknown";
        const delivery = entry.deliveryStatus ?? "unknown";
        const occurredAt = timestamp(entry.ts);
        const startedAt = timestamp(entry.runAtMs);
        const runId = typeof entry.runId === "string" && entry.runId.trim() ? entry.runId : undefined;
        if (entry.jobId !== id || occurredAt === undefined || !["ok", "error", "skipped", "unknown"].includes(String(status)) ||
          !["delivered", "not-delivered", "unknown", "not-requested"].includes(String(delivery))) {
          throw new Error("Native automation result ownership mismatch");
        }
        return {
          occurrenceKey: runId ? `run:${runId}` : `time:${startedAt ?? occurredAt}`,
          ...(startedAt !== undefined ? { occurrenceId: routineExecutionId(id, startedAt) } : {}),
          ...(runId ? { runId } : {}), jobId: id, timestamp: occurredAt,
          startedAt, status: status as RoutineOutcome["status"],
          ...(["succeeded", "failed", "unknown"].includes(String(entry.completionStatus))
            ? { completion: entry.completionStatus as RoutineOutcome["completion"] } : {}),
          ...(typeof entry.summary === "string" ? { summary: entry.summary } : {}),
          ...(typeof entry.error === "string" ? { error: entry.error } : {}),
          delivery: delivery as RoutineOutcome["delivery"],
          ...(typeof entry.sessionKey === "string" ? { sessionKey: entry.sessionKey } : {}),
          ...(typeof entry.sessionId === "string" ? { sessionId: entry.sessionId } : {}),
        };
      }),
      hasMore: page.hasMore === true,
    };
  }

  async remove(id: string, revision: string): Promise<void> {
    // Deletion is revision-bound: a stale dialog cannot delete a schedule that
    // changed since it was read.
    await this.gateway.request("cron.remove", { id, expectedConfigRevision: revision });
  }

  async runNow(id: string): Promise<{ runId: string | null }> {
    const result = object(await this.gateway.request("cron.run", { id }));
    const runId = typeof result.runId === "string" && result.runId.trim() ? result.runId : null;
    return { runId };
  }
}
