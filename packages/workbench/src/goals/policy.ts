import { createHash } from "node:crypto";
import type {
  GoalActionKind,
  GoalActionTicket,
  GoalHardRules,
  GoalStatus,
  GoalTask,
  PlannedAction,
} from "../contracts.ts";

/** Exact allowlist of goal tools: the guard never matches these by prefix. */
export const GOAL_SUPERVISOR_TOOLS = [
  "goal_open",
  "goal_propose_brief",
  "goal_create_task",
  "goal_assign",
  "goal_review_plan",
  "goal_request_recruit",
  "goal_record_acceptance",
  "goal_request_escalation",
  "goal_report",
  "goal_write_preferences",
] as const;

export const GOAL_EXECUTOR_TOOLS = [
  "goal_get_task",
  "goal_submit_plan",
  "goal_create_todos",
  "goal_request_action",
  "goal_submit_evidence",
] as const;

export const GOAL_TOOL_NAMES: readonly string[] = [...GOAL_SUPERVISOR_TOOLS, ...GOAL_EXECUTOR_TOOLS];

/** "read" covers read-only tools and whitelisted measurement commands; never written to the ledger. */
export type GoalCallKind = GoalActionKind | "read";

export type GoalToolCall = {
  tool: string;
  kind: GoalCallKind;
  /** realpath-resolved targets; `undefined` (or an empty entry) means the guard could not resolve a path. */
  canonicalTargets?: string[];
  /** hash(tool + normalized params + canonical targets), computed at call time by the guard. */
  rawDigest: string;
};

export type GoalPolicyTask = Pick<
  GoalTask,
  "id" | "status" | "approvedBudgetCny" | "dueAt" | "activePlanId" | "suspendedOn"
>;

export type GoalPolicyContext = {
  role: "supervisor" | "executor";
  goalStatus: GoalStatus;
  briefConfirmed: boolean;
  task?: GoalPolicyTask;
  approvedPlan?: { id: string; actions: readonly PlannedAction[] };
  hardRules: GoalHardRules;
  tickets: readonly GoalActionTicket[];
  budget?: { spentCny: number; reservedCny: number; reserveNextCny: number };
  now: number;
};

export type GoalPolicyBlockReason =
  | "supervisor_write"
  | "goal_paused"
  | "goal_not_active"
  | "brief_unconfirmed"
  | "no_authorization"
  | "task_finished"
  | "budget_exhausted"
  | "expired";

export type GoalPolicyUserReason =
  | "not_in_plan"
  | "irreversible"
  | "system_action"
  | "network"
  | "hard_rule_kind"
  | "hard_rule_path"
  | "unresolved_path"
  | "unclassified";

export type GoalPolicyDecision =
  | { route: "allow"; reason: "goal_tool" | "read_only" }
  | { route: "allow_proxy"; reason: "in_plan_reversible"; planId: string; checklistItemId: string }
  | { route: "allow_ticket"; reason: "ticket"; ticketId: string; checklistItemId?: string }
  | { route: "block"; reason: GoalPolicyBlockReason; stopRun: true }
  | { route: "require_user"; reason: GoalPolicyUserReason; stopRun: true };

export function isGoalTool(tool: string): boolean {
  return GOAL_TOOL_NAMES.includes(tool);
}

/** Segment-wise containment: `~/Documents` does not cover `~/DocumentsOld`; `~` the same path counts. */
export function pathWithin(child: string, parent: string): boolean {
  const c = normalizePathText(child);
  const p = normalizePathText(parent);
  if (!c || !p) return false;
  if (!c.startsWith("/") || !p.startsWith("/")) return false;
  if (c === p) return true;
  if (p === "/") return true;
  return c.startsWith(`${p}/`);
}

function normalizePathText(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 1) return trimmed;
  return trimmed.replace(/\/+$/, "");
}

function matchesAnyPath(target: string, bases: readonly string[]): boolean {
  return bases.some((base) => pathWithin(target, base));
}

/**
 * Checklist matching at call time: same tool, same action kind, and every canonical target of
 * the call falls inside (or equals) one of the item's canonical targets.
 */
export function matchPlannedAction(
  actions: readonly PlannedAction[],
  call: Pick<GoalToolCall, "tool" | "kind" | "canonicalTargets">,
): PlannedAction | undefined {
  if (call.kind === "read") return undefined;
  const targets = call.canonicalTargets;
  if (!targets || !targets.length) return undefined;
  return actions.find(
    (item) =>
      item.tool === call.tool &&
      item.kind === call.kind &&
      targets.every((target) => matchesAnyPath(target, item.canonicalTargets)),
  );
}

/** A ticket is usable once, by the same task, for the same call digest, before it expires. */
export function ticketUsable(
  ticket: GoalActionTicket,
  call: { digest: string; taskId?: string },
  now: number,
): boolean {
  if (ticket.usedAt !== undefined) return false;
  if (now >= ticket.expiresAt) return false;
  if (ticket.digest !== call.digest) return false;
  if (call.taskId !== undefined && ticket.taskId !== call.taskId) return false;
  return true;
}

export function findUsableTicket(
  tickets: readonly GoalActionTicket[],
  call: { digest: string; taskId?: string },
  now: number,
): GoalActionTicket | undefined {
  return tickets.find((ticket) => ticketUsable(ticket, call, now));
}

/** Returns the ticket marked used; the store persists it so a second identical call is refused. */
export function applyTicketUse(ticket: GoalActionTicket, now: number): GoalActionTicket {
  return { ...ticket, usedAt: now };
}

const block = (reason: GoalPolicyBlockReason): GoalPolicyDecision => ({ route: "block", reason, stopRun: true });
const askUser = (reason: GoalPolicyUserReason): GoalPolicyDecision => ({
  route: "require_user",
  reason,
  stopRun: true,
});

/**
 * Pure guard decision for one tool call inside a goal conversation.
 *
 * Fail-closed: anything the classifier could not make sense of (unresolved paths, unknown
 * kinds, actions outside an approved checklist) goes to the user rather than being proxied.
 * Never reads approval preferences — routing cannot change because of learned habits.
 */
export function evaluateGoalCall(ctx: GoalPolicyContext, call: GoalToolCall): GoalPolicyDecision {
  if (isGoalTool(call.tool)) return { route: "allow", reason: "goal_tool" };
  if (call.kind === "read") return { route: "allow", reason: "read_only" };
  if (ctx.role === "supervisor") return block("supervisor_write");
  if (ctx.goalStatus === "paused") return block("goal_paused");
  if (ctx.goalStatus !== "active") return block("goal_not_active");
  if (!ctx.briefConfirmed) return block("brief_unconfirmed");

  const task = ctx.task;
  if (!task) return block("no_authorization");
  if (task.status === "done") return block("task_finished");
  if (task.status === "cancelled") return block("no_authorization");
  if (task.status === "blocked" && (task.suspendedOn === "budget" || task.suspendedOn === "unpriced")) {
    return block("budget_exhausted");
  }
  if (task.status !== "authorized") return block("no_authorization");
  if (task.dueAt !== undefined && ctx.now > task.dueAt) return block("expired");
  const budget = ctx.budget;
  if (budget && task.approvedBudgetCny !== undefined) {
    const needed = budget.spentCny + budget.reservedCny + budget.reserveNextCny;
    if (needed > task.approvedBudgetCny + 1e-9) return block("budget_exhausted");
  }

  // A ticket minted from a user-approved action card releases exactly that call, once.
  const ticket = findUsableTicket(ctx.tickets, { digest: call.rawDigest, taskId: task.id }, ctx.now);
  if (ticket) {
    return {
      route: "allow_ticket",
      reason: "ticket",
      ticketId: ticket.id,
      ...(ticket.checklistItemId !== undefined ? { checklistItemId: ticket.checklistItemId } : {}),
    };
  }

  // Path-bound actions must carry resolved canonical targets; unresolved → ask the user.
  const needsPaths = call.kind !== "network" && call.kind !== "other";
  if (needsPaths) {
    if (!call.canonicalTargets || !call.canonicalTargets.length || call.canonicalTargets.some((t) => !t.trim())) {
      return askUser("unresolved_path");
    }
  }

  const rules = ctx.hardRules;
  if (rules.requireUserFor.includes(call.kind)) return askUser("hard_rule_kind");
  if (call.canonicalTargets?.some((target) => matchesAnyPath(target, rules.requireUserPaths))) {
    return askUser("hard_rule_path");
  }

  // Network and system actions always go to the user, whether or not the plan listed them.
  if (call.kind === "network") return askUser("network");
  if (call.kind === "system") return askUser("system_action");

  const plan = ctx.approvedPlan;
  if (!plan || task.activePlanId !== plan.id) return askUser("not_in_plan");
  const item = matchPlannedAction(plan.actions, call);
  if (!item) return askUser("not_in_plan");
  if (item.risk === "system") return askUser("system_action");
  if (item.risk !== "reversible") return askUser("irreversible");
  return { route: "allow_proxy", reason: "in_plan_reversible", planId: plan.id, checklistItemId: item.id };
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = stableValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/** Fingerprint of one concrete call: tool + normalized params + canonical targets. */
export function goalCallDigest(
  tool: string,
  params: unknown,
  canonicalTargets: readonly string[] = [],
): string {
  const payload = JSON.stringify({
    tool,
    params: stableValue(params ?? null),
    targets: [...canonicalTargets].map(normalizePathText).sort(),
  });
  return createHash("sha256").update(payload).digest("hex");
}
