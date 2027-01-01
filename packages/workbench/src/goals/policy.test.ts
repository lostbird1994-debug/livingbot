import assert from "node:assert/strict";
import test from "node:test";
import type { GoalActionTicket, PlannedAction } from "../contracts.ts";
import {
  GOAL_EXECUTOR_TOOLS,
  GOAL_SUPERVISOR_TOOLS,
  applyTicketUse,
  evaluateGoalCall,
  findUsableTicket,
  goalCallDigest,
  isGoalTool,
  matchPlannedAction,
  pathWithin,
  type GoalPolicyContext,
  type GoalPolicyTask,
  type GoalToolCall,
} from "./policy.ts";

const NOW = 1_000_000;

function action(overrides: Partial<PlannedAction> = {}): PlannedAction {
  return {
    id: "a1",
    tool: "exec",
    kind: "update",
    target: "~/notes",
    canonicalTargets: ["/Users/me/notes"],
    risk: "reversible",
    ...overrides,
  };
}

function task(overrides: Partial<GoalPolicyTask> = {}): GoalPolicyTask {
  return {
    id: "t1",
    status: "authorized",
    approvedBudgetCny: 10,
    dueAt: NOW + 60_000,
    activePlanId: "p1",
    ...overrides,
  };
}

function ctx(overrides: Partial<GoalPolicyContext> = {}): GoalPolicyContext {
  return {
    role: "executor",
    goalStatus: "active",
    briefConfirmed: true,
    task: task(),
    approvedPlan: { id: "p1", actions: [action()] },
    hardRules: { requireUserFor: [], requireUserPaths: [] },
    tickets: [],
    budget: { spentCny: 0, reservedCny: 0, reserveNextCny: 1 },
    now: NOW,
    ...overrides,
  };
}

function call(overrides: Partial<GoalToolCall> = {}): GoalToolCall {
  return {
    tool: "exec",
    kind: "update",
    canonicalTargets: ["/Users/me/notes/todo.md"],
    rawDigest: "d1",
    ...overrides,
  };
}

function ticket(overrides: Partial<GoalActionTicket> = {}): GoalActionTicket {
  return {
    id: "tk1",
    actionId: "ga1",
    goalId: "g1",
    taskId: "t1",
    digest: "d1",
    expiresAt: NOW + 60_000,
    createdAt: NOW - 1,
    ...overrides,
  };
}

test("isGoalTool matches exact names only", () => {
  for (const name of [...GOAL_SUPERVISOR_TOOLS, ...GOAL_EXECUTOR_TOOLS]) assert.equal(isGoalTool(name), true);
  assert.equal(isGoalTool("goal_open_evil"), false);
  assert.equal(isGoalTool("goal_unknown"), false);
  assert.equal(isGoalTool("exec"), false);
});

test("pathWithin is segment-wise, not prefix-wise", () => {
  assert.equal(pathWithin("/Users/me/Documents", "/Users/me/Documents"), true);
  assert.equal(pathWithin("/Users/me/Documents", "/Users/me/Documents/"), true);
  assert.equal(pathWithin("/Users/me/Documents/a/b", "/Users/me/Documents"), true);
  assert.equal(pathWithin("/Users/me/DocumentsOld", "/Users/me/Documents"), false);
  assert.equal(pathWithin("/Users/me/Other", "/Users/me/Documents"), false);
  assert.equal(pathWithin("/anything", "/"), true);
  assert.equal(pathWithin("relative/path", "/Users/me"), false);
  assert.equal(pathWithin("", "/Users/me"), false);
});

test("matchPlannedAction matches tool + kind + segment containment", () => {
  const actions = [action()];
  assert.equal(matchPlannedAction(actions, call())?.id, "a1");
  assert.equal(
    matchPlannedAction(actions, call({ tool: "other_tool" }))?.id,
    undefined,
  );
  assert.equal(matchPlannedAction(actions, call({ kind: "delete" })), undefined);
  assert.equal(
    matchPlannedAction(actions, call({ canonicalTargets: ["/Users/me/notesOld/x"] })),
    undefined,
  );
  assert.equal(matchPlannedAction(actions, call({ canonicalTargets: [] })), undefined);
  // every target of the call must fall inside the item
  assert.equal(
    matchPlannedAction(actions, call({ canonicalTargets: ["/Users/me/notes/a", "/etc/passwd"] })),
    undefined,
  );
});

test("goal tools and reads are always allowed, even when paused", () => {
  const paused = ctx({ goalStatus: "paused" });
  assert.deepEqual(evaluateGoalCall(paused, call({ tool: "goal_create_todos", kind: "other" })), {
    route: "allow",
    reason: "goal_tool",
  });
  assert.deepEqual(evaluateGoalCall(paused, call({ kind: "read" })), { route: "allow", reason: "read_only" });
});

test("supervisor writes are blocked, never proxied", () => {
  const decision = evaluateGoalCall(ctx({ role: "supervisor" }), call());
  assert.deepEqual(decision, { route: "block", reason: "supervisor_write", stopRun: true });
});

test("goal status and brief confirmation gate every write", () => {
  assert.deepEqual(evaluateGoalCall(ctx({ goalStatus: "paused" }), call()), {
    route: "block",
    reason: "goal_paused",
    stopRun: true,
  });
  assert.deepEqual(evaluateGoalCall(ctx({ goalStatus: "achieved" }), call()), {
    route: "block",
    reason: "goal_not_active",
    stopRun: true,
  });
  assert.deepEqual(evaluateGoalCall(ctx({ briefConfirmed: false }), call()), {
    route: "block",
    reason: "brief_unconfirmed",
    stopRun: true,
  });
});

test("tasks without authorization or past due are blocked", () => {
  assert.deepEqual(evaluateGoalCall(ctx({ task: undefined }), call()), {
    route: "block",
    reason: "no_authorization",
    stopRun: true,
  });
  assert.deepEqual(evaluateGoalCall(ctx({ task: task({ status: "done" }) }), call()), {
    route: "block",
    reason: "task_finished",
    stopRun: true,
  });
  assert.deepEqual(evaluateGoalCall(ctx({ task: task({ status: "cancelled" }) }), call()), {
    route: "block",
    reason: "no_authorization",
    stopRun: true,
  });
  assert.deepEqual(evaluateGoalCall(ctx({ task: task({ status: "plan_pending" }) }), call()), {
    route: "block",
    reason: "no_authorization",
    stopRun: true,
  });
  assert.deepEqual(evaluateGoalCall(ctx({ now: NOW + 1, task: task({ dueAt: NOW }) }), call()), {
    route: "block",
    reason: "expired",
    stopRun: true,
  });
});

test("budget gate blocks both near-limit runs and budget-suspended tasks", () => {
  assert.deepEqual(evaluateGoalCall(ctx({ budget: { spentCny: 9, reservedCny: 0, reserveNextCny: 2 } }), call()), {
    route: "block",
    reason: "budget_exhausted",
    stopRun: true,
  });
  assert.deepEqual(
    evaluateGoalCall(ctx({ task: task({ status: "blocked", suspendedOn: "budget" }) }), call()),
    { route: "block", reason: "budget_exhausted", stopRun: true },
  );
  assert.deepEqual(
    evaluateGoalCall(ctx({ task: task({ status: "blocked", suspendedOn: "unpriced" }) }), call()),
    { route: "block", reason: "budget_exhausted", stopRun: true },
  );
  // exactly at the cap still fits
  const exact = evaluateGoalCall(ctx({ budget: { spentCny: 8, reservedCny: 0, reserveNextCny: 2 } }), call());
  assert.equal(exact.route, "allow_proxy");
});

test("reversible in-plan calls are proxied with the checklist item", () => {
  const decision = evaluateGoalCall(ctx(), call());
  assert.deepEqual(decision, {
    route: "allow_proxy",
    reason: "in_plan_reversible",
    planId: "p1",
    checklistItemId: "a1",
  });
});

test("fail-closed: anything outside the plan goes to the user with a reason", () => {
  assert.deepEqual(
    evaluateGoalCall(ctx(), call({ canonicalTargets: ["/etc/hosts"] })),
    { route: "require_user", reason: "not_in_plan", stopRun: true },
  );
  assert.deepEqual(
    evaluateGoalCall(ctx(), call({ canonicalTargets: [] })),
    { route: "require_user", reason: "unresolved_path", stopRun: true },
  );
  assert.deepEqual(
    evaluateGoalCall(ctx(), call({ canonicalTargets: ["  "] })),
    { route: "require_user", reason: "unresolved_path", stopRun: true },
  );
  // risk on the plan item escalates
  assert.deepEqual(
    evaluateGoalCall(ctx({ approvedPlan: { id: "p1", actions: [action({ risk: "irreversible" })] } }), call()),
    { route: "require_user", reason: "irreversible", stopRun: true },
  );
  assert.deepEqual(
    evaluateGoalCall(ctx({ approvedPlan: { id: "p1", actions: [action({ risk: "system" })] } }), call()),
    { route: "require_user", reason: "system_action", stopRun: true },
  );
  // network needs approval even when listed in the plan
  assert.deepEqual(
    evaluateGoalCall(
      ctx({
        approvedPlan: {
          id: "p1",
          actions: [action({ kind: "network", canonicalTargets: [] })],
        },
      }),
      call({ kind: "network", canonicalTargets: undefined }),
    ),
    { route: "require_user", reason: "network", stopRun: true },
  );
  // plan mismatch (stale activePlanId)
  assert.deepEqual(
    evaluateGoalCall(ctx({ task: task({ activePlanId: "p2" }) }), call()),
    { route: "require_user", reason: "not_in_plan", stopRun: true },
  );
  // no plan at all
  assert.deepEqual(
    evaluateGoalCall(ctx({ approvedPlan: undefined }), call()),
    { route: "require_user", reason: "not_in_plan", stopRun: true },
  );
});

test("hard rules force user approval by kind and by path, and are never relaxed", () => {
  const byKind = evaluateGoalCall(
    ctx({ hardRules: { requireUserFor: ["update"], requireUserPaths: [] } }),
    call(),
  );
  assert.deepEqual(byKind, { route: "require_user", reason: "hard_rule_kind", stopRun: true });

  const byPath = evaluateGoalCall(
    ctx({ hardRules: { requireUserFor: [], requireUserPaths: ["/Users/me/notes"] } }),
    call(),
  );
  assert.deepEqual(byPath, { route: "require_user", reason: "hard_rule_path", stopRun: true });

  // read calls are not affected by hard rules
  assert.equal(
    evaluateGoalCall(
      ctx({ hardRules: { requireUserFor: ["update"], requireUserPaths: ["/"] } }),
      call({ kind: "read" }),
    ).route,
    "allow",
  );
});

test("tickets release exactly one matching call", () => {
  const tk = ticket();
  const withTicket = ctx({ tickets: [tk] });
  const decision = evaluateGoalCall(withTicket, call({ rawDigest: "d1" }));
  assert.deepEqual(decision, { route: "allow_ticket", reason: "ticket", ticketId: "tk1" });

  // digest mismatch, wrong task, expired, or already used → not usable
  assert.equal(findUsableTicket([tk], { digest: "other", taskId: "t1" }, NOW), undefined);
  assert.equal(findUsableTicket([tk], { digest: "d1", taskId: "t2" }, NOW), undefined);
  assert.equal(findUsableTicket([tk], { digest: "d1", taskId: "t1" }, tk.expiresAt), undefined);
  assert.equal(
    findUsableTicket([applyTicketUse(tk, NOW)], { digest: "d1", taskId: "t1" }, NOW),
    undefined,
  );
  // a ticket still cannot override the budget gate
  assert.equal(
    evaluateGoalCall(
      ctx({ tickets: [tk], budget: { spentCny: 100, reservedCny: 0, reserveNextCny: 1 } }),
      call(),
    ).route,
    "block",
  );
});

test("goalCallDigest is stable across object key order and path slashes", () => {
  const a = goalCallDigest("exec", { b: 1, a: { y: 2, x: 1 } }, ["/Users/me/notes/"]);
  const b = goalCallDigest("exec", { a: { x: 1, y: 2 }, b: 1 }, ["/Users/me/notes"]);
  assert.equal(a, b);
  assert.notEqual(a, goalCallDigest("exec", { a: { x: 1, y: 2 }, b: 2 }, ["/Users/me/notes"]));
  assert.notEqual(a, goalCallDigest("other", { a: { x: 1, y: 2 }, b: 1 }, ["/Users/me/notes"]));
});
