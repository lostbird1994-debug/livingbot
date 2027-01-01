import type { Goal, GoalBrief, GoalTask } from "../contracts.ts";

/** How long an executor has to submit a plan after being assigned (default 24h). */
export const PLAN_DEADLINE_MS = 24 * 60 * 60 * 1000;
/** A pending alignment brief that sits unconfirmed this long gets one reminder (default 48h). */
export const BRIEF_REMINDER_MS = 48 * 60 * 60 * 1000;
/** The supervisor's independent recheck is due within 30 minutes after evidence is submitted. */
export const ACCEPTANCE_RECHECK_MS = 30 * 60 * 1000;
/** "Continue" on an escalation card extends the task's due date by this much. */
export const ESCALATION_EXTEND_MS = 24 * 60 * 60 * 1000;

export type GoalWakeupKind = "brief_reminder" | "inspection" | "plan_deadline" | "recheck_overdue";

export type GoalWakeup = {
  kind: GoalWakeupKind;
  goalId: string;
  taskId?: string;
  /** Bot that should be woken: the goal's supervisor. */
  botId: string;
  /** Stable key so the same wakeup is never raised twice. */
  dedupeKey: string;
  at: number;
};

const minuteMs = 60 * 1000;

/** Next inspection time for a maintain-type goal, or undefined when no cadence is set. */
export function nextInspectionAt(
  brief: Pick<GoalBrief, "inspection"> | undefined,
  from: number,
): number | undefined {
  const minutes = brief?.inspection?.cadenceMinutes;
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return undefined;
  return from + Math.max(1, Math.round(minutes)) * minuteMs;
}

/** When a task that has not produced a plan yet is overdue. */
export function planDeadlineAt(task: Pick<GoalTask, "status" | "updatedAt">): number | undefined {
  if (task.status !== "assigned" && task.status !== "plan_pending") return undefined;
  return task.updatedAt + PLAN_DEADLINE_MS;
}

/** A submitted task whose acceptance is still missing after the recheck window. */
export function recheckOverdueAt(
  task: Pick<GoalTask, "status" | "updatedAt">,
  lastEvidenceAt?: number,
): number | undefined {
  if (task.status !== "submitted") return undefined;
  return (lastEvidenceAt ?? task.updatedAt) + ACCEPTANCE_RECHECK_MS;
}

export type GoalScheduleInput = {
  goals: readonly Goal[];
  briefs: readonly GoalBrief[];
  tasks: readonly GoalTask[];
  /** goalId → Bot that supervises it (the super admin in its project group). */
  supervisorOf?: Readonly<Record<string, string>>;
  /** goalId → time of the last inspection run; absent means never inspected. */
  lastInspectionAt?: Readonly<Record<string, number>>;
  /** taskId → time the latest evidence arrived (defaults to task.updatedAt). */
  lastEvidenceAt?: Readonly<Record<string, number>>;
  now: number;
};

/**
 * Wakeups that are due right now. Pure and time-injected: the caller supplies the clock and
 * the stored state, so the same inputs always produce the same list (checked by tests).
 */
export function dueWakeups(input: GoalScheduleInput): GoalWakeup[] {
  const out: GoalWakeup[] = [];
  const briefsByGoal = new Map<string, GoalBrief[]>();
  for (const brief of input.briefs) {
    const list = briefsByGoal.get(brief.goalId) ?? [];
    list.push(brief);
    briefsByGoal.set(brief.goalId, list);
  }
  const openGoals = new Map(
    input.goals.filter((goal) => goal.status === "active" || goal.status === "aligning").map((goal) => [goal.id, goal]),
  );
  const botOf = (goalId: string): string => input.supervisorOf?.[goalId] ?? "";
  for (const goal of input.goals) {
    const briefs = briefsByGoal.get(goal.id) ?? [];
    if (!botOf(goal.id)) continue;
    if (goal.status === "aligning") {
      const pending = briefs.filter((brief) => brief.status === "pending_user").at(-1);
      if (pending && input.now >= pending.createdAt + BRIEF_REMINDER_MS) {
        out.push({
          kind: "brief_reminder",
          goalId: goal.id,
          botId: botOf(goal.id),
          dedupeKey: `brief_reminder:${goal.id}:${pending.id}`,
          at: pending.createdAt + BRIEF_REMINDER_MS,
        });
      }
      continue;
    }
    if (goal.status !== "active") continue;
    const brief = briefs.filter((entry) => entry.status === "confirmed").at(-1);
    const last = Math.max(
      input.lastInspectionAt?.[goal.id] ?? 0,
      brief?.confirmedAt ?? 0,
      goal.createdAt,
    );
    const next = nextInspectionAt(brief, last);
    if (next !== undefined && input.now >= next) {
      out.push({
        kind: "inspection",
        goalId: goal.id,
        botId: botOf(goal.id),
        dedupeKey: `inspection:${goal.id}:${next}`,
        at: next,
      });
    }
  }
  for (const task of input.tasks) {
    const goal = openGoals.get(task.goalId);
    if (!goal || goal.status !== "active") continue;
    const due = planDeadlineAt(task);
    if (due !== undefined && input.now >= due) {
      out.push({
        kind: "plan_deadline",
        goalId: task.goalId,
        taskId: task.id,
        botId: botOf(goal.id),
        dedupeKey: `plan_deadline:${task.id}:${task.updatedAt}`,
        at: due,
      });
    }
    const overdue = recheckOverdueAt(task, input.lastEvidenceAt?.[task.id]);
    if (overdue !== undefined && input.now >= overdue) {
      out.push({
        kind: "recheck_overdue",
        goalId: task.goalId,
        taskId: task.id,
        botId: botOf(goal.id),
        dedupeKey: `recheck_overdue:${task.id}:${overdue}`,
        at: overdue,
      });
    }
  }
  return out.sort((a, b) => a.at - b.at || a.dedupeKey.localeCompare(b.dedupeKey));
}

/** One bot, one turn at a time: queue wakeups per bot and merge everything waiting for it. */
export class GoalWakeQueue {
  private readonly busy = new Set<string>();
  private readonly waiting = new Map<string, GoalWakeup[]>();

  /** Returns "run" when the bot is idle (caller may start now), "queued" when merged behind work. */
  request(botId: string, wakeup: GoalWakeup): "run" | "queued" {
    if (!this.busy.has(botId)) {
      this.busy.add(botId);
      return "run";
    }
    const list = this.waiting.get(botId) ?? [];
    if (!list.some((item) => item.dedupeKey === wakeup.dedupeKey)) list.push(wakeup);
    this.waiting.set(botId, list);
    return "queued";
  }

  /** The bot finished a turn: hand back the merged wakeup list it should run next, if any. */
  finish(botId: string): GoalWakeup[] {
    const next = this.waiting.get(botId);
    if (next && next.length) {
      this.waiting.delete(botId);
      return next;
    }
    this.busy.delete(botId);
    return [];
  }

  isBusy(botId: string): boolean {
    return this.busy.has(botId);
  }

  pending(botId: string): readonly GoalWakeup[] {
    return this.waiting.get(botId) ?? [];
  }

  clear(): void {
    this.busy.clear();
    this.waiting.clear();
  }
}
