import { randomUUID } from "node:crypto";
import type { Conversation, Goal, GoalCardType, GoalLedgerEntry, GoalReservation, GoalTask, Message, Run, Task } from "../contracts.ts";
import type { WorkbenchStore } from "../store.ts";
import {
  estimateReserveCny,
  executorRunBudget,
  taskSpentCny,
  unpricedCapExceeded,
  unpricedUsage,
  type RunUsage,
} from "./budget.ts";
import { transitionTask } from "./machine.ts";

/** Why a goal session refused to start a run. */
export type GoalGateDenyReason =
  | "goal_missing"
  | "goal_paused"
  | "goal_not_active"
  | "no_task"
  | "task_blocked"
  | "task_finished"
  | "budget"
  | "unpriced";

export type GoalGateDeny = {
  allow: false;
  reason: GoalGateDenyReason;
  message: string;
  goalId: string;
  task?: GoalTask;
};

export type GoalGateOk = {
  allow: true;
  goal: Goal;
  role: "supervisor" | "executor";
  task?: GoalTask;
  reserveCny: number;
};

export type GoalGate = GoalGateOk | GoalGateDeny;

const goalStatusMessage = (status: Goal["status"]): string => {
  switch (status) {
    case "paused":
      return "目标已暂停，继续请先恢复目标。";
    case "achieved":
      return "目标已经达成，如需继续请先重新打开。";
    case "aborted":
      return "目标已终止，不再运行。";
    case "superseded":
      return "目标已被新的口径取代，这里只读留存。";
    default:
      return "目标当前不能运行。";
  }
};

const suspendedMessage = (task: GoalTask): string => {
  switch (task.suspendedOn) {
    case "budget":
      return "这项任务的预算用完了，需要你在项目里追加预算或调整方案后才能继续。";
    case "unpriced":
      return "这项任务的运行次数或用量已达上限，需要你决定是否继续。";
    case "paused":
      return "目标已暂停，继续请先恢复目标。";
    case "approval":
      return "有一项操作正在等你确认，确认后会继续。";
    case "escalated":
      return "这项任务正在等你决定怎么继续。";
    default:
      return "这项任务当前处于挂起状态。";
  }
};

/**
 * Run-start gate for goal sessions. Deterministic and called for every run in a project group —
 * including a supervisor turn triggered by the user merely chatting in the group.
 * Returns undefined for ordinary conversations.
 */
export function goalGate(
  store: WorkbenchStore,
  input: { conversationId: string; botId: string; goalTaskId?: string; now?: number },
): GoalGate | undefined {
  const conversation = store.get<Conversation>("conversations", input.conversationId);
  if (!conversation?.goalId) return undefined;
  const goal = store.get<Goal>("goals", conversation.goalId);
  if (!goal) {
    return { allow: false, reason: "goal_missing", message: "目标不存在或已删除。", goalId: conversation.goalId };
  }
  const role = store.isSuperAdmin(input.botId) ? "supervisor" : "executor";
  if (role === "supervisor") {
    if (goal.status === "aligning" || goal.status === "active") {
      return { allow: true, goal, role, reserveCny: estimateReserveCny("supervisor", 0, 1) };
    }
    return {
      allow: false,
      reason: goal.status === "paused" ? "goal_paused" : "goal_not_active",
      message: goalStatusMessage(goal.status),
      goalId: goal.id,
    };
  }
  if (goal.status !== "active") {
    if (goal.status === "aligning") {
      return {
        allow: false,
        reason: "goal_not_active",
        message: "实施方案还没有确认，先在项目群里和 CEO 把目标聊清楚并确认实施方案。",
        goalId: goal.id,
      };
    }
    return {
      allow: false,
      reason: goal.status === "paused" ? "goal_paused" : "goal_not_active",
      message: goalStatusMessage(goal.status),
      goalId: goal.id,
    };
  }
  const tasks = store.goalTasks(goal.id);
  let task = input.goalTaskId
    ? tasks.find((item) => item.id === input.goalTaskId && item.assigneeBotId === input.botId)
    : undefined;
  if (input.goalTaskId && !task) {
    // An explicit task hint must never fall back to another task of this Bot.
    return { allow: false, reason: "no_task", message: "指定的任务不存在或没有指派给你。", goalId: goal.id };
  }
  if (!task) {
    task = tasks
      .filter((item) => item.assigneeBotId === input.botId && item.status !== "done" && item.status !== "cancelled")
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }
  if (!task) {
    return {
      allow: false,
      reason: "no_task",
      message: "这个目标下还没有指派给你的任务。",
      goalId: goal.id,
    };
  }
  if (task.status === "open") {
    return { allow: false, reason: "no_task", message: "任务还没有正式指派给你。", goalId: goal.id, task };
  }
  if (task.status === "done" || task.status === "cancelled") {
    return {
      allow: false,
      reason: "task_finished",
      message: task.status === "done" ? "这项任务已经验收完成。" : "这项任务已取消。",
      goalId: goal.id,
      task,
    };
  }
  if (task.status === "blocked") {
    return {
      allow: false,
      reason: "task_blocked",
      message: suspendedMessage(task),
      goalId: goal.id,
      task,
    };
  }
  if (task.status === "assigned" || task.status === "plan_pending") {
    // Planning turns run before a budget is approved; the guard still blocks any write.
    return { allow: true, goal, role, task, reserveCny: estimateReserveCny("executor", 0, 1) };
  }
  // authorized / rework / submitted: every further turn is money against the task's cap.
  const unpriced = unpricedUsage(store.goalLedger(goal.id).filter((entry) => entry.taskId === task.id));
  if (unpricedCapExceeded(unpriced)) {
    return {
      allow: false,
      reason: "unpriced",
      message: `这项任务用的是未计价模型，已达到兜底上限（${unpriced.runs} 轮 / ${unpriced.tokens} token），已挂起等你决定。`,
      goalId: goal.id,
      task,
    };
  }
  const activePlan = task.activePlanId ? store.goalPlan(task.activePlanId) : undefined;
  const estimatedRuns = activePlan?.budget.estimatedRuns ?? 1;
  const verdict = executorRunBudget({
    task,
    estimatedRuns,
    ledger: store.goalLedger(goal.id),
    reservations: store.goalReservations(goal.id),
  });
  if (!verdict.check.ok) {
    if (verdict.check.reason === "not_approved") {
      return {
        allow: false,
        reason: "budget",
        message: "这项任务还没有批准预算，不能开始执行。",
        goalId: goal.id,
        task,
      };
    }
    const cap = task.approvedBudgetCny ?? 0;
    const spent = taskSpentCny(store.goalLedger(goal.id), task.id);
    return {
      allow: false,
      reason: "budget",
      message: `这项任务的预算用完了（批准 ¥${cap.toFixed(2)}，已花 ¥${spent.toFixed(2)}）。`,
      goalId: goal.id,
      task,
    };
  }
  return { allow: true, goal, role, task, reserveCny: verdict.reserveNextCny };
}

/** Record the visible consequences of a refused run: budget block card and a line in the group. */
export function applyGoalGateDenial(store: WorkbenchStore, deny: GoalGateDeny, at = Date.now()): void {
  const goal = store.get<Goal>("goals", deny.goalId);
  if (!goal) return;
  let task = deny.task;
  if ((deny.reason === "budget" || deny.reason === "unpriced") && task && task.status !== "blocked") {
    const blocked = transitionTask(task, {
      type: "block",
      suspendedOn: deny.reason === "unpriced" ? "unpriced" : "budget",
      at,
    });
    if (blocked.ok) {
      task = store.saveGoalTask(blocked.value);
      appendGoalCard(store, goal.conversationId, "budget", `${task.id}:${at}`, at);
      appendGoalSystemLine(store, goal.conversationId, `gate:${task.id}:${at}`, deny.message, at);
    }
  }
  store.recordEvent("goal.gate.denied", goal.id, {
    goalId: goal.id,
    conversationId: goal.conversationId,
    reason: deny.reason,
    ...(task ? { taskId: task.id } : {}),
    message: deny.message,
  });
}

export function appendGoalSystemLine(
  store: WorkbenchStore,
  conversationId: string,
  key: string,
  body: string,
  at?: number,
): void {
  const id = `goal-line:${key}`;
  if (store.get<Message>("messages", id)) return;
  const history = store.find<Message>("messages", "conversationId", conversationId);
  const stamp = Math.max(at ?? Date.now(), ...history.map((message) => message.createdAt + 1));
  store.put<Message>("messages", {
    id,
    conversationId,
    role: "system",
    blocks: [{ id: "text", kind: "text", text: body }],
    final: true,
    createdAt: stamp,
    updatedAt: stamp,
  });
}

export function appendGoalCard(
  store: WorkbenchStore,
  conversationId: string,
  cardType: GoalCardType,
  cardId: string,
  at?: number,
): Message | undefined {
  try {
    return store.appendGoalCardMessage({ conversationId, cardType, cardId, ...(at !== undefined ? { at } : {}) });
  } catch {
    return undefined;
  }
}

/**
 * Hold the estimated cost of one starting run. Idempotent per runId; returns undefined when the
 * gate closed between acceptance and booking (an overshoot is stopped before it is charged).
 */
export function reserveGoalRun(
  store: WorkbenchStore,
  input: { conversationId: string; botId: string; goalTaskId?: string; runId: string; now?: number },
): GoalReservation | undefined {
  const existing = store.listGoalReservations().find((hold) => hold.runId === input.runId);
  if (existing) return existing;
  const gate = goalGate(store, {
    conversationId: input.conversationId,
    botId: input.botId,
    ...(input.goalTaskId !== undefined ? { goalTaskId: input.goalTaskId } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  });
  if (!gate?.allow) return undefined;
  const reservation: GoalReservation = {
    id: randomUUID(),
    goalId: gate.goal.id,
    ...(gate.task ? { taskId: gate.task.id } : {}),
    runId: input.runId,
    role: gate.role,
    amountCny: gate.reserveCny,
    createdAt: input.now ?? Date.now(),
  };
  return store.saveGoalReservation(reservation);
}

/** Which goal (and role/task) a finished run is billed to; undefined for ordinary runs. */
export function goalAttribution(
  store: WorkbenchStore,
  runId: string,
): { goalId: string; role: "supervisor" | "executor"; taskId?: string; botId: string; conversationId: string } | undefined {
  const run = store.get<Run>("runs", runId);
  if (!run) return undefined;
  const task = store.get<Task>("tasks", run.taskId);
  if (!task) return undefined;
  const goalId = task.goal?.goalId ?? store.get<Conversation>("conversations", task.conversationId)?.goalId;
  if (!goalId) return undefined;
  const role = task.goal?.role ?? (store.isSuperAdmin(task.botId) ? "supervisor" : "executor");
  return {
    goalId,
    role,
    ...(task.goal?.goalTaskId !== undefined ? { taskId: task.goal.goalTaskId } : {}),
    botId: task.botId,
    conversationId: task.conversationId,
  };
}

/**
 * Settle a finished run: release its holds and write the ledger row for this runId. The first
 * pass charges the held estimate (so an un-reconciled run can never spend for free); a later
 * reconciliation with the real transcript cost updates the same row.
 */
export function settleGoalRun(
  store: WorkbenchStore,
  input: { runId: string; amountCny?: number; tokens?: number; calls?: number; priced?: boolean; at?: number },
): GoalLedgerEntry | undefined {
  const who = goalAttribution(store, input.runId);
  if (!who) return undefined;
  const at = input.at ?? Date.now();
  const holds = store
    .listGoalReservations()
    .filter((hold) => hold.runId === input.runId && hold.settledAt === undefined && hold.releasedAt === undefined);
  for (const hold of holds) store.saveGoalReservation({ ...hold, settledAt: at });
  const heldTotal = holds.reduce((sum, hold) => sum + hold.amountCny, 0);
  const usage: RunUsage = {
    id: input.runId,
    goalId: who.goalId,
    ...(who.taskId !== undefined ? { taskId: who.taskId } : {}),
    runId: input.runId,
    role: who.role,
    amountCny: input.amountCny ?? heldTotal,
    ...(input.tokens !== undefined ? { tokens: input.tokens } : {}),
    ...(input.calls !== undefined ? { calls: input.calls } : {}),
    priced: input.priced ?? true,
    at,
  };
  const existing = store.get<GoalLedgerEntry>("goalLedger", input.runId);
  const entry = store.recordRunUsage(usage);
  if (!existing) store.recordEvent("goal.ledger.recorded", who.goalId, { goalId: who.goalId, runId: input.runId, amountCny: entry.amountCny });
  return entry;
}

/** Live (non-terminal) run ids, for orphan-hold cleanup after a restart. */
export function liveRunIds(store: WorkbenchStore): Set<string> {
  return new Set(
    store
      .list<Run>("runs", -1)
      .filter((run) => !["completed", "failed", "cancelled"].includes(run.state))
      .map((run) => run.id),
  );
}

export function goalSupervisorBotId(store: WorkbenchStore, conversation: Conversation): string | undefined {
  if (!conversation.goalId) return undefined;
  return conversation.botIds.find((botId) => store.isSuperAdmin(botId));
}
