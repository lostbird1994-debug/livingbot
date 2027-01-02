import { createHash, randomUUID } from "node:crypto";
import { isChinaWorkdayCron, nextChinaWorkdayRun } from "../../core/src/china-workdays.ts";
import type { RuntimeObservation } from "../../kernel-runtime/src/contracts.ts";
import { routineExecutionId, routineSchedule } from "../../kernel-runtime/src/routines.ts";
import type { NativeRoutine, RoutineEdit, RoutineOutcome, RoutineProvider, RoutineSchedule } from "../../kernel-runtime/src/routines.ts";
import type { Bot, Conversation, Message, Run, Task } from "./contracts.ts";
import {
  BOT_HEALTH_CRON,
  BOT_HEALTH_KIND,
  BOT_HEALTH_NAME,
  BOT_HEALTH_PROMPT,
} from "./bot-health-policy.ts";
import {
  advanceDailyReviewCursor,
  buildDailyReviewBatch,
  DAILY_REVIEW_CRON,
  DAILY_REVIEW_KIND,
  DAILY_REVIEW_NAME,
  DAILY_REVIEW_PROMPT,
  dailyReviewRoutineId,
} from "./daily-review.ts";
import {
  MEMORY_ORGANIZATION_CRON,
  MEMORY_ORGANIZATION_KIND,
  MEMORY_ORGANIZATION_NAME,
  MEMORY_ORGANIZATION_PROMPT,
  memoryOrganizationRoutineId,
  WORKSPACE_ORGANIZATION_CRON,
  WORKSPACE_ORGANIZATION_KIND,
  WORKSPACE_ORGANIZATION_NAME,
  WORKSPACE_ORGANIZATION_PROMPT,
  workspaceOrganizationRoutineId,
} from "./daily-maintenance.ts";
import type { WorkbenchStore } from "./store.ts";

type BuiltinKind =
  | typeof DAILY_REVIEW_KIND
  | typeof BOT_HEALTH_KIND
  | typeof MEMORY_ORGANIZATION_KIND
  | typeof WORKSPACE_ORGANIZATION_KIND;

type ScheduledBuiltin = {
  id: string;
  kind: BuiltinKind;
  name: string;
  cron: string;
  prompt: string;
  /** The first line of the canonical brief, used to adopt an older manual schedule. */
  promptStart: string;
};

export type RoutineInput = {
  id: string; botId: string; conversationId: string; name: string; message: string; schedule: RoutineSchedule;
  /** System-defined work the product maintains; the user only controls its settings. */
  builtinKind?: BuiltinKind;
  /** Independent hidden execution session; report is still delivered to conversationId. */
  executionConversationId?: string;
};
export type Routine = RoutineInput & {
  state: "pending" | "ready" | "unavailable" | "removed";
  createdAt: number; updatedAt: number; nativeId?: string; revision?: string;
  enabled: boolean; nextRunAt?: number; lastRunAt?: number; runningAt?: number;
  /** Native schedule waits for the agent to be idle instead of consuming an occurrence while busy. */
  idleOnly?: boolean;
  /** Set when the schedule was removed; receipts stay readable. */
  removedAt?: number;
  error?: string; disabledReason?: string;
  /** An existing kernel job discovered in its owning product conversation. */
  nativeOrigin?: true;
};
export type RoutineReceipt = RoutineOutcome & { id: string; routineId: string; botId: string; conversationId: string };
export type NativeScheduledRun = {
  trigger: "cron"; jobId: string; runId: string; sessionId: string; agentId: string; sessionKey: string;
};

function content(input: RoutineEdit): RoutineEdit {
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 200 ||
    typeof input.message !== "string" || !input.message.trim() || input.message.length > 16_000) {
    throw new Error("Enter a name and task for the schedule");
  }
  return {
    name: input.name.trim(), message: input.message.trim(), schedule: routineSchedule(input.schedule),
    ...(typeof input.idleOnly === "boolean" ? { idleOnly: input.idleOnly } : {}),
  };
}
/** The kernel's write limiter names the wait in its error; honour it before retrying. */
function rateLimitWait(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  if (!/rate limit/i.test(message)) return 0;
  const seconds = /retry after (\d+)\s*s/i.exec(message);
  const wait = seconds ? Number(seconds[1]) * 1_000 : 60_000;
  return Math.min(Math.max(wait + 1_000, 2_000), 90_000);
}

function sameContent(left: RoutineEdit, right: RoutineEdit): boolean {
  return left.name === right.name && left.message === right.message &&
    JSON.stringify(left.schedule) === JSON.stringify(right.schedule) &&
    (typeof right.idleOnly !== "boolean" || (left.idleOnly === true) === right.idleOnly);
}
/** An idle-only schedule the kernel retried while its Bot was busy; the occurrence was not consumed. */
function deferredAdmission(entry: RoutineOutcome): boolean {
  return entry.status === "skipped" && typeof entry.error === "string" &&
    entry.error.includes("admission deferred");
}
function localTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** A Bot that still has an active turn cannot admit an idle-only schedule; the kernel would skip it. */
const activeTaskStatuses = new Set<Task["status"]>(["queued", "running", "waiting", "stopping"]);
const deferredRetryMs = 2_000;
const deferredWaitMs = 10 * 60_000;

/** Product journal for native schedules. No application timer dispatches work. */
export class Routines {
  private readonly store: WorkbenchStore;
  private readonly provider: RoutineProvider;
  private readonly onRefreshed?: (id: string) => Promise<void>;
  private readonly changing = new Map<string, Promise<Routine>>();
  private readonly refreshing = new Map<string, Promise<void>>();
  private readonly refreshAgain = new Set<string>();
  /** Manual runs of idle-only schedules waiting for the Bot's current turn to finish. */
  private readonly waitingRuns = new Map<string, ReturnType<typeof setTimeout>>();
  private detached = false;
  constructor(store: WorkbenchStore, provider: RoutineProvider, onRefreshed?: (id: string) => Promise<void>) {
    this.store = store; this.provider = provider; this.onRefreshed = onRefreshed;
  }
  detach(): void {
    this.detached = true;
    for (const timer of this.waitingRuns.values()) clearTimeout(timer);
    this.waitingRuns.clear();
  }
  list(): Routine[] { return this.store.list<Routine>("routines", -1); }
  receipts(id: string): RoutineReceipt[] {
    this.get(id);
    return this.store.find<RoutineReceipt>("routineReceipts", "routineId", id);
  }
  get(id: string): Routine {
    const result = this.store.get<Routine>("routines", id);
    if (!result) throw new Error("Unknown scheduled work");
    return result;
  }
  /** Only the authenticated, host-bound prompt hook may call this method. */
  async adoptRun(input: NativeScheduledRun, generation: number, assertCurrent: () => void): Promise<Task | undefined> {
    if (input.trigger !== "cron" || [input.jobId, input.runId, input.sessionId, input.agentId, input.sessionKey]
      .some((value) => typeof value !== "string" || !value.trim() || value.length > 4096)) {
      throw new Error("Invalid native scheduled run");
    }
    if (this.detached) throw new Error("The application closed before binding scheduled work");
    let routine = this.list().find((item) => item.nativeId === input.jobId);
    if (!routine) {
      await this.discover(input.agentId);
      assertCurrent();
      routine = this.list().find((item) => item.nativeId === input.jobId);
    }
    // Other kernel schedules, such as memory maintenance, are not product tasks.
    if (!routine) return undefined;
    this.store.engineSessionKey(routine.executionConversationId ?? routine.conversationId, routine.botId);
    if (this.changing.has(routine.id)) throw new Error("Schedule configuration is being changed");
    const expected = this.definition(routine);
    if (expected.agentId !== input.agentId || expected.sessionKey !== input.sessionKey) {
      throw new Error("Scheduled run ownership differs from its destination");
    }
    const native = await this.provider.get(input.jobId);
    assertCurrent();
    const latest = this.get(routine.id);
    if (this.changing.has(routine.id) || latest.revision !== routine.revision || latest.enabled !== routine.enabled) {
      throw new Error("Schedule configuration changed during run binding");
    }
    this.accept(this.get(routine.id), native);
    if (!native.enabled || native.runningAt === undefined) throw new Error("Native scheduled work is not active");
    return this.store.transaction(() => {
      this.store.engineSessionKey(routine.executionConversationId ?? routine.conversationId, routine.botId);
      const current = this.get(routine.id);
      if (this.detached || !current.enabled || current.runningAt === undefined) throw new Error("Scheduled work is no longer active");
      const id = `scheduled:${createHash("sha256").update(JSON.stringify([input.jobId, input.runId])).digest("hex")}`;
      const occurrenceId = routineExecutionId(input.jobId, current.runningAt);
      const existing = this.store.get<Task>("tasks", id);
      const run = this.store.get<Run>("runs", input.runId);
      // A kernel frame that reached this session before its schedule binding was adopted
      // as a continuation placeholder; the scheduled occurrence now owns that same native
      // run, so the placeholder yields its messages and run instead of failing the binding.
      const placeholder = run && run.taskId !== id && run.sessionKey === input.sessionKey
        ? this.store.get<Task>("tasks", run.taskId)
        : undefined;
      const yielding = placeholder?.continuation &&
        ["queued", "running", "waiting", "interrupted"].includes(placeholder.status)
        ? placeholder
        : undefined;
      if (run && (run.taskId !== id || run.sessionKey !== input.sessionKey) && !yielding) {
        throw new Error("Scheduled run identity is already owned");
      }
      if (yielding && existing) throw new Error("Scheduled run identity is already owned");
      if (existing) {
        if (existing.botId !== routine.botId || existing.conversationId !== (routine.executionConversationId ?? routine.conversationId) ||
          existing.routine?.sessionId !== input.sessionId || existing.routine.jobId !== input.jobId ||
          existing.routine.occurrenceId !== occurrenceId ||
          existing.stopRequestedAt !== undefined ||
          !["running", "waiting", "interrupted"].includes(existing.status)) {
          throw new Error("Scheduled task identity is no longer active");
        }
        if (run?.state === "interrupted") {
          this.store.put("runs", { ...run, generation, state: "running", kernelExit: undefined });
          this.store.updateTask(existing.id, "running");
        }
        return existing;
      }
      if (this.store.list<Task>("tasks", -1).some((task) => task.routine?.occurrenceId === occurrenceId)) {
        throw new Error("Scheduled occurrence already belongs to another native run");
      }
      const now = Date.now();
      // Daily review works from the last reviewed message to the newest one; the
      // boundary is fixed here so the prompt and the recorded outcome agree.
      const dailyReview = current.builtinKind === DAILY_REVIEW_KIND
        ? buildDailyReviewBatch(this.store, current)
        : undefined;
      const task: Task = {
        id, botId: routine.botId, conversationId: routine.executionConversationId ?? routine.conversationId,
        reportConversationId: routine.conversationId, title: current.name, status: "running",
        ...(routine.executionConversationId ? { backgroundTask: { originConversationId: routine.conversationId, source: "routine" as const } } : {}),
        turnSeq: yielding?.turnSeq ?? this.store.nextTurnSeq(routine.executionConversationId ?? routine.conversationId),
        createdAt: yielding?.createdAt ?? now, updatedAt: now,
        routine: { id: routine.id, jobId: input.jobId, sessionId: input.sessionId, occurrenceId, runId: input.runId },
        ...(dailyReview ? { dailyReview } : {}),
      };
      if (yielding && run) {
        for (const message of this.store.find<Message>("messages", "taskId", yielding.id)) {
          this.store.put("messages", { ...message, taskId: id });
        }
        this.store.remove("tasks", yielding.id, { reason: "scheduled-takeover" });
        this.store.put("tasks", task);
        this.store.put<Run>("runs", {
          ...run, taskId: id, generation,
          state: run.state === "interrupted" ? "running" : run.state,
          kernelExit: undefined,
        });
        return task;
      }
      this.store.put("tasks", task);
      this.store.put<Run>("runs", {
        id: input.runId, taskId: id, sessionKey: input.sessionKey, generation,
        state: "running", lastSequence: -1, createdAt: now,
      });
      return task;
    });
  }
  create(input: RoutineInput): Promise<Routine> {
    if (!input || typeof input.id !== "string" || input.id.length < 1 || input.id.length > 200) {
      throw new Error("Enter a name and task for the schedule");
    }
    this.store.engineSessionKey(input.conversationId, input.botId);
    const builtinExecution = input.builtinKind && !input.executionConversationId
      ? this.executionConversation(this.store.get<Conversation>("conversations", input.conversationId)!, input.id)
      : undefined;
    const normalized: RoutineInput = {
      id: input.id, botId: input.botId, conversationId: input.conversationId,
      ...((input.executionConversationId ?? builtinExecution?.id) ? { executionConversationId: input.executionConversationId ?? builtinExecution!.id } : {}),
      ...(input.builtinKind ? { builtinKind: input.builtinKind } : {}),
      ...content(input),
    };
    const previous = this.store.get<Routine>("routines", input.id);
    if (previous && JSON.stringify(this.definition(previous)) !== JSON.stringify(this.definition(normalized))) {
      throw new Error("Schedule identity conflicts with the original request");
    }
    const working = this.changing.get(input.id);
    if (working) return working;
    if (previous?.nativeId) return Promise.resolve(previous);
    if (!previous) {
      if (normalized.schedule.kind === "at" && Date.parse(normalized.schedule.at) <= Date.now()) throw new Error("Choose a future date");
      this.store.put<Routine>("routines", {
        ...normalized, state: "pending", enabled: true, createdAt: Date.now(), updatedAt: Date.now(),
      });
    }
    const work = this.install(this.get(input.id)).finally(() => this.changing.delete(input.id));
    this.changing.set(input.id, work);
    return work;
  }
  private declarationKey(id: string): string {
    return `livingbot:${createHash("sha256").update(id).digest("hex")}`;
  }
  private definition(input: RoutineInput) {
    const agentId = this.store.get<Bot>("bots", input.botId)?.agentId;
    if (!agentId) throw new Error("Unknown Bot");
    return {
      declarationKey: this.declarationKey(input.id), agentId,
      // Identity checks and disabling must remain possible after archival.
      sessionKey: this.store.engineSessionKey(input.executionConversationId ?? input.conversationId, input.botId, { allowArchived: true }),
      name: input.name, message: input.message, schedule: input.schedule,
      // Newly created built-in work runs independently of the originating conversation.
      ...(input.builtinKind ? { idleOnly: false } : {}),
    };
  }
  private accept(routine: Routine, native: NativeRoutine, enabled?: boolean): Routine {
    if (this.detached) throw new Error("The application closed before confirming the schedule");
    const expected = this.definition(routine);
    if ((!routine.nativeOrigin && native.declarationKey !== expected.declarationKey) || native.agentId !== expected.agentId ||
      native.sessionKey !== expected.sessionKey || routine.nativeId && native.id !== routine.nativeId) {
      throw new Error("Native schedule ownership changed");
    }
    const chinaWorkday = this.isChinaWorkdaySchedule(native.schedule);
    const { idleOnly: _previousIdleOnly, ...rest } = routine;
    const next: Routine = {
      ...rest, name: native.name, message: native.message, schedule: native.schedule,
      ...(typeof native.idleOnly === "boolean" ? { idleOnly: native.idleOnly } : {}),
      nativeId: native.id, revision: native.revision,
      // A "China workdays" schedule is armed one occurrence at a time; right after a run the
      // kernel briefly reports it disabled. The product's own on/off choice stays authoritative.
      enabled: chinaWorkday ? (enabled ?? routine.enabled) : native.enabled,
      state: "ready",
      nextRunAt: native.nextRunAt, lastRunAt: native.lastRunAt, runningAt: native.runningAt,
      disabledReason: native.disabledReason, error: undefined,
    };
    if (JSON.stringify(next) === JSON.stringify(routine)) return routine;
    return this.store.put<Routine>("routines", { ...next, updatedAt: Date.now() });
  }
  private isChinaWorkdaySchedule(schedule: Routine["schedule"]): boolean {
    return schedule.kind === "cron" && isChinaWorkdayCron(schedule.expr);
  }
  /**
   * "China workdays" schedules run as a chain of one-shot occurrences. When the kernel has
   * fired the armed one, or when the statutory calendar moved the next workday, arm the next.
   */
  private async armChinaWorkday(routine: Routine, native: NativeRoutine): Promise<NativeRoutine> {
    if (!routine.enabled || native.runningAt !== undefined || native.id !== routine.nativeId) return native;
    if (!this.isChinaWorkdaySchedule(native.schedule) || routine.schedule.kind !== "cron") return native;
    if (!isChinaWorkdayCron(routine.schedule.expr)) return native;
    const rearm = () =>
      this.provider.update(native.id, native.revision, {
        name: native.name, message: native.message, schedule: routine.schedule, enabled: true,
        ...(routine.idleOnly === true ? { idleOnly: true } : {}),
      });
    if (native.pendingRearm === true || !native.enabled) return rearm();
    if (native.armedAt !== undefined && native.armedAt > Date.now()) {
      const expected = nextChinaWorkdayRun(routine.schedule.expr, routine.schedule.tz).getTime();
      return expected === native.armedAt ? native : rearm();
    }
    // Enabled and due, the kernel owns the overdue occurrence; enabled with no occurrence at
    // all has nothing left to fire, so arm the next one.
    return native.nextRunAt === undefined && native.runningAt === undefined ? rearm() : native;
  }
  private async install(routine: Routine): Promise<Routine> {
    try {
      this.store.engineSessionKey(routine.executionConversationId ?? routine.conversationId, routine.botId);
      return this.accept(routine, await this.provider.create(this.definition(routine)));
    }
    catch (error) {
      if (!this.detached) this.store.put("routines", { ...routine, error: String(error), updatedAt: Date.now() });
      throw error;
    }
  }
  async setEnabled(id: string, enabled: boolean, revision: string): Promise<Routine> {
    if (typeof enabled !== "boolean") throw new Error("Choose whether this schedule is enabled");
    if (this.changing.has(id)) throw new Error("This schedule is still being confirmed");
    const routine = this.get(id);
    if (!routine.nativeId || !routine.revision || routine.revision !== revision) throw new Error("Refresh this schedule before changing it");
    this.store.engineSessionKey(routine.conversationId, routine.botId, { allowArchived: !enabled });
    const work = (async () => {
      const native = await this.provider.get(routine.nativeId!);
      const accepted = this.accept(this.get(id), native);
      if (this.isChinaWorkdaySchedule(native.schedule)) {
        if (accepted.enabled === enabled) {
          if (!enabled) this.stopIntent(id);
          return accepted;
        }
        if (native.revision !== revision) throw new Error("The schedule changed; review it before trying again");
        if (!enabled) this.stopIntent(id);
        const next = enabled
          ? await this.provider.update(native.id, revision, {
              name: native.name, message: native.message, schedule: routine.schedule, enabled: true,
              ...(routine.idleOnly === true ? { idleOnly: true } : {}),
            })
          : await this.provider.setEnabled(native.id, revision, false);
        return this.accept(this.get(id), next, enabled);
      }
      if (native.enabled === enabled) {
        if (!enabled) this.stopIntent(id);
        return this.get(id);
      }
      if (native.revision !== revision) throw new Error("The schedule changed; review it before trying again");
      if (enabled && native.schedule.kind === "at" && native.lastRunAt !== undefined &&
        Date.parse(native.schedule.at) <= Date.now()) throw new Error("已执行的一次性安排需要选择新的时间");
      if (!enabled) this.stopIntent(id);
      return this.accept(this.get(id), await this.provider.setEnabled(routine.nativeId!, revision, enabled));
    })().finally(() => this.changing.delete(id));
    this.changing.set(id, work);
    return work;
  }
  async update(id: string, revision: string, input: RoutineEdit & { runInBackground?: boolean }): Promise<Routine> {
    const changes = content(input);
    const background = typeof input.runInBackground === "boolean" ? input.runInBackground : undefined;
    if (this.changing.has(id)) throw new Error("This schedule is still being confirmed");
    const routine = this.get(id);
    if (!routine.nativeId || !routine.revision) throw new Error("Refresh this schedule before changing it");
    this.store.engineSessionKey(routine.executionConversationId ?? routine.conversationId, routine.botId);
    const work = (async () => {
      const native = await this.provider.get(routine.nativeId!);
      const current = this.accept(this.get(id), native);
      const backgroundChanged = background !== undefined &&
        background !== (current.executionConversationId !== undefined);
      // An exact retry after a lost acknowledgment is read-only.
      if (!backgroundChanged && sameContent(native, changes)) return this.get(id);
      if (native.revision !== revision) throw new Error("The schedule changed; review it before trying again");
      if (native.runningAt !== undefined) throw new Error("请先暂停正在执行的安排");
      if (changes.schedule.kind === "at" && Date.parse(changes.schedule.at) <= Date.now() &&
        JSON.stringify(changes.schedule) !== JSON.stringify(native.schedule)) throw new Error("Choose a future date");
      if (backgroundChanged) {
        if (current.builtinKind) throw new Error("系统内置的定时事项不能切换执行方式");
        // The kernel job's session binding cannot be edited in place; rebuild it on the new session.
        const executionConversationId = background
          ? this.backgroundExecutionConversation(current)
          : undefined;
        const { executionConversationId: _previous, ...rest } = current;
        await this.provider.remove(native.id, native.revision);
        const queued = this.store.put<Routine>("routines", {
          ...rest,
          ...(executionConversationId ? { executionConversationId } : {}),
          name: changes.name, message: changes.message, schedule: changes.schedule,
          ...(typeof changes.idleOnly === "boolean" ? { idleOnly: changes.idleOnly } : {}),
          nativeId: undefined, revision: undefined, state: "pending", error: undefined, updatedAt: Date.now(),
        });
        let installed = await this.install(queued);
        // A paused schedule stays paused on its new session.
        if (!current.enabled && installed.revision && installed.nativeId) {
          installed = this.accept(this.get(id),
            await this.provider.setEnabled(installed.nativeId, installed.revision, false));
        }
        return installed;
      }
      const edit: RoutineEdit = this.isChinaWorkdaySchedule(routine.schedule) &&
        !(changes.schedule.kind === "cron" && isChinaWorkdayCron(changes.schedule.expr))
        ? { ...changes, clearWorkday: true }
        : changes;
      return this.accept(this.get(id), await this.provider.update(routine.nativeId!, revision, edit));
    })().finally(() => this.changing.delete(id));
    this.changing.set(id, work);
    return work;
  }
  /** A fresh hidden background conversation for a routine switched to independent execution. */
  private backgroundExecutionConversation(routine: Routine): string {
    const origin = this.store.get<Conversation>("conversations", routine.conversationId);
    if (!origin || origin.kind !== "private" || origin.botIds.length !== 1) {
      throw new Error("只有 Bot 的私聊定时事项可以改为独立后台执行");
    }
    const id = `background-${randomUUID()}`;
    const execution = this.store.createConversation("private", origin.botIds, `定时：${routine.name}`.slice(0, 100), id);
    this.store.put("conversations", {
      ...execution,
      backgroundTaskFor: { originConversationId: origin.id, submissionId: id },
    });
    return execution.id;
  }
  private stopIntent(id: string): void {
    this.store.transaction(() => {
      for (const task of this.store.list<Task>("tasks")) {
        if (task.routine?.id !== id || ["completed", "failed", "cancelled"].includes(task.status)) continue;
        this.store.put("tasks", {
          ...task, status: "stopping", stopRequestedAt: task.stopRequestedAt ?? Date.now(), updatedAt: Date.now(),
        });
      }
    });
  }
  async testRun(id: string, revision: string): Promise<{ runId: string | null; deferred?: true }> {
    const routine = this.get(id);
    if (!routine.nativeId || !routine.revision || routine.revision !== revision) {
      throw new Error("Refresh this schedule before running it");
    }
    if (routine.runningAt !== undefined) throw new Error("这次执行还没有结束");
    this.store.engineSessionKey(routine.executionConversationId ?? routine.conversationId, routine.botId);
    // An idle-only schedule cannot start while the Bot is answering; the kernel would skip
    // the manual run and leave a failure notice. Wait for the turn instead and then run it.
    if (routine.idleOnly === true && this.busy(routine)) {
      this.deferRun(routine.id, Date.now() + deferredWaitMs);
      return { runId: null, deferred: true };
    }
    const result = await this.provider.runNow(routine.nativeId);
    void this.refresh(id).catch(() => undefined);
    return result;
  }

  private busy(routine: Routine): boolean {
    const active = this.store.find<Task>("tasks", "conversationId", routine.executionConversationId ?? routine.conversationId)
      .some((task) => task.botId === routine.botId && activeTaskStatuses.has(task.status));
    const executionConversationId = routine.executionConversationId ?? routine.conversationId;
    return active || this.store.queueFor(executionConversationId).length > 0;
  }

  private deferRun(id: string, deadline: number): void {
    if (this.detached || this.waitingRuns.has(id)) return;
    const timer = setTimeout(() => {
      this.waitingRuns.delete(id);
      const routine = this.store.get<Routine>("routines", id);
      if (this.detached || !routine?.nativeId || routine.state === "removed" || !routine.enabled) return;
      if (this.busy(routine)) {
        if (Date.now() < deadline) this.deferRun(id, deadline);
        return;
      }
      void this.provider.runNow(routine.nativeId)
        .then(() => this.refresh(id))
        .catch((error: unknown) => {
          if (!this.detached) this.store.put("routines", { ...this.get(id), error: String(error), updatedAt: Date.now() });
        });
    }, deferredRetryMs);
    timer.unref?.();
    this.waitingRuns.set(id, timer);
  }

  /**
   * Removing a schedule deletes the native job only; its receipts stay so the history
   * the user already saw does not vanish, and the local row is marked removed.
   */
  async remove(id: string, revision: string): Promise<Routine> {
    if (this.changing.has(id)) throw new Error("This schedule is still being confirmed");
    const routine = this.get(id);
    if (!routine.nativeId || !routine.revision || routine.revision !== revision) {
      throw new Error("Refresh this schedule before removing it");
    }
    this.store.engineSessionKey(routine.executionConversationId ?? routine.conversationId, routine.botId);
    const work = (async () => {
      await this.provider.remove(routine.nativeId!, revision);
      return this.store.put<Routine>("routines", {
        ...this.get(id), enabled: false, state: "removed", nextRunAt: undefined, runningAt: undefined,
        error: undefined, removedAt: Date.now(), updatedAt: Date.now(),
      });
    })().finally(() => this.changing.delete(id));
    this.changing.set(id, work);
    return work;
  }

  /**
   * System-defined daily review. It is created for every Bot once; the user controls
   * only its enabled state and schedule through the routine settings.
   */
  private executionConversation(origin: Conversation, routineId: string): Conversation {
    const id = `routine-${createHash("sha256").update(routineId).digest("hex").slice(0, 32)}`;
    const existing = this.store.createConversation("private", [origin.botIds[0]!], `执行：${routineId}`.slice(0, 100), id);
    if (existing.routineFor && existing.routineFor !== routineId) throw new Error("Routine execution identity conflicts");
    if (!existing.routineFor) return this.store.put("conversations", { ...existing, routineFor: routineId });
    return existing;
  }

  private async isolateBuiltin(routine: Routine): Promise<Routine> {
    // Existing native schedules are user data. Startup may classify one as a built-in,
    // but changing its session binding requires an explicit migration flow.
    if (routine.nativeId) return routine;
    if (routine.executionConversationId) return routine;
    const origin = this.store.get<Conversation>("conversations", routine.conversationId);
    if (!origin) throw new Error("Routine report conversation is missing");
    const execution = this.executionConversation(origin, routine.id);
    return this.store.put<Routine>("routines", {
      ...routine, executionConversationId: execution.id, idleOnly: false, updatedAt: Date.now(),
    });
  }

  async ensureDailyReview(botId: string): Promise<void> {
    const bot = this.store.get<Bot>("bots", botId);
    if (!bot || bot.removedAt || bot.archivedAt) return;
    const id = dailyReviewRoutineId(botId);
    const rows = this.list();
    const existing =
      this.store.get<Routine>("routines", id) ??
      rows.find((row) => row.botId === botId && row.builtinKind === DAILY_REVIEW_KIND) ??
      rows.find((row) =>
        row.botId === botId && row.state !== "removed" &&
        row.name === DAILY_REVIEW_NAME && row.message.startsWith("Daily review"));
    if (existing) {
      // A removed row means the user took it out of the schedule on purpose.
      if (existing.state === "removed") return;
      let row = this.store.put<Routine>("routines", { ...existing, builtinKind: DAILY_REVIEW_KIND, updatedAt: Date.now() });
      row = await this.isolateBuiltin(row);
      if (row.nativeId) return;
      if (row.message !== DAILY_REVIEW_PROMPT)
        row = this.store.put<Routine>("routines", { ...row, message: DAILY_REVIEW_PROMPT, updatedAt: Date.now() });
      await this.install(row);
      return;
    }
    const conversation = this.store.privateConversation(botId);
    const executionConversation = this.executionConversation(conversation, id);
    await this.create({
      id, botId, conversationId: conversation.id, executionConversationId: executionConversation.id, name: DAILY_REVIEW_NAME,
      message: DAILY_REVIEW_PROMPT,
      schedule: { kind: "cron", expr: DAILY_REVIEW_CRON, tz: localTimezone() },
      builtinKind: DAILY_REVIEW_KIND,
    });
  }
  /**
   * System-defined work created once for every Bot. The user controls only whether it
   * runs and when, through the same routine settings as any schedule.
   */
  private async ensureScheduledBuiltin(botId: string, spec: ScheduledBuiltin): Promise<void> {
    const bot = this.store.get<Bot>("bots", botId);
    if (!bot || bot.removedAt || bot.archivedAt) return;
    const rows = this.list();
    const existing =
      this.store.get<Routine>("routines", spec.id) ??
      rows.find((row) => row.botId === botId && row.builtinKind === spec.kind) ??
      rows.find(
        (row) =>
          row.botId === botId &&
          row.state !== "removed" &&
          row.name === spec.name &&
          row.message.startsWith(spec.promptStart),
      );
    if (existing) {
      // A removed row means the user took it out of the schedule on purpose.
      if (existing.state === "removed") return;
      let row = this.store.put<Routine>("routines", { ...existing, builtinKind: spec.kind, updatedAt: Date.now() });
      row = await this.isolateBuiltin(row);
      if (row.nativeId) return;
      if (row.message !== spec.prompt)
        row = this.store.put<Routine>("routines", {
          ...row,
          message: spec.prompt,
          updatedAt: Date.now(),
        });
      await this.install(row);
      return;
    }
    const conversation = this.store.privateConversation(botId);
    const executionConversation = this.executionConversation(conversation, spec.id);
    await this.create({
      id: spec.id,
      botId,
      conversationId: conversation.id,
      executionConversationId: executionConversation.id,
      name: spec.name,
      message: spec.prompt,
      schedule: { kind: "cron", expr: spec.cron, tz: localTimezone() },
      builtinKind: spec.kind,
    });
  }
  /** System-defined self check. */
  async ensureBotHealth(botId: string): Promise<void> {
    return this.ensureScheduledBuiltin(botId, {
      id: `${BOT_HEALTH_KIND}:${botId}`,
      kind: BOT_HEALTH_KIND,
      name: BOT_HEALTH_NAME,
      cron: BOT_HEALTH_CRON,
      prompt: BOT_HEALTH_PROMPT,
      promptStart: "Bot 体检与维护",
    });
  }
  /** Daily memory tidy: merges duplicates and compresses the Bot's own notes. */
  async ensureMemoryOrganization(botId: string): Promise<void> {
    return this.ensureScheduledBuiltin(botId, {
      id: memoryOrganizationRoutineId(botId),
      kind: MEMORY_ORGANIZATION_KIND,
      name: MEMORY_ORGANIZATION_NAME,
      cron: MEMORY_ORGANIZATION_CRON,
      prompt: MEMORY_ORGANIZATION_PROMPT,
      promptStart: "记忆整理",
    });
  }
  /** Daily workspace tidy: moves duplicate documents and stale scripts to the Trash. */
  async ensureWorkspaceOrganization(botId: string): Promise<void> {
    return this.ensureScheduledBuiltin(botId, {
      id: workspaceOrganizationRoutineId(botId),
      kind: WORKSPACE_ORGANIZATION_KIND,
      name: WORKSPACE_ORGANIZATION_NAME,
      cron: WORKSPACE_ORGANIZATION_CRON,
      prompt: WORKSPACE_ORGANIZATION_PROMPT,
      promptStart: "工作区整理",
    });
  }
  async ensureBuiltinRoutines(): Promise<Set<string>> {
    const rejected = new Set<string>();
    const pending = this.store.list<Bot>("bots", -1)
      .filter((bot) => !bot.removedAt && !bot.archivedAt)
      .map((bot) => bot.id);
    let waiting = pending;
    let delayMs = 0;
    // A restart refuses cron updates for a moment, and the kernel rate-limits bursts of
    // control-plane writes. Both pass: retry the unconfirmed Bots, waiting as long as the
    // kernel asks when it rate-limits so the built-ins still gain their idle rule.
    for (let attempt = 0; waiting.length && attempt < 8; attempt += 1) {
      if (delayMs > 0) await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      const failed: string[] = [];
      let nextDelayMs = 2_000;
      for (let index = 0; index < waiting.length; index += 1) {
        const botId = waiting[index]!;
        try {
          await this.ensureDailyReview(botId);
          await this.ensureBotHealth(botId);
          await this.ensureMemoryOrganization(botId);
          await this.ensureWorkspaceOrganization(botId);
        } catch (error) {
          // One Bot's kernel job must not block the rest; its routine row keeps the error.
          const retryAfter = rateLimitWait(error);
          const failure = error as { code?: string; retryable?: boolean } | null;
          // Replaying unchanged invalid parameters cannot repair missing configuration.
          if (!retryAfter && failure?.code === "INVALID_REQUEST" && failure.retryable !== true) {
            for (const row of this.list()) {
              if (row.botId === botId && row.builtinKind && !row.nativeId && row.error) rejected.add(row.id);
            }
            continue;
          }
          failed.push(botId);
          if (retryAfter > 0) {
            // The kernel is refusing writes for a while; stop this pass and resume after it.
            nextDelayMs = Math.max(nextDelayMs, retryAfter);
            if (index + 1 < waiting.length) failed.push(...waiting.slice(index + 1));
            break;
          }
        }
      }
      if (!failed.length) break;
      waiting = failed;
      delayMs = nextDelayMs;
    }
    return rejected;
  }

  async reconcile(rejected?: ReadonlySet<string>): Promise<void> {
    await this.discover();
    // A schedule whose Bot left its conversation has no session left to bind; skipping it
    // keeps every other schedule reconciled instead of failing the whole pass.
    await Promise.all(this.list().filter((routine) => routine.state !== "removed" && this.reachable(routine) && !rejected?.has(routine.id))
      .map((routine) => routine.nativeId ? this.refresh(routine.id) :
        this.create(routine).then(() => undefined)));
  }
  /** Re-checks enabled "China workdays" schedules after the statutory holiday calendar changed. */
  async rescheduleWorkdays(): Promise<void> {
    for (const routine of this.list()) {
      if (routine.state === "removed" || !routine.nativeId || !this.isChinaWorkdaySchedule(routine.schedule)) continue;
      try {
        await this.refresh(routine.id);
      } catch (error) {
        if (!this.detached) this.store.put("routines", { ...this.get(routine.id), error: String(error), updatedAt: Date.now() });
      }
    }
  }

  private reachable(routine: Routine): boolean {
    return this.store.get<Conversation>("conversations", routine.conversationId)?.botIds.includes(routine.botId) === true &&
      (!routine.executionConversationId || this.store.get<Conversation>("conversations", routine.executionConversationId)?.botIds.includes(routine.botId) === true);
  }
  /** Native inventory owns schedules; local rows only supply UI identity and history. */
  async discover(agentId?: string): Promise<void> {
    const bots = this.store.list<Bot>("bots", -1).filter((bot) =>
      !bot.removedAt && (!agentId || bot.agentId === agentId));
    await Promise.all(bots.map(async (bot) => {
      const before = new Map(this.list().map((routine) => [routine.id, JSON.stringify(routine)]));
      // A schedule the kernel started without binding it to a conversation still belongs to this
      // Bot: give it one, so it is listed, editable and cancellable like every other task. This
      // is the floor under the prompt and the tool hook — nothing scheduled here stays invisible.
      if (this.provider.listUnbound && this.provider.rebind) {
        try {
          const home = this.store.privateConversation(bot.id);
          const sessionKey = this.store.engineSessionKey(home.id, bot.id);
          for (const unbound of await this.provider.listUnbound(bot.agentId)) {
            if (this.detached) return;
            await this.provider.rebind(unbound.id, unbound.revision, sessionKey, unbound.schedule);
          }
        } catch { /* 下一轮打开面板时再收编，不阻断已有任务的显示 */ }
      }
      const jobs = await this.provider.list(bot.agentId);
      if (this.detached) return;
      const conversations = this.store.list<Conversation>("conversations", -1)
        .filter((conversation) => conversation.botIds.includes(bot.id));
      this.store.transaction(() => {
        const current = this.list();
        const byNativeId = new Map(current.filter((routine) => routine.nativeId)
          .map((routine) => [routine.nativeId!, routine]));
        for (const native of jobs) {
          const conversation = conversations.find((item) =>
            this.store.engineSessionKey(item.id, bot.id, { allowArchived: true }) === native.sessionKey);
          if (!conversation) continue;
          const existing = byNativeId.get(native.id);
          if (existing?.state === "removed") continue;
          if (existing) {
            if (this.changing.has(existing.id) || before.get(existing.id) !== JSON.stringify(existing)) continue;
            this.accept(existing, native);
            continue;
          }
          const now = Date.now();
          const builtins: { id: string; kind: BuiltinKind }[] = [
            { id: dailyReviewRoutineId(bot.id), kind: DAILY_REVIEW_KIND },
            { id: `${BOT_HEALTH_KIND}:${bot.id}`, kind: BOT_HEALTH_KIND },
            { id: memoryOrganizationRoutineId(bot.id), kind: MEMORY_ORGANIZATION_KIND },
            { id: workspaceOrganizationRoutineId(bot.id), kind: WORKSPACE_ORGANIZATION_KIND },
          ];
          const builtin = builtins.find((item) => native.declarationKey === this.declarationKey(item.id));
          this.accept({
            id: builtin ? builtin.id : `native:${native.id}`, botId: bot.id, conversationId: conversation.id,
            name: native.name, message: native.message, schedule: native.schedule,
            ...(builtin ? { builtinKind: builtin.kind } : {}),
            nativeId: native.id, nativeOrigin: true,
            // A "China workdays" job the kernel has just fired is re-armed by this pass.
            state: "ready", enabled: native.enabled || native.pendingRearm === true,
            createdAt: now, updatedAt: now,
          }, native);
        }
        const known = new Set(jobs.map((job) => job.id));
        for (const routine of current) {
          if (routine.botId !== bot.id || !routine.nativeId || routine.state === "removed" || known.has(routine.nativeId)) continue;
          if (this.changing.has(routine.id) || before.get(routine.id) !== JSON.stringify(routine)) continue;
          this.store.put<Routine>("routines", {
            ...routine, state: "removed", enabled: false, removedAt: Date.now(), updatedAt: Date.now(),
            nextRunAt: undefined, runningAt: undefined, error: undefined,
          });
        }
      });
    }));
  }
  observe(observation: RuntimeObservation): void {
    if (observation.type !== "frame") return;
    if (observation.frame.event === "chat") {
      // The projector records the terminal task state before this runs.
      const runId = observation.frame.payload?.runId;
      if (String(observation.frame.payload?.state) === "final" && typeof runId === "string") {
        const run = this.store.get<Run>("runs", runId);
        const task = run ? this.store.get<Task>("tasks", run.taskId) : undefined;
        if (task?.dailyReview && task.status === "completed") advanceDailyReviewCursor(this.store, task);
      }
    }
    if (observation.frame.event !== "cron") return;
    const jobId = observation.frame.payload?.jobId;
    const routine = this.list().find((item) => item.nativeId === jobId);
    if (routine && routine.state !== "removed" && observation.frame.payload?.action !== "removed") void this.refresh(routine.id).catch((error: unknown) => {
      if (!this.detached) this.store.put("routines", { ...this.get(routine.id), error: String(error), updatedAt: Date.now() });
    });
    else void this.discover().catch(() => undefined);
  }
  refresh(id: string): Promise<void> {
    const current = this.refreshing.get(id);
    if (current) { this.refreshAgain.add(id); return current; }
    const work = (async () => {
      do {
        this.refreshAgain.delete(id);
        await this.readNative(id);
        if (!this.detached) await this.onRefreshed?.(id);
      } while (!this.detached && this.refreshAgain.has(id));
    })().finally(() => { this.refreshing.delete(id); this.refreshAgain.delete(id); });
    this.refreshing.set(id, work);
    return work;
  }
  private async readNative(id: string): Promise<void> {
    const routine = this.get(id);
    if (!routine.nativeId || routine.state === "removed") return;
    let native = await this.provider.get(routine.nativeId);
    if (this.detached) return;
    const latest = this.get(id);
    if (latest.state === "removed") return;
    if (latest.revision !== routine.revision || latest.enabled !== routine.enabled) {
      this.refreshAgain.add(id);
      return;
    }
    native = await this.armChinaWorkday(latest, native);
    if (this.detached) return;
    if (this.get(id).revision !== routine.revision) {
      this.refreshAgain.add(id);
      return;
    }
    this.accept(latest, native);
    let offset = 0;
    for (;;) {
      const page = await this.provider.history(routine.nativeId, offset);
      if (this.detached) return;
      this.store.transaction(() => {
        for (const entry of page.entries) {
          if (deferredAdmission(entry)) continue;
          const receiptId = `${routine.nativeId}:${entry.occurrenceKey}`;
          this.store.put<RoutineReceipt>("routineReceipts", {
            ...entry, id: receiptId, routineId: id, botId: routine.botId, conversationId: routine.conversationId,
          });
        }
      });
      if (!page.hasMore) return;
      if (!page.entries.length) throw new Error("Native schedule history did not advance");
      offset += page.entries.length;
    }
  }
}
