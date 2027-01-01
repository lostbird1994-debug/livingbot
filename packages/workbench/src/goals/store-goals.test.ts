import assert from "node:assert/strict";
import test from "node:test";
import type { Conversation, GoalTask, ScratchpadItem, Task } from "../contracts.ts";
import { WorkbenchStore } from "../store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../system-policy.ts";

const DAY = 24 * 60 * 60 * 1000;

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const admin = store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
  const adminConversation = store.privateConversation(admin.id);
  return { store, admin, adminConversation };
}

function goalTask(overrides: Partial<GoalTask> = {}): GoalTask {
  return {
    id: "gt1",
    goalId: "g1",
    title: "清系统盘",
    brief: "清理缓存",
    status: "open",
    reworkCount: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

test("createGoal builds the project group 1:1 and only the super admin may supervise", () => {
  const { store, admin } = fixture();
  const executor = store.createBot({ name: "执行员", agentId: "exec-1" });
  assert.throws(
    () => store.createGoal({ title: "项目", intent: "一句话", supervisorBotId: executor.id }),
    /super admin/i,
  );

  const { goal, conversation } = store.createGoal({
    title: "系统盘空间管家",
    intent: "把系统盘清出 50 GB",
    supervisorBotId: admin.id,
  });
  assert.equal(goal.status, "aligning");
  assert.equal(goal.briefVersion, 0);
  assert.equal(conversation.kind, "group");
  assert.equal(conversation.goalId, goal.id);
  assert.deepEqual(conversation.botIds, [admin.id]);
  assert.equal(store.goalByConversation(conversation.id)?.id, goal.id);

  // one conversation cannot host a second goal
  assert.throws(
    () =>
      store.createGoal({
        title: "再来一个",
        intent: "再来",
        supervisorBotId: admin.id,
        conversationId: conversation.id,
      }),
    /already exists/i,
  );
  // changing a goal's conversation is rejected
  assert.throws(
    () => store.saveGoal({ ...goal, conversationId: "other-conversation" }),
    /cannot change/i,
  );
});

test("renameGoal renames the project group with it", () => {
  const { store, admin } = fixture();
  const { goal, conversation } = store.createGoal({
    title: "旧名字",
    intent: "一句话",
    supervisorBotId: admin.id,
  });
  const renamed = store.renameGoal(goal.id, "新名字", 123);
  assert.equal(renamed.title, "新名字");
  assert.equal(store.get<{ title: string }>("conversations", conversation.id)?.title, "新名字");
});

test("project to-dos are exempt from 3-day purge and clear-done, and hidden from the global list", () => {
  const { store, admin } = fixture();
  const stale = "2020-01-01T00:00:00.000Z";
  const projectTodo: ScratchpadItem = {
    id: "todo-goal",
    botId: admin.id,
    title: "项目待办",
    status: "done",
    notes: "",
    createdAt: stale,
    updatedAt: stale,
    goalId: "g1",
    goalTaskId: "gt1",
  };
  const globalTodo: ScratchpadItem = {
    id: "todo-global",
    botId: admin.id,
    title: "全局待办",
    status: "done",
    notes: "",
    createdAt: stale,
    updatedAt: stale,
  };
  store.saveScratchpad(projectTodo);
  store.saveScratchpad(globalTodo);

  // 3-day purge only drops the global one
  const purged = store.purgeScratchpad(admin.id, Date.parse("2020-01-10T00:00:00.000Z"));
  assert.equal(purged, 1);
  assert.ok(store.get<ScratchpadItem>("scratchpad", "todo-goal"));
  assert.equal(store.get<ScratchpadItem>("scratchpad", "todo-global"), undefined);

  // clear-done keeps the project to-do too
  store.saveScratchpad({ ...globalTodo, id: "todo-global-2", removedAt: undefined });
  const cleared = store.clearScratchpadDone(admin.id);
  assert.equal(cleared, 1);
  assert.ok(store.get<ScratchpadItem>("scratchpad", "todo-goal"));

  // the global list never shows project items; the goal list does
  assert.deepEqual(store.listScratchpad(admin.id, true).map((item) => item.id), []);
  assert.deepEqual(store.listGoalScratchpad("g1", true).map((item) => item.id), ["todo-goal"]);
});

test("project conversations refuse clearing and deletion", () => {
  const { store, admin } = fixture();
  const { conversation } = store.createGoal({
    title: "项目",
    intent: "一句话",
    supervisorBotId: admin.id,
  });
  assert.throws(() => store.clearConversation(conversation.id), /不可清空/);
  assert.throws(() => store.deleteConversation(conversation.id), /不可删除/);
  assert.ok(store.get("conversations", conversation.id));
});

test("beginSubmission tags runs in a project group with the goal role and task", () => {
  const { store, admin } = fixture();
  const { goal, conversation } = store.createGoal({
    title: "项目",
    intent: "一句话",
    supervisorBotId: admin.id,
  });
  // supervisor turn: derived from the conversation, no task
  const supervisorRun = store.beginSubmission({
    submissionId: "s1",
    conversationId: conversation.id,
    botId: admin.id,
    message: "帮你对齐一下",
  });
  assert.deepEqual(supervisorRun.task.goal, { goalId: goal.id, role: "supervisor" });

  // executor turn: role + goalTaskId derived from the assigned task
  const executor = store.createBot({ name: "执行员", agentId: "exec-1" });
  const conv = store.get<Conversation>("conversations", conversation.id)!;
  store.put("conversations", { ...conv, botIds: [...conv.botIds, executor.id] });
  store.saveGoalTask(goalTask({ id: "gt1", goalId: goal.id, assigneeBotId: executor.id, status: "authorized" }));
  const executorRun = store.beginSubmission({
    submissionId: "s2",
    conversationId: conversation.id,
    botId: executor.id,
    message: "开始干活",
  });
  assert.deepEqual(executorRun.task.goal, {
    goalId: goal.id,
    goalTaskId: "gt1",
    role: "executor",
  });

  // explicit task id wins
  const explicitRun = store.beginSubmission({
    submissionId: "s3",
    conversationId: conversation.id,
    botId: executor.id,
    message: "接着干",
    goalTaskId: "gt-other",
  });
  assert.deepEqual(explicitRun.task.goal, {
    goalId: goal.id,
    goalTaskId: "gt-other",
    role: "executor",
  });

  // ordinary conversations stay untagged
  const other = store.createBot({ name: "普通", agentId: "plain" });
  const ordinary = store.beginSubmission({
    submissionId: "s4",
    conversationId: store.privateConversation(other.id).id,
    botId: other.id,
    message: "你好",
  });
  assert.equal(ordinary.task.goal, undefined);
  assert.ok((supervisorRun.task as Task).goal);
});

test("ledger upsert is idempotent by runId and backfills recomputes", () => {
  const { store } = fixture();
  const first = store.recordRunUsage({
    id: "r1",
    goalId: "g1",
    taskId: "gt1",
    runId: "run-1",
    role: "executor",
    amountCny: 1.5,
    priced: true,
    at: 100,
  });
  assert.equal(first.settledAt, 100);
  assert.equal(store.goalLedger("g1").length, 1);

  const again = store.recordRunUsage({
    id: "r1",
    goalId: "g1",
    taskId: "gt1",
    runId: "run-1",
    role: "executor",
    amountCny: 2.25,
    tokens: 900,
    priced: true,
    at: 200,
  });
  assert.equal(again.id, "run-1");
  assert.equal(again.amountCny, 2.25);
  assert.equal(again.tokens, 900);
  assert.equal(again.settledAt, 100);
  assert.equal(again.recomputedAt, 200);
  assert.equal(store.goalLedger("g1").length, 1);
  assert.equal(store.listGoalLedger().length, 1);
});

test("briefs and plans enforce unique versions; card messages are system rows", () => {
  const { store, admin } = fixture();
  const { goal, conversation } = store.createGoal({
    title: "项目",
    intent: "一句话",
    supervisorBotId: admin.id,
  });
  const brief = {
    id: "b1",
    goalId: goal.id,
    version: 1,
    status: "pending_user" as const,
    summary: "s",
    kind: "outcome" as const,
    metrics: [],
    constraints: [],
    acceptance: "a",
    createdAt: 1,
  };
  store.saveGoalBrief(brief);
  assert.throws(
    () => store.saveGoalBrief({ ...brief, id: "b2" }),
    /already exists/i,
  );
  assert.equal(store.currentGoalBrief(goal.id)?.version, 1);

  const task = store.saveGoalTask(goalTask({ id: "gt1", goalId: goal.id }));
  const plan = {
    id: "p1",
    goalId: goal.id,
    taskId: task.id,
    authorBotId: "exec",
    version: 1,
    what: { steps: ["a"], touches: ["~/x"] },
    actions: [],
    risk: { reversible: true, backups: [], rollback: "r" },
    objective: { metricId: "m1", statement: "s", target: 1, measure: "m", howToProve: "h" },
    budget: { quotedCny: 1, basis: "b", estimatedRuns: 1 },
    durationDays: 1,
    checkpoints: [],
    stopAndAsk: [],
    status: "pending_user" as const,
    createdAt: 1,
    updatedAt: 1,
  };
  store.saveGoalPlan(plan);
  assert.throws(() => store.saveGoalPlan({ ...plan, id: "p2" }), /already exists/i);

  // card message rows
  const card = store.appendGoalCardMessage({
    conversationId: conversation.id,
    cardType: "brief",
    cardId: "b1",
    at: 50,
  });
  assert.equal(card.role, "system");
  assert.equal(card.cardType, "brief");
  assert.equal(card.cardId, "b1");
  const again = store.appendGoalCardMessage({
    conversationId: conversation.id,
    cardType: "brief",
    cardId: "b1",
    at: 5000,
  });
  assert.equal(again.id, card.id);
  assert.equal(again.createdAt, card.createdAt);
  const next = store.appendGoalCardMessage({
    conversationId: conversation.id,
    cardType: "plan",
    cardId: "p1",
    at: 10,
  });
  assert.ok(next.createdAt > card.createdAt);
});

test("decisions and preferences round-trip; preferences switch defaults off", () => {
  const { store } = fixture();
  assert.equal(store.goalPreferencesEnabled(), false);
  store.setGoalPreferencesEnabled(true);
  assert.equal(store.goalPreferencesEnabled(), true);
  store.setGoalPreferencesEnabled(false);
  assert.equal(store.goalPreferencesEnabled(), false);
  store.setGoalPreferencesEnabled(true);

  store.recordGoalDecision({
    id: "d1",
    goalId: "g1",
    subject: "goal",
    subjectId: "g1",
    action: "pause",
    snapshot: {},
    at: 1,
  });
  store.recordGoalDecision({
    id: "d2",
    goalId: "g1",
    subject: "action",
    subjectId: "a1",
    action: "reject",
    snapshot: { actionKinds: ["delete"] },
    at: 2,
  });
  assert.deepEqual(store.goalDecisions("g1").map((decision) => decision.id), ["d1", "d2"]);
  assert.equal(store.listGoalDecisions().length, 2);

  store.saveGoalPreference({
    id: "pref1",
    text: "删除文件前更谨慎",
    scope: "delete",
    evidenceDecisionIds: ["d1", "d2"],
    status: "active",
    createdAt: 1,
    updatedAt: 1,
  });
  assert.equal(store.listGoalPreferences()[0]?.text, "删除文件前更谨慎");
});

test("orphan reservations release when their run is not live", () => {
  const { store } = fixture();
  store.saveGoalReservation({
    id: "h1",
    goalId: "g1",
    taskId: "gt1",
    runId: "live-run",
    role: "executor",
    amountCny: 2,
    createdAt: 1,
  });
  store.saveGoalReservation({
    id: "h2",
    goalId: "g1",
    taskId: "gt1",
    runId: "dead-run",
    role: "executor",
    amountCny: 2,
    createdAt: 1,
  });
  const released = store.releaseOrphanGoalReservations(new Set(["live-run"]), 99);
  assert.deepEqual(released.map((hold) => hold.id), ["h2"]);
  assert.equal(store.listGoalReservations().find((hold) => hold.id === "h2")?.releasedAt, 99);
  assert.equal(store.listGoalReservations().find((hold) => hold.id === "h1")?.releasedAt, undefined);
});
