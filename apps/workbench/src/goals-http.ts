/**
 * Goal Mode engine (HTTP surface).
 *
 * Three groups of routes live here:
 *  - `/api/kernel/goal-policy`  — the guard plugin asks what to do with one tool call
 *  - `/api/kernel/goal-action`  — the guard plugin reports the outcome (proxy intent, block,
 *                                 user approval card) and may ask the host to cancel the run
 *  - `/api/kernel/goal-tool`    — the `goal_*` tools the supervisor/executor call
 *  - `/api/goals*`              — the user API (create, confirm, approve, pause, preferences…)
 *
 * All state is in the workbench store; nothing here talks to the model directly.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  ApprovalPreference,
  Bot,
  Conversation,
  Goal,
  GoalAcceptance,
  GoalAction,
  GoalActionKind,
  GoalActionTicket,
  GoalBrief,
  GoalCardType,
  GoalDecisionAction,
  GoalDraft,
  GoalDecisionSubject,
  GoalEvidence,
  GoalHardRules,
  GoalMetric,
  GoalPlan,
  GoalRecruitment,
  GoalReport,
  GoalTask,
  Message,
  PlannedAction,
  ScratchpadItem,
} from "../../../packages/workbench/src/contracts.ts";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import { validateBriefProposal, validatePlanSubmission } from "../../../packages/workbench/src/goals/brief.ts";
import {
  activeReservedCny,
  estimateReserveCny,
  minimumTopUpCny,
  taskSpentCny,
} from "../../../packages/workbench/src/goals/budget.ts";
import {
  applyEscalationChoice,
  canAssignTask,
  canCreateTask,
  cancelGoalTasks,
  pauseGoalTasks,
  pausedDurationMs,
  resumeGoalTasks,
  transitionGoal,
  transitionTask,
} from "../../../packages/workbench/src/goals/machine.ts";
import {
  applyTicketUse,
  evaluateGoalCall,
  goalCallDigest,
  type GoalCallKind,
  type GoalPolicyContext,
  type GoalPolicyDecision,
} from "../../../packages/workbench/src/goals/policy.ts";
import { validatePreferenceDrafts } from "../../../packages/workbench/src/goals/preferences.ts";
import { ESCALATION_EXTEND_MS, GoalWakeQueue, dueWakeups } from "../../../packages/workbench/src/goals/scheduler.ts";
import type { GoalWakeup } from "../../../packages/workbench/src/goals/scheduler.ts";
import { loadInsightsWorld } from "./insights.ts";
import { pricedModelIds, runCostTotals, type RunCostTotals } from "./insights-run-cost.ts";

export type GoalBotCreator = (input: {
  spaceId?: string;
  name: string;
  description: string;
  identity: string;
  skills: string[];
}) => { id: string };

export type GoalsHttpDeps = {
  service: WorkbenchService;
  store: WorkbenchStore;
  token: string;
  nativeToolToken?: string;
  authenticate(request: IncomingMessage, token: string): void;
  input(request: IncomingMessage): Promise<Record<string, unknown>>;
  send(response: ServerResponse, status: number, value: unknown): void;
  fail(status: number, message: string, code?: string): Error;
  /** Optional host hook: create a real Bot when a recruitment card is approved. */
  createBot?: GoalBotCreator;
  /** Kernel config (for model prices) and state root (for transcript cost); absent disables backfill. */
  kernelConfigPath?: string;
  kernelStateRoot?: string;
  tokenCacheFile?: string;
};

/** How long after settlement a run's real usage is still looked up in the insights snapshot. */
const LEDGER_BACKFILL_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Minimum gap between two insights scans triggered by reads of the goal API. */
const LEDGER_SCAN_INTERVAL_MS = 30 * 1000;

const ACTION_KINDS = new Set<string>(["delete", "move", "update", "install", "uninstall", "system", "network", "other"]);
const TICKET_TTL_MS = 24 * 60 * 60 * 1000;

export class GoalHttpError extends Error {
  status: number;
  payload?: Record<string, unknown>;
  constructor(status: number, message: string, payload?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stableKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableKey).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableKey(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function conversationIdFromSession(sessionKey: string): string | undefined {
  const group = /^agent:[^:]+:livingbot:group:([a-zA-Z0-9-]+)$/.exec(sessionKey);
  if (group) return group[1];
  const direct = /^agent:[^:]+:explicit:livingbot-([a-zA-Z0-9-]+)$/.exec(sessionKey);
  return direct?.[1];
}

function metricSatisfied(metric: GoalMetric): boolean {
  if (typeof metric.currentValue !== "number" || !Number.isFinite(metric.currentValue)) return false;
  const value = metric.currentValue;
  const target = metric.target;
  if (metric.direction === "range") {
    return Array.isArray(target) && value >= target[0] && value <= target[1];
  }
  if (typeof target !== "number") return false;
  if (metric.direction === "gte") return value >= target;
  if (metric.direction === "lte") return value <= target;
  if (metric.direction === "eq") return value === target;
  return false;
}

function normalizeGoalMetrics(rawMetrics: unknown): GoalMetric[] {
  const metrics = Array.isArray(rawMetrics) ? rawMetrics : [];
  const normalized: GoalMetric[] = [];
  for (const raw of metrics) {
    if (!isRecord(raw)) continue;
    const id = text(raw.id).trim() || `m${normalized.length + 1}`;
    const name = text(raw.name).trim();
    const unit = text(raw.unit).trim();
    const direction = raw.direction === "lte" || raw.direction === "eq" || raw.direction === "range" ? raw.direction : "gte";
    const target =
      direction === "range"
        ? Array.isArray(raw.target) && raw.target.length === 2
          ? ([Number(raw.target[0]), Number(raw.target[1])] as [number, number])
          : Number.NaN
        : Number(raw.target);
    const measure = text(raw.measure).trim();
    if (!name || !measure) continue;
    normalized.push({
      id,
      name,
      unit: unit || "项",
      direction,
      target: target as number | [number, number],
      measure,
      ...(typeof raw.currentValue === "number" && Number.isFinite(raw.currentValue)
        ? { currentValue: raw.currentValue, measuredAt: Date.now() }
        : {}),
    });
  }
  return normalized;
}

function normalizeBudget(rawBudget: unknown): GoalDraft["budget"] {
  const raw = isRecord(rawBudget) ? rawBudget : {};
  const items: { label: string; amountCny: number }[] = [];
  for (const item of Array.isArray(raw.items) ? raw.items : []) {
    if (!isRecord(item)) continue;
    const label = text(item.label).trim();
    const amount = Number(item.amountCny);
    if (!label || !Number.isFinite(amount) || amount <= 0) continue;
    items.push({ label: label.slice(0, 60), amountCny: Math.round(amount * 100) / 100 });
  }
  const totalCny = items.reduce((sum, item) => sum + item.amountCny, 0);
  const note = text(raw.note).trim();
  return { items, totalCny: Math.round(totalCny * 100) / 100, ...(note ? { note: note.slice(0, 200) } : {}) };
}

function summarizePlan(plan: GoalPlan): string {
  return `${plan.what.steps.join("；") || "—"}（报价 ¥${plan.budget.quotedCny}）`;
}

function sanitizeKind(value: unknown): GoalCallKind | undefined {
  if (value === "read") return "read";
  return typeof value === "string" && ACTION_KINDS.has(value) ? (value as GoalActionKind) : undefined;
}

function sanitizeTargets(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
}

type Authority = {
  bot: Bot;
  conversation?: Conversation;
  goal?: Goal;
  role?: "supervisor" | "executor";
};

type ToolContext = {
  tool: string;
  args: Record<string, unknown>;
  bot: Bot;
  authority: Authority;
  conversationId: string;
  goalId: string;
  runId: string;
  toolCallId: string;
};

export class GoalsEngine {
  readonly store: WorkbenchStore;
  readonly service: WorkbenchService;
  private readonly deps: GoalsHttpDeps;
  private readonly wakeQueue = new GoalWakeQueue();
  private ticking = false;
  private lastLedgerScanAt = 0;

  constructor(deps: GoalsHttpDeps) {
    this.deps = deps;
    this.store = deps.store;
    this.service = deps.service;
  }

  /* ------------------------------ helpers ------------------------------ */

  private now(): number {
    return Date.now();
  }

  private fail(status: number, message: string, payload?: Record<string, unknown>): never {
    throw new GoalHttpError(status, message, payload);
  }

  private superAdmin(): Bot | undefined {
    return this.store
      .list<Bot>("bots", -1)
      .find((bot) => bot.agentId === SUPER_ADMIN_AGENT_ID && bot.archivedAt === undefined && bot.removedAt === undefined);
  }

  private supervisorOf(goal: Goal): Bot | undefined {
    const conversation = this.store.get<Conversation>("conversations", goal.conversationId);
    if (!conversation) return undefined;
    return conversation.botIds
      .map((id) => this.store.get<Bot>("bots", id))
      .find((bot): bot is Bot => Boolean(bot) && bot!.agentId === SUPER_ADMIN_AGENT_ID);
  }

  private authority(sessionKey: string, agentId: string): Authority | undefined {
    const bot = this.store.list<Bot>("bots", -1).find((item) => item.agentId === agentId);
    if (!bot) return undefined;
    const conversationId = conversationIdFromSession(sessionKey);
    const conversation = conversationId ? this.store.get<Conversation>("conversations", conversationId) : undefined;
    const goal = conversation?.goalId ? this.store.goal(conversation.goalId) : undefined;
    const role = goal ? (this.store.isSuperAdmin(bot.id) ? "supervisor" : "executor") : undefined;
    return { bot, ...(conversation ? { conversation } : {}), ...(goal ? { goal } : {}), ...(role ? { role } : {}) };
  }

  private systemLine(conversationId: string, key: string, body: string): void {
    const id = `goal-line:${key}`;
    if (this.store.get<Message>("messages", id)) return;
    const history = this.store.find<Message>("messages", "conversationId", conversationId);
    const at = Math.max(Date.now(), ...history.map((message) => message.createdAt + 1));
    this.store.put<Message>("messages", {
      id,
      conversationId,
      role: "system",
      blocks: [{ id: "text", kind: "text", text: body }],
      final: true,
      createdAt: at,
      updatedAt: at,
    });
  }

  private card(conversationId: string, cardType: GoalCardType, cardId: string, botId?: string): void {
    this.store.appendGoalCardMessage({
      conversationId,
      cardType,
      cardId,
      ...(botId ? { botId } : {}),
    });
  }

  private touch(goalId: string): void {
    const goal = this.store.goal(goalId);
    if (!goal) return;
    this.store.recordEvent("goals.changed", goalId, { goalId, conversationId: goal.conversationId });
  }

  private decide(
    goalId: string,
    subject: GoalDecisionSubject,
    subjectId: string,
    action: GoalDecisionAction,
    snapshot: Record<string, unknown> = {},
    note?: string,
  ): string {
    const id = randomUUID();
    this.store.recordGoalDecision({
      id,
      goalId,
      subject,
      subjectId,
      action,
      ...(note ? { note } : {}),
      snapshot: snapshot as never,
      at: this.now(),
    });
    this.touch(goalId);
    return id;
  }

  /** Wake a Bot in the project group with a hidden instruction prompt; failures stay audit trails. */
  private wake(
    conversationId: string,
    botId: string,
    prompt: string,
    options: { goalTaskId?: string; key?: string } = {},
  ): void {
    const conversation = this.store.get<Conversation>("conversations", conversationId);
    if (!conversation || !conversation.botIds.includes(botId)) return;
    const submissionId = options.key ? `goal-wake:${options.key}` : `goal-wake:${randomUUID()}`;
    if (this.store.get("submissions", submissionId)) return;
    void this.service
      .submit({
        submissionId,
        conversationId,
        botId,
        message: prompt,
        hiddenInput: true,
        ...(options.goalTaskId ? { goalTaskId: options.goalTaskId } : {}),
      })
      .catch((error: unknown) => {
        this.store.recordEvent("operation.failed", conversationId, {
          stage: "goal-wake",
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private addMember(conversation: Conversation, botId: string): Conversation {
    if (conversation.botIds.includes(botId)) return conversation;
    return this.store.put("conversations", {
      ...conversation,
      botIds: [...conversation.botIds, botId],
      updatedAt: Date.now(),
    });
  }

  private requiresRole(authority: Authority, role: "supervisor" | "executor"): GoalHttpError | undefined {
    if (role === "supervisor" && authority.role !== "supervisor")
      return new GoalHttpError(403, "只有 CEO 可以监督目标");
    if (role === "executor" && authority.role !== "executor")
      return new GoalHttpError(403, "CEO 不能作为目标任务的执行者");
    return undefined;
  }

  private goalOrFail(goalId: string): Goal {
    const goal = this.store.goal(goalId);
    if (!goal) this.fail(404, "目标不存在");
    return goal;
  }

  /* --------------------------- ledger & wakeups --------------------------- */

  /** Release orphan reservations, backfill real run costs from insights, refresh budget notices. */
  reconcileRuns(): void {
    const live = new Set(
      this.store
        .list<{ id: string; state?: string }>("runs", -1)
        .filter((run) => run.state && !["completed", "failed", "cancelled", "interrupted"].includes(run.state))
        .map((run) => run.id),
    );
    this.store.releaseOrphanGoalReservations(live);
    this.backfillLedger();
    this.checkBudgets();
  }

  /** Periodic sweep used by the host timer: reconcile books and raise due wakeups. */
  sweep(): void {
    this.reconcileRuns();
    this.tick();
  }

  /**
   * The first settle charges the held estimate; once the transcript is readable the same
   * ledger row is updated with real tokens and cost (never a second row).
   */
  private backfillLedger(): void {
    const configPath = this.deps.kernelConfigPath;
    if (!configPath) return;
    const now = this.now();
    const pending = this.store.listGoalLedger().filter((entry) => {
      if (entry.recomputedAt !== undefined || !entry.runId) return false;
      const run = this.store.get<{ state?: string }>("runs", entry.runId);
      if (!run?.state || !["completed", "failed", "cancelled", "interrupted"].includes(run.state)) return false;
      return now - (entry.settledAt ?? entry.at) < LEDGER_BACKFILL_WINDOW_MS;
    });
    if (!pending.length) return;
    if (now - this.lastLedgerScanAt < LEDGER_SCAN_INTERVAL_MS) return;
    this.lastLedgerScanAt = now;
    const earliest = Math.min(...pending.map((entry) => entry.settledAt ?? entry.at));
    let costs: Map<string, RunCostTotals>;
    try {
      const world = loadInsightsWorld(this.store, this.deps.kernelStateRoot, {
        from: earliest - 24 * 60 * 60 * 1000,
        to: now + 60 * 60 * 1000,
        ...(this.deps.tokenCacheFile ? { tokenCacheFile: this.deps.tokenCacheFile } : {}),
        kernelConfigPath: configPath,
      });
      costs = runCostTotals(world, pricedModelIds(configPath));
    } catch {
      // Insights unavailable right now: keep the held estimate and retry on a later scan.
      return;
    }
    for (const entry of pending) {
      const cost = entry.runId ? costs.get(entry.runId) : undefined;
      if (!cost || (cost.tokens === 0 && cost.calls === 0)) continue;
      const amountCny = cost.priced ? cost.amountCny : 0;
      this.store.recordRunUsage({
        id: entry.runId!,
        ...(entry.goalId !== undefined ? { goalId: entry.goalId } : {}),
        ...(entry.taskId !== undefined ? { taskId: entry.taskId } : {}),
        runId: entry.runId!,
        role: entry.role,
        amountCny,
        tokens: cost.tokens,
        calls: cost.calls,
        priced: cost.priced,
        at: now,
      });
      if (entry.goalId) {
        this.store.recordEvent("goal.ledger.recomputed", entry.goalId, {
          goalId: entry.goalId,
          runId: entry.runId,
          amountCny,
          tokens: cost.tokens,
          priced: cost.priced,
        });
        this.touch(entry.goalId);
      }
    }
  }

  /** Real spending levels: 80% writes one group notice (no wake), 100% blocks the task. */
  private checkBudgets(): void {
    const ledger = this.store.listGoalLedger();
    if (!ledger.length) return;
    for (const goal of this.store.list<Goal>("goals", -1)) {
      if (goal.status !== "active") continue;
      for (const task of this.store.goalTasks(goal.id)) {
        if (task.status === "done" || task.status === "cancelled") continue;
        const cap = task.approvedBudgetCny;
        if (cap === undefined || !(cap > 0)) continue;
        const spent = taskSpentCny(ledger, task.id);
        if (spent >= cap - 1e-9) {
          if (!["assigned", "plan_pending", "authorized", "rework"].includes(task.status)) continue;
          const at = this.now();
          const blocked = transitionTask(task, { type: "block", suspendedOn: "budget", at });
          if (!blocked.ok) continue;
          this.store.saveGoalTask(blocked.value);
          this.card(goal.conversationId, "budget", `${task.id}:${at}`, task.assigneeBotId);
          this.systemLine(
            goal.conversationId,
            `budget:${task.id}:spent`,
            `任务「${task.title}」的预算已用完（已花 ¥${spent.toFixed(2)} / 批准 ¥${cap.toFixed(2)}），已挂起等待处理。`,
          );
          this.touch(goal.id);
          continue;
        }
        if (spent < cap * 0.8 - 1e-9) continue;
        const key = `goal-budget80:${task.id}`;
        if (this.store.get<{ id: string }>("settings", key)) continue;
        this.store.put("settings", { id: key, at: this.now() }, "goals.changed");
        this.systemLine(
          goal.conversationId,
          `budget80:${task.id}`,
          `任务「${task.title}」的预算已用 ${Math.round((spent / cap) * 100)}%（已花 ¥${spent.toFixed(2)} / 批准 ¥${cap.toFixed(2)}），接近上限。`,
        );
        this.touch(goal.id);
      }
    }
  }

  /** Compute due wakeups and wake supervisors (each dedupe key fires at most once). */
  tick(): void {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const goals = this.store.list<Goal>("goals", -1);
      const briefs = this.store.list<GoalBrief>("goalBriefs", -1);
      const tasks = this.store.list<GoalTask>("goalTasks", -1);
      const supervisorOf: Record<string, string> = {};
      for (const goal of goals) {
        const supervisor = this.supervisorOf(goal);
        if (supervisor) supervisorOf[goal.id] = supervisor.id;
      }
      const lastInspectionAt: Record<string, number> = {};
      const lastEvidenceAt: Record<string, number> = {};
      for (const goal of goals) {
        const marker = this.store.get<{ at?: number }>("settings", `goal-inspection:${goal.id}`);
        if (typeof marker?.at === "number") lastInspectionAt[goal.id] = marker.at;
      }
      for (const task of tasks) {
        const evidence = this.store.goalEvidence(task.id);
        const latest = evidence.at(-1)?.at;
        if (latest !== undefined) lastEvidenceAt[task.id] = latest;
      }
      const due = dueWakeups({
        goals,
        briefs,
        tasks,
        supervisorOf,
        lastInspectionAt,
        lastEvidenceAt,
        now: this.now(),
      });
      // One Bot turn per conversation: everything due for the same (conversation, bot) in this
      // pass is queued and merged into one wake, so a Bot never gets two wakes at once.
      const groups = new Map<string, GoalWakeup[]>();
      for (const wakeup of due) {
        if (this.store.get("settings", `goal-wakeup-sent:${wakeup.dedupeKey}`)) continue;
        const goal = this.store.goal(wakeup.goalId);
        if (!goal) continue;
        const turnKey = `${goal.conversationId}:${wakeup.botId}`;
        const list = groups.get(turnKey) ?? [];
        list.push(wakeup);
        groups.set(turnKey, list);
      }
      for (const [turnKey, list] of groups) {
        const [first, ...rest] = list;
        if (!first) continue;
        if (this.wakeQueue.request(turnKey, first) !== "run") continue;
        for (const extra of rest) this.wakeQueue.request(turnKey, extra);
        const merged = [first, ...this.wakeQueue.finish(turnKey)];
        this.deliverWakeups(first.botId, merged);
      }
    } finally {
      this.ticking = false;
    }
  }

  private deliverWakeups(botId: string, wakeups: GoalWakeup[]): void {
    let conversationId: string | undefined;
    const prompts: string[] = [];
    for (const wakeup of wakeups) {
      const sentKey = `goal-wakeup-sent:${wakeup.dedupeKey}`;
      if (this.store.get("settings", sentKey)) continue;
      const goal = this.store.goal(wakeup.goalId);
      if (!goal) continue;
      conversationId = goal.conversationId;
      this.store.put("settings", { id: sentKey, at: this.now() }, "goals.changed");
      if (wakeup.kind === "inspection") {
        this.store.put("settings", { id: `goal-inspection:${goal.id}`, at: this.now() }, "goals.changed");
        prompts.push(`定时巡检：请按已确认的实施方案核对目标「${goal.title}」的当前指标读数（只用只读方法），并写一份简短巡检汇报（goal_report）；如发现异常或需要用户决定的事，用 goal_request_escalation 或相关卡片告知。任务：${wakeup.taskId ?? "无"}`);
      } else if (wakeup.kind === "brief_reminder") {
        prompts.push(`实施方案卡 48 小时未被确认：请只在项目群里简短提醒用户确认实施方案，不要派活、不要新建任务。建议用一两条短句复述待确认的要点。`);
      } else if (wakeup.kind === "plan_deadline") {
        prompts.push(`执行 Bot 未按期提交实施方案（任务 ${wakeup.taskId}）。请先在群里催办一次；若仍无回应，可重派或换人。`);
      } else if (wakeup.kind === "recheck_overdue") {
        prompts.push(`任务 ${wakeup.taskId} 已交证据，但超过 30 分钟仍未完成验收复测。请立刻用只读方法独立复测并调用 goal_record_acceptance 记录结果。`);
      }
    }
    if (!conversationId || !prompts.length) return;
    const prompt =
      prompts.length === 1
        ? prompts[0]!
        : `同一时间有 ${prompts.length} 件事到期，请逐条处理：\n\n${prompts.join("\n\n")}`;
    this.wake(conversationId, botId, prompt);
  }

  /* ----------------------------- user API ----------------------------- */

  listGoals(): Record<string, unknown>[] {
    this.reconcileRuns();
    this.tick();
    return this.store.listGoals().map((goal) => this.goalSummary(goal));
  }

  private goalSummary(goal: Goal): Record<string, unknown> {
    const tasks = this.store.goalTasks(goal.id);
    const ledger = this.store.goalLedger(goal.id);
    const spent = ledger.reduce((sum, entry) => sum + entry.amountCny, 0);
    const pendingBrief = this.store.goalBriefs(goal.id).filter((brief) => brief.status === "pending_user").at(-1);
    const pendingPlans = this.store.goalPlans(goal.id).filter((plan) => plan.status === "pending_user");
    const pendingActions = this.store.pendingGoalActions(goal.id);
    const pendingRecruits = this.store.goalRecruitments(goal.id).filter((item) => item.status === "pending_user");
    const escalations = tasks.filter((task) => task.status === "blocked" && task.suspendedOn === "escalated");
    const budgetBlocked = tasks.filter((task) => task.status === "blocked" && (task.suspendedOn === "budget" || task.suspendedOn === "unpriced"));
    const pendingForUser =
      (pendingBrief ? 1 : 0) +
      pendingPlans.length +
      pendingActions.length +
      pendingRecruits.length +
      escalations.length +
      budgetBlocked.length;
    const brief = goal.brief;
    const metrics = (brief?.metrics ?? []).map((metric) => ({
      id: metric.id,
      name: metric.name,
      unit: metric.unit,
      direction: metric.direction,
      target: metric.target,
      measure: metric.measure,
      ...(metric.currentValue !== undefined ? { currentValue: metric.currentValue, measuredAt: metric.measuredAt } : {}),
      satisfied: metricSatisfied(metric),
    }));
    const active = tasks.find(
      (task) => task.assigneeBotId && !["done", "cancelled"].includes(task.status),
    );
    return {
      goal,
      metrics,
      spentCny: Math.round(spent * 100) / 100,
      pendingForUser,
      taskCounts: {
        total: tasks.length,
        done: tasks.filter((task) => task.status === "done").length,
        active: tasks.filter((task) => !["done", "cancelled"].includes(task.status)).length,
      },
      ...(active?.assigneeBotId ? { executorBotId: active.assigneeBotId } : {}),
    };
  }

  goalDetail(goalId: string): Record<string, unknown> {
    this.reconcileRuns();
    this.tick();
    const goal = this.goalOrFail(goalId);
    const conversation = this.store.get<Conversation>("conversations", goal.conversationId);
    const tasks = this.store.goalTasks(goalId);
    const planIds = new Set(tasks.map((task) => task.id));
    const plans = this.store.goalPlans(goalId);
    const actions = this.store.goalActions(goalId);
    const evidence = this.store.goalEvidenceForGoal(goalId);
    const acceptances = tasks.flatMap((task) => this.store.goalAcceptances(task.id));
    const ledger = this.store.goalLedger(goalId);
    return {
      goal,
      conversation,
      summary: this.goalSummary(goal),
      briefs: this.store.goalBriefs(goalId),
      tasks,
      plans: plans.filter((plan) => planIds.has(plan.taskId)),
      actions,
      tickets: this.store.goalTickets(goalId),
      reservations: this.store.goalReservations(goalId),
      evidence,
      acceptances,
      recruitments: this.store.goalRecruitments(goalId),
      reports: this.store.goalReports(goalId),
      ledger,
      decisions: this.store.goalDecisions(goalId),
      todos: this.store.listGoalScratchpad(goalId, true),
      ...(goal.brief ? { metrics: goal.brief.metrics } : {}),
    };
  }

  /* ---------------------- plan drafts (目标首页对话) ---------------------- */

  /** 目标首页：CEO 本人和他的私聊主会话（首页还有没有项目，这里是入口）。 */
  goalHome(): { botId: string | null; conversationId: string | null } {
    const supervisor = this.superAdmin();
    if (!supervisor) return { botId: null, conversationId: null };
    const conversation = this.store.privateConversation(supervisor.id);
    return { botId: supervisor.id, conversationId: conversation.id };
  }

  /** 常驻 CEO 对话：与 CEO 的私聊主会话，目标的对齐在这里进行，不建项目群。 */
  ceoHomeConversation(): Conversation | undefined {
    const supervisor = this.superAdmin();
    if (!supervisor) return undefined;
    return this.store.privateConversation(supervisor.id);
  }

  private lastUserText(conversationId: string): string {
    const messages = this.store
      .find<Message>("messages", "conversationId", conversationId)
      .filter((message) => message.role === "user" && !message.cardType)
      .sort((a, b) => a.createdAt - b.createdAt);
    const last = messages.at(-1);
    if (!last) return "";
    return last.blocks
      .map((item) => {
        const block = item as { kind?: string; text?: string };
        return block.kind === "text" && typeof block.text === "string" ? block.text : "";
      })
      .filter(Boolean)
      .join(" ")
      .trim();
  }

  getDraft(draftId: string): GoalDraft | undefined {
    return this.store.goalDraft(draftId);
  }

  listDrafts(conversationId?: string): GoalDraft[] {
    return this.store.goalDrafts(conversationId);
  }

  withdrawDraft(draftId: string): { draft: GoalDraft } {
    const draft = this.store.goalDraft(draftId);
    if (!draft) this.fail(404, "实施方案不存在");
    if (draft.status !== "pending_user") this.fail(409, "这份实施方案已经处理过了");
    const saved = this.store.saveGoalDraft({ ...draft, status: "withdrawn", updatedAt: this.now() });
    return { draft: saved };
  }

  /** 用户点「确认并开项目」：此刻才建目标与项目群，把草案转成正式实施方案，派 CEO 进群开工。 */
  confirmDraft(draftId: string): Record<string, unknown> {
    const draft = this.store.goalDraft(draftId);
    if (!draft) this.fail(404, "实施方案不存在");
    if (draft.status !== "pending_user") this.fail(409, "这份实施方案已经处理过了");
    const supervisor = this.superAdmin();
    if (!supervisor) this.fail(409, "还没有 CEO Bot，无法开项目");
    const at = this.now();
    const { goal, conversation } = this.store.createGoal({
      title: draft.title,
      intent: draft.intent,
      supervisorBotId: supervisor.id,
    });
    const brief: GoalBrief = {
      id: randomUUID(),
      goalId: goal.id,
      version: 1,
      status: "pending_user",
      summary: draft.summary,
      kind: draft.kind,
      metrics: draft.metrics,
      constraints: draft.constraints,
      acceptance: draft.acceptance,
      confirmedAt: at,
      createdAt: at,
    };
    const next = transitionGoal(goal, { type: "confirm_brief", brief, at });
    if (!next.ok) this.fail(409, `不能确认这份实施方案（${next.reason}）`);
    const savedGoal = next.goal;
    if (savedGoal.brief) this.store.saveGoalBrief(savedGoal.brief);
    this.store.saveGoal(savedGoal);
    const savedDraft: GoalDraft = {
      ...draft,
      status: "confirmed",
      confirmedAt: at,
      confirmedGoalId: goal.id,
      confirmedConversationId: conversation.id,
      updatedAt: at,
    };
    this.store.saveGoalDraft(savedDraft);
    this.decide(goal.id, "brief", brief.id, "confirm", { draftId });
    // 首页对话里记一张「项目已开」卡（点进去就是项目群/项目详情）
    this.card(draft.conversationId, "opened", goal.id, supervisor.id);
    this.systemLine(conversation.id, `open:${goal.id}`, `目标已确认，项目开工：${draft.title}`);
    this.wake(
      conversation.id,
      supervisor.id,
      `用户确认了实施方案，项目已开。请进入执行阶段：把目标拆成任务（goal_create_task），从花名册里挑合适的执行 Bot 并派活（goal_assign，把对方拉进项目群并写明理由）。派活后执行 Bot 会提交方案，届时由你按清单预审（goal_review_plan）。`,
      { key: `draft-confirmed:${draft.id}` },
    );
    this.touch(goal.id);
    return { goal: savedGoal, conversation, draft: savedDraft };
  }

  private toolProposePlan(ctx: ToolContext): Record<string, unknown> {
    if (!this.store.isSuperAdmin(ctx.bot.id)) this.fail(403, "只有 CEO 可以给出实施方案");
    const conversation = this.store.get<Conversation>("conversations", ctx.conversationId);
    if (!conversation || conversation.kind !== "private") this.fail(403, "实施方案只在目标首页对话里给出");
    const args = ctx.args;
    const title = text(args.title).trim().slice(0, 80);
    const summary = text(args.summary).trim();
    const steps = Array.isArray(args.steps)
      ? args.steps
          .map((item) => (isRecord(item) ? text(item.title ?? item.text).trim() : text(item).trim()))
          .filter((item) => item.length > 0)
          .map((item) => item.slice(0, 200))
      : [];
    if (!title || !summary || steps.length === 0) {
      return {
        ok: false,
        error: "plan_invalid",
        message: "实施方案需要 title、summary 和至少一条 steps（每条一句话）",
      };
    }
    const intent = text(args.intent).trim() || this.lastUserText(conversation.id) || title;
    const kind = args.kind === "maintain" ? "maintain" : "outcome";
    const metrics = normalizeGoalMetrics(args.metrics);
    const constraints = Array.isArray(args.constraints)
      ? args.constraints
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim())
      : [];
    const acceptance = text(args.acceptance).trim() || summary;
    const budget = normalizeBudget(args.budget);
    const note = text(args.note).trim();
    const at = this.now();
    // 同一会话里旧的待确认草案自动作废（CEO 重新给出方案时以新的为准）。
    for (const old of this.store.goalDrafts(conversation.id)) {
      if (old.status === "pending_user") {
        this.store.saveGoalDraft({ ...old, status: "withdrawn", updatedAt: at });
      }
    }
    const draft: GoalDraft = {
      id: randomUUID(),
      conversationId: conversation.id,
      status: "pending_user",
      title,
      intent,
      summary,
      kind,
      metrics,
      constraints,
      acceptance,
      steps,
      budget,
      ...(note ? { note: note.slice(0, 400) } : {}),
      createdAt: at,
      updatedAt: at,
    };
    this.store.saveGoalDraft(draft);
    this.card(conversation.id, "draft", draft.id, ctx.bot.id);
    return { ok: true, draftId: draft.id, totalCny: draft.budget.totalCny };
  }

  createGoal(input: Record<string, unknown>): Record<string, unknown> {
    const intent = text(input.intent).trim();
    if (!intent || intent.length > 2000) this.fail(400, "请用一句话说明你想达成什么（不超过 2000 字）");
    const supervisor = this.superAdmin();
    if (!supervisor) this.fail(409, "还没有 CEO，无法创建目标");
    const explicitTitle = text(input.title).trim();
    const title = (explicitTitle || intent.split(/\n/)[0]!.trim().slice(0, 40)) || "新目标";
    const supersedesId = text(input.supersedesId).trim() || undefined;
    const { goal, conversation } = this.store.createGoal({
      title,
      intent,
      supervisorBotId: supervisor.id,
      ...(supersedesId ? { supersedesId } : {}),
    });
    this.systemLine(conversation.id, `open:${goal.id}`, supersedesId ? `用户决定改口径。新的目标：${intent}` : `用户新建目标：${intent}`);
    this.touch(goal.id);
    this.wake(
      conversation.id,
      supervisor.id,
      supersedesId
        ? `用户决定改口径，新目标原话：「${intent}」。旧目标在新实施方案确认前仍然有效。请先在新项目群里完成对齐（goal_propose_brief），用户确认新实施方案的那一刻旧目标自动作废。`
        : `用户新建了一个目标，原话是：「${intent}」。\n现在还在对齐阶段：请在项目群里先理解用户的意图，用一到三轮采访把目标对齐清楚（每轮最多 3 个问题，每个都带默认建议，用户不答就按默认）。对齐后调用 goal_propose_brief 出一张实施方案卡，等用户在卡片上点确认；用户确认前不要创建任务、不要派活。`,
      { key: `open:${goal.id}` },
    );
    return { goal, conversation };
  }

  renameGoal(goalId: string, input: Record<string, unknown>): Goal {
    const goal = this.goalOrFail(goalId);
    const title = text(input.title).trim();
    if (!title || title.length > 160) this.fail(400, "目标名称需要 1–160 个字");
    const saved = this.store.renameGoal(goalId, title);
    this.decide(goalId, "goal", goalId, "rename", { targets: [goal.title] }, title);
    this.touch(goalId);
    return saved;
  }

  confirmBrief(goalId: string, briefId: string): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const brief = this.store.goalBrief(briefId);
    if (!brief || brief.goalId !== goalId) this.fail(404, "实施方案不存在");
    if (brief.status !== "pending_user") this.fail(409, "这份实施方案已经确认或已撤回");
    const at = this.now();
    const next = transitionGoal(goal, { type: "confirm_brief", brief, at });
    if (!next.ok) this.fail(409, `不能确认这份实施方案（${next.reason}）`);
    const updatedGoal = next.goal;
    if (updatedGoal.brief) this.store.saveGoalBrief(updatedGoal.brief);
    this.store.saveGoal(updatedGoal);
    this.decide(goalId, "brief", brief.id, "confirm", {});
    if (next.supersedeTargetId) this.supersedeGoal(next.supersedeTargetId, at);
    const supervisor = this.supervisorOf(updatedGoal);
    if (supervisor) {
      this.wake(
        updatedGoal.conversationId,
        supervisor.id,
        `用户已确认实施方案（v${brief.version}）。请进入执行阶段：把目标拆成任务（goal_create_task），从花名册里挑合适的执行 Bot 并派活（goal_assign，把对方拉进项目群并写明理由）。派活后执行 Bot 会提交方案，届时由你按清单预审（goal_review_plan）。`,
        { key: `brief-confirmed:${brief.id}` },
      );
    }
    this.touch(goalId);
    return { goal: updatedGoal, brief };
  }

  reviseBrief(goalId: string, briefId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const brief = this.store.goalBrief(briefId);
    if (!brief || brief.goalId !== goalId) this.fail(404, "实施方案不存在");
    if (brief.status !== "pending_user") this.fail(409, "这份实施方案已经确认或已撤回");
    const note = text(input.note).trim().slice(0, 2000);
    if (!note) this.fail(400, "请告诉 CEO 要改什么");
    const withdrawn: GoalBrief = { ...brief, status: "withdrawn", note };
    this.store.saveGoalBrief(withdrawn);
    this.store.saveGoal({ ...goal, interviewRounds: goal.interviewRounds + 1, updatedAt: this.now() });
    this.decide(goalId, "brief", brief.id, "revise", {}, note);
    const supervisor = this.supervisorOf(goal);
    if (supervisor) {
      this.wake(
        goal.conversationId,
        supervisor.id,
        `用户对实施方案 v${brief.version} 提出了修改意见：「${note}」。请按用户意见继续对齐，并调用 goal_propose_brief 出下一版实施方案卡让用户确认。`,
        { key: `brief-revise:${brief.id}` },
      );
    }
    this.touch(goalId);
    return { brief: withdrawn };
  }

  /** Old goal invalidation when its successor's brief is confirmed, or when the user ends it. */
  private supersedeGoal(goalId: string, at: number): void {
    const goal = this.store.goal(goalId);
    if (!goal) return;
    const event = transitionGoal(goal, { type: "supersede", at, reason: "改口径：已由新目标取代" });
    if (!event.ok) return;
    this.store.saveGoal(event.goal);
    this.cancelEverything(goalId, at);
    this.systemLine(goal.conversationId, `superseded:${goalId}`, "这个目标已被新的目标取代，此处只读留存。");
    this.touch(goalId);
  }

  /** Terminating/superseding: cancel unfinished tasks, void plans/tickets, reject pending items. */
  private cancelEverything(goalId: string, at: number): void {
    const goal = this.store.goal(goalId);
    if (!goal) return;
    for (const task of cancelGoalTasks(this.store.goalTasks(goalId), at)) this.store.saveGoalTask(task);
    for (const plan of this.store.goalPlans(goalId)) {
      if (["pending_superadmin", "pending_user", "approved", "revision_requested"].includes(plan.status)) {
        this.store.saveGoalPlan({ ...plan, status: "superseded", updatedAt: at });
      }
    }
    for (const action of this.store.pendingGoalActions(goalId)) {
      this.store.saveGoalAction({ ...action, state: "rejected", decidedBy: "user", decidedAt: at, note: "系统：目标已结束" });
    }
    for (const recruitment of this.store.goalRecruitments(goalId)) {
      if (recruitment.status === "pending_user") {
        this.store.saveGoalRecruitment({ ...recruitment, status: "cancelled" });
      }
    }
    // Active runs inside the project group are stopped.
    for (const task of this.store.find<{ id: string; conversationId: string; status: string }>("tasks", "conversationId", goal.conversationId)) {
      if (["queued", "running", "waiting", "stopping"].includes(task.status)) {
        void this.service.cancel(task.id).catch(() => undefined);
      }
    }
  }

  approvePlan(goalId: string, taskId: string, planId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const task = this.store.goalTask(taskId);
    const plan = this.store.goalPlan(planId);
    if (!task || task.goalId !== goalId) this.fail(404, "任务不存在");
    if (!plan || plan.taskId !== task.id) this.fail(404, "方案不存在");
    if (plan.status !== "pending_user") this.fail(409, "方案当前不在待批准状态");
    const amount = num(input.amountCny) ?? plan.budget.quotedCny;
    if (amount <= 0 || amount > 1_000_000) this.fail(400, "批准金额不合法");
    const durationDays = input.durationDays === undefined ? plan.durationDays : num(input.durationDays);
    if (durationDays === undefined || durationDays < 1 || durationDays > 365) this.fail(400, "期限不合法");
    const at = this.now();
    const approvedPlan: GoalPlan = { ...plan, status: "pending_user", durationDays, updatedAt: at };
    const ledger = this.store.goalLedger(goalId);
    const spentCny = taskSpentCny(ledger, task.id);
    const next = transitionTask(task, { type: "authorize", plan: approvedPlan, approvedCny: amount, spentCny, at });
    if (!next.ok) this.fail(409, `不能批准这份方案（${next.reason}）`);
    const decisionId = this.decide(
      goalId,
      "plan",
      plan.id,
      "approve",
      { amountCny: amount, targets: plan.what.touches },
      `${durationDays} 天`,
    );
    this.store.saveGoalPlan({
      ...approvedPlan,
      status: "approved",
      updatedAt: at,
      decisionId,
    });
    this.store.saveGoalTask(next.value);
    for (const other of this.store.goalPlansForTask(task.id)) {
      if (other.id !== plan.id && ["pending_superadmin", "pending_user", "revision_requested"].includes(other.status)) {
        this.store.saveGoalPlan({ ...other, status: "superseded", updatedAt: at });
      }
    }
    if (goal.status === "paused") this.systemLine(goal.conversationId, `plan-approved-paused:${task.id}`, "方案已批准；目标暂停中，恢复后执行。");
    else {
      const assignee = task.assigneeBotId;
      if (assignee) {
        this.wake(
          goal.conversationId,
          assignee,
          `用户已批准任务「${task.title}」的实施方案（批准金额 ¥${amount}，期限 ${durationDays} 天）。请先用 goal_create_todos 把要做的事拆成项目待办，再按方案里的动作清单开工；清单之外、不可逆、系统级或联网的动作必须先用 goal_request_action 申请；完成后用 goal_submit_evidence 提交证据（命令与原始输出、指标读数）。`,
          { goalTaskId: task.id, key: `plan-approved:${task.id}:${plan.id}` },
        );
      }
    }
    this.touch(goalId);
    return { task: next.value, plan: this.store.goalPlan(plan.id) };
  }

  rejectPlan(goalId: string, taskId: string, planId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const task = this.store.goalTask(taskId);
    const plan = this.store.goalPlan(planId);
    if (!task || task.goalId !== goalId) this.fail(404, "任务不存在");
    if (!plan || plan.taskId !== task.id) this.fail(404, "方案不存在");
    if (plan.status !== "pending_user") this.fail(409, "方案当前不在待批准状态");
    const mode = text(input.mode) || "revise";
    if (!["revise", "reassign", "cancel"].includes(mode)) this.fail(400, "不支持的退回方式");
    const note = text(input.note).trim().slice(0, 1000);
    const at = this.now();
    let updatedTask = task;
    if (mode === "revise") {
      // Send the plan back to the same executor for another version; assignee stays.
      updatedTask = { ...task, status: "assigned", updatedAt: at };
      this.store.saveGoalPlan({ ...plan, status: "revision_requested", updatedAt: at });
      const assignee = task.assigneeBotId;
      if (assignee) {
        this.wake(
          goal.conversationId,
          assignee,
          `用户退回了任务「${task.title}」的方案（v${plan.version}），意见：${note || "请按意见修改后重新提交"}。请调用 goal_submit_plan 提交新版本方案。`,
          { goalTaskId: task.id, key: `plan-revise:${plan.id}` },
        );
      }
    } else {
      const transition = transitionTask(task, { type: "reject_plan", mode: mode === "cancel" ? "cancel" : "reassign", at });
      if (!transition.ok) this.fail(409, `不能退回这份方案（${transition.reason}）`);
      updatedTask = transition.value;
      this.store.saveGoalPlan({ ...plan, status: mode === "cancel" ? "rejected" : "revision_requested", updatedAt: at });
      if (mode === "reassign") {
        const supervisor = this.supervisorOf(goal);
        if (supervisor) {
          this.wake(
            goal.conversationId,
            supervisor.id,
            `用户退回了任务「${task.title}」的方案并选择换人。任务已回到待派状态，请用 goal_assign 重新指派执行 Bot（理由：${note || "方案被拒绝"}）。`,
            { key: `plan-reassign:${plan.id}` },
          );
        }
      }
    }
    this.store.saveGoalTask(updatedTask);
    this.decide(goalId, "plan", plan.id, "reject", {}, note || mode);
    this.touch(goalId);
    return { task: updatedTask, plan: this.store.goalPlan(plan.id) };
  }

  approveAction(goalId: string, actionId: string): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const action = this.store.goalAction(actionId);
    if (!action || action.goalId !== goalId) this.fail(404, "动作不存在");
    if (action.state !== "pending") this.fail(409, "这个动作已经处理过了");
    if (goal.status === "paused") this.fail(409, "目标已暂停，恢复后再处理动作卡");
    const at = this.now();
    this.store.saveGoalAction({ ...action, state: "approved", decidedBy: "user", decidedAt: at });
    const ticket: GoalActionTicket = {
      id: randomUUID(),
      actionId: action.id,
      goalId,
      taskId: action.taskId,
      ...(action.checklistItemId ? { checklistItemId: action.checklistItemId } : {}),
      digest: action.callDigest,
      expiresAt: at + TICKET_TTL_MS,
      createdAt: at,
    };
    this.store.saveGoalTicket(ticket);
    this.decide(goalId, "action", action.id, "approve", {
      actionKinds: [action.kind],
      risks: [action.risk],
      targets: action.targets,
      ...(action.budgetImpactCny !== undefined ? { amountCny: action.budgetImpactCny } : {}),
    });
    const task = this.store.goalTask(action.taskId);
    if (task && task.status === "blocked" && task.suspendedOn === "approval") {
      const unblocked = transitionTask(task, { type: "unblock", at });
      if (unblocked.ok) this.store.saveGoalTask(unblocked.value);
    }
    const assignee = task?.assigneeBotId;
    if (assignee && goal.status === "active") {
      this.wake(
        goal.conversationId,
        assignee,
        `用户批准了动作卡：${action.summary}。这是一次性授权（24 小时内有效）：请重试刚才被拦下的同一个调用，且只做这一次。`,
        { goalTaskId: action.taskId, key: `action-approved:${action.id}` },
      );
    }
    this.touch(goalId);
    return { action: this.store.goalAction(actionId), ticket };
  }

  rejectAction(goalId: string, actionId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const action = this.store.goalAction(actionId);
    if (!action || action.goalId !== goalId) this.fail(404, "动作不存在");
    if (action.state !== "pending") this.fail(409, "这个动作已经处理过了");
    const at = this.now();
    this.store.saveGoalAction({ ...action, state: "rejected", decidedBy: "user", decidedAt: at, note: text(input.note).slice(0, 500) || undefined });
    this.decide(goalId, "action", action.id, "reject", { actionKinds: [action.kind], risks: [action.risk], targets: action.targets });
    const task = this.store.goalTask(action.taskId);
    if (task && task.status === "blocked" && task.suspendedOn === "approval") {
      const unblocked = transitionTask(task, { type: "unblock", at });
      if (unblocked.ok) this.store.saveGoalTask(unblocked.value);
    }
    this.touch(goalId);
    return { action: this.store.goalAction(actionId) };
  }

  topUp(goalId: string, taskId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const task = this.store.goalTask(taskId);
    if (!task || task.goalId !== goalId) this.fail(404, "任务不存在");
    if (!(task.status === "blocked" && (task.suspendedOn === "budget" || task.suspendedOn === "unpriced"))) {
      this.fail(409, "只有因预算挂起的任务才需要追加");
    }
    const amount = num(input.amountCny);
    if (amount === undefined || amount <= 0 || amount > 10_000_000) this.fail(400, "追加金额不合法");
    const plan = task.activePlanId ? this.store.goalPlan(task.activePlanId) : undefined;
    const ledger = this.store.goalLedger(goalId);
    const spent = taskSpentCny(ledger, task.id);
    const nextReserve = estimateReserveCny("executor", (task.approvedBudgetCny ?? 0) + amount, plan?.budget.estimatedRuns ?? 1);
    const minimum = minimumTopUpCny(task.approvedBudgetCny, spent, nextReserve);
    if (amount + 1e-9 < minimum && input.confirmLow !== true) {
      this.fail(409, `追加金额低于最低可行额 ¥${minimum}，需要二次确认`, {
        code: "topup_below_minimum",
        minimumTopUpCny: minimum,
      });
    }
    const at = this.now();
    const cap = Math.round(((task.approvedBudgetCny ?? 0) + amount) * 100) / 100;
    const unblocked = transitionTask(task, { type: "unblock", at });
    if (!unblocked.ok) this.fail(409, `任务无法恢复（${unblocked.reason}）`);
    this.store.saveGoalTask({ ...unblocked.value, approvedBudgetCny: cap, updatedAt: at });
    this.decide(goalId, "budget", task.id, "approve", { amountCny: amount }, `追加至 ¥${cap}`);
    const assignee = task.assigneeBotId;
    if (assignee && goal.status === "active") {
      this.wake(
        goal.conversationId,
        assignee,
        `用户为任务「${task.title}」追加了预算 ¥${amount}，任务上限现为 ¥${cap}。请从上次中断的地方继续。`,
        { goalTaskId: task.id, key: `topup:${task.id}:${at}` },
      );
    }
    this.touch(goalId);
    return { task: this.store.goalTask(task.id) };
  }

  overrideAcceptance(goalId: string, taskId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const task = this.store.goalTask(taskId);
    if (!task || task.goalId !== goalId) this.fail(404, "任务不存在");
    const at = this.now();
    const next = transitionTask(task, { type: "override_acceptance", at });
    if (!next.ok) this.fail(409, `当前任务状态不能退回（${next.reason}）`);
    this.store.saveGoalTask(next.value);
    let updatedGoal = goal;
    if (goal.status === "achieved") {
      const reopened = transitionGoal(goal, { type: "reopen", at });
      if (reopened.ok) {
        updatedGoal = reopened.goal;
        this.store.saveGoal(updatedGoal);
      }
    }
    this.decide(goalId, "plan", task.id, "overrideAcceptance", {}, text(input.note).slice(0, 500));
    const assignee = task.assigneeBotId;
    if (assignee) {
      this.wake(
        goal.conversationId,
        assignee,
        `用户不认可任务「${task.title}」的验收结果（${text(input.note) || "请按证据重新核对"}）。任务已回到返工状态，请修正后重新用 goal_submit_evidence 提交证据。`,
        { goalTaskId: task.id, key: `acceptance-override:${task.id}:${at}` },
      );
    }
    this.touch(goalId);
    return { goal: updatedGoal, task: next.value };
  }

  escalation(goalId: string, taskId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const task = this.store.goalTask(taskId);
    if (!task || task.goalId !== goalId) this.fail(404, "任务不存在");
    const choice = text(input.choice);
    if (!["continue", "reassign", "change_scope", "terminate"].includes(choice)) this.fail(400, "不支持的升级决定");
    const at = this.now();
    const applied = applyEscalationChoice(task, choice as "continue" | "reassign" | "change_scope" | "terminate", {
      at,
      extendMs: ESCALATION_EXTEND_MS,
    });
    if (!applied.ok) this.fail(409, `任务不在等待升级决定的状态（${applied.reason}）`);
    this.store.saveGoalTask(applied.task);
    this.decide(goalId, "escalation", task.id, choice === "continue" ? "continue" : choice === "reassign" ? "reassign" : choice === "change_scope" ? "changeScope" : "terminate", {}, text(input.note).slice(0, 500));
    const supervisor = this.supervisorOf(goal);
    if (choice === "continue") {
      const back = applied.task.status;
      if (back === "submitted" && supervisor) {
        this.wake(goal.conversationId, supervisor.id, `用户选择继续任务「${task.title}」并顺延 24 小时。请完成验收复测并记录结果。`, { key: `escalate-continue:${task.id}:${at}` });
      } else if (task.assigneeBotId) {
        this.wake(goal.conversationId, task.assigneeBotId, `用户选择继续任务「${task.title}」并顺延 24 小时。请继续推进并按期提交。`, { goalTaskId: task.id, key: `escalate-continue-exec:${task.id}:${at}` });
      }
    } else if (choice === "reassign") {
      const replacement: GoalTask = {
        id: randomUUID(),
        goalId,
        title: task.title,
        brief: task.brief,
        status: "open",
        reworkCount: 0,
        createdAt: at,
        updatedAt: at,
      };
      this.store.saveGoalTask(replacement);
      if (supervisor) {
        this.wake(
          goal.conversationId,
          supervisor.id,
          `用户选择换人处理任务「${task.title}」。已新建任务 ${replacement.id}（返工计数清零），请用 goal_assign 指派新的执行 Bot。`,
          { key: `escalate-reassign:${replacement.id}` },
        );
      }
    } else if (choice === "change_scope") {
      this.createGoal({
        intent: text(input.intent).trim() || goal.intent,
        title: goal.title,
        supersedesId: goal.id,
      });
    } else if (choice === "terminate") {
      const closed = transitionGoal(goal, { type: "abort", reason: "用户选择终止", at });
      if (closed.ok) {
        this.store.saveGoal(closed.goal);
        this.cancelEverything(goalId, at);
        this.systemLine(goal.conversationId, `aborted:${goalId}`, "目标已终止，项目群只读留存。");
      }
    }
    this.touch(goalId);
    return { task: this.store.goalTask(taskId), goal: this.store.goal(goalId) };
  }

  pause(goalId: string): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const at = this.now();
    const paused = transitionGoal(goal, { type: "pause", at });
    if (!paused.ok) this.fail(409, `当前状态不能暂停（${paused.reason}）`);
    this.store.saveGoal(paused.goal);
    for (const task of pauseGoalTasks(this.store.goalTasks(goalId), at)) this.store.saveGoalTask(task);
    for (const action of this.store.pendingGoalActions(goalId)) {
      this.store.saveGoalAction({ ...action, state: "rejected", decidedBy: "user", decidedAt: at, note: "系统：目标已暂停" });
    }
    for (const recruitment of this.store.goalRecruitments(goalId)) {
      if (recruitment.status === "pending_user") this.store.saveGoalRecruitment({ ...recruitment, status: "cancelled" });
    }
    for (const task of this.store.find<{ id: string; conversationId: string; status: string }>("tasks", "conversationId", goal.conversationId)) {
      if (["queued", "running", "waiting", "stopping"].includes(task.status)) {
        void this.service.cancel(task.id).catch(() => undefined);
      }
    }
    this.decide(goalId, "goal", goalId, "pause");
    this.systemLine(goal.conversationId, `paused:${goalId}:${at}`, "目标已暂停：待批的方案与动作暂停生效，正在执行的任务已停止。");
    this.touch(goalId);
    return { goal: paused.goal };
  }

  resume(goalId: string): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const at = this.now();
    const pausedMs = pausedDurationMs(goal, at);
    const resumed = transitionGoal(goal, { type: "resume", at });
    if (!resumed.ok) this.fail(409, `当前状态不能恢复（${resumed.reason}）`);
    this.store.saveGoal(resumed.goal);
    for (const task of resumeGoalTasks(this.store.goalTasks(goalId), pausedMs, at)) this.store.saveGoalTask(task);
    this.decide(goalId, "goal", goalId, "resume");
    this.systemLine(goal.conversationId, `resumed:${goalId}:${at}`, "目标已恢复。");
    const supervisor = this.supervisorOf(resumed.goal);
    if (supervisor) {
      this.wake(goal.conversationId, supervisor.id, "目标已恢复。请检查各任务状态，继续推进；错过的巡检不用补跑，从现在重新按节奏来。", { key: `resume:${goalId}:${at}` });
    }
    this.touch(goalId);
    return { goal: resumed.goal };
  }

  terminate(goalId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const at = this.now();
    const closed = transitionGoal(goal, { type: "abort", reason: text(input.reason).slice(0, 200) || "用户终止", at });
    if (!closed.ok) this.fail(409, `当前状态不能终止（${closed.reason}）`);
    this.store.saveGoal(closed.goal);
    this.cancelEverything(goalId, at);
    this.decide(goalId, "goal", goalId, "terminate", {}, text(input.reason).slice(0, 500));
    this.systemLine(goal.conversationId, `aborted:${goalId}`, "目标已终止，项目群只读留存。");
    this.touch(goalId);
    return { goal: closed.goal };
  }

  changeScope(goalId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const intent = text(input.intent).trim();
    if (!intent || intent.length > 2000) this.fail(400, "请用一句话说明新的口径");
    const supervisor = this.superAdmin();
    if (!supervisor) this.fail(409, "还没有 CEO");
    const title = text(input.title).trim() || goal.title;
    const { goal: fresh, conversation } = this.store.createGoal({
      title,
      intent,
      supervisorBotId: supervisor.id,
      supersedesId: goal.id,
    });
    this.decide(goalId, "goal", goalId, "changeScope", {}, intent);
    this.systemLine(conversation.id, `open:${fresh.id}`, `用户决定改口径。新的目标：${intent}`);
    this.wake(
      conversation.id,
      supervisor.id,
      `用户决定改口径，新目标原话：「${intent}」。旧目标「${goal.title}」在新实施方案确认前仍然有效。请先在新项目群里完成对齐（goal_propose_brief），用户确认新实施方案的那一刻旧目标自动作废。`,
      { key: `open:${fresh.id}` },
    );
    this.touch(goal.id);
    this.touch(fresh.id);
    return { goal: fresh, conversation };
  }

  setHardRules(goalId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const kinds = Array.isArray(input.requireUserFor) ? input.requireUserFor : [];
    const paths = Array.isArray(input.requireUserPaths) ? input.requireUserPaths : [];
    const cleanKinds = [...new Set(kinds.filter((kind): kind is GoalActionKind => typeof kind === "string" && ACTION_KINDS.has(kind)))];
    const cleanPaths: string[] = [];
    for (const raw of paths) {
      if (typeof raw !== "string" || !raw.trim() || raw.length > 512) this.fail(400, "路径不合法");
      const value = raw.trim();
      if (!value.startsWith("/") && !value.startsWith("~")) this.fail(400, "硬规则路径需要是绝对路径或以 ~ 开头");
      if (!cleanPaths.includes(value)) cleanPaths.push(value);
    }
    if (cleanKinds.length > 12 || cleanPaths.length > 50) this.fail(400, "硬规则条目过多");
    const rules: GoalHardRules = { requireUserFor: cleanKinds, requireUserPaths: cleanPaths };
    this.store.saveGoal({ ...goal, hardRules: rules, updatedAt: this.now() });
    this.decide(goalId, "hardRule", goalId, "confirm", { actionKinds: cleanKinds, targets: cleanPaths });
    this.touch(goalId);
    return { goal: this.store.goal(goalId) };
  }

  approveRecruitment(goalId: string, recruitmentId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const recruitment = this.store.goalRecruitments(goalId).find((item) => item.id === recruitmentId);
    if (!recruitment) this.fail(404, "招募申请不存在");
    if (recruitment.status !== "pending_user") this.fail(409, "这条招募已经处理过了");
    const at = this.now();
    const proposed = recruitment.proposedBot;
    let record = recruitment;
    const creator = this.deps.createBot;
    if (creator) {
      const created = creator({
        spaceId: this.store.get<Conversation>("conversations", goal.conversationId)?.spaceId,
        name: proposed.name,
        description: proposed.description,
        identity: proposed.identity,
        skills: proposed.skills,
      });
      record = { ...recruitment, status: "created", createdBotId: created.id };
    } else {
      record = { ...recruitment, status: "approved" };
    }
    this.store.saveGoalRecruitment(record);
    this.decide(goalId, "recruit", recruitmentId, "approve", { amountCny: proposed.budgetCny }, text(input.note).slice(0, 500));
    const supervisor = this.supervisorOf(goal);
    if (supervisor) {
      this.wake(goal.conversationId, supervisor.id, `用户批准了招募申请：${proposed.name}（${proposed.role}）。${record.createdBotId ? `新 Bot 的 id 是 ${record.createdBotId}，` : ""}请把它拉进项目群并派活（goal_assign）。`, { key: `recruit-approved:${recruitmentId}` });
    }
    this.touch(goalId);
    return { recruitment: this.store.goalRecruitments(goalId).find((item) => item.id === recruitmentId) };
  }

  rejectRecruitment(goalId: string, recruitmentId: string, input: Record<string, unknown>): Record<string, unknown> {
    const goal = this.goalOrFail(goalId);
    const recruitment = this.store.goalRecruitments(goalId).find((item) => item.id === recruitmentId);
    if (!recruitment) this.fail(404, "招募申请不存在");
    if (recruitment.status !== "pending_user") this.fail(409, "这条招募已经处理过了");
    this.store.saveGoalRecruitment({ ...recruitment, status: "rejected" });
    this.decide(goalId, "recruit", recruitmentId, "reject", {}, text(input.note).slice(0, 500));
    this.touch(goalId);
    return { recruitment: { ...recruitment, status: "rejected" } };
  }

  listPreferences(): Record<string, unknown> {
    return { enabled: this.store.goalPreferencesEnabled(), items: this.store.listGoalPreferences() };
  }

  setPreferencesSwitch(input: Record<string, unknown>): Record<string, unknown> {
    if (typeof input.enabled !== "boolean") this.fail(400, "需要 enabled 布尔值");
    this.store.setGoalPreferencesEnabled(input.enabled);
    return this.listPreferences();
  }

  updatePreference(id: string, input: Record<string, unknown>): Record<string, unknown> {
    const current = this.store.listGoalPreferences().find((item) => item.id === id);
    if (!current) this.fail(404, "偏好不存在");
    const next: ApprovalPreference = {
      ...current,
      ...(typeof input.text === "string" ? { text: input.text.trim().slice(0, 200) } : {}),
      ...(input.status === "active" || input.status === "hidden" || input.status === "deleted" ? { status: input.status } : {}),
      updatedAt: this.now(),
    };
    this.store.saveGoalPreference(next);
    return { preference: next };
  }

  deletePreference(id: string): Record<string, unknown> {
    const current = this.store.listGoalPreferences().find((item) => item.id === id);
    if (!current) this.fail(404, "偏好不存在");
    const next: ApprovalPreference = { ...current, status: "deleted", updatedAt: this.now() };
    this.store.saveGoalPreference(next);
    return { preference: next };
  }

  /** Manual / summary write path: drafts go through the same validator as model output. */
  writePreferences(input: Record<string, unknown>): Record<string, unknown> {
    const drafts = Array.isArray(input.items) ? input.items : [];
    const known = new Set(this.store.listGoalDecisions().map((decision) => decision.id));
    const review = validatePreferenceDrafts(
      drafts.map((item) => {
        const draft = isRecord(item) ? item : {};
        return {
          text: text(draft.text),
          scope: (typeof draft.scope === "string" ? draft.scope : "general") as ApprovalPreference["scope"],
          evidenceDecisionIds: Array.isArray(draft.evidenceDecisionIds)
            ? draft.evidenceDecisionIds.filter((id): id is string => typeof id === "string")
            : [],
        };
      }),
      known,
    );
    const at = this.now();
    for (const draft of review.accepted) {
      this.store.saveGoalPreference({
        id: randomUUID(),
        text: draft.text,
        scope: draft.scope,
        evidenceDecisionIds: draft.evidenceDecisionIds,
        status: "active",
        createdAt: at,
        updatedAt: at,
      });
    }
    return { accepted: review.accepted.length, rejected: review.rejected, items: this.store.listGoalPreferences() };
  }

  /* ------------------------------ bot tools ------------------------------ */

  /** The single entry for every `goal_*` tool call from the kernel plugin. */
  tool(body: Record<string, unknown>): Record<string, unknown> {
    const tool = text(body.tool).trim();
    if (!tool) this.fail(400, "Missing tool name");
    const agentId = text(body.agentId);
    const sessionKey = text(body.sessionKey);
    const runId = text(body.runId);
    const toolCallId = text(body.toolCallId);
    const args = isRecord(body.args) ? body.args : {};
    const authority = this.authority(sessionKey, agentId);
    if (!authority?.bot || !authority.conversation) {
      return { ok: false, error: "not_goal_session", message: "当前会话不属于任何目标项目群。" };
    }
    // 目标首页对话：CEO 的私聊主会话也可以给「实施方案」（草案卡），不建项目群。
    const ceoHome =
      !authority.goal &&
      authority.conversation.kind === "private" &&
      authority.conversation.main === true &&
      this.store.isSuperAdmin(authority.bot.id);
    if (ceoHome) {
      if (tool !== "goal_propose_plan") {
        return { ok: false, error: "not_goal_session", message: "当前会话不属于任何目标项目群。" };
      }
    } else if (!authority.goal || !authority.role) {
      return { ok: false, error: "not_goal_session", message: "当前会话不属于任何目标项目群。" };
    }
    const goal = authority.goal;
    // Idempotency follows the call slot inside one run: the kernel may retry the same tool call,
    // but two different calls to the same tool in one run must not share a result.
    const callKey = runId && toolCallId ? `${runId}:${toolCallId}` : "";
    const dedupeKey = `goal-tool-dedupe:${callKey}`;
    if (callKey) {
      const cached = this.store.get<{ result: Record<string, unknown> }>("settings", dedupeKey);
      if (cached) return cached.result;
    }
    const ctx: ToolContext = {
      tool,
      args,
      bot: authority.bot,
      authority,
      conversationId: authority.conversation.id,
      goalId: goal?.id ?? "",
      runId,
      toolCallId,
    };
    let result: Record<string, unknown>;
    try {
      result = this.dispatchTool(ctx);
    } catch (error) {
      if (error instanceof GoalHttpError) {
        return { ok: false, error: error.message, ...(error.payload ?? {}) };
      }
      throw error;
    }
    if (runId && toolCallId && result.ok !== false) {
      this.store.put("settings", { id: dedupeKey, result, at: Date.now() }, "goals.changed");
    }
    return result;
  }

  private dispatchTool(ctx: ToolContext): Record<string, unknown> {
    switch (ctx.tool) {
      case "goal_open":
        return this.toolOpen(ctx);
      case "goal_propose_plan":
        return this.toolProposePlan(ctx);
      case "goal_propose_brief":
        return this.toolProposeBrief(ctx);
      case "goal_create_task":
        return this.toolCreateTask(ctx);
      case "goal_assign":
        return this.toolAssign(ctx);
      case "goal_review_plan":
        return this.toolReviewPlan(ctx);
      case "goal_request_recruit":
        return this.toolRequestRecruit(ctx);
      case "goal_record_acceptance":
        return this.toolRecordAcceptance(ctx);
      case "goal_request_escalation":
        return this.toolRequestEscalation(ctx);
      case "goal_report":
        return this.toolReport(ctx);
      case "goal_get_task":
        return this.toolGetTask(ctx);
      case "goal_submit_plan":
        return this.toolSubmitPlan(ctx);
      case "goal_create_todos":
        return this.toolCreateTodos(ctx);
      case "goal_request_action":
        return this.toolRequestAction(ctx);
      case "goal_submit_evidence":
        return this.toolSubmitEvidence(ctx);
      case "goal_write_preferences":
        return this.toolWritePreferences(ctx);
      default:
        return { ok: false, error: "unknown_tool", message: `未知目标工具 ${ctx.tool}` };
    }
  }

  private requireSupervisor(ctx: ToolContext): void {
    if (ctx.authority.role !== "supervisor") this.fail(403, "只有 CEO 可以调用这个工具");
  }

  private requireExecutor(ctx: ToolContext): GoalTask {
    if (ctx.authority.role !== "executor") this.fail(403, "只有被指派的执行 Bot 可以调用这个工具");
    const task = this.resolveExecutorTask(ctx);
    if (!task) this.fail(404, "这个目标下没有指派给你的任务");
    return task;
  }

  private resolveExecutorTask(ctx: ToolContext, taskId?: string): GoalTask | undefined {
    const wanted = taskId ?? text(ctx.args.taskId);
    if (wanted) {
      const task = this.store.goalTask(wanted);
      if (task && task.goalId === ctx.goalId && task.assigneeBotId === ctx.bot.id) return task;
      return undefined;
    }
    const run = ctx.runId ? this.store.get<{ taskId?: string }>("runs", ctx.runId) : undefined;
    const runTask = run?.taskId ? this.store.get<{ goal?: { goalTaskId?: string } }>("tasks", run.taskId) : undefined;
    const hinted = runTask?.goal?.goalTaskId;
    if (hinted) {
      const task = this.store.goalTask(hinted);
      if (task && task.goalId === ctx.goalId && task.assigneeBotId === ctx.bot.id) return task;
    }
    return this.store
      .goalTasks(ctx.goalId)
      .filter((task) => task.assigneeBotId === ctx.bot.id && !["done", "cancelled"].includes(task.status))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }

  private toolOpen(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    const intent = text(ctx.args.intent).trim();
    if (!intent || intent.length > 2000) this.fail(400, "需要在 intent 里写清用户的一句话目标");
    const supervisor = this.superAdmin();
    if (!supervisor || supervisor.id !== ctx.bot.id) this.fail(403, "只有 CEO 可以开启目标");
    const title = text(ctx.args.title).trim() || intent.split(/\n/)[0]!.trim().slice(0, 40) || "新目标";
    const { goal, conversation } = this.store.createGoal({ title, intent, supervisorBotId: ctx.bot.id });
    this.systemLine(conversation.id, `open:${goal.id}`, `用户新建目标：${intent}`);
    this.touch(goal.id);
    return { ok: true, goalId: goal.id, conversationId: conversation.id };
  }

  private toolProposeBrief(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    const goal = this.store.goal(text(ctx.args.goalId) || ctx.goalId);
    if (!goal) this.fail(404, "目标不存在");
    if (goal.conversationId !== ctx.conversationId) this.fail(403, "只能为自己所在的项目群提出实施方案");
    if (goal.status !== "aligning") this.fail(409, "目标已经在对齐之后的状态，要改口径请由用户发起「改口径」");
    const args = ctx.args;
    const kind = args.kind === "maintain" ? "maintain" : "outcome";
    const metrics = Array.isArray(args.metrics) ? args.metrics : [];
    const normalizedMetrics: GoalMetric[] = [];
    for (const raw of metrics) {
      if (!isRecord(raw)) continue;
      const id = text(raw.id).trim() || `m${normalizedMetrics.length + 1}`;
      const name = text(raw.name).trim();
      const unit = text(raw.unit).trim();
      const direction = raw.direction === "lte" || raw.direction === "eq" || raw.direction === "range" ? raw.direction : "gte";
      const target =
        direction === "range"
          ? (Array.isArray(raw.target) && raw.target.length === 2
              ? ([Number(raw.target[0]), Number(raw.target[1])] as [number, number])
              : Number.NaN)
          : Number(raw.target);
      const measure = text(raw.measure).trim();
      if (!name || !measure) continue;
      normalizedMetrics.push({
        id,
        name,
        unit: unit || "项",
        direction,
        target: target as number | [number, number],
        measure,
        ...(typeof raw.currentValue === "number" && Number.isFinite(raw.currentValue)
          ? { currentValue: raw.currentValue, measuredAt: this.now() }
          : {}),
      });
    }
    const constraints = Array.isArray(args.constraints)
      ? args.constraints.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
      : [];
    const acceptance = text(args.acceptance).trim();
    const summary = text(args.summary).trim();
    const check = validateBriefProposal({ summary, metrics: normalizedMetrics, acceptance });
    if (!check.ok) {
      return { ok: false, error: "brief_invalid", message: check.issues.map((issue) => issue.message).join("；"), issues: check.issues };
    }
    const cadence = num(isRecord(args.inspection) ? args.inspection.cadenceMinutes : args.inspection);
    const previous = this.store.goalBriefs(goal.id);
    const version = Math.max(0, ...previous.map((brief) => brief.version), goal.briefVersion) + 1;
    const brief: GoalBrief = {
      id: randomUUID(),
      goalId: goal.id,
      version,
      status: "pending_user",
      summary,
      kind,
      metrics: normalizedMetrics,
      constraints,
      acceptance,
      ...(cadence && cadence > 0 ? { inspection: { cadenceMinutes: Math.round(cadence) } } : {}),
      ...(text(args.note).trim() ? { note: text(args.note).trim().slice(0, 1000) } : {}),
      createdAt: this.now(),
    };
    this.store.saveGoalBrief(brief);
    this.store.saveGoal({ ...goal, brief, updatedAt: this.now() });
    this.card(goal.conversationId, "brief", brief.id, ctx.bot.id);
    this.touch(goal.id);
    return { ok: true, briefId: brief.id, version };
  }

  private toolCreateTask(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    const goal = this.store.goal(text(ctx.args.goalId) || ctx.goalId);
    if (!goal) this.fail(404, "目标不存在");
    if (goal.conversationId !== ctx.conversationId) this.fail(403, "只能在自己所在的项目群里建任务");
    const guard = canCreateTask(goal);
    if (!guard.ok) this.fail(409, `现在不能创建任务（${guard.reason}）`);
    const title = text(ctx.args.title).trim();
    const brief = text(ctx.args.brief).trim();
    if (!title || title.length > 160) this.fail(400, "任务标题需要 1–160 个字");
    if (!brief) this.fail(400, "任务需要写清要做什么");
    const at = this.now();
    const task: GoalTask = {
      id: randomUUID(),
      goalId: goal.id,
      title,
      brief: brief.slice(0, 4000),
      status: "open",
      reworkCount: 0,
      createdAt: at,
      updatedAt: at,
    };
    this.store.saveGoalTask(task);
    this.touch(goal.id);
    return { ok: true, taskId: task.id };
  }

  private toolAssign(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    const goal = this.store.goal(text(ctx.args.goalId) || ctx.goalId);
    if (!goal) this.fail(404, "目标不存在");
    const task = this.store.goalTask(text(ctx.args.taskId));
    if (!task || task.goalId !== goal.id) this.fail(404, "任务不存在");
    const botId = text(ctx.args.botId).trim();
    const bot = this.store.get<Bot>("bots", botId);
    if (!bot || bot.archivedAt !== undefined || bot.removedAt !== undefined) this.fail(404, "执行 Bot 不存在或已归档");
    const guard = canAssignTask({
      goal,
      task,
      tasks: this.store.goalTasks(goal.id),
      assigneeBotId: botId,
      supervisorBotId: ctx.bot.id,
    });
    if (!guard.ok) this.fail(409, `不能指派（${guard.reason}）`);
    if (this.store.isSuperAdmin(botId)) this.fail(409, "CEO 不能成为执行者");
    const at = this.now();
    const reason = text(ctx.args.reason).trim().slice(0, 500);
    const next = transitionTask(task, { type: "assign", botId, ...(reason ? { assignReason: reason } : {}), at });
    if (!next.ok) this.fail(409, `不能指派（${next.reason}）`);
    this.store.saveGoalTask(next.value);
    const conversation = this.store.get<Conversation>("conversations", goal.conversationId)!;
    const added = !conversation.botIds.includes(botId);
    if (added) this.addMember(conversation, botId);
    if (added) this.systemLine(goal.conversationId, `join:${botId}`, `${ctx.bot.name} 把 ${bot.name} 拉进了项目。`);
    this.systemLine(goal.conversationId, `assign:${task.id}`, `任务「${task.title}」已指派给 ${bot.name}${reason ? `：${reason}` : ""}`);
    this.wake(
      goal.conversationId,
      botId,
      `你被指派了项目「${goal.title}」里的任务「${task.title}」：${task.brief}\n请先用 goal_get_task 读取任务详情、实施方案与授权要求；先只读勘察，再调用 goal_submit_plan 提交实施方案（行动计划、可量化的最终目标（与实施方案同指标同测法）、完成所需的全部预算报价与依据、期限与回滚）。方案被用户批准前不要做任何写操作。`,
      { goalTaskId: task.id, key: `assign:${task.id}` },
    );
    this.touch(goal.id);
    return { ok: true, taskId: task.id };
  }

  private toolReviewPlan(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    const plan = this.store.goalPlan(text(ctx.args.planId));
    if (!plan) this.fail(404, "方案不存在");
    const goal = this.store.goal(plan.goalId);
    if (!goal || goal.conversationId !== ctx.conversationId) this.fail(403, "只能预审自己项目群里的方案");
    if (plan.status !== "pending_superadmin") this.fail(409, "这份方案不在待预审状态");
    const recommendation = text(ctx.args.recommendation);
    if (!["approve", "revise", "reject"].includes(recommendation)) this.fail(400, "recommendation 只能是 approve / revise / reject");
    const note = text(ctx.args.note).trim().slice(0, 1000);
    const reviewedAt = this.now();
    const saved = this.store.saveGoalPlan({
      ...plan,
      status: "pending_user",
      superadminReview: {
        recommendation: recommendation as "approve" | "revise" | "reject",
        note,
        ...(text(ctx.args.preferenceNote).trim() ? { preferenceNote: text(ctx.args.preferenceNote).trim().slice(0, 500) } : {}),
        reviewedAt,
      },
      updatedAt: reviewedAt,
    });
    this.card(goal.conversationId, "plan", saved.id, ctx.bot.id);
    this.touch(goal.id);
    return { ok: true, planId: saved.id, status: saved.status };
  }

  private toolRequestRecruit(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    const goal = this.store.goal(text(ctx.args.goalId) || ctx.goalId);
    if (!goal) this.fail(404, "目标不存在");
    if (goal.conversationId !== ctx.conversationId) this.fail(403, "只能在自己所在的项目群申请招募");
    const proposed = isRecord(ctx.args.proposedBot) ? ctx.args.proposedBot : {};
    const need = text(ctx.args.need).trim();
    const whyExistingUnsuitable = text(ctx.args.whyExistingUnsuitable).trim();
    const triedExistingAlternatives = text(ctx.args.triedExistingAlternatives).trim();
    const name = text(proposed.name).trim();
    const role = text(proposed.role).trim();
    if (!need || !whyExistingUnsuitable || !triedExistingAlternatives || !name || !role) {
      this.fail(400, "招募申请需要写清需求、现有 Bot 为何不合适、尝试过哪些替代，以及拟建 Bot 的名称与角色");
    }
    const recruitment: GoalRecruitment = {
      id: randomUUID(),
      goalId: goal.id,
      requestedBy: ctx.bot.id,
      need,
      whyExistingUnsuitable,
      triedExistingAlternatives,
      proposedBot: {
        name: name.slice(0, 80),
        role: role.slice(0, 120),
        description: text(proposed.description).slice(0, 1000),
        identity: text(proposed.identity).slice(0, 2000),
        skills: Array.isArray(proposed.skills)
          ? proposed.skills.filter((item): item is string => typeof item === "string").slice(0, 20)
          : [],
        budgetCny: num(proposed.budgetCny) ?? 0,
      },
      status: "pending_user",
      createdAt: this.now(),
    };
    this.store.saveGoalRecruitment(recruitment);
    this.card(goal.conversationId, "recruitment", recruitment.id, ctx.bot.id);
    this.touch(goal.id);
    return { ok: true, recruitmentId: recruitment.id };
  }

  private toolRecordAcceptance(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    const taskId = text(ctx.args.taskId);
    const task = this.store.goalTask(taskId);
    if (!task) this.fail(404, "任务不存在");
    const goal = this.store.goal(task.goalId);
    if (!goal || goal.conversationId !== ctx.conversationId) this.fail(403, "只能验收自己项目群里的任务");
    if (task.status !== "submitted") this.fail(409, "这个任务不在待验收状态");
    const pass = ctx.args.pass === true;
    const recheckValue = num(ctx.args.recheckValue);
    const recheckMethod = text(ctx.args.recheckMethod).trim();
    const recheckExcerpt = text(ctx.args.recheckExcerpt).trim();
    if (recheckValue === undefined || !recheckMethod || !recheckExcerpt) {
      this.fail(400, "验收必须包含 CEO 自己的复测读数（recheckValue）、复测方法（recheckMethod）与原始输出（recheckExcerpt）");
    }
    const at = this.now();
    const plan = task.activePlanId ? this.store.goalPlan(task.activePlanId) : undefined;
    const metricId = plan?.objective.metricId ?? goal.brief?.metrics[0]?.id;
    const recheckEvidence: GoalEvidence = {
      id: randomUUID(),
      goalId: goal.id,
      taskId: task.id,
      submittedBy: ctx.bot.id,
      kind: "metric",
      ...(metricId ? { metricId } : {}),
      value: recheckValue,
      summary: text(ctx.args.recheckSummary).trim() || `CEO 复测读数：${recheckValue}`,
      method: recheckMethod.slice(0, 2000),
      rawOutputExcerpt: recheckExcerpt.slice(0, 8000),
      reproducible: true,
      at,
    };
    this.store.saveGoalEvidence(recheckEvidence);
    const evidenceIds = Array.isArray(ctx.args.evidenceIds)
      ? ctx.args.evidenceIds.filter((id): id is string => typeof id === "string")
      : this.store.goalEvidence(task.id).filter((item) => item.submittedBy !== ctx.bot.id).map((item) => item.id);
    const note = text(ctx.args.note).trim().slice(0, 1000);
    const reworkRequest = text(ctx.args.reworkRequest).trim().slice(0, 2000);
    const acceptance: GoalAcceptance = {
      id: randomUUID(),
      goalId: goal.id,
      taskId: task.id,
      evidenceIds,
      recheckEvidenceId: recheckEvidence.id,
      recheckBy: ctx.bot.id,
      pass,
      recheckAt: at,
      result: pass ? "pass" : "fail",
      ...(note ? { note } : {}),
      ...(reworkRequest ? { reworkRequest } : {}),
      at,
    };
    this.store.saveGoalAcceptance(acceptance);
    let updatedGoal = goal;
    let updatedTask: GoalTask;
    if (pass) {
      const next = transitionTask(task, { type: "accept", at });
      if (!next.ok) this.fail(409, `不能通过验收（${next.reason}）`);
      updatedTask = next.value;
      this.store.saveGoalTask(updatedTask);
      if (goal.brief && metricId) {
        const metrics = goal.brief.metrics.map((metric) =>
          metric.id === metricId ? { ...metric, currentValue: recheckValue, measuredAt: at } : metric,
        );
        const brief: GoalBrief = { ...goal.brief, metrics };
        this.store.saveGoalBrief(brief);
        updatedGoal = { ...goal, brief };
        this.store.saveGoal(updatedGoal);
      }
      const remaining = this.store.goalTasks(goal.id).filter((item) => !["done", "cancelled"].includes(item.status));
      const allMet = Boolean(updatedGoal.brief) && updatedGoal.brief!.metrics.every(metricSatisfied);
      if (updatedGoal.status === "active" && remaining.length === 0 && allMet) {
        const achieved = transitionGoal(updatedGoal, { type: "achieve", at });
        if (achieved.ok) {
          this.store.saveGoal(achieved.goal);
          updatedGoal = achieved.goal;
          const report: GoalReport = {
            id: randomUUID(),
            goalId: goal.id,
            taskId: task.id,
            title: `目标达成：${goal.title}`,
            lines: [
              ...updatedGoal.brief!.metrics.map(
                (metric) => `${metric.name}：${metric.currentValue ?? "—"} ${metric.unit}（目标 ${JSON.stringify(metric.target)}）`,
              ),
              `累计花费 ¥${Math.round(this.store.goalLedger(goal.id).reduce((sum, entry) => sum + entry.amountCny, 0) * 100) / 100}`,
            ],
            at,
          };
          this.store.saveGoalReport(report);
          this.card(goal.conversationId, "report", report.id, ctx.bot.id);
        }
      }
    } else {
      const reworked = transitionTask(task, { type: "rework", at });
      if (!reworked.ok) this.fail(409, `不能打回（${reworked.reason}）`);
      updatedTask = reworked.value;
      if (updatedTask.reworkCount >= 3) {
        const escalated = transitionTask(updatedTask, { type: "escalate", at });
        if (escalated.ok) updatedTask = escalated.value;
        this.store.saveGoalTask(updatedTask);
        this.card(goal.conversationId, "escalation", updatedTask.id, ctx.bot.id);
      } else {
        this.store.saveGoalTask(updatedTask);
        this.card(goal.conversationId, "acceptance", acceptance.id, ctx.bot.id);
        const assignee = updatedTask.assigneeBotId;
        if (assignee) {
          this.wake(
            goal.conversationId,
            assignee,
            `任务「${updatedTask.title}」验收未通过（第 ${updatedTask.reworkCount} 次打回）：${reworkRequest || note || "请按证据复核并修正"}。请修正后重新用 goal_submit_evidence 提交证据。`,
            { goalTaskId: updatedTask.id, key: `rework:${acceptance.id}` },
          );
        }
      }
    }
    this.decide(goal.id, "plan", task.id, pass ? "approve" : "reject", { amountCny: recheckValue }, note || undefined);
    this.touch(goal.id);
    return {
      ok: true,
      acceptanceId: acceptance.id,
      taskStatus: updatedTask.status,
      goalStatus: updatedGoal.status,
    };
  }

  private toolRequestEscalation(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    const task = this.store.goalTask(text(ctx.args.taskId));
    if (!task) this.fail(404, "任务不存在");
    const goal = this.store.goal(task.goalId);
    if (!goal || goal.conversationId !== ctx.conversationId) this.fail(403, "只能对自己项目群里的任务申请升级");
    const reason = text(ctx.args.reason).trim().slice(0, 1000);
    if (!reason) this.fail(400, "升级需要写明原因");
    const at = this.now();
    const escalated = transitionTask(task, { type: "escalate", at });
    if (!escalated.ok) this.fail(409, `不能升级（${escalated.reason}）`);
    this.store.saveGoalTask(escalated.value);
    this.systemLine(goal.conversationId, `escalate:${task.id}:${at}`, `任务「${task.title}」升级待用户决定：${reason}`);
    this.card(goal.conversationId, "escalation", task.id, ctx.bot.id);
    this.touch(goal.id);
    return { ok: true, taskId: task.id, status: escalated.value.status };
  }

  private toolReport(ctx: ToolContext): Record<string, unknown> {
    const goal = this.store.goal(text(ctx.args.goalId) || ctx.goalId);
    if (!goal) this.fail(404, "目标不存在");
    if (goal.conversationId !== ctx.conversationId) this.fail(403, "只能为自己所在的项目群写汇报");
    const title = text(ctx.args.title).trim().slice(0, 160) || "项目汇报";
    const lines = Array.isArray(ctx.args.lines)
      ? ctx.args.lines.filter((line): line is string => typeof line === "string" && line.trim().length > 0).map((line) => line.trim().slice(0, 1000))
      : [];
    if (!lines.length) this.fail(400, "汇报需要至少一行内容");
    const report: GoalReport = {
      id: randomUUID(),
      goalId: goal.id,
      ...(text(ctx.args.taskId) ? { taskId: text(ctx.args.taskId) } : {}),
      title,
      lines,
      at: this.now(),
    };
    this.store.saveGoalReport(report);
    this.card(goal.conversationId, "report", report.id, ctx.bot.id);
    if (this.store.isSuperAdmin(ctx.bot.id)) {
      // A report is the middle ground: unless something needs the user, a one-line notice is enough.
      this.systemLine(goal.conversationId, `report-line:${report.id}`, `${ctx.bot.name} 汇报：${title}`);
    }
    this.touch(goal.id);
    return { ok: true, reportId: report.id };
  }

  private toolGetTask(ctx: ToolContext): Record<string, unknown> {
    const task = this.requireExecutor(ctx);
    const goal = this.store.goal(task.goalId);
    if (!goal) this.fail(404, "目标不存在");
    const plan = task.activePlanId ? this.store.goalPlan(task.activePlanId) : undefined;
    const latestPlans = this.store.goalPlansForTask(task.id);
    const acceptances = this.store.goalAcceptances(task.id);
    return {
      ok: true,
      goal: {
        id: goal.id,
        title: goal.title,
        status: goal.status,
        brief: goal.brief
          ? {
              version: goal.brief.version,
              summary: goal.brief.summary,
              metrics: goal.brief.metrics,
              constraints: goal.brief.constraints,
              acceptance: goal.brief.acceptance,
            }
          : undefined,
      },
      task: {
        id: task.id,
        title: task.title,
        brief: task.brief,
        status: task.status,
        ...(task.approvedBudgetCny !== undefined ? { approvedBudgetCny: task.approvedBudgetCny } : {}),
        ...(task.dueAt !== undefined ? { dueAt: task.dueAt } : {}),
        reworkCount: task.reworkCount,
        ...(task.suspendedOn ? { suspendedOn: task.suspendedOn } : {}),
      },
      plan: plan
        ? {
            id: plan.id,
            version: plan.version,
            status: plan.status,
            actions: plan.actions,
            objective: plan.objective,
            budget: plan.budget,
            durationDays: plan.durationDays,
            stopAndAsk: plan.stopAndAsk,
          }
        : undefined,
      latestPlan: latestPlans.at(-1),
      latestAcceptance: acceptances.at(-1),
      evidence: this.store.goalEvidence(task.id),
    };
  }

  private toolSubmitPlan(ctx: ToolContext): Record<string, unknown> {
    const task = this.requireExecutor(ctx);
    const goal = this.store.goal(task.goalId);
    if (!goal) this.fail(404, "目标不存在");
    if (goal.status !== "active") this.fail(409, "目标不在进行中，不能提交方案");
    if (task.status !== "assigned") this.fail(409, `任务当前状态（${task.status}）不能提交方案`);
    const args = ctx.args;
    const whatRaw = isRecord(args.what) ? args.what : {};
    const riskRaw = isRecord(args.risk) ? args.risk : {};
    const objectiveRaw = isRecord(args.objective) ? args.objective : {};
    const budgetRaw = isRecord(args.budget) ? args.budget : {};
    const actionsRaw = Array.isArray(args.actions) ? args.actions : [];
    const actions: PlannedAction[] = actionsRaw.filter(isRecord).map((raw, index) => {
      const kind = sanitizeKind(raw.kind) ?? "other";
      const risk = raw.risk === "read" || raw.risk === "reversible" || raw.risk === "irreversible" || raw.risk === "system" ? raw.risk : "irreversible";
      return {
        id: text(raw.id).trim() || `a${index + 1}`,
        tool: text(raw.tool).trim(),
        kind: kind === "read" ? "other" : kind,
        target: text(raw.target).trim(),
        canonicalTargets: sanitizeTargets(raw.canonicalTargets),
        risk,
        ...(num(raw.budgetCny) !== undefined ? { budgetCny: num(raw.budgetCny) } : {}),
      };
    });
    const targetValue =
      typeof objectiveRaw.target === "number"
        ? objectiveRaw.target
        : Array.isArray(objectiveRaw.target) && objectiveRaw.target.length === 2
          ? ([Number(objectiveRaw.target[0]), Number(objectiveRaw.target[1])] as [number, number])
          : Number.NaN;
    const version = Math.max(0, ...this.store.goalPlansForTask(task.id).map((plan) => plan.version)) + 1;
    const at = this.now();
    const plan: GoalPlan = {
      id: randomUUID(),
      goalId: goal.id,
      taskId: task.id,
      authorBotId: ctx.bot.id,
      version,
      what: {
        steps: Array.isArray(whatRaw.steps) ? whatRaw.steps.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean) : [],
        touches: Array.isArray(whatRaw.touches) ? whatRaw.touches.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean) : [],
      },
      actions,
      risk: {
        reversible: riskRaw.reversible === true,
        backups: Array.isArray(riskRaw.backups) ? riskRaw.backups.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean) : [],
        rollback: text(riskRaw.rollback).trim(),
      },
      objective: {
        metricId: text(objectiveRaw.metricId).trim(),
        statement: text(objectiveRaw.statement).trim(),
        target: targetValue as number | [number, number],
        measure: text(objectiveRaw.measure).trim(),
        howToProve: text(objectiveRaw.howToProve).trim(),
      },
      budget: {
        quotedCny: Number.isFinite(num(budgetRaw.quotedCny)) ? (num(budgetRaw.quotedCny) as number) : Number.NaN,
        basis: text(budgetRaw.basis).trim(),
        estimatedRuns: Number.isFinite(num(budgetRaw.estimatedRuns)) ? Math.floor(num(budgetRaw.estimatedRuns) as number) : Number.NaN,
      },
      durationDays: Number.isFinite(num(args.durationDays)) ? (num(args.durationDays) as number) : Number.NaN,
      checkpoints: Array.isArray(args.checkpoints) ? args.checkpoints.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean) : [],
      stopAndAsk: Array.isArray(args.stopAndAsk) ? args.stopAndAsk.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean) : [],
      status: "pending_superadmin",
      createdAt: at,
      updatedAt: at,
    };
    const check = validatePlanSubmission(goal.brief, plan);
    if (!check.ok) {
      return { ok: false, error: "plan_invalid", message: check.issues.map((issue) => issue.message).join("；"), issues: check.issues };
    }
    this.store.saveGoalPlan(plan);
    const next = transitionTask(task, { type: "submit_plan", at });
    if (!next.ok) this.fail(409, `不能提交方案（${next.reason}）`);
    this.store.saveGoalTask(next.value);
    const supervisor = this.supervisorOf(goal);
    if (supervisor) {
      this.wake(
        goal.conversationId,
        supervisor.id,
        `执行 Bot 提交了任务「${task.title}」的实施方案 v${plan.version}（planId=${plan.id}）：做什么=${plan.what.steps.join("；")}；报价 ¥${plan.budget.quotedCny}（依据：${plan.budget.basis}）；期限 ${plan.durationDays} 天；动作清单 ${plan.actions.length} 项。请预审并调用 goal_review_plan 给出推荐意见与不超过两句的说明（核对量化口径是否与实施方案一致、报价是否有依据、风险与回滚是否写明、是否触及必须问用户的硬规则；偏好只作提示，不是规则）。`,
        { key: `plan-submitted:${plan.id}` },
      );
    }
    this.touch(goal.id);
    return { ok: true, planId: plan.id, version };
  }

  private toolCreateTodos(ctx: ToolContext): Record<string, unknown> {
    const task = this.requireExecutor(ctx);
    const goal = this.store.goal(task.goalId);
    if (!goal) this.fail(404, "目标不存在");
    if (goal.status !== "active") this.fail(409, "目标不在进行中");
    if (!["authorized", "rework", "submitted", "assigned", "plan_pending"].includes(task.status)) {
      this.fail(409, "任务当前状态不能创建待办");
    }
    const rawItems = Array.isArray(ctx.args.items) ? ctx.args.items : [];
    if (!rawItems.length) this.fail(400, "items 不能为空");
    const created: ScratchpadItem[] = [];
    const now = new Date().toISOString();
    for (const raw of rawItems) {
      if (!isRecord(raw)) continue;
      const title = text(raw.title).trim();
      if (!title || title.length > 240) this.fail(400, "待办标题需要 1–240 个字");
      const notes = text(raw.notes).slice(0, 2000);
      const existing = this.store
        .listGoalScratchpad(goal.id, true)
        .find((item) => item.title === title && item.goalTaskId === task.id);
      if (existing) {
        created.push(existing);
        continue;
      }
      const item = this.store.saveScratchpad({
        id: randomUUID(),
        botId: ctx.bot.id,
        title,
        status: "open",
        notes,
        createdAt: now,
        updatedAt: now,
        goalId: goal.id,
        goalTaskId: task.id,
        source: "goal",
      });
      created.push(item);
      this.store.recordEvent("scratchpad.changed", ctx.bot.id, { botId: ctx.bot.id, goalId: goal.id });
    }
    this.touch(goal.id);
    return { ok: true, items: created.map((item) => ({ id: item.id, title: item.title, status: item.status })) };
  }

  private toolRequestAction(ctx: ToolContext): Record<string, unknown> {
    const task = this.requireExecutor(ctx);
    const goal = this.store.goal(task.goalId);
    if (!goal) this.fail(404, "目标不存在");
    if (goal.status !== "active") this.fail(409, "目标不在进行中");
    if (!["authorized", "rework"].includes(task.status)) this.fail(409, "只有已获授权的任务可以申请动作");
    const kind = sanitizeKind(ctx.args.kind);
    if (!kind) this.fail(400, "kind 不合法");
    const summary = text(ctx.args.summary).trim().slice(0, 500);
    if (!summary) this.fail(400, "需要写明申请的动作摘要");
    const tool = text(ctx.args.tool).trim() || "goal_request_action";
    const targets = sanitizeTargets(ctx.args.targets);
    const params = isRecord(ctx.args.params) ? ctx.args.params : {};
    const digest = goalCallDigest(tool, params, targets);
    const existing = this.store.goalActions(goal.id).find(
      (action) => action.taskId === task.id && action.callDigest === digest && action.state === "pending",
    );
    if (existing) return { ok: true, actionId: existing.id, existing: true };
    const at = this.now();
    const action: GoalAction = {
      id: randomUUID(),
      goalId: goal.id,
      taskId: task.id,
      botId: ctx.bot.id,
      kind: kind === "read" ? "other" : kind,
      risk: kind === "system" ? "system" : kind === "delete" || kind === "uninstall" ? "irreversible" : "reversible",
      summary,
      tool,
      targets,
      canonicalTargets: targets,
      callDigest: digest,
      ...(num(ctx.args.budgetImpactCny) !== undefined ? { budgetImpactCny: num(ctx.args.budgetImpactCny) } : {}),
      inApprovedPlan: false,
      route: "user",
      state: "pending",
      createdAt: at,
    };
    this.store.saveGoalAction(action);
    this.card(goal.conversationId, "action", action.id, ctx.bot.id);
    const blocked = transitionTask(task, { type: "block", suspendedOn: "approval", at });
    if (blocked.ok) this.store.saveGoalTask(blocked.value);
    this.touch(goal.id);
    return { ok: true, actionId: action.id };
  }

  private toolSubmitEvidence(ctx: ToolContext): Record<string, unknown> {
    let task = this.requireExecutor(ctx);
    const goal = this.store.goal(task.goalId);
    if (!goal) this.fail(404, "目标不存在");
    if (goal.status !== "active") this.fail(409, "目标不在进行中");
    if (task.status === "rework") {
      // A reworked task resumes execution when its executor submits new evidence.
      const resubmitted = transitionTask(task, { type: "resubmit", at: this.now() });
      if (!resubmitted.ok) this.fail(409, `不能重新提交证据（${resubmitted.reason}）`);
      task = resubmitted.value;
      this.store.saveGoalTask(task);
    }
    if (task.status !== "authorized") this.fail(409, `任务当前状态（${task.status}）不能提交证据`);
    const rawItems = Array.isArray(ctx.args.items) ? ctx.args.items : [];
    if (!rawItems.length) this.fail(400, "证据需要至少一项（命令与原始输出、指标读数等）");
    const plan = task.activePlanId ? this.store.goalPlan(task.activePlanId) : undefined;
    const metricId = plan?.objective.metricId;
    const at = this.now();
    const saved: GoalEvidence[] = [];
    for (const raw of rawItems) {
      if (!isRecord(raw)) continue;
      const kind = raw.kind === "file" || raw.kind === "command" || raw.kind === "screenshot" || raw.kind === "log" || raw.kind === "metric" ? raw.kind : undefined;
      if (!kind) this.fail(400, "证据类型不合法");
      const summary = text(raw.summary).trim();
      const method = text(raw.method).trim();
      const excerpt = text(raw.rawOutputExcerpt).trim();
      if (!summary || !method || !excerpt) this.fail(400, "每条证据都需要摘要、方法与原始输出（rawOutputExcerpt）");
      const value = num(raw.value);
      if (kind === "metric" && value === undefined) this.fail(400, "指标证据需要给出数值读数 value");
      const evidence: GoalEvidence = {
        id: randomUUID(),
        goalId: goal.id,
        taskId: task.id,
        submittedBy: ctx.bot.id,
        kind,
        ...(typeof raw.metricId === "string" && raw.metricId ? { metricId: raw.metricId } : kind === "metric" && metricId ? { metricId } : {}),
        ...(value !== undefined ? { value } : {}),
        summary: summary.slice(0, 500),
        method: method.slice(0, 2000),
        ...(text(raw.rawOutputPath).trim() ? { rawOutputPath: text(raw.rawOutputPath).trim().slice(0, 500) } : {}),
        ...(text(raw.rawOutputDigest).trim() ? { rawOutputDigest: text(raw.rawOutputDigest).trim().slice(0, 128) } : {}),
        rawOutputExcerpt: excerpt.slice(0, 8000),
        ...(text(raw.path).trim() ? { path: text(raw.path).trim().slice(0, 500) } : {}),
        reproducible: raw.reproducible !== false,
        at,
      };
      saved.push(this.store.saveGoalEvidence(evidence));
    }
    if (!saved.length) this.fail(400, "没有可保存的证据");
    const next = transitionTask(task, { type: "submit_evidence", at });
    if (!next.ok) this.fail(409, `不能提交证据（${next.reason}）`);
    this.store.saveGoalTask(next.value);
    const supervisor = this.supervisorOf(goal);
    if (supervisor) {
      this.wake(
        goal.conversationId,
        supervisor.id,
        `执行 Bot 为任务「${task.title}」提交了 ${saved.length} 条证据并申请验收。请在 30 分钟内用只读方法独立复测一次，并调用 goal_record_acceptance 记录复测读数（recheckValue / recheckMethod / recheckExcerpt）与通过或打回（打回要写具体要改什么）。`,
        { key: `evidence-submitted:${task.id}:${next.value.updatedAt}` },
      );
    }
    this.touch(goal.id);
    return { ok: true, evidenceIds: saved.map((item) => item.id), taskStatus: next.value.status };
  }

  private toolWritePreferences(ctx: ToolContext): Record<string, unknown> {
    this.requireSupervisor(ctx);
    if (!this.store.goalPreferencesEnabled()) return { ok: false, error: "preferences_disabled", message: "偏好总开关已关闭" };
    const result = this.writePreferences({ items: ctx.args.items });
    return { ok: true, ...result };
  }

  /* --------------------------- guard callbacks --------------------------- */

  /** GET-like decision for one tool call: what the guard must do. */
  policy(body: Record<string, unknown>): Record<string, unknown> {
    const sessionKey = text(body.sessionKey);
    const agentId = text(body.agentId);
    const runId = text(body.runId);
    const authority = this.authority(sessionKey, agentId);
    if (!authority?.bot || !authority.goal || !authority.conversation || !authority.role) {
      return { goal: false };
    }
    const goal = authority.goal;
    const call = isRecord(body.call) ? body.call : {};
    const tool = text(call.tool).trim() || text(body.toolName).trim();
    const kind: GoalCallKind = sanitizeKind(call.kind) ?? "other";
    const canonicalTargets = sanitizeTargets(call.canonicalTargets);
    const params = isRecord(body.params) ? body.params : {};
    const digest = goalCallDigest(tool, params, canonicalTargets);
    const run = runId ? this.store.get<{ taskId?: string }>("runs", runId) : undefined;
    const runTask = run?.taskId ? this.store.get<{ goal?: { goalTaskId?: string }; botId?: string }>("tasks", run.taskId) : undefined;
    const taskIdFromRun =
      authority.role === "executor" && runTask?.goal?.goalTaskId ? runTask.goal.goalTaskId : undefined;
    const goalTask =
      authority.role === "executor"
        ? taskIdFromRun
          ? this.store.goalTask(taskIdFromRun)
          : this.resolveExecutorTask(
              {
                tool: "goal_policy",
                args: {},
                bot: authority.bot,
                authority,
                conversationId: authority.conversation.id,
                goalId: goal.id,
                runId,
                toolCallId: "",
              },
            )
        : undefined;
    const task = goalTask && goalTask.goalId === goal.id ? goalTask : undefined;
    const plan = task?.activePlanId ? this.store.goalPlan(task.activePlanId) : undefined;
    const ledger = this.store.goalLedger(goal.id);
    const reservations = this.store.goalReservations(goal.id);
    const ctx: GoalPolicyContext = {
      role: authority.role,
      goalStatus: goal.status,
      briefConfirmed: goal.briefVersion >= 1 && Boolean(goal.brief),
      ...(task
        ? {
            task: {
              id: task.id,
              status: task.status,
              ...(task.approvedBudgetCny !== undefined ? { approvedBudgetCny: task.approvedBudgetCny } : {}),
              ...(task.dueAt !== undefined ? { dueAt: task.dueAt } : {}),
              ...(task.activePlanId !== undefined ? { activePlanId: task.activePlanId } : {}),
              ...(task.suspendedOn !== undefined ? { suspendedOn: task.suspendedOn } : {}),
            },
          }
        : {}),
      ...(plan && plan.status === "approved"
        ? { approvedPlan: { id: plan.id, actions: plan.actions } }
        : {}),
      hardRules: goal.hardRules,
      tickets: this.store.goalTickets(goal.id),
      ...(task
        ? {
            budget: {
              spentCny: taskSpentCny(ledger, task.id),
              reservedCny: activeReservedCny(reservations, task.id),
              // The current run already holds its own reservation; do not count it twice.
              reserveNextCny: 0,
            },
          }
        : {}),
      now: this.now(),
    };
    const decision = evaluateGoalCall(ctx, { tool, kind, canonicalTargets, rawDigest: digest });
    return {
      goal: true,
      role: authority.role,
      goalId: goal.id,
      ...(task ? { taskId: task.id, goalTaskId: task.id } : {}),
      callDigest: digest,
      decision,
    };
  }

  /** The guard reports what happened to a call; host records it and may cancel the run. */
  async action(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sessionKey = text(body.sessionKey);
    const agentId = text(body.agentId);
    const runId = text(body.runId);
    const authority = this.authority(sessionKey, agentId);
    if (!authority?.bot || !authority.goal || !authority.role) return { ok: false, error: "not_goal_session" };
    const goal = authority.goal;
    const call = isRecord(body.call) ? body.call : {};
    const callInfo = isRecord(body.callInfo) ? body.callInfo : call;
    const tool = text(callInfo.tool).trim() || text(body.toolName).trim();
    const params = isRecord(body.params) ? body.params : {};
    const canonicalTargets = sanitizeTargets(callInfo.canonicalTargets);
    const digest = text(body.callDigest).trim() || goalCallDigest(tool, params, canonicalTargets);
    const decision = isRecord(body.decision) ? body.decision : {};
    const route = text(decision.route);
    const run = runId ? this.store.get<{ taskId?: string }>("runs", runId) : undefined;
    const runTask = run?.taskId ? this.store.get<{ goal?: { goalTaskId?: string } }>("tasks", run.taskId) : undefined;
    const taskId = runTask?.goal?.goalTaskId ?? this.findExecutorTaskId(authority, runId);
    if (!taskId) {
      if (route === "block" || route === "require_user") {
        this.cancelRun(runId);
        return { ok: true, cancel: true };
      }
      return { ok: true };
    }
    const task = this.store.goalTask(taskId);
    if (!task) return { ok: false, error: "task_missing" };
    const kind = sanitizeKind(callInfo.kind) ?? "other";
    const risk: GoalAction["risk"] =
      kind === "system" || decision.reason === "system_action"
        ? "system"
        : kind === "delete" || kind === "uninstall" || decision.reason === "irreversible"
          ? "irreversible"
          : "reversible";
    const summary = `${tool}: ${JSON.stringify(params).slice(0, 180)}`.slice(0, 240);
    const targets = canonicalTargets.length ? canonicalTargets : sanitizeTargets(callInfo.targets);
    const at = this.now();

    if (route === "allow_proxy" || route === "allow_ticket") {
      if (route === "allow_proxy") {
        const action: GoalAction = {
          id: randomUUID(),
          goalId: goal.id,
          taskId: task.id,
          botId: authority.bot.id,
          ...(task.activePlanId ? { planId: task.activePlanId } : {}),
          ...(text(decision.checklistItemId) ? { checklistItemId: text(decision.checklistItemId) } : {}),
          kind: kind === "read" ? "other" : kind,
          risk: "reversible",
          summary,
          tool,
          targets,
          canonicalTargets,
          callDigest: digest,
          inApprovedPlan: true,
          route: "superadmin_proxy",
          state: "executed",
          decidedBy: "superadmin",
          decidedAt: at,
          createdAt: at,
        };
        this.store.saveGoalAction(action);
      } else {
        const ticketId = text(decision.ticketId);
        const ticket = this.store.goalTicket(ticketId);
        if (!ticket || ticket.usedAt !== undefined || ticket.digest !== digest || ticket.taskId !== task.id) {
          // The ticket no longer covers this call: fail closed and ask the user again.
          this.recordActionCard(goal, task, { tool, params, kind, risk, summary, targets, canonicalTargets, digest });
          this.cancelRun(runId);
          return { ok: true, cancel: true };
        }
        this.store.saveGoalTicket(applyTicketUse(ticket, at));
        const linked = this.store.goalAction(ticket.actionId);
        if (linked) {
          this.store.saveGoalAction({ ...linked, state: "executed", decidedBy: "user", decidedAt: at });
        } else {
          this.store.saveGoalAction({
            id: randomUUID(),
            goalId: goal.id,
            taskId: task.id,
            botId: authority.bot.id,
            kind: kind === "read" ? "other" : kind,
            risk,
            summary,
            tool,
            targets,
            canonicalTargets,
            callDigest: digest,
            inApprovedPlan: false,
            route: "user",
            state: "executed",
            decidedBy: "user",
            decidedAt: at,
            createdAt: at,
          });
        }
      }
      this.touch(goal.id);
      return { ok: true };
    }

    if (route === "require_user") {
      const reason = text(decision.reason) || "not_in_plan";
      const existing = this.store.goalActions(goal.id).find(
        (item) => item.taskId === task.id && item.callDigest === digest && item.state === "pending",
      );
      let actionId = existing?.id;
      if (!existing) {
        const action = this.recordActionCard(goal, task, { tool, params, kind, risk, summary, targets, canonicalTargets, digest });
        actionId = action.id;
        const blocked = transitionTask(task, { type: "block", suspendedOn: "approval", at });
        if (blocked.ok) this.store.saveGoalTask(blocked.value);
      }
      this.store.recordEvent("goal.action.requested", goal.id, { goalId: goal.id, taskId: task.id, tool, reason });
      this.touch(goal.id);
      this.cancelRun(runId);
      return { ok: true, actionId, cancel: true };
    }

    // block: record the refusal as an audit event and stop the run.
    const reason = text(decision.reason) || "blocked";
    this.store.recordEvent("goal.action.blocked", goal.id, {
      goalId: goal.id,
      taskId: task.id,
      runId,
      tool,
      kind,
      reason,
      summary,
    });
    if (reason === "budget_exhausted" && !(task.status === "blocked" && task.suspendedOn === "budget")) {
      const blocked = transitionTask(task, { type: "block", suspendedOn: "budget", at });
      if (blocked.ok) this.store.saveGoalTask(blocked.value);
      this.card(goal.conversationId, "budget", `${task.id}:${at}`, authority.bot.id);
      this.systemLine(goal.conversationId, `budget:${task.id}:${at}`, `任务「${task.title}」的预算已用完，已挂起等待处理。`);
    }
    this.touch(goal.id);
    this.cancelRun(runId);
    return { ok: true, cancel: true };
  }

  private findExecutorTaskId(authority: Authority, runId: string): string | undefined {
    if (!authority.goal || !authority.conversation) return undefined;
    const task = this.resolveExecutorTask({
      tool: "goal_policy",
      args: {},
      bot: authority.bot,
      authority,
      conversationId: authority.conversation.id,
      goalId: authority.goal.id,
      runId,
      toolCallId: "",
    });
    return task?.id;
  }

  private recordActionCard(
    goal: Goal,
    task: GoalTask,
    input: {
      tool: string;
      params: Record<string, unknown>;
      kind: GoalCallKind;
      risk: GoalAction["risk"];
      summary: string;
      targets: string[];
      canonicalTargets: string[];
      digest: string;
    },
  ): GoalAction {
    const at = this.now();
    const action: GoalAction = {
      id: randomUUID(),
      goalId: goal.id,
      taskId: task.id,
      botId: this.goalActionBot(goal, task),
      ...(task.activePlanId ? { planId: task.activePlanId } : {}),
      kind: input.kind === "read" ? "other" : input.kind,
      risk: input.risk,
      summary: input.summary,
      tool: input.tool,
      targets: input.targets,
      canonicalTargets: input.canonicalTargets,
      callDigest: input.digest,
      inApprovedPlan: false,
      route: "user",
      state: "pending",
      createdAt: at,
    };
    this.store.saveGoalAction(action);
    this.card(goal.conversationId, "action", action.id, task.assigneeBotId ?? this.goalActionBot(goal, task));
    return action;
  }

  private goalActionBot(_goal: Goal, task: GoalTask): string {
    return task.assigneeBotId ?? "";
  }

  private cancelRun(runId: string): void {
    if (!runId) return;
    const run = this.store.get<{ taskId?: string }>("runs", runId);
    if (!run?.taskId) return;
    void this.service.cancel(run.taskId).catch(() => undefined);
  }

  /** Decision snapshot helper used by tests: current policy decision for a synthetic call. */
  decisionFor(goalId: string, sessionKey: string, agentId: string, call: Record<string, unknown>): GoalPolicyDecision | undefined {
    const policy = this.policy({ sessionKey, agentId, runId: "", toolName: call.tool, params: call.params, call });
    return isRecord(policy.decision) ? (policy.decision as unknown as GoalPolicyDecision) : undefined;
  }
}

/* ------------------------------- routing ------------------------------- */

type RouteResult = { handled: true };

export function createGoalsHttp(deps: GoalsHttpDeps) {
  const engine = new GoalsEngine(deps);
  const { store, authenticate, input, send, fail } = deps;
  const appAuth = (request: IncomingMessage) => authenticate(request, deps.token);
  const nativeAuth = (request: IncomingMessage) => {
    if (!deps.nativeToolToken) throw fail(404, "Goal tools are unavailable");
    authenticate(request, deps.nativeToolToken);
  };

  const handler = async (
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
  ): Promise<boolean> => {
    try {
      return await route(url, request, response, method);
    } catch (error) {
      if (error instanceof GoalHttpError) {
        send(response, error.status, { error: error.message, ...(error.payload ?? {}) });
        return true;
      }
      throw error;
    }
  };

  async function route(
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
  ): Promise<boolean> {
    const path = url.pathname;

    /* ---------- kernel: guard + tools (native token) ---------- */
    if (path === "/api/kernel/goal-policy" && method === "POST") {
      nativeAuth(request);
      send(response, 200, engine.policy(await input(request)));
      return true;
    }
    if (path === "/api/kernel/goal-action" && method === "POST") {
      nativeAuth(request);
      send(response, 200, await engine.action(await input(request)));
      return true;
    }
    if (path === "/api/kernel/goal-tool" && method === "POST") {
      nativeAuth(request);
      send(response, 200, engine.tool(await input(request)));
      return true;
    }

    /* ---------- user api ---------- */
    if (
      path !== "/api/goal-home" &&
      !path.startsWith("/api/goals") &&
      !path.startsWith("/api/goal-preferences") &&
      !path.startsWith("/api/goal-drafts")
    )
      return false;
    appAuth(request);

    if (path === "/api/goal-home" && method === "GET") {
      send(response, 200, engine.goalHome());
      return true;
    }

    if (path === "/api/goal-drafts" && method === "GET") {
      const conversationId = url.searchParams.get("conversationId") ?? undefined;
      send(response, 200, { drafts: engine.listDrafts(conversationId) });
      return true;
    }
    const draftRoute = /^\/api\/goal-drafts\/([^/]+)(?:\/(confirm|withdraw))?$/.exec(path);
    if (draftRoute) {
      const draftId = decodeURIComponent(draftRoute[1]!);
      const draftAction = draftRoute[2];
      if (!draftAction && method === "GET") {
        const draft = engine.getDraft(draftId);
        if (!draft) throw new GoalHttpError(404, "实施方案不存在");
        send(response, 200, { draft });
        return true;
      }
      if (draftAction === "confirm" && method === "POST") {
        send(response, 200, engine.confirmDraft(draftId));
        return true;
      }
      if (draftAction === "withdraw" && method === "POST") {
        send(response, 200, engine.withdrawDraft(draftId));
        return true;
      }
    }

    if (path === "/api/goals") {
      if (method === "GET") {
        send(response, 200, { goals: engine.listGoals() });
        return true;
      }
      if (method === "POST") {
        send(response, 201, engine.createGoal(await input(request)));
        return true;
      }
    }
    if (path === "/api/goals/tick" && method === "POST") {
      engine.tick();
      send(response, 200, { ok: true });
      return true;
    }
    const goalRoute = /^\/api\/goals\/([^/]+)(?:\/(.*))?$/.exec(path);
    if (goalRoute) {
      const goalId = decodeURIComponent(goalRoute[1]!);
      const rest = goalRoute[2] ?? "";
      if (method === "GET" && !rest) {
        send(response, 200, engine.goalDetail(goalId));
        return true;
      }
      if (method === "PATCH" && !rest) {
        send(response, 200, { goal: engine.renameGoal(goalId, await input(request)) });
        return true;
      }
      if (method === "POST") {
        const parts = rest.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
        const body = await input(request);
        const done = await routeGoalAction(goalId, parts, body, response);
        if (done) return true;
      }
    }
    if (path === "/api/goal-preferences" || path.startsWith("/api/goal-preferences/")) {
      if (path === "/api/goal-preferences" && method === "GET") {
        send(response, 200, engine.listPreferences());
        return true;
      }
      if (path === "/api/goal-preferences" && method === "POST") {
        send(response, 200, engine.writePreferences(await input(request)));
        return true;
      }
      if (path === "/api/goal-preferences/switch" && method === "POST") {
        send(response, 200, engine.setPreferencesSwitch(await input(request)));
        return true;
      }
      const item = /^\/api\/goal-preferences\/([^/]+)$/.exec(path);
      if (item && method === "PATCH") {
        send(response, 200, engine.updatePreference(decodeURIComponent(item[1]!), await input(request)));
        return true;
      }
      if (item && method === "DELETE") {
        send(response, 200, engine.deletePreference(decodeURIComponent(item[1]!)));
        return true;
      }
    }
    return false;
  }

  async function routeGoalAction(
    goalId: string,
    parts: string[],
    body: Record<string, unknown>,
    response: ServerResponse,
  ): Promise<boolean> {
    const [head, a, b, c, d] = parts;
    if (head === "brief" && a) {
      if (b === "confirm" && parts.length === 3) {
        send(response, 200, engine.confirmBrief(goalId, a));
        return true;
      }
      if (b === "revise" && parts.length === 3) {
        send(response, 200, engine.reviseBrief(goalId, a, body));
        return true;
      }
    }
    if (head === "tasks" && a) {
      // /tasks/:taskId/plan/:planId/approve|reject
      if (b === "plan" && c && d) {
        if (d === "approve") {
          send(response, 200, engine.approvePlan(goalId, a, c, body));
          return true;
        }
        if (d === "reject") {
          send(response, 200, engine.rejectPlan(goalId, a, c, body));
          return true;
        }
      }
      if (b === "topup" && parts.length === 3) {
        send(response, 200, engine.topUp(goalId, a, body));
        return true;
      }
      if (b === "acceptance" && c === "override" && parts.length === 4) {
        send(response, 200, engine.overrideAcceptance(goalId, a, body));
        return true;
      }
      if (b === "escalation" && parts.length === 3) {
        send(response, 200, engine.escalation(goalId, a, body));
        return true;
      }
    }
    if (head === "actions" && a && b && parts.length === 3) {
      if (b === "approve") {
        send(response, 200, engine.approveAction(goalId, a));
        return true;
      }
      if (b === "reject") {
        send(response, 200, engine.rejectAction(goalId, a, body));
        return true;
      }
    }
    if (head === "recruitments" && a && b && parts.length === 3) {
      if (b === "approve") {
        send(response, 200, engine.approveRecruitment(goalId, a, body));
        return true;
      }
      if (b === "reject") {
        send(response, 200, engine.rejectRecruitment(goalId, a, body));
        return true;
      }
    }
    if (parts.length === 1) {
      if (head === "pause") {
        send(response, 200, engine.pause(goalId));
        return true;
      }
      if (head === "resume") {
        send(response, 200, engine.resume(goalId));
        return true;
      }
      if (head === "terminate") {
        send(response, 200, engine.terminate(goalId, body));
        return true;
      }
      if (head === "change-scope") {
        send(response, 200, engine.changeScope(goalId, body));
        return true;
      }
      if (head === "hard-rules") {
        send(response, 200, engine.setHardRules(goalId, body));
        return true;
      }
    }
    void store;
    return false;
  }

  return Object.assign(handler, { engine });
}

/** Text block for a turn in the goal home: the CEO's own private conversation, before any project exists. */
function ceoHomeGuidance(store: WorkbenchStore, conversationId: string): string {
  const lines: string[] = [
    "## 目标模式 · 目标首页",
    "你现在是这家公司的 CEO，正在目标首页和老板（用户）对话。老板给出一句话的需求，你要先把目标对齐清楚，再给他一份可以拍板的实施方案；他确认后才会开项目群、进入执行。",
    [
      "### 工作方法",
      "- 第一轮先对齐目标本身：要拿到什么结果、现在是什么情况、手里有哪些资源或限制。问题少而准，每个问题都给出你的默认建议，老板不答就按默认。",
      "- 目标没对齐清楚之前不要谈钱、不要报预算——预算等目标对齐之后由你来筹划。",
      "- 对齐清楚后，调用 goal_propose_plan 给出实施方案：项目名 title、一句话 summary、3–6 条 steps、验收 acceptance、指标 metrics、约束 constraints，以及你估算的预算 budget（分项 items + 合计）。",
      "- 这份方案只是给老板看的草案：他点「确认并开项目」之前不会建项目、不会建任务、不会拉人进群。不要在对话里说「已开工」「已派活」。",
      "- 老板对方案提意见时，按他的意见修订后再次调用 goal_propose_plan（同一会话只保留最新一份待确认方案）。",
      "- 对话里用简短自然的中文说清要点即可，不要长篇大论，方案细节交给卡片。",
    ].join("\n"),
  ];
  const drafts = store.goalDrafts(conversationId);
  const pending = drafts.filter((draft) => draft.status === "pending_user").at(-1);
  if (pending) {
    lines.push(
      `### 待老板确认的实施方案（draftId: ${pending.id}）\n${pending.title}\n${pending.summary}\n步骤：\n${pending.steps
        .map((step, index) => `${index + 1}. ${step}`)
        .join("\n")}\n预算：¥${pending.budget.totalCny}${pending.budget.note ? `（${pending.budget.note}）` : ""}\n这份方案已经作为卡片发给老板了，现在等老板点「确认并开项目」。这一轮只需要简短回应，或按老板的新意见修订并重新调用 goal_propose_plan；不要重复贴一遍方案，也不要说项目已经开工。`,
    );
  } else {
    const confirmed = drafts.filter((draft) => draft.status === "confirmed");
    if (confirmed.length) {
      lines.push(
        `### 这个对话里已开过的项目\n${confirmed
          .slice(-5)
          .map((draft) => `- ${draft.title}${draft.confirmedGoalId ? `（goalId: ${draft.confirmedGoalId}）` : ""}`)
          .join("\n")}\n它们在各自的项目群里推进。如果老板在这里提出的是新目标，就按上面的方法重新对齐目标、给出新的实施方案。`,
      );
    }
  }
  return lines.join("\n\n");
}

/** Text block listing this turn's goal material, appended to the prompt by product-guidance. */
export function goalTurnGuidance(
  store: WorkbenchStore,
  runId: string,
): string {
  const run = store.get<{ taskId?: string }>("runs", runId);
  const task = run?.taskId
    ? store.get<{
        botId?: string;
        goal?: { goalId: string; goalTaskId?: string; role: "supervisor" | "executor" };
        conversationId?: string;
      }>("tasks", run.taskId)
    : undefined;
  const marker = task?.goal;
  if (!marker) {
    // 目标首页：CEO 自己的私聊主会话。还没有项目群，运行不带 goal 标记。
    const homeBotId = task?.botId;
    const homeConversationId = task?.conversationId;
    if (!homeBotId || !homeConversationId || !store.isSuperAdmin(homeBotId)) return "";
    const homeConversation = store.get<Conversation>("conversations", homeConversationId);
    if (!homeConversation || homeConversation.kind !== "private" || homeConversation.main !== true) return "";
    return ceoHomeGuidance(store, homeConversationId);
  }
  const goal = store.goal(marker.goalId);
  if (!goal) return "";
  const conversation = store.get<Conversation>("conversations", goal.conversationId);
  const botId = task?.botId;
  const sections: string[] = [];
  const roleLine =
    marker.role === "supervisor"
      ? `你在这个项目里的角色是 CEO（项目负责人）。项目群：${conversation?.title ?? goal.title}（本会话）。`
      : `你在这个项目里的角色是执行 Bot。项目群：${conversation?.title ?? goal.title}（本会话）。`;
  sections.push(`## 目标模式 · 本轮素材\n${roleLine}\n目标状态：${goal.status}；用户原话：「${goal.intent}」`);
  const brief = goal.brief;
  if (brief) {
    sections.push(
      `### 实施方案 v${brief.version}（${brief.status === "confirmed" ? "已确认" : "待用户确认"}）\n${brief.summary}\n指标：\n${brief.metrics
        .map((metric) => `- [${metric.id}] ${metric.name}：目标 ${JSON.stringify(metric.target)} ${metric.unit}；测法：${metric.measure}${metric.currentValue !== undefined ? `；现值 ${metric.currentValue}` : ""}`)
        .join("\n")}\n验收：${brief.acceptance}${brief.constraints.length ? `\n禁区：${brief.constraints.join("；")}` : ""}`,
    );
  } else {
    sections.push("### 实施方案\n还没有实施方案。用户只给了一句话，请先对齐，再用 goal_propose_brief 出实施方案卡让用户确认。");
  }
  if (marker.role === "executor") {
    const goalTask = marker.goalTaskId ? store.goalTask(marker.goalTaskId) : undefined;
    if (goalTask) {
      const plan = goalTask.activePlanId ? store.goalPlan(goalTask.activePlanId) : undefined;
      sections.push(
        `### 你的任务（${goalTask.id}）\n标题：${goalTask.title}\n状态：${goalTask.status}${goalTask.approvedBudgetCny !== undefined ? `；批准预算 ¥${goalTask.approvedBudgetCny}` : ""}${goalTask.dueAt ? `；期限 ${new Date(goalTask.dueAt).toISOString()}` : ""}\n说明：${goalTask.brief}`,
      );
      if (plan) {
        sections.push(
          `### 已批准的方案\n我要做什么：${plan.what.steps.join("；")}\n动作清单：\n${plan.actions
            .map((action) => `- ${action.id}：${action.tool} / ${action.kind} / ${action.target}（${action.risk}）`)
            .join("\n")}\n会停下问用户的情况：${plan.stopAndAsk.join("；") || "—"}`,
        );
      }
      const todos = store.listGoalScratchpad(goal.id, false).filter((item) => item.goalTaskId === goalTask.id);
      if (todos.length) {
        sections.push(`### 项目待办\n${todos.map((item) => `- [${item.status}] ${item.title}${item.notes ? `：${item.notes}` : ""}`).join("\n")}`);
      }
      const acceptances = store.goalAcceptances(goalTask.id);
      const last = acceptances.at(-1);
      if (last && !last.pass && last.reworkRequest) sections.push(`### 最近一次打回\n${last.reworkRequest}`);
    }
  } else {
    const tasks = store.goalTasks(goal.id);
    if (tasks.length) {
      sections.push(
        `### 项目任务\n${tasks
          .map((item) => `- ${item.id}：${item.title}（${item.status}${item.assigneeBotId ? `，执行 ${store.get<Bot>("bots", item.assigneeBotId)?.name ?? item.assigneeBotId}` : ""}）`)
          .join("\n")}`,
      );
    }
    const decisions = store.goalDecisions(goal.id).slice(-12);
    if (decisions.length) {
      sections.push(
        `### 最近的决定\n${decisions
          .map((decision) => `- [${decision.subject}] ${decision.action}${decision.note ? `：${decision.note}` : ""}`)
          .join("\n")}`,
      );
    }
    const activePreferences = store.goalPreferencesEnabled()
      ? store.listGoalPreferences().filter((item) => item.status === "active")
      : [];
    if (activePreferences.length) {
      sections.push(
        `### 审批偏好（仅供你在推荐意见里提示，不改变任何规则，只有你看得到）\n${activePreferences.map((item) => `- ${item.text}`).join("\n")}`,
      );
    }
  }
  const members = (conversation?.botIds ?? [])
    .map((id) => store.get<Bot>("bots", id))
    .filter((bot): bot is Bot => Boolean(bot))
    .map((bot) => `- ${bot.name}${bot.id === botId ? "（你）" : ""}${store.isSuperAdmin(bot.id) ? " · CEO" : ""}：${bot.description || "（无简介）"}`);
  if (marker.role === "supervisor" && members.length) {
    sections.push(`### 项目群成员\n${members.join("\n")}`);
    const roster = store
      .list<Bot>("bots", -1)
      .filter((bot) => bot.archivedAt === undefined && bot.removedAt === undefined && !store.isSuperAdmin(bot.id))
      .map((bot) => `- ${bot.name}（${bot.id}）：${bot.description || bot.identity || "（无简介）"}`);
    if (roster.length) sections.push(`### 可派活的花名册（用 botId 调用 goal_assign）\n${roster.join("\n")}`);
  }
  return sections.join("\n\n");
}
