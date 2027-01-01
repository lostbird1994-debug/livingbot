import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ApprovalPreference,
  Conversation,
  Goal,
  GoalAcceptance,
  GoalAction,
  GoalActionKind,
  GoalActionTicket,
  GoalBrief,
  GoalDecision,
  GoalDraft,
  GoalEvidence,
  GoalHardRules,
  GoalLedgerEntry,
  GoalMetric,
  GoalPlan,
  GoalRecruitment,
  GoalReport,
  GoalReservation,
  GoalStatus,
  GoalTask,
  ScratchpadItem,
} from "../../../../packages/workbench/src/contracts";
import { localConnected, localConnection, useLocalInventoryUpdates } from "./local-workbench";

/* ------------------------------- payloads ------------------------------- */

export type GoalMetricSummary = GoalMetric & { satisfied: boolean };

export type GoalSummary = {
  goal: Goal;
  metrics: GoalMetricSummary[];
  spentCny: number;
  pendingForUser: number;
  taskCounts: { total: number; done: number; active: number };
  executorBotId?: string;
};

export type GoalDetail = {
  goal: Goal;
  conversation?: Conversation;
  summary: GoalSummary;
  briefs: GoalBrief[];
  tasks: GoalTask[];
  plans: GoalPlan[];
  actions: GoalAction[];
  tickets: GoalActionTicket[];
  reservations: GoalReservation[];
  evidence: GoalEvidence[];
  acceptances: GoalAcceptance[];
  recruitments: GoalRecruitment[];
  reports: GoalReport[];
  ledger: GoalLedgerEntry[];
  decisions: GoalDecision[];
  todos: ScratchpadItem[];
  metrics?: GoalMetric[];
};

export type PreferencesState = { enabled: boolean; items: ApprovalPreference[] };

/** The goal home: the CEO's own private chat where goals are aligned and drafted. */
export type GoalHome = { botId: string | null; conversationId: string | null };

export type PlanApprovalInput = { amountCny?: number; durationDays?: number };
export type PlanRejectionInput = { mode: "revise" | "reassign" | "cancel"; note?: string };
export type TopUpInput = { amountCny: number; confirmLow?: boolean };
export type EscalationInput = {
  choice: "continue" | "reassign" | "change_scope" | "terminate";
  note?: string;
  intent?: string;
};

/* -------------------------------- errors -------------------------------- */

/** Carries the HTTP failure so cards can react to codes like `topup_below_minimum`. */
export class GoalApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly payload: Record<string, unknown>;

  constructor(status: number, payload?: Record<string, unknown>) {
    const message =
      (typeof payload?.error === "string" && payload.error) ||
      (typeof payload?.message === "string" && payload.message) ||
      `目标服务请求失败 (${status})`;
    super(message);
    this.name = "GoalApiError";
    this.status = status;
    this.payload = payload ?? {};
    if (typeof payload?.code === "string") this.code = payload.code;
  }

  get minimumTopUpCny(): number | undefined {
    const value = this.payload.minimumTopUpCny;
    return typeof value === "number" ? value : undefined;
  }
}

/* -------------------------------- client -------------------------------- */

async function goalsRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${connection.token}`);
  if (init?.body) headers.set("content-type", "application/json");
  const response = await fetch(`${connection.origin}${path}`, { ...init, headers });
  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as
      | Record<string, unknown>
      | undefined;
    throw new GoalApiError(response.status, payload);
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const post = <T>(path: string, body: unknown = {}) =>
  goalsRequest<T>(path, { method: "POST", body: JSON.stringify(body) });
const patch = <T>(path: string, body: unknown) =>
  goalsRequest<T>(path, { method: "PATCH", body: JSON.stringify(body) });
const remove = <T>(path: string) => goalsRequest<T>(path, { method: "DELETE" });

const goalPath = (goalId: string) => `/api/goals/${encodeURIComponent(goalId)}`;

export const localGoals = {
  list: () => goalsRequest<{ goals: GoalSummary[] }>("/api/goals"),
  home: () => goalsRequest<GoalHome>("/api/goal-home"),
  create: (intent: string, title?: string) =>
    post<{ goal: Goal; conversation: Conversation }>("/api/goals", {
      intent,
      ...(title ? { title } : {}),
    }),
  detail: (goalId: string) => goalsRequest<GoalDetail>(goalPath(goalId)),
  listDrafts: (conversationId?: string) =>
    goalsRequest<{ drafts: GoalDraft[] }>(
      conversationId
        ? `/api/goal-drafts?conversationId=${encodeURIComponent(conversationId)}`
        : "/api/goal-drafts",
    ),
  draft: (draftId: string) =>
    goalsRequest<{ draft: GoalDraft }>(`/api/goal-drafts/${encodeURIComponent(draftId)}`),
  confirmDraft: (draftId: string) =>
    post<{ goal: Goal; conversation: Conversation; draft: GoalDraft }>(
      `/api/goal-drafts/${encodeURIComponent(draftId)}/confirm`,
    ),
  withdrawDraft: (draftId: string) =>
    post<{ draft: GoalDraft }>(`/api/goal-drafts/${encodeURIComponent(draftId)}/withdraw`),
  rename: (goalId: string, title: string) =>
    patch<{ goal: Goal }>(goalPath(goalId), { title }),
  confirmBrief: (goalId: string, briefId: string) =>
    post<{ goal: Goal; brief: GoalBrief }>(
      `${goalPath(goalId)}/brief/${encodeURIComponent(briefId)}/confirm`,
    ),
  reviseBrief: (goalId: string, briefId: string, note: string) =>
    post<{ brief: GoalBrief }>(`${goalPath(goalId)}/brief/${encodeURIComponent(briefId)}/revise`, {
      note,
    }),
  approvePlan: (goalId: string, taskId: string, planId: string, input: PlanApprovalInput = {}) =>
    post<{ task: GoalTask; plan: GoalPlan }>(
      `${goalPath(goalId)}/tasks/${encodeURIComponent(taskId)}/plan/${encodeURIComponent(planId)}/approve`,
      input,
    ),
  rejectPlan: (goalId: string, taskId: string, planId: string, input: PlanRejectionInput) =>
    post<{ task: GoalTask; plan: GoalPlan }>(
      `${goalPath(goalId)}/tasks/${encodeURIComponent(taskId)}/plan/${encodeURIComponent(planId)}/reject`,
      input,
    ),
  topUp: (goalId: string, taskId: string, input: TopUpInput) =>
    post<{ task: GoalTask }>(
      `${goalPath(goalId)}/tasks/${encodeURIComponent(taskId)}/topup`,
      input,
    ),
  overrideAcceptance: (goalId: string, taskId: string, note: string) =>
    post<{ goal: Goal; task: GoalTask }>(
      `${goalPath(goalId)}/tasks/${encodeURIComponent(taskId)}/acceptance/override`,
      { note },
    ),
  escalation: (goalId: string, taskId: string, input: EscalationInput) =>
    post<{ task: GoalTask; goal: Goal }>(
      `${goalPath(goalId)}/tasks/${encodeURIComponent(taskId)}/escalation`,
      input,
    ),
  approveAction: (goalId: string, actionId: string) =>
    post<{ action: GoalAction; ticket: GoalActionTicket }>(
      `${goalPath(goalId)}/actions/${encodeURIComponent(actionId)}/approve`,
    ),
  rejectAction: (goalId: string, actionId: string, note?: string) =>
    post<{ action: GoalAction }>(
      `${goalPath(goalId)}/actions/${encodeURIComponent(actionId)}/reject`,
      note ? { note } : {},
    ),
  approveRecruitment: (goalId: string, recruitmentId: string, note?: string) =>
    post<{ recruitment: GoalRecruitment }>(
      `${goalPath(goalId)}/recruitments/${encodeURIComponent(recruitmentId)}/approve`,
      note ? { note } : {},
    ),
  rejectRecruitment: (goalId: string, recruitmentId: string, note?: string) =>
    post<{ recruitment: GoalRecruitment }>(
      `${goalPath(goalId)}/recruitments/${encodeURIComponent(recruitmentId)}/reject`,
      note ? { note } : {},
    ),
  pause: (goalId: string) => post<{ goal: Goal }>(`${goalPath(goalId)}/pause`),
  resume: (goalId: string) => post<{ goal: Goal }>(`${goalPath(goalId)}/resume`),
  terminate: (goalId: string, reason?: string) =>
    post<{ goal: Goal }>(`${goalPath(goalId)}/terminate`, reason ? { reason } : {}),
  changeScope: (goalId: string, input: { intent: string; title?: string }) =>
    post<{ goal: Goal; conversation: Conversation }>(`${goalPath(goalId)}/change-scope`, input),
  setHardRules: (goalId: string, rules: GoalHardRules) =>
    post<{ goal: Goal }>(`${goalPath(goalId)}/hard-rules`, rules),
  preferences: () => goalsRequest<PreferencesState>("/api/goal-preferences"),
  setPreferencesEnabled: (enabled: boolean) =>
    post<PreferencesState>("/api/goal-preferences/switch", { enabled }),
  updatePreference: (id: string, input: { text?: string; status?: ApprovalPreference["status"] }) =>
    patch<{ preference: ApprovalPreference }>(
      `/api/goal-preferences/${encodeURIComponent(id)}`,
      input,
    ),
  deletePreference: (id: string) =>
    remove<{ preference: ApprovalPreference }>(
      `/api/goal-preferences/${encodeURIComponent(id)}`,
    ),
  writePreferences: (items: { text: string; scope: ApprovalPreference["scope"]; evidenceDecisionIds: string[] }[]) =>
    post<{ accepted: number; rejected: unknown; items: ApprovalPreference[] }>(
      "/api/goal-preferences",
      { items },
    ),
};

/* --------------------------------- hooks --------------------------------- */

export function goalsQueryKey() {
  return ["local-goals"] as const;
}

export function goalHomeQueryKey() {
  return ["local-goal-home"] as const;
}

/** Who the CEO is and which private chat is the goal home. */
export function useGoalHomeQuery() {
  return useQuery({
    queryKey: goalHomeQueryKey(),
    queryFn: () => localGoals.home(),
    enabled: localConnected(),
    retry: false,
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
}

export function goalDetailQueryKey(goalId: string) {
  return ["local-goal-detail", goalId] as const;
}

export function goalDraftQueryKey(draftId: string) {
  return ["local-goal-draft", draftId] as const;
}

export function goalDraftsQueryKey(conversationId?: string) {
  return ["local-goal-drafts", conversationId ?? "all"] as const;
}

/** Refetch cached goal reads whenever the local journal reports a goal change. */
export function useGoalInvalidation(): void {
  const queryClient = useQueryClient();
  useLocalInventoryUpdates(
    async (types) => {
      if (
        !types.has("journal.reset") &&
        !types.has("goals.changed") &&
        !types.has("goalDrafts.changed")
      ) {
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["local-goals"] }),
        queryClient.invalidateQueries({ queryKey: ["local-goal-detail"] }),
        queryClient.invalidateQueries({ queryKey: ["local-goal-draft"] }),
        queryClient.invalidateQueries({ queryKey: ["local-goal-drafts"] }),
      ]);
    },
    ["goals.changed", "goalDrafts.changed"],
  );
}

export function useGoalsQuery() {
  useGoalInvalidation();
  return useQuery({
    queryKey: goalsQueryKey(),
    queryFn: async () => (await localGoals.list()).goals,
    enabled: localConnected(),
    retry: false,
    refetchInterval: 10_000,
  });
}

export function useGoalDetailQuery(goalId: string | undefined) {
  useGoalInvalidation();
  return useQuery({
    queryKey: goalDetailQueryKey(goalId ?? ""),
    queryFn: () => localGoals.detail(goalId!),
    enabled: Boolean(goalId) && localConnected(),
    retry: false,
    refetchInterval: 10_000,
  });
}

export function useGoalDraftQuery(draftId: string | undefined) {
  useGoalInvalidation();
  return useQuery({
    queryKey: goalDraftQueryKey(draftId ?? ""),
    queryFn: async () => (await localGoals.draft(draftId!)).draft,
    enabled: Boolean(draftId) && localConnected(),
    retry: false,
    refetchInterval: 10_000,
  });
}

export function useGoalDraftsQuery(conversationId: string | undefined) {
  useGoalInvalidation();
  return useQuery({
    queryKey: goalDraftsQueryKey(conversationId),
    queryFn: async () => (await localGoals.listDrafts(conversationId)).drafts,
    enabled: localConnected(),
    retry: false,
    refetchInterval: 10_000,
  });
}

/** Resolve the goal summary whose project group is `conversationId` (shared cache). */
export function useGoalSummaryForConversation(conversationId: string | undefined) {
  const goals = useGoalsQuery();
  return {
    ...goals,
    data: conversationId
      ? goals.data?.find((summary) => summary.goal.conversationId === conversationId)
      : undefined,
  };
}

/* -------------------------------- labels --------------------------------- */

export const goalStatusLabels: Record<GoalStatus, string> = {
  aligning: "对齐中",
  active: "进行中",
  paused: "已暂停",
  achieved: "已达成",
  aborted: "已终止",
  superseded: "已取代",
};

export function goalStatusLabel(status: GoalStatus): string {
  return goalStatusLabels[status] ?? status;
}

export function goalStatusDotClass(status: GoalStatus): string {
  if (status === "active") return "bg-emerald-500";
  if (status === "aligning") return "bg-amber-500";
  if (status === "paused") return "bg-slate-400";
  if (status === "achieved") return "bg-sky-500";
  return "bg-muted-foreground/50";
}

export function goalIsClosed(status: GoalStatus): boolean {
  return status === "achieved" || status === "aborted" || status === "superseded";
}

export const taskStatusLabels: Record<string, string> = {
  open: "待派",
  assigned: "待出方案",
  plan_pending: "方案待审",
  authorized: "执行中",
  submitted: "待验收",
  rework: "返工中",
  blocked: "已挂起",
  done: "已完成",
  cancelled: "已取消",
};

export function taskStatusLabel(task: Pick<GoalTask, "status">): string {
  return taskStatusLabels[task.status] ?? task.status;
}

export const suspensionLabels: Record<string, string> = {
  budget: "预算用完",
  approval: "等动作审批",
  recruit: "等招募审批",
  escalated: "已升级待决定",
  paused: "目标暂停中",
  unpriced: "未计价兜底上限",
};

export function taskStatusDetail(task: GoalTask): string {
  if (task.status === "blocked" && task.suspendedOn) {
    return suspensionLabels[task.suspendedOn] ?? task.suspendedOn;
  }
  return taskStatusLabel(task);
}

export const actionKindLabels: Record<GoalActionKind, string> = {
  delete: "删除",
  move: "移动",
  update: "修改",
  install: "安装",
  uninstall: "卸载",
  system: "系统级",
  network: "联网",
  other: "其它",
};

export const riskLabels: Record<string, string> = {
  read: "只读",
  reversible: "可逆",
  irreversible: "不可逆",
  system: "系统级",
};

export const cardTypeLabels: Record<string, string> = {
  brief: "实施方案",
  plan: "执行方案",
  draft: "实施方案草案",
  opened: "项目已开",
  action: "动作审批",
  acceptance: "验收",
  recruitment: "招募",
  escalation: "升级决定",
  budget: "预算",
  report: "汇报",
};

export function formatCny(amount: number): string {
  const value = Number.isFinite(amount) ? amount : 0;
  return `¥${(Math.round(value * 100) / 100).toFixed(2)}`;
}

export function metricTargetText(metric: Pick<GoalMetric, "target" | "unit" | "direction">): string {
  const { target, unit } = metric;
  if (Array.isArray(target)) return `${target[0]}–${target[1]}${unit}`;
  if (metric.direction === "gte") return `≥ ${target}${unit}`;
  if (metric.direction === "lte") return `≤ ${target}${unit}`;
  return `= ${target}${unit}`;
}

/** A rough 0–100 reading used only for the progress bar; the backend owns "satisfied". */
export function metricProgress(metric: GoalMetricSummary): number {
  const value = metric.currentValue;
  if (value === undefined) return 0;
  if (Array.isArray(metric.target)) {
    const [low, high] = metric.target;
    if (value >= low && value <= high) return 100;
    const span = Math.max(1, Math.abs(high - low));
    const distance = value < low ? low - value : value - high;
    return Math.max(0, Math.round(100 - (distance / span) * 100));
  }
  const target = metric.target;
  const ratio = (numerator: number, denominator: number) =>
    denominator <= 0 ? 0 : Math.max(0, Math.min(100, Math.round((numerator / denominator) * 100)));
  if (metric.direction === "lte") {
    if (value <= target) return 100;
    return ratio(target, value);
  }
  if (metric.direction === "eq") {
    if (value === target) return 100;
    return ratio(Math.min(value, target), Math.max(value, target));
  }
  if (target <= 0) return value >= target ? 100 : 0;
  return ratio(value, target);
}

export function metricCurrentText(metric: GoalMetricSummary): string {
  return metric.currentValue === undefined
    ? "未测"
    : `${metric.currentValue}${metric.unit}`;
}

export function formatTime(at: number | undefined): string {
  if (!at) return "—";
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
