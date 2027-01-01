import assert from "node:assert/strict";
import test from "node:test";
import type { Conversation, Goal, GoalPlan, GoalTask, Message, Run } from "../contracts.ts";
import { WorkbenchStore } from "../store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../system-policy.ts";
import { SUPERVISOR_RESERVE_CNY } from "./budget.ts";
import type { GoalGateDeny } from "./runtime.ts";
import {
  appendGoalSystemLine,
  applyGoalGateDenial,
  goalAttribution,
  goalGate,
  goalSupervisorBotId,
  liveRunIds,
  reserveGoalRun,
  settleGoalRun,
} from "./runtime.ts";

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const admin = store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
  const executor = store.createBot({ name: "执行员", agentId: "exec-1" });
  const bystander = store.createBot({ name: "路人", agentId: "bystander-1" });
  const { goal, conversation } = store.createGoal({
    id: "g1",
    conversationId: "conv-1",
    title: "清系统盘",
    intent: "清出 50GB",
    supervisorBotId: admin.id,
  });
  const conv = store.get<Conversation>("conversations", conversation.id)!;
  store.put("conversations", { ...conv, botIds: [...conv.botIds, executor.id] });
  return { store, admin, executor, bystander, goal, conversation };
}

function deniedGate(gate: ReturnType<typeof goalGate>): GoalGateDeny {
  assert.ok(gate && !gate.allow, "expected the gate to deny");
  return gate;
}

function activate(store: WorkbenchStore, goal: Goal): Goal {
  const next: Goal = { ...goal, status: "active" };
  store.saveGoal(next);
  return next;
}

function task(goalId: string, overrides: Partial<GoalTask> = {}): GoalTask {
  return {
    id: "gt1",
    goalId,
    title: "清理缓存",
    brief: "清理 ~/Library/Caches",
    status: "open",
    reworkCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function plan(goalId: string, taskId: string, estimatedRuns = 2): GoalPlan {
  return {
    id: "plan-1",
    goalId,
    taskId,
    authorBotId: "exec-1",
    version: 1,
    what: { steps: ["清理缓存"], touches: ["~/Library/Caches"] },
    actions: [],
    risk: { reversible: true, backups: [], rollback: "不需要" },
    objective: { metricId: "m1", statement: "空间达到 50GB", target: 50, measure: "df -h", howToProve: "df 输出" },
    budget: { quotedCny: 4, basis: "两轮", estimatedRuns },
    durationDays: 1,
    checkpoints: [],
    stopAndAsk: [],
    status: "approved",
    createdAt: 1,
    updatedAt: 1,
  };
}

test("ordinary conversations have no gate", () => {
  const { store, admin, executor } = fixture();
  const privateConv = store.privateConversation(admin.id);
  assert.equal(goalGate(store, { conversationId: privateConv.id, botId: admin.id }), undefined);
  assert.equal(goalGate(store, { conversationId: privateConv.id, botId: executor.id }), undefined);
  assert.equal(goalSupervisorBotId(store, store.get<Conversation>("conversations", privateConv.id)!), undefined);
});

test("supervisor gate allows aligning and active goals with a flat hold, denies paused/ended goals", () => {
  const { store, admin, conversation, goal } = fixture();
  const aligning = goalGate(store, { conversationId: conversation.id, botId: admin.id });
  assert.ok(aligning?.allow);
  assert.equal(aligning.role, "supervisor");
  assert.equal(aligning.reserveCny, SUPERVISOR_RESERVE_CNY);

  const active = activate(store, goal);
  const allowed = goalGate(store, { conversationId: conversation.id, botId: admin.id });
  assert.ok(allowed?.allow);
  assert.equal(allowed.goal.id, active.id);
  assert.equal(goalSupervisorBotId(store, store.get<Conversation>("conversations", conversation.id)!), admin.id);

  store.saveGoal({ ...active, status: "paused" });
  const paused = goalGate(store, { conversationId: conversation.id, botId: admin.id });
  assert.equal(paused?.allow, false);
  assert.equal(paused.reason, "goal_paused");
  assert.match(paused.message, /暂停/);

  store.saveGoal({ ...active, status: "achieved" });
  const achieved = goalGate(store, { conversationId: conversation.id, botId: admin.id });
  assert.equal(achieved?.allow, false);
  assert.equal(achieved.reason, "goal_not_active");
});

test("executor gate follows task state and rejects unknown or unassigned executors", () => {
  const { store, goal, conversation, executor, bystander } = fixture();
  const g = activate(store, goal);
  // aligning/active transition: executor cannot run before the goal is active
  const aligningGoal = { ...g, status: "aligning" as const };
  store.saveGoal(aligningGoal);
  const aligning = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.equal(aligning?.allow, false);
  assert.equal(aligning.reason, "goal_not_active");

  store.saveGoal(g);
  // active but no task for this bot
  assert.equal(deniedGate(goalGate(store, { conversationId: conversation.id, botId: bystander.id })).reason, "no_task");

  store.saveGoalTask(task(g.id, { assigneeBotId: executor.id, status: "open" }));
  const open = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.equal(open?.allow, false);
  assert.equal(open.reason, "no_task");

  store.saveGoalTask(task(g.id, { assigneeBotId: executor.id, status: "assigned" }));
  const assigned = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.ok(assigned?.allow);
  assert.equal(assigned.role, "executor");
  assert.equal(assigned.reserveCny, 1);

  store.saveGoalTask(task(g.id, { assigneeBotId: executor.id, status: "plan_pending" }));
  const pending = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.ok(pending?.allow);
  assert.equal(pending.reserveCny, 1);

  store.saveGoalTask(task(g.id, { assigneeBotId: executor.id, status: "done" }));
  // without a task hint a finished task is simply not found …
  assert.equal(deniedGate(goalGate(store, { conversationId: conversation.id, botId: executor.id })).reason, "no_task");
  // … while the run's bound task reports the finished state explicitly
  const done = goalGate(store, { conversationId: conversation.id, botId: executor.id, goalTaskId: "gt1" });
  assert.equal(done?.allow, false);
  assert.equal(done.reason, "task_finished");

  store.saveGoalTask(task(g.id, { assigneeBotId: executor.id, status: "blocked", suspendedOn: "budget" }));
  const blocked = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.equal(blocked?.allow, false);
  assert.equal(blocked.reason, "task_blocked");
  assert.match(blocked.message, /预算/);

  // explicit goalTaskId narrows the lookup to that task
  store.saveGoalTask(task(g.id, { id: "gt2", assigneeBotId: bystander.id, status: "assigned" }));
  assert.equal(
    deniedGate(goalGate(store, { conversationId: conversation.id, botId: executor.id, goalTaskId: "gt2" })).reason,
    "no_task",
  );
  const narrowed = goalGate(store, {
    conversationId: conversation.id,
    botId: bystander.id,
    goalTaskId: "gt2",
  });
  assert.ok(narrowed?.allow);
  assert.equal(narrowed.task?.id, "gt2");
});

test("executor budget gate reserves approved/estimatedRuns and stops when exhausted", () => {
  const { store, goal, conversation, executor } = fixture();
  const g = activate(store, goal);
  const p = plan(g.id, "gt1", 2);
  store.saveGoalTask(task(g.id, { assigneeBotId: executor.id, status: "authorized", activePlanId: p.id, approvedBudgetCny: 4 }));
  store.saveGoalPlan(p);

  const first = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.ok(first?.allow);
  assert.equal(first.reserveCny, 2);

  store.recordRunUsage({
    id: "run-1",
    goalId: g.id,
    taskId: "gt1",
    runId: "run-1",
    role: "executor",
    amountCny: 1.5,
    priced: true,
    at: 10,
  });
  // 1.5 spent + 2 next hold would exceed the 4 cap only if another hold is active; check gate
  const second = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.ok(second?.allow);

  // Now add an active hold of 2: 1.5 + 2 + 2 = 5.5 > 4 → denied
  store.saveGoalReservation({
    id: "hold-1",
    goalId: g.id,
    taskId: "gt1",
    runId: "run-live",
    role: "executor",
    amountCny: 2,
    createdAt: 20,
  });
  const denied = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.equal(denied?.allow, false);
  assert.equal(denied.reason, "budget");
  assert.match(denied.message, /预算用完了/);
  assert.equal(denied.task?.id, "gt1");
});

test("unpriced executor runs stop at the fallback cap and block with unpriced", () => {
  const { store, goal, conversation, executor } = fixture();
  const g = activate(store, goal);
  const p = plan(g.id, "gt1", 2);
  store.saveGoalTask(task(g.id, { assigneeBotId: executor.id, status: "authorized", activePlanId: p.id, approvedBudgetCny: 4 }));
  store.saveGoalPlan(p);
  for (let index = 0; index < 20; index += 1) {
    store.recordRunUsage({
      id: `run-u${index}`,
      goalId: g.id,
      taskId: "gt1",
      runId: `run-u${index}`,
      role: "executor",
      amountCny: 0,
      tokens: 1000,
      calls: 1,
      priced: false,
      at: 10 + index,
    });
  }
  const denied = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.equal(denied?.allow, false);
  assert.equal(denied.reason, "unpriced");
  assert.match(denied.message, /未计价/);
  applyGoalGateDenial(store, denied, 900);
  const blocked = store.goalTask("gt1");
  assert.equal(blocked?.status, "blocked");
  assert.equal(blocked?.suspendedOn, "unpriced");
  assert.ok(store.get<Message>("messages", "goal-card:budget:gt1:900"));
});

test("applyGoalGateDenial blocks a budget-exhausted task with a card, a group line and an event", () => {
  const { store, goal, conversation, executor } = fixture();
  const g = activate(store, goal);
  const p = plan(g.id, "gt1", 2);
  store.saveGoalTask(task(g.id, { assigneeBotId: executor.id, status: "authorized", activePlanId: p.id, approvedBudgetCny: 4 }));
  store.saveGoalPlan(p);
  store.saveGoalReservation({
    id: "hold-1",
    goalId: g.id,
    taskId: "gt1",
    runId: "run-live",
    role: "executor",
    amountCny: 4,
    createdAt: 20,
  });
  const denied = goalGate(store, { conversationId: conversation.id, botId: executor.id });
  assert.equal(denied?.allow, false);
  applyGoalGateDenial(store, denied, 500);
  const blocked = store.goalTask("gt1");
  assert.equal(blocked?.status, "blocked");
  assert.equal(blocked?.suspendedOn, "budget");
  const card = store.get<Message>("messages", "goal-card:budget:gt1:500");
  assert.ok(card);
  assert.equal(card.role, "system");
  assert.ok(store.get<Message>("messages", "goal-line:gate:gt1:500"));
  const events = store.eventsAfter(0);
  assert.ok(events.some((event) => event.type === "goal.gate.denied"));
});

test("appendGoalSystemLine is idempotent per key and stays after existing messages", () => {
  const { store, admin, conversation } = fixture();
  store.put<Message>("messages", {
    id: "m1",
    conversationId: conversation.id,
    role: "assistant",
    botId: admin.id,
    blocks: [{ id: "text", kind: "text", text: "hello" }],
    final: true,
    createdAt: 100,
    updatedAt: 100,
  });
  appendGoalSystemLine(store, conversation.id, "k1", "第一行", 1);
  const first = store.get<Message>("messages", "goal-line:k1");
  assert.ok(first);
  assert.equal(first.createdAt, 101);
  appendGoalSystemLine(store, conversation.id, "k1", "改标题", 2);
  const line = store.get<Message>("messages", "goal-line:k1");
  const block = line?.blocks[0];
  assert.equal(block?.kind === "text" ? block.text : undefined, "第一行");
});

test("reserveGoalRun holds the gate estimate per run and is idempotent", () => {
  const { store, admin, executor, goal, conversation } = fixture();
  activate(store, goal);
  const adminRun = reserveGoalRun(store, { conversationId: conversation.id, botId: admin.id, runId: "run-admin", now: 100 });
  assert.ok(adminRun);
  assert.equal(adminRun.amountCny, SUPERVISOR_RESERVE_CNY);
  assert.equal(adminRun.role, "supervisor");
  assert.equal(adminRun.runId, "run-admin");
  assert.equal(adminRun.taskId, undefined);
  const again = reserveGoalRun(store, { conversationId: conversation.id, botId: admin.id, runId: "run-admin", now: 200 });
  assert.equal(again?.id, adminRun.id);
  assert.equal(store.listGoalReservations().length, 1);

  // executor without a task gets no hold
  const denied = reserveGoalRun(store, { conversationId: conversation.id, botId: executor.id, runId: "run-exec" });
  assert.equal(denied, undefined);
  // ordinary conversations get no hold
  const privateConv = store.privateConversation(admin.id);
  assert.equal(reserveGoalRun(store, { conversationId: privateConv.id, botId: admin.id, runId: "run-private" }), undefined);
});

test("settleGoalRun charges the held estimate, then updates the same row with real usage", () => {
  const { store, admin, goal, conversation } = fixture();
  activate(store, goal);
  const submission = store.beginSubmission({
    submissionId: "sub-admin",
    conversationId: conversation.id,
    botId: admin.id,
    message: "把系统盘清出 50GB",
  });
  store.put<Run>("runs", {
    id: "run-admin",
    taskId: submission.task.id,
    sessionKey: "agent:admin:livingbot:group:conv-1",
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: 1,
  });
  const hold = reserveGoalRun(store, { conversationId: conversation.id, botId: admin.id, runId: "run-admin", now: 100 });
  assert.ok(hold);

  const attribution = goalAttribution(store, "run-admin");
  assert.equal(attribution?.goalId, goal.id);
  assert.equal(attribution?.role, "supervisor");

  const settled = settleGoalRun(store, { runId: "run-admin", at: 200 });
  assert.ok(settled);
  assert.equal(settled.amountCny, SUPERVISOR_RESERVE_CNY);
  assert.equal(settled.role, "supervisor");
  assert.equal(settled.goalId, goal.id);
  const reservation = store.listGoalReservations().find((item) => item.runId === "run-admin");
  assert.equal(reservation?.settledAt, 200);

  const recomputed = settleGoalRun(store, {
    runId: "run-admin",
    amountCny: 0.12,
    tokens: 500,
    calls: 3,
    priced: false,
    at: 300,
  });
  assert.equal(recomputed?.id, settled.id);
  assert.equal(recomputed?.amountCny, 0.12);
  assert.equal(recomputed?.tokens, 500);
  assert.equal(recomputed?.calls, 3);
  assert.equal(recomputed?.unpriced, true);
  assert.equal(recomputed?.priced, false);
  assert.equal(store.goalLedger(goal.id).length, 1);
  assert.ok(store.eventsAfter(0).some((event) => event.type === "goal.ledger.recorded"));
});

test("settleGoalRun ignores runs outside a goal conversation", () => {
  const { store, admin } = fixture();
  const privateConv = store.privateConversation(admin.id);
  const submission = store.beginSubmission({
    submissionId: "sub-private",
    conversationId: privateConv.id,
    botId: admin.id,
    message: "普通聊天",
  });
  store.put<Run>("runs", {
    id: "run-private",
    taskId: submission.task.id,
    sessionKey: "agent:admin:explicit:livingbot-main",
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: 1,
  });
  assert.equal(goalAttribution(store, "run-private"), undefined);
  assert.equal(settleGoalRun(store, { runId: "run-private", at: 10 }), undefined);
  assert.equal(store.listGoalLedger().length, 0);
});

test("liveRunIds lists non-terminal runs and orphan holds are released on cleanup", () => {
  const { store, admin, goal, conversation } = fixture();
  activate(store, goal);
  store.put<Run>("runs", {
    id: "run-live",
    taskId: "t-live",
    sessionKey: "agent:admin:livingbot:group:conv-1",
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: 1,
  });
  store.put<Run>("runs", {
    id: "run-done",
    taskId: "t-done",
    sessionKey: "agent:admin:livingbot:group:conv-1",
    generation: 1,
    state: "completed",
    lastSequence: 0,
    createdAt: 1,
  });
  store.saveGoalReservation({
    id: "hold-live",
    goalId: goal.id,
    runId: "run-live",
    role: "supervisor",
    amountCny: 0.5,
    createdAt: 1,
  });
  store.saveGoalReservation({
    id: "hold-orphan",
    goalId: goal.id,
    runId: "run-gone",
    role: "supervisor",
    amountCny: 0.5,
    createdAt: 1,
  });
  const live = liveRunIds(store);
  assert.deepEqual([...live], ["run-live"]);
  const released = store.releaseOrphanGoalReservations(live, 500);
  assert.equal(released.length, 1);
  assert.equal(released[0]?.id, "hold-orphan");
  assert.equal(released[0]?.releasedAt, 500);
  const remaining = store.listGoalReservations();
  assert.equal(remaining.find((item) => item.id === "hold-live")?.releasedAt, undefined);
  assert.equal(remaining.find((item) => item.id === "hold-orphan")?.releasedAt, 500);
  void admin;
  void conversation;
});
