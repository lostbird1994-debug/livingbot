import type { Goal, GoalBrief, GoalHardRules, GoalPlan, GoalTask, GoalTaskSuspension } from "../contracts.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;

export const EMPTY_HARD_RULES: GoalHardRules = { requireUserFor: [], requireUserPaths: [] };

/** Fresh empty hard rules: callers may mutate the arrays they own without touching a shared constant. */
export function defaultHardRules(): GoalHardRules {
  return { requireUserFor: [], requireUserPaths: [] };
}

export type GuardResult<T> = { ok: true; value: T } | { ok: false; reason: string };

const ok = <T>(value: T): GuardResult<T> => ({ ok: true, value });
const fail = <T>(reason: string): GuardResult<T> => ({ ok: false, reason });

const ACTIVE_TASK_STATUSES = new Set<GoalTask["status"]>([
  "assigned",
  "plan_pending",
  "authorized",
  "submitted",
  "rework",
]);

const GOAL_OPEN_STATUSES = new Set<Goal["status"]>(["aligning", "active", "paused"]);

/* ------------------------------- goal ------------------------------- */

export type GoalEvent =
  | { type: "confirm_brief"; brief: GoalBrief; at: number }
  | { type: "pause"; at: number }
  | { type: "resume"; at: number }
  | { type: "reopen"; at: number }
  | { type: "achieve"; at: number }
  | { type: "abort"; reason?: string; at: number }
  | { type: "supersede"; reason?: string; at: number };

export type GoalTransition =
  | { ok: true; goal: Goal; supersedeTargetId?: string }
  | { ok: false; reason: string };

/**
 * Goal-level state machine. A goal only becomes active when the user confirms a brief for it
 * (never because a time passed); a scope change creates a new goal, and the old one is
 * superseded by the caller once the new goal's brief is confirmed.
 */
export function transitionGoal(goal: Goal, event: GoalEvent): GoalTransition {
  const stamp = (next: Goal, extra: Partial<Goal> = {}): Goal => ({ ...next, ...extra, updatedAt: event.at });
  switch (event.type) {
    case "confirm_brief": {
      if (goal.status !== "aligning") return { ok: false, reason: "goal_not_aligning" };
      const brief = event.brief;
      if (brief.goalId !== goal.id) return { ok: false, reason: "brief_goal_mismatch" };
      if (brief.status !== "pending_user") return { ok: false, reason: "brief_not_pending" };
      if (!Number.isInteger(brief.version) || brief.version < 1) return { ok: false, reason: "brief_version_invalid" };
      const confirmed: GoalBrief = { ...brief, status: "confirmed", confirmedAt: event.at };
      return {
        ok: true,
        goal: stamp(goal, { status: "active", brief: confirmed, briefVersion: brief.version }),
        ...(goal.supersedesId !== undefined ? { supersedeTargetId: goal.supersedesId } : {}),
      };
    }
    case "pause": {
      if (goal.status !== "active") return { ok: false, reason: "goal_not_active" };
      return { ok: true, goal: stamp(goal, { status: "paused", pausedAt: event.at }) };
    }
    case "resume": {
      if (goal.status !== "paused") return { ok: false, reason: "goal_not_paused" };
      return { ok: true, goal: stamp(goal, { status: "active", pausedAt: undefined }) };
    }
    case "reopen": {
      if (goal.status !== "achieved") return { ok: false, reason: "goal_not_achieved" };
      return { ok: true, goal: stamp(goal, { status: "active", closedAt: undefined, closeReason: undefined }) };
    }
    case "achieve": {
      if (goal.status !== "active") return { ok: false, reason: "goal_not_active" };
      if (goal.briefVersion < 1) return { ok: false, reason: "brief_unconfirmed" };
      return { ok: true, goal: stamp(goal, { status: "achieved", closedAt: event.at, closeReason: "达成" }) };
    }
    case "abort": {
      if (!GOAL_OPEN_STATUSES.has(goal.status)) return { ok: false, reason: "goal_already_closed" };
      return { ok: true, goal: stamp(goal, { status: "aborted", closedAt: event.at, closeReason: event.reason }) };
    }
    case "supersede": {
      if (!GOAL_OPEN_STATUSES.has(goal.status)) return { ok: false, reason: "goal_already_closed" };
      return { ok: true, goal: stamp(goal, { status: "superseded", closedAt: event.at, closeReason: event.reason }) };
    }
    default:
      return { ok: false, reason: "unknown_event" };
  }
}

/** Time the goal spent paused before `at`; used to shift task due dates on resume. */
export function pausedDurationMs(goal: Goal, at: number): number {
  if (goal.status !== "paused" || goal.pausedAt === undefined) return 0;
  return Math.max(0, at - goal.pausedAt);
}

/** New goals always start here: one sentence in, nothing assigned yet. */
export function newGoal(input: {
  id: string;
  title: string;
  intent: string;
  conversationId: string;
  createdAt: number;
  supersedesId?: string;
}): Goal {
  return {
    id: input.id,
    title: input.title,
    intent: input.intent,
    conversationId: input.conversationId,
    status: "aligning",
    briefVersion: 0,
    interviewRounds: 0,
    hardRules: defaultHardRules(),
    ...(input.supersedesId !== undefined ? { supersedesId: input.supersedesId } : {}),
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
}

/* ------------------------------- tasks ------------------------------- */

export type TaskEvent =
  | { type: "assign"; botId: string; assignReason?: string; at: number }
  | { type: "submit_plan"; at: number }
  | { type: "authorize"; plan: GoalPlan; approvedCny: number; spentCny?: number; at: number }
  | { type: "reject_plan"; mode: "cancel" | "reassign"; at: number }
  | { type: "submit_evidence"; at: number }
  | { type: "accept"; at: number }
  | { type: "rework"; at: number }
  | { type: "resubmit"; at: number }
  | { type: "override_acceptance"; at: number }
  | { type: "block"; suspendedOn: GoalTaskSuspension; at: number }
  | { type: "unblock"; at: number }
  | { type: "pause"; at: number }
  | { type: "resume"; pausedMs: number; at: number }
  | { type: "escalate"; at: number }
  | { type: "continue"; extendMs: number; at: number }
  | { type: "cancel"; at: number };

/** Task-level state machine; every user-facing action that changes a task goes through here. */
export function transitionTask(task: GoalTask, event: TaskEvent): GuardResult<GoalTask> {
  const stamp = (next: GoalTask, extra: Partial<GoalTask> = {}): GuardResult<GoalTask> =>
    ok({ ...next, ...extra, updatedAt: event.at });
  switch (event.type) {
    case "assign": {
      if (task.status !== "open") return fail("task_not_open");
      if (!event.botId) return fail("assignee_required");
      return stamp(task, {
        status: "assigned",
        assigneeBotId: event.botId,
        ...(event.assignReason !== undefined ? { assignReason: event.assignReason } : {}),
      });
    }
    case "submit_plan": {
      if (task.status !== "assigned") return fail("task_not_assigned");
      return stamp(task, { status: "plan_pending" });
    }
    case "authorize": {
      if (task.status !== "plan_pending") return fail("task_not_awaiting_approval");
      const plan = event.plan;
      if (plan.status !== "pending_user") return fail("plan_not_pending_user");
      if (plan.taskId !== task.id) return fail("plan_task_mismatch");
      if (!Number.isFinite(event.approvedCny) || event.approvedCny <= 0) return fail("approved_amount_invalid");
      // A replan after money was already spent must still cover that spend.
      if ((event.spentCny ?? 0) > event.approvedCny + 1e-9) return fail("approved_below_spent");
      return stamp(task, {
        status: "authorized",
        activePlanId: plan.id,
        approvedBudgetCny: event.approvedCny,
        dueAt: event.at + plan.durationDays * DAY_MS,
        suspendedOn: undefined,
        resumeTo: undefined,
      });
    }
    case "reject_plan": {
      if (task.status !== "plan_pending") return fail("task_not_awaiting_approval");
      if (event.mode === "cancel") return stamp(task, { status: "cancelled" });
      return stamp(task, {
        status: "open",
        assigneeBotId: undefined,
        assignReason: undefined,
        activePlanId: undefined,
        approvedBudgetCny: undefined,
        dueAt: undefined,
      });
    }
    case "submit_evidence": {
      if (task.status !== "authorized") return fail("task_not_authorized");
      return stamp(task, { status: "submitted" });
    }
    case "accept": {
      if (task.status !== "submitted") return fail("task_not_submitted");
      return stamp(task, { status: "done" });
    }
    case "rework": {
      if (task.status !== "submitted") return fail("task_not_submitted");
      return stamp(task, { status: "rework", reworkCount: task.reworkCount + 1 });
    }
    case "resubmit": {
      if (task.status !== "rework") return fail("task_not_in_rework");
      return stamp(task, { status: "authorized" });
    }
    case "override_acceptance": {
      if (task.status !== "done") return fail("task_not_done");
      return stamp(task, { status: "rework", reworkCount: task.reworkCount + 1 });
    }
    case "block": {
      if (!ACTIVE_TASK_STATUSES.has(task.status)) return fail("task_not_active");
      return stamp(task, { status: "blocked", suspendedOn: event.suspendedOn, resumeTo: task.status });
    }
    case "unblock": {
      if (task.status !== "blocked") return fail("task_not_blocked");
      if (task.suspendedOn === "paused") return fail("task_paused_not_unblockable");
      const next = task.resumeTo ?? "authorized";
      return stamp(task, { status: next, suspendedOn: undefined, resumeTo: undefined });
    }
    case "pause": {
      if (!ACTIVE_TASK_STATUSES.has(task.status)) return fail("task_not_active");
      return stamp(task, { status: "blocked", suspendedOn: "paused", resumeTo: task.status });
    }
    case "resume": {
      if (task.status !== "blocked" || task.suspendedOn !== "paused") return fail("task_not_paused");
      const next = task.resumeTo ?? "authorized";
      const dueAt = task.dueAt !== undefined ? task.dueAt + Math.max(0, event.pausedMs) : undefined;
      return stamp(task, { status: next, suspendedOn: undefined, resumeTo: undefined, ...(dueAt !== undefined ? { dueAt } : {}) });
    }
    case "escalate": {
      if (task.status === "done" || task.status === "cancelled") return fail("task_finished");
      if (task.status === "blocked" && task.suspendedOn === "escalated") return fail("already_escalated");
      if (task.status === "blocked" && task.suspendedOn === "paused") return fail("task_paused");
      const resumeTo = task.status === "blocked" ? (task.resumeTo ?? "authorized") : task.status;
      return stamp(task, { status: "blocked", suspendedOn: "escalated", resumeTo });
    }
    case "continue": {
      if (task.status !== "blocked" || task.suspendedOn !== "escalated") return fail("task_not_escalated");
      const next = task.resumeTo ?? "authorized";
      const dueAt = task.dueAt !== undefined ? task.dueAt + Math.max(0, event.extendMs) : undefined;
      return stamp(task, { status: next, suspendedOn: undefined, resumeTo: undefined, ...(dueAt !== undefined ? { dueAt } : {}) });
    }
    case "cancel": {
      if (task.status === "done" || task.status === "cancelled") return fail("task_finished");
      return stamp(task, { status: "cancelled", suspendedOn: undefined, resumeTo: undefined });
    }
    default:
      return fail("unknown_event");
  }
}

/** What an escalation choice does to the task, and whether the caller must also act on the goal. */
export type EscalationChoice = "continue" | "reassign" | "change_scope" | "terminate";

export function applyEscalationChoice(
  task: GoalTask,
  choice: EscalationChoice,
  options: { at: number; extendMs: number },
): { ok: false; reason: string } | {
  ok: true;
  task: GoalTask;
  spawnReplacement: boolean;
  reworkCountReset: boolean;
  goalOutcome: "none" | "supersede" | "abort";
} {
  if (task.status !== "blocked" || task.suspendedOn !== "escalated") return { ok: false, reason: "task_not_escalated" };
  if (choice === "continue") {
    const next = transitionTask(task, { type: "continue", extendMs: options.extendMs, at: options.at });
    return next.ok
      ? { ok: true, task: next.value, spawnReplacement: false, reworkCountReset: false, goalOutcome: "none" }
      : { ok: false, reason: next.reason };
  }
  const cancelled = transitionTask(task, { type: "cancel", at: options.at });
  if (!cancelled.ok) return { ok: false, reason: cancelled.reason };
  return {
    ok: true,
    task: cancelled.value,
    spawnReplacement: choice === "reassign",
    reworkCountReset: choice === "reassign",
    goalOutcome: choice === "reassign" ? "none" : choice === "change_scope" ? "supersede" : "abort",
  };
}

/** Pause every active task; authorization stays recorded and is restored on resume. */
export function pauseGoalTasks(tasks: readonly GoalTask[], at: number): GoalTask[] {
  return tasks.map((task) => {
    const next = transitionTask(task, { type: "pause", at });
    return next.ok ? next.value : task;
  });
}

/** Resume paused tasks, shifting due dates by the time the goal spent paused. */
export function resumeGoalTasks(tasks: readonly GoalTask[], pausedMs: number, at: number): GoalTask[] {
  return tasks.map((task) => {
    if (task.status !== "blocked" || task.suspendedOn !== "paused") return task;
    const next = transitionTask(task, { type: "resume", pausedMs, at });
    return next.ok ? next.value : task;
  });
}

/** Terminating a goal cancels every unfinished task (same list applies when the old goal is superseded). */
export function cancelGoalTasks(tasks: readonly GoalTask[], at: number): GoalTask[] {
  return tasks.map((task) => {
    const next = transitionTask(task, { type: "cancel", at });
    return next.ok ? next.value : task;
  });
}

export function isTaskFinished(task: Pick<GoalTask, "status">): boolean {
  return task.status === "done" || task.status === "cancelled";
}

/* ------------------------------ guards ------------------------------ */

/** `aligning` goals (and goals without a confirmed brief) cannot hold any task. */
export function canCreateTask(goal: Pick<Goal, "status" | "briefVersion">): GuardResult<true> {
  if (goal.status !== "active") return fail("goal_not_active");
  if (goal.briefVersion < 1) return fail("brief_unconfirmed");
  return ok(true);
}

/** Same bot, same time: at most one task in `authorized` (it may belong to several projects). */
export function canAssignTask(input: {
  goal: Pick<Goal, "status" | "briefVersion">;
  task: Pick<GoalTask, "id" | "status">;
  tasks: readonly GoalTask[];
  assigneeBotId: string;
  supervisorBotId: string;
}): GuardResult<true> {
  const goal = canCreateTask(input.goal);
  if (!goal.ok) return goal;
  if (!input.assigneeBotId) return fail("assignee_required");
  if (input.assigneeBotId === input.supervisorBotId) return fail("supervisor_cannot_execute");
  if (input.task.status !== "open" && input.task.status !== "assigned") return fail("task_not_assignable");
  const busy = input.tasks.some(
    (task) => task.id !== input.task.id && task.assigneeBotId === input.assigneeBotId && task.status === "authorized",
  );
  if (busy) return fail("assignee_busy");
  return ok(true);
}

/** One path (directory prefix) has one writer at a time across all goals. */
export function findPathConflict(
  requested: readonly string[],
  writers: readonly { taskId: string; targets: readonly string[] }[],
  selfTaskId?: string,
): string | undefined {
  for (const writer of writers) {
    if (selfTaskId !== undefined && writer.taskId === selfTaskId) continue;
    for (const target of requested) {
      for (const held of writer.targets) {
        if (pathWithin(target, held) || pathWithin(held, target)) return writer.taskId;
      }
    }
  }
  return undefined;
}

function pathWithin(child: string, parent: string): boolean {
  const strip = (value: string) => {
    const trimmed = value.trim();
    return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed;
  };
  const c = strip(child);
  const p = strip(parent);
  if (!c || !p || !c.startsWith("/") || !p.startsWith("/")) return false;
  if (c === p) return true;
  return p === "/" || c.startsWith(`${p}/`);
}
