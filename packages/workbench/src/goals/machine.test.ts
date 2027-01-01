import assert from "node:assert/strict";
import test from "node:test";
import type { Goal, GoalBrief, GoalPlan, GoalTask } from "../contracts.ts";
import {
  DAY_MS,
  applyEscalationChoice,
  canAssignTask,
  canCreateTask,
  cancelGoalTasks,
  findPathConflict,
  isTaskFinished,
  newGoal,
  pausedDurationMs,
  pauseGoalTasks,
  resumeGoalTasks,
  transitionGoal,
  transitionTask,
} from "./machine.ts";

function goal(overrides: Partial<Goal> = {}): Goal {
  return { ...newGoal({ id: "g1", title: "项目", intent: "一句", conversationId: "c1", createdAt: 0 }), ...overrides };
}

function brief(overrides: Partial<GoalBrief> = {}): GoalBrief {
  return {
    id: "b1",
    goalId: "g1",
    version: 1,
    status: "pending_user",
    summary: "总结",
    kind: "outcome",
    metrics: [],
    constraints: [],
    acceptance: "达成",
    createdAt: 1,
    ...overrides,
  };
}

function task(overrides: Partial<GoalTask> = {}): GoalTask {
  return {
    id: "t1",
    goalId: "g1",
    title: "任务",
    brief: "说明",
    status: "open",
    reworkCount: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function plan(overrides: Partial<GoalPlan> = {}): GoalPlan {
  return {
    id: "p1",
    goalId: "g1",
    taskId: "t1",
    authorBotId: "bot-exec",
    version: 1,
    checkpoints: [],
    stopAndAsk: [],
    status: "pending_user",
    what: { steps: ["s"], touches: ["~/x"] },
    objective: { metricId: "m1", statement: "st", measure: "m", target: 1, howToProve: "p" },
    budget: { quotedCny: 10, basis: "b", estimatedRuns: 5 },
    durationDays: 2,
    risk: { reversible: true, backups: ["~/x-backup"], rollback: "r" },
    actions: [],
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

test("new goals start aligning, with no brief version and empty hard rules", () => {
  const g = newGoal({ id: "g1", title: "t", intent: "i", conversationId: "c", createdAt: 5 });
  assert.equal(g.status, "aligning");
  assert.equal(g.briefVersion, 0);
  assert.deepEqual(g.hardRules, { requireUserFor: [], requireUserPaths: [] });
  assert.notEqual(g.hardRules, newGoal({ id: "g2", title: "t", intent: "i", conversationId: "c", createdAt: 5 }).hardRules);
});

test("confirm_brief activates the goal only from aligning with a matching pending brief", () => {
  const aligning = goal();
  const wrongGoal = transitionGoal(aligning, { type: "confirm_brief", brief: brief({ goalId: "other" }), at: 10 });
  assert.equal(wrongGoal.ok, false);
  const alreadyConfirmed = transitionGoal(aligning, {
    type: "confirm_brief",
    brief: brief({ status: "confirmed" }),
    at: 10,
  });
  assert.equal(alreadyConfirmed.ok, false);

  const result = transitionGoal(aligning, { type: "confirm_brief", brief: brief({ version: 2 }), at: 10 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.goal.status, "active");
  assert.equal(result.goal.briefVersion, 2);
  assert.equal(result.goal.brief?.status, "confirmed");
  assert.equal(result.goal.brief?.confirmedAt, 10);
  assert.equal(result.supersedeTargetId, undefined);
  // cannot confirm twice
  assert.equal(
    transitionGoal(result.goal, { type: "confirm_brief", brief: brief(), at: 11 }).ok,
    false,
  );
});

test("confirm_brief on a superseding goal reports the old goal only at confirmation", () => {
  const replacement = goal({ id: "g2", supersedesId: "g1" });
  const pending = transitionGoal(replacement, { type: "confirm_brief", brief: brief({ goalId: "g2" }), at: 7 });
  assert.equal(pending.ok, true);
  if (!pending.ok) return;
  assert.equal(pending.supersedeTargetId, "g1");
});

test("goal lifecycle: pause/resume/achieve/reopen/abort/supersede", () => {
  const active = goal({ status: "active", briefVersion: 1 });
  const paused = transitionGoal(active, { type: "pause", at: 100 });
  assert.equal(paused.ok, true);
  if (!paused.ok) return;
  assert.equal(paused.goal.status, "paused");
  assert.equal(pausedDurationMs(paused.goal, 160), 60);

  const resumed = transitionGoal(paused.goal, { type: "resume", at: 200 });
  assert.equal(resumed.ok, true);
  if (!resumed.ok) return;
  assert.equal(resumed.goal.status, "active");
  assert.equal(resumed.goal.pausedAt, undefined);

  // aligning goals cannot be paused, paused cannot be achieved
  assert.equal(transitionGoal(goal(), { type: "pause", at: 1 }).ok, false);
  assert.equal(transitionGoal(paused.goal, { type: "achieve", at: 1 }).ok, false);

  const achieved = transitionGoal(active, { type: "achieve", at: 300 });
  assert.equal(achieved.ok, true);
  if (!achieved.ok) return;
  assert.equal(achieved.goal.status, "achieved");
  const reopened = transitionGoal(achieved.goal, { type: "reopen", at: 400 });
  assert.equal(reopened.ok, true);
  if (!reopened.ok) return;
  assert.equal(reopened.goal.status, "active");
  assert.equal(reopened.goal.closedAt, undefined);

  const aborted = transitionGoal(paused.goal, { type: "abort", reason: "不做了", at: 500 });
  assert.equal(aborted.ok, true);
  if (!aborted.ok) return;
  assert.equal(aborted.goal.status, "aborted");
  assert.equal(aborted.goal.closeReason, "不做了");
  assert.equal(transitionGoal(aborted.goal, { type: "abort", at: 600 }).ok, false);

  const superseded = transitionGoal(active, { type: "supersede", at: 700 });
  assert.equal(superseded.ok, true);
  if (!superseded.ok) return;
  assert.equal(superseded.goal.status, "superseded");

  // brief-less active goal cannot achieve
  assert.equal(
    transitionGoal(goal({ status: "active", briefVersion: 0 }), { type: "achieve", at: 1 }).ok,
    false,
  );
});

test("task flow: assign → submit_plan → authorize → submit_evidence → accept", () => {
  let current = task();
  const assigned = transitionTask(current, { type: "assign", botId: "b1", at: 1 });
  assert.equal(assigned.ok, true);
  if (!assigned.ok) return;
  assert.equal(assigned.value.status, "assigned");
  current = assigned.value;

  // cannot submit plan before assignment
  assert.equal(transitionTask(task(), { type: "submit_plan", at: 1 }).ok, false);

  const pending = transitionTask(current, { type: "submit_plan", at: 2 });
  assert.equal(pending.ok, true);
  if (!pending.ok) return;
  current = pending.value;
  assert.equal(current.status, "plan_pending");

  // authorize: plan must match, amount must be positive, must cover spent
  assert.equal(
    transitionTask(current, { type: "authorize", plan: plan({ taskId: "other" }), approvedCny: 10, at: 3 }).ok,
    false,
  );
  assert.equal(
    transitionTask(current, { type: "authorize", plan: plan(), approvedCny: 0, at: 3 }).ok,
    false,
  );
  assert.equal(
    transitionTask(current, { type: "authorize", plan: plan(), approvedCny: 5, spentCny: 6, at: 3 }).ok,
    false,
  );

  const authorized = transitionTask(current, { type: "authorize", plan: plan(), approvedCny: 8, at: 10 });
  assert.equal(authorized.ok, true);
  if (!authorized.ok) return;
  current = authorized.value;
  assert.equal(current.status, "authorized");
  assert.equal(current.activePlanId, "p1");
  assert.equal(current.approvedBudgetCny, 8);
  assert.equal(current.dueAt, 10 + 2 * DAY_MS);

  const submitted = transitionTask(current, { type: "submit_evidence", at: 20 });
  assert.equal(submitted.ok, true);
  if (!submitted.ok) return;
  current = submitted.value;
  assert.equal(current.status, "submitted");

  const done = transitionTask(current, { type: "accept", at: 30 });
  assert.equal(done.ok, true);
  if (!done.ok) return;
  assert.equal(done.value.status, "done");
  assert.equal(isTaskFinished(done.value), true);
  // finished tasks cannot be cancelled or re-blocked
  assert.equal(transitionTask(done.value, { type: "cancel", at: 31 }).ok, false);
  assert.equal(transitionTask(done.value, { type: "block", suspendedOn: "budget", at: 31 }).ok, false);
});

test("rework increments and override_acceptance reopens a done task", () => {
  const submitted = task({ status: "submitted", reworkCount: 0 });
  const rework = transitionTask(submitted, { type: "rework", at: 5 });
  assert.equal(rework.ok, true);
  if (!rework.ok) return;
  assert.equal(rework.value.status, "rework");
  assert.equal(rework.value.reworkCount, 1);

  const resubmit = transitionTask(rework.value, { type: "resubmit", at: 6 });
  assert.equal(resubmit.ok, true);
  if (!resubmit.ok) return;
  assert.equal(resubmit.value.status, "authorized");

  const overridden = transitionTask(task({ status: "done", reworkCount: 1 }), { type: "override_acceptance", at: 7 });
  assert.equal(overridden.ok, true);
  if (!overridden.ok) return;
  assert.equal(overridden.value.status, "rework");
  assert.equal(overridden.value.reworkCount, 2);
});

test("block/unblock keeps the previous status; pause/resume shifts dueAt by paused time", () => {
  const authorized = task({ status: "authorized", approvedBudgetCny: 10, dueAt: 1000 });
  const blocked = transitionTask(authorized, { type: "block", suspendedOn: "budget", at: 10 });
  assert.equal(blocked.ok, true);
  if (!blocked.ok) return;
  assert.equal(blocked.value.status, "blocked");
  assert.equal(blocked.value.resumeTo, "authorized");
  const unblocked = transitionTask(blocked.value, { type: "unblock", at: 20 });
  assert.equal(unblocked.ok, true);
  if (!unblocked.ok) return;
  assert.equal(unblocked.value.status, "authorized");
  assert.equal(unblocked.value.dueAt, 1000);

  const paused = transitionTask(authorized, { type: "pause", at: 30 });
  assert.equal(paused.ok, true);
  if (!paused.ok) return;
  assert.equal(paused.value.suspendedOn, "paused");
  // paused tasks cannot be unblocked directly
  assert.equal(transitionTask(paused.value, { type: "unblock", at: 31 }).ok, false);

  const resumed = transitionTask(paused.value, { type: "resume", pausedMs: 500, at: 530 });
  assert.equal(resumed.ok, true);
  if (!resumed.ok) return;
  assert.equal(resumed.value.status, "authorized");
  assert.equal(resumed.value.dueAt, 1500);
});

test("reject_plan cancels or clears the assignment for reassign", () => {
  const pending = task({ status: "plan_pending", assigneeBotId: "b1", assignReason: "擅长" });
  const cancelled = transitionTask(pending, { type: "reject_plan", mode: "cancel", at: 1 });
  assert.equal(cancelled.ok, true);
  if (cancelled.ok) assert.equal(cancelled.value.status, "cancelled");

  const reassigned = transitionTask(pending, { type: "reject_plan", mode: "reassign", at: 1 });
  assert.equal(reassigned.ok, true);
  if (!reassigned.ok) return;
  assert.equal(reassigned.value.status, "open");
  assert.equal(reassigned.value.assigneeBotId, undefined);
  assert.equal(reassigned.value.activePlanId, undefined);
});

test("escalation: four choices; reassign spawns a clean replacement; scope/terminate cancel", () => {
  const authorized = task({ status: "authorized", dueAt: 1000, reworkCount: 2 });
  const escalated = transitionTask(authorized, { type: "escalate", at: 10 });
  assert.equal(escalated.ok, true);
  if (!escalated.ok) return;
  assert.equal(escalated.value.suspendedOn, "escalated");
  assert.equal(transitionTask(escalated.value, { type: "escalate", at: 11 }).ok, false);

  const cont = applyEscalationChoice(escalated.value, "continue", { at: 20, extendMs: 100 });
  assert.equal(cont.ok, true);
  if (!cont.ok) return;
  assert.equal(cont.task.status, "authorized");
  assert.equal(cont.task.dueAt, 1100);
  assert.equal(cont.spawnReplacement, false);
  assert.equal(cont.goalOutcome, "none");

  const reassign = applyEscalationChoice(escalated.value, "reassign", { at: 20, extendMs: 0 });
  assert.equal(reassign.ok, true);
  if (!reassign.ok) return;
  assert.equal(reassign.task.status, "cancelled");
  assert.equal(reassign.spawnReplacement, true);
  assert.equal(reassign.reworkCountReset, true);
  assert.equal(reassign.goalOutcome, "none");

  const scope = applyEscalationChoice(escalated.value, "change_scope", { at: 20, extendMs: 0 });
  assert.equal(scope.ok, true);
  if (!scope.ok) return;
  assert.equal(scope.goalOutcome, "supersede");

  const stop = applyEscalationChoice(escalated.value, "terminate", { at: 20, extendMs: 0 });
  assert.equal(stop.ok, true);
  if (!stop.ok) return;
  assert.equal(stop.goalOutcome, "abort");

  // only escalated tasks can take a choice
  assert.equal(applyEscalationChoice(authorized, "continue", { at: 1, extendMs: 0 }).ok, false);
});

test("pause/resume/cancel apply to whole task lists and leave finished tasks alone", () => {
  const tasks = [
    task({ id: "a", status: "authorized", dueAt: 100 }),
    task({ id: "b", status: "open" }),
    task({ id: "c", status: "done" }),
  ];
  const paused = pauseGoalTasks(tasks, 10);
  assert.equal(paused[0].suspendedOn, "paused");
  assert.equal(paused[1].status, "open");
  assert.equal(paused[2].status, "done");
  const resumed = resumeGoalTasks(paused, 50, 60);
  assert.equal(resumed[0].status, "authorized");
  assert.equal(resumed[0].dueAt, 150);
  const cancelled = cancelGoalTasks(tasks, 70);
  assert.equal(cancelled[0].status, "cancelled");
  assert.equal(cancelled[1].status, "cancelled");
  assert.equal(cancelled[2].status, "done");
});

test("guards: create/assign permissions", () => {
  const active = goal({ status: "active", briefVersion: 1 });
  assert.equal(canCreateTask(active).ok, true);
  assert.equal(canCreateTask(goal()).ok, false);
  assert.equal(canCreateTask(goal({ status: "active", briefVersion: 0 })).ok, false);

  const openTask = task({ id: "t1", status: "open" });
  assert.equal(
    canAssignTask({ goal: active, task: openTask, tasks: [], assigneeBotId: "b1", supervisorBotId: "s1" }).ok,
    true,
  );
  assert.equal(
    canAssignTask({ goal: active, task: openTask, tasks: [], assigneeBotId: "s1", supervisorBotId: "s1" }).ok,
    false,
  );
  // the bin cannot have two authorized tasks at once
  const busy = [task({ id: "t9", assigneeBotId: "b1", status: "authorized" })];
  assert.equal(
    canAssignTask({ goal: active, task: openTask, tasks: busy, assigneeBotId: "b1", supervisorBotId: "s1" }).ok,
    false,
  );
  // reassigning the same task to the same bot is not a conflict with itself
  const selfAssigned = { ...openTask, assigneeBotId: "b1" };
  assert.equal(
    canAssignTask({
      goal: active,
      task: selfAssigned,
      tasks: [task({ id: "t1", assigneeBotId: "b1", status: "authorized" })],
      assigneeBotId: "b1",
      supervisorBotId: "s1",
    }).ok,
    true,
  );
});

test("findPathConflict is bidirectional and segment-wise", () => {
  const writers = [
    { taskId: "t1", targets: ["/Users/me/notes"] },
    { taskId: "t2", targets: ["/Users/me/notesOld"] },
  ];
  assert.equal(findPathConflict(["/Users/me/notes/a.md"], writers, "t9"), "t1");
  assert.equal(findPathConflict(["/Users/me/notesOld/b"], writers, "t9"), "t2");
  assert.equal(findPathConflict(["/Users/me/notes/sub/deeper"], writers, "t9"), "t1");
  assert.equal(findPathConflict(["/Users/me/notes"], writers, "t9"), "t1");
  assert.equal(findPathConflict(["/Users/me/other"], writers, "t9"), undefined);
  // the task holding the path can rewrite its own files
  assert.equal(findPathConflict(["/Users/me/notes/a.md"], writers, "t1"), undefined);
  // requested parent covers held child
  assert.equal(findPathConflict(["/Users/me"], writers, "t9"), "t1");
});
