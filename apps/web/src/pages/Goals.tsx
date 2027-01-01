import type { Bot } from "@livingbot/contracts";
import { Button, Input, SectionHeading, Textarea } from "@livingbot/ui-web";
import { ArrowLeft, Flag, MessageSquare } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import type {
  ApprovalPreference,
  Goal,
  GoalActionKind,
  GoalHardRules,
} from "../../../../packages/workbench/src/contracts";
import {
  GoalAcceptanceCard,
  GoalActionCard,
  GoalBriefCard,
  GoalBudgetCard,
  GoalEscalationCard,
  GoalPlanCard,
  GoalRecruitmentCard,
} from "../components/goal/goal-cards";
import {
  cardTypeLabels,
  formatCny,
  formatTime,
  goalIsClosed,
  goalStatusLabel,
  localGoals,
  metricCurrentText,
  metricProgress,
  metricTargetText,
  taskStatusDetail,
  useGoalDetailQuery,
  useGoalHomeQuery,
  useGoalInvalidation,
  type GoalDetail,
  type GoalSummary,
} from "../lib/local-goals";

const ACTION_KINDS: GoalActionKind[] = [
  "delete",
  "move",
  "update",
  "install",
  "uninstall",
  "system",
  "network",
  "other",
];

const subjectLabels: Record<string, string> = {
  brief: "实施方案",
  plan: "方案",
  action: "动作卡",
  recruit: "招募",
  budget: "预算",
  escalation: "升级",
  goal: "目标",
  hardRule: "硬规则",
};

const decisionLabels: Record<string, string> = {
  confirm: "确认",
  approve: "批准",
  reject: "拒绝",
  revise: "要求修改",
  continue: "继续",
  reassign: "换人",
  abort: "终止",
  pause: "暂停",
  resume: "恢复",
  terminate: "终止",
  rename: "改名",
  overrideAcceptance: "不认可验收",
  changeScope: "改口径",
};

const CARD = "rounded-2xl border border-border bg-card p-4 md:p-5";

export function GoalsPage({ bots }: { bots: Bot[] }) {
  const { goalId } = useParams<{ goalId?: string }>();
  if (goalId) return <GoalDetailView goalId={goalId} bots={bots} />;
  return <GoalHomeEntry />;
}

/**
 * The goal home is the CEO's own private chat: its input is the entry point for a new goal,
 * and an empty one shows how goal mode works.
 */
/**
 * The goal home is the CEO's own private chat, which the shell renders in place of this
 * loading view as soon as the CEO is known. This stays for the wait and for errors.
 */
function GoalHomeEntry() {
  const home = useGoalHomeQuery();
  const botId = home.data?.botId ?? null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-5 md:px-7">
        <Flag className="size-[18px] text-muted-foreground" strokeWidth={1.7} />
        <h1 className="text-[15px] font-medium">目标</h1>
      </header>
      <div className="p-5 text-sm text-muted-foreground md:p-7">
        {home.isError ? (
          <span role="alert" className="inline-flex items-center gap-2 text-destructive">
            目标首页加载失败：
            {home.error instanceof Error ? home.error.message : "未知错误"}
            <Button variant="ghost" size="sm" onClick={() => void home.refetch()}>
              重试
            </Button>
          </span>
        ) : home.isSuccess && !botId ? (
          "还没有 CEO，暂时打不开目标首页。"
        ) : (
          "正在打开目标首页…"
        )}
      </div>
    </div>
  );
}

function botLabel(bots: Bot[], botId: string | undefined): string {
  if (!botId) return "未指派";
  return bots.find((bot) => bot.id === botId)?.name ?? `Bot ${botId.slice(0, 6)}`;
}

/** One line saying where the project stands right now, from its own records. */
function goalNowLine(data: GoalDetail): string {
  const { goal, tasks, plans, reports } = data;
  const latestReport = [...reports].sort((a, b) => a.at - b.at).at(-1);
  if (latestReport) return latestReport.title;
  if (goal.status === "paused") return "项目已暂停";
  if (goal.status === "achieved") return "目标已达成";
  if (goalIsClosed(goal.status)) return "项目已结束";
  const done = tasks.filter((task) => task.status === "done").length;
  const running = tasks.filter(
    (task) => task.status !== "done" && task.status !== "cancelled",
  ).length;
  if (running > 0) return `正在推进 ${running} 个任务，已完成 ${done} 个`;
  if (plans.some((plan) => plan.status === "pending_user")) {
    return `已收到 ${plans.length} 份执行方案，等你批准`;
  }
  if (tasks.length > 0 && done > 0) return `已完成 ${done}/${tasks.length} 个任务`;
  if (tasks.length === 0) return "项目刚开，CEO 正在拆任务、安排开工";
  return `共 ${tasks.length} 个任务`;
}

/* -------------------------------- detail --------------------------------- */

function GoalDetailView({ goalId, bots }: { goalId: string; bots: Bot[] }) {
  const navigate = useNavigate();
  const detail = useGoalDetailQuery(goalId);
  const goalHome = useGoalHomeQuery();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmTerminate, setConfirmTerminate] = useState(false);
  const [changingScope, setChangingScope] = useState(false);
  const [scopeIntent, setScopeIntent] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  const onChanged = async () => {
    await detail.refetch();
  };

  async function act(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await detail.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  if (detail.isPending) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <GoalDetailHeader onBack={() => navigate("/app/goals")} title="项目" />
        <p className="p-7 text-sm text-muted-foreground">正在加载项目…</p>
      </div>
    );
  }
  if (detail.isError || !detail.data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <GoalDetailHeader onBack={() => navigate("/app/goals")} title="项目" />
        <div role="alert" className="flex items-center gap-3 p-7 text-sm text-destructive">
          <span>{detail.error instanceof Error ? detail.error.message : "项目加载失败"}</span>
          <Button variant="ghost" size="sm" onClick={() => void detail.refetch()}>
            重试
          </Button>
        </div>
      </div>
    );
  }

  const data = detail.data;
  const { goal, summary } = data;
  const closed = goalIsClosed(goal.status);
  const paused = goal.status === "paused";
  const pendingBriefs =
    goal.status === "aligning"
      ? data.briefs.filter((brief) => brief.status === "pending_user")
      : [];
  const pendingPlans = data.plans.filter((plan) => plan.status === "pending_user" && !paused);
  const pendingActions = data.actions.filter(
    (action) => action.state === "pending" && !paused,
  );
  const pendingRecruitments = data.recruitments.filter(
    (item) => item.status === "pending_user" && !paused,
  );
  const escalatedTasks = data.tasks.filter(
    (task) => task.status === "blocked" && task.suspendedOn === "escalated" && !paused,
  );
  const budgetTasks = data.tasks.filter(
    (task) =>
      task.status === "blocked" &&
      (task.suspendedOn === "budget" || task.suspendedOn === "unpriced") &&
      !paused,
  );
  const pendingCount =
    pendingBriefs.length +
    pendingPlans.length +
    pendingActions.length +
    pendingRecruitments.length +
    escalatedTasks.length +
    budgetTasks.length;
  const executorLedger = data.ledger.filter((entry) => entry.role === "executor");
  const supervisorLedger = data.ledger.filter((entry) => entry.role === "supervisor");
  const executorSpent = executorLedger.reduce((sum, entry) => sum + entry.amountCny, 0);
  const supervisorSpent = supervisorLedger.reduce((sum, entry) => sum + entry.amountCny, 0);
  const unpricedCount = data.ledger.filter((entry) => entry.unpriced).length;
  const latestBrief = [...data.briefs].sort((a, b) => b.version - a.version);
  const ceoName =
    (goalHome.data?.botId
      ? bots.find((bot) => bot.id === goalHome.data?.botId)?.name
      : undefined) ?? "CEO";
  const executorIds = [
    ...new Set(
      data.tasks
        .map((task) => task.assigneeBotId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (!executorIds.includes(summary.executorBotId ?? "")) {
    if (summary.executorBotId) executorIds.unshift(summary.executorBotId);
  }

  const nextPending =
    pendingBriefs.length > 0
      ? `确认实施方案 v${pendingBriefs.at(-1)!.version}`
      : pendingPlans.length > 0
        ? (() => {
            const plan = pendingPlans[0]!;
            const task = data.tasks.find((item) => item.id === plan.taskId);
            return `批准「${task?.title ?? "任务"}」的执行方案 · ${formatCny(plan.budget.quotedCny)}`;
          })()
        : pendingActions.length > 0
          ? `审批动作：${pendingActions[0]!.summary}`
          : pendingRecruitments.length > 0
            ? `确认招募：${pendingRecruitments[0]!.proposedBot.name} · ${pendingRecruitments[0]!.proposedBot.role}`
            : escalatedTasks.length > 0
              ? `处理「${escalatedTasks[0]!.title}」的升级决定`
              : budgetTasks.length > 0
                ? `给「${budgetTasks[0]!.title}」批预算`
                : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b border-border px-5 py-2 md:px-7">
        <Button
          variant="ghost"
          size="sm"
          aria-label="回到目标首页"
          onClick={() => navigate("/app/goals")}
          className="-ms-2"
        >
          <ArrowLeft className="size-4" />
          目标
        </Button>
        {renaming ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                await localGoals.rename(goalId, titleDraft.trim());
                setRenaming(false);
              });
            }}
          >
            <Input
              aria-label="项目名称"
              className="h-8 w-56"
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={busy || !titleDraft.trim()}>
              保存
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRenaming(false)}>
              取消
            </Button>
          </form>
        ) : (
          <h1 className="min-w-0 truncate text-[15px] font-medium">{goal.title}</h1>
        )}
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          {goalStatusLabel(goal.status)}
        </span>
        <div className="ms-auto flex shrink-0 items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`/app/g/${goal.conversationId}`)}
          >
            <MessageSquare className="size-3.5" />
            进入项目群 →
          </Button>
        </div>
      </header>
      <div className="rk-scroll flex-1 overflow-y-auto p-5 md:p-7">
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
            >
              {error}
            </p>
          ) : null}
          {changingScope ? (
            <section className={CARD}>
              <p className="mb-2 text-sm text-muted-foreground">
                改口径会另开一个新目标，等你确认新的实施方案后旧目标自动作废。
              </p>
              <Textarea
                aria-label="新的口径"
                value={scopeIntent}
                onChange={(event) => setScopeIntent(event.target.value)}
              />
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  disabled={busy || !scopeIntent.trim()}
                  onClick={() =>
                    void act(async () => {
                      const result = await localGoals.changeScope(goalId, {
                        intent: scopeIntent.trim(),
                        title: goal.title,
                      });
                      setChangingScope(false);
                      navigate(`/app/goals/${result.goal.id}`);
                    })
                  }
                >
                  另开新目标
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setChangingScope(false)}>
                  取消
                </Button>
              </div>
            </section>
          ) : null}

          {/* When the user opens this project: stage, next thing waiting on them, who is on it. */}
          <section className={`${CARD} space-y-2 text-sm`}>
            <div className="flex gap-3">
              <span className="w-20 shrink-0 text-muted-foreground">现在</span>
              <span className="min-w-0 flex-1 text-foreground">{goalNowLine(data)}</span>
            </div>
            {nextPending ? (
              <div className="flex gap-3">
                <span className="w-20 shrink-0 font-medium text-amber-600">下一步等你</span>
                <span className="min-w-0 flex-1 font-medium text-foreground">{nextPending}</span>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs text-muted-foreground">
              参与：
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-foreground">
                <span className="grid size-4 place-items-center rounded-full bg-primary/15 text-[9px] font-semibold text-primary">
                  CEO
                </span>
                {ceoName} · 项目负责人
              </span>
              {executorIds.map((id) => {
                const name = botLabel(bots, id);
                return (
                  <span
                    key={id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-foreground"
                  >
                    <span className="grid size-4 place-items-center rounded-full bg-muted text-[9px] font-semibold text-muted-foreground">
                      {name.slice(0, 1)}
                    </span>
                    {name} · 执行
                  </span>
                );
              })}
            </div>
          </section>

          {pendingCount > 0 ? (
            <section className="space-y-3">
              <SectionHeading>待你处理（{pendingCount}）</SectionHeading>
              {pendingBriefs.map((brief) => (
                <GoalBriefCard
                  key={brief.id}
                  goalId={goalId}
                  brief={brief}
                  active
                  onChanged={onChanged}
                />
              ))}
              {pendingPlans.map((plan) => {
                const task = data.tasks.find((item) => item.id === plan.taskId);
                return (
                  <GoalPlanCard
                    key={plan.id}
                    goalId={goalId}
                    task={task}
                    plan={plan}
                    active
                    onChanged={onChanged}
                  />
                );
              })}
              {pendingActions.map((action) => (
                <GoalActionCard
                  key={action.id}
                  goalId={goalId}
                  action={action}
                  active
                  onChanged={onChanged}
                />
              ))}
              {pendingRecruitments.map((recruitment) => (
                <GoalRecruitmentCard
                  key={recruitment.id}
                  goalId={goalId}
                  recruitment={recruitment}
                  active
                  onChanged={onChanged}
                />
              ))}
              {escalatedTasks.map((task) => (
                <GoalEscalationCard
                  key={task.id}
                  goalId={goalId}
                  task={task}
                  active
                  onChanged={onChanged}
                />
              ))}
              {budgetTasks.map((task) => (
                <GoalBudgetCard
                  key={task.id}
                  goalId={goalId}
                  task={task}
                  spentCny={data.ledger
                    .filter((entry) => entry.taskId === task.id)
                    .reduce((sum, entry) => sum + entry.amountCny, 0)}
                  active
                  onChanged={onChanged}
                />
              ))}
            </section>
          ) : null}

          <MetricsSection goal={goal} metrics={summary.metrics} />

          <section className={CARD}>
            <SectionHeading className="mb-3">任务与待办</SectionHeading>
            {data.tasks.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                确认实施方案后，CEO 会拆任务、派活。
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {data.tasks.map((task) => {
                  const acceptances = data.acceptances.filter(
                    (item) => item.taskId === task.id,
                  );
                  const last = acceptances.at(-1);
                  const tone =
                    task.status === "done"
                      ? "bg-emerald-500/10 text-emerald-600"
                      : task.status === "cancelled" || task.status === "open"
                        ? "bg-muted text-muted-foreground"
                        : "bg-primary/10 text-primary";
                  return (
                    <li key={task.id} className="py-2.5 text-sm first:pt-0 last:pb-0">
                      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-foreground">{task.title}</div>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            执行：{botLabel(bots, task.assigneeBotId)}
                            {task.approvedBudgetCny !== undefined
                              ? ` · 已批 ${formatCny(task.approvedBudgetCny)}`
                              : ""}
                            {task.dueAt ? ` · 期限 ${formatTime(task.dueAt)}` : ""}
                            {task.reworkCount ? ` · 已返工 ${task.reworkCount} 次` : ""}
                          </div>
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${tone}`}>
                          {taskStatusDetail(task)}
                        </span>
                      </div>
                      {last ? (
                        <div className="pt-2">
                          <GoalAcceptanceCard acceptance={last} />
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {data.todos.length > 0 ? (
              <ul className="mt-3 space-y-1.5 border-t border-border pt-3 text-sm">
                {data.todos.map((item) => (
                  <li key={item.id} className="flex items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 grid size-4 shrink-0 place-items-center rounded border text-[10px] ${
                        item.status === "done"
                          ? "border-emerald-500 bg-emerald-500 text-white"
                          : "border-border text-transparent"
                      }`}
                    >
                      ✓
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className={
                          item.status === "done"
                            ? "text-muted-foreground line-through"
                            : "text-foreground"
                        }
                      >
                        {item.title}
                        {item.status === "parked" ? "（搁置）" : ""}
                      </span>
                      {item.notes ? (
                        <span className="block text-xs text-muted-foreground">{item.notes}</span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          <section className={CARD}>
            <SectionHeading className="mb-1">花费</SectionHeading>
            <p className="text-sm text-muted-foreground">
              累计已花{" "}
              <span className="font-medium text-foreground">
                {formatCny(executorSpent + supervisorSpent)}
              </span>
              <span className="mx-1.5">·</span>执行 {formatCny(executorSpent)}
              <span className="mx-1.5">·</span>管理 {formatCny(supervisorSpent)}
              {unpricedCount > 0 ? (
                <>
                  <span className="mx-1.5">·</span>未计价 {unpricedCount} 次
                </>
              ) : null}
            </p>
            {data.ledger.length ? (
              <details className="mt-2">
                <summary className="cursor-pointer text-sm text-muted-foreground">
                  预算明细（{data.ledger.length} 条）
                </summary>
                <LedgerTable detail={data} />
              </details>
            ) : null}
          </section>

          <section className="rounded-2xl border border-border bg-card px-4 md:px-5">
            <FoldCard
              title={`实施方案${
                latestBrief[0]
                  ? latestBrief[0].status === "confirmed"
                    ? `（已确认 · v${latestBrief[0].version}）`
                    : `（等你确认 · v${latestBrief[0].version}）`
                  : ""
              }`}
              defaultOpen={pendingBriefs.length > 0}
            >
              {latestBrief.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  CEO 还在对齐，实施方案还没出来。
                </p>
              ) : (
                <div className="space-y-3">
                  {latestBrief.map((brief) => (
                    <GoalBriefCard
                      key={brief.id}
                      goalId={goalId}
                      brief={brief}
                      active={!closed && !paused && brief.status === "pending_user"}
                      onChanged={onChanged}
                    />
                  ))}
                </div>
              )}
            </FoldCard>
            <FoldCard title="时间线" defaultOpen={data.decisions.length > 0 && data.tasks.length === 0}>
              {data.decisions.length === 0 ? (
                <p className="text-sm text-muted-foreground">还没有决定记录。</p>
              ) : (
                <ol className="space-y-2 text-sm">
                  {[...data.decisions].reverse().map((decision) => (
                    <li key={decision.id} className="flex gap-3">
                      <span className="w-28 shrink-0 text-xs text-muted-foreground tabular-nums">
                        {formatTime(decision.at)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="font-medium text-foreground">
                          {subjectLabels[decision.subject] ?? decision.subject} ·{" "}
                          {decisionLabels[decision.action] ?? decision.action}
                        </span>
                        {decision.note ? (
                          <span className="text-muted-foreground">：{decision.note}</span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </FoldCard>
            <FoldCard title={`汇报${data.reports.length ? `（${data.reports.length}）` : ""}`}>
              {data.reports.length === 0 ? (
                <p className="text-sm text-muted-foreground">还没有汇报。</p>
              ) : (
                <div className="space-y-2">
                  {data.reports.map((report) => (
                    <div key={report.id} className="rounded-xl border border-border px-4 py-3 text-sm">
                      <div className="font-medium text-foreground">{report.title}</div>
                      <ul className="list-disc ps-4 text-muted-foreground">
                        {report.lines.map((line, index) => (
                          <li key={index}>{line}</li>
                        ))}
                      </ul>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {formatTime(report.at)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </FoldCard>
            <FoldCard title="你的审批习惯">
              <PreferencesPanel />
            </FoldCard>
            <FoldCard title="不能越过的规矩">
              <HardRulesPanel goal={goal} goalId={goalId} onSaved={onChanged} />
            </FoldCard>
          </section>

          <details className="rounded-2xl border border-border bg-card px-4 md:px-5">
            <summary className="cursor-pointer py-3 text-sm font-medium text-foreground">
              项目设置（改名 / 暂停 / 改口径 / 终止）
            </summary>
            <div className="flex flex-wrap items-center gap-2 border-t border-border py-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setTitleDraft(goal.title);
                  setRenaming(true);
                }}
              >
                改名
              </Button>
              {goal.status === "active" || goal.status === "aligning" ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void act(() => localGoals.pause(goalId))}
                >
                  暂停项目
                </Button>
              ) : null}
              {paused ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void act(() => localGoals.resume(goalId))}
                >
                  恢复项目
                </Button>
              ) : null}
              {!closed ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setScopeIntent(goal.intent);
                    setChangingScope((value) => !value);
                  }}
                >
                  改口径
                </Button>
              ) : null}
              {!closed ? (
                confirmTerminate ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await localGoals.terminate(goalId);
                          setConfirmTerminate(false);
                        })
                      }
                    >
                      确认终止
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmTerminate(false)}
                    >
                      取消
                    </Button>
                  </span>
                ) : (
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={busy}
                    onClick={() => setConfirmTerminate(true)}
                  >
                    终止项目
                  </Button>
                )
              ) : null}
            </div>
          </details>

          <div className="flex flex-wrap items-center justify-center gap-1 pb-2 text-xs text-muted-foreground">
            想改需求或补充信息？
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => navigate(`/app/g/${goal.conversationId}`)}
            >
              进入项目群告诉 CEO →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function GoalDetailHeader({
  onBack,
  title,
  badge,
  children,
}: {
  onBack: () => void;
  title: string;
  badge?: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b border-border px-5 py-2 md:px-7">
      <Button variant="ghost" size="sm" aria-label="回到目标首页" onClick={onBack} className="-ms-2">
        <ArrowLeft className="size-4" />
        目标
      </Button>
      <h1 className="min-w-0 truncate text-[15px] font-medium">{title}</h1>
      {badge ? (
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          {badge}
        </span>
      ) : null}
      <div className="ms-auto">{children}</div>
    </header>
  );
}

function FoldCard({
  title,
  defaultOpen = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details
      open={defaultOpen || undefined}
      className="border-b border-border last:border-b-0"
    >
      <summary className="cursor-pointer py-3 text-sm font-medium text-foreground">{title}</summary>
      <div className="pb-4">{children}</div>
    </details>
  );
}

function MetricsSection({ goal, metrics }: { goal: Goal; metrics: GoalSummary["metrics"] }) {
  return (
    <section className={CARD}>
      <SectionHeading className="mb-1">目标进度</SectionHeading>
      <p className="mb-3 text-sm text-muted-foreground">
        {goal.brief?.kind === "maintain" ? "保持型目标：守住现状" : "达成型目标：冲到目标值"}
      </p>
      {metrics.length === 0 ? (
        <p className="text-sm text-muted-foreground">实施方案确认后才有指标。</p>
      ) : (
        <div className="space-y-3">
          {metrics.map((metric) => {
            const progress = metricProgress(metric);
            return (
              <div key={metric.id} className="text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{metric.name}</span>
                  <span className="text-muted-foreground">
                    {metricCurrentText(metric)} → {metricTargetText(metric)}
                    {metric.satisfied ? (
                      <span className="ms-2 rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600">
                        已达标
                      </span>
                    ) : null}
                  </span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={`h-full rounded-full ${metric.satisfied ? "bg-emerald-500" : "bg-primary/70"}`}
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <div className="mt-1 text-xs text-muted-foreground break-words">
                  测法：{metric.measure}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function LedgerTable({ detail }: { detail: GoalDetail }) {
  const entries = [...detail.ledger].reverse();
  return (
    <div className="mt-2 overflow-x-auto rounded-xl border border-border">
      <table className="w-full text-left text-xs">
        <thead className="bg-muted/50 text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">时间</th>
            <th className="px-3 py-2 font-medium">角色</th>
            <th className="px-3 py-2 font-medium">任务</th>
            <th className="px-3 py-2 font-medium">金额</th>
            <th className="px-3 py-2 font-medium">tokens</th>
            <th className="px-3 py-2 font-medium">轮次</th>
            <th className="px-3 py-2 font-medium">计价</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {entries.slice(0, 50).map((entry) => {
            const task = entry.taskId
              ? detail.tasks.find((item) => item.id === entry.taskId)
              : undefined;
            return (
              <tr key={entry.id}>
                <td className="px-3 py-1.5 tabular-nums">{formatTime(entry.at)}</td>
                <td className="px-3 py-1.5">{entry.role === "executor" ? "执行" : "管理"}</td>
                <td className="px-3 py-1.5">
                  {task?.title ?? (entry.taskId ? entry.taskId.slice(0, 8) : "—")}
                </td>
                <td className="px-3 py-1.5 tabular-nums">{formatCny(entry.amountCny)}</td>
                <td className="px-3 py-1.5 tabular-nums">{entry.tokens ?? "—"}</td>
                <td className="px-3 py-1.5 tabular-nums">{entry.calls ?? "—"}</td>
                <td className="px-3 py-1.5">
                  {entry.unpriced ? "未计价" : entry.priced ? "已计价" : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------ preferences ------------------------------ */

const preferenceScopes: Record<string, string> = {
  delete: "删除",
  move: "移动",
  update: "修改",
  budget: "预算",
  plan: "方案",
  general: "通用",
};

function PreferencesPanel() {
  useGoalInvalidation();
  const query = useQuery({
    queryKey: ["local-goal-preferences"],
    queryFn: () => localGoals.preferences(),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = () => query.refetch();

  async function act(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const data = query.data;
  return (
    <div className="rounded-xl border border-border p-4 text-sm">
      <p className="mb-3 text-muted-foreground">
        CEO 从你过去的选择里归纳出来的审批习惯，只用来给你提示和预填，不会替你批准或拦下任何动作。默认关闭。
      </p>
      {query.isPending ? (
        <p className="text-muted-foreground">正在加载偏好…</p>
      ) : !data ? (
        <p role="alert" className="text-destructive">
          {error || "偏好加载失败"}
        </p>
      ) : (
        <>
          <label className="mb-3 flex items-center gap-2">
            <input
              type="checkbox"
              checked={data.enabled}
              disabled={busy}
              onChange={(event) =>
                void act(() => localGoals.setPreferencesEnabled(event.target.checked))
              }
            />
            启用审批偏好（{data.enabled ? "已开启" : "已关闭"}）
          </label>
          {data.items.length === 0 ? (
            <p className="text-muted-foreground">
              还没有归纳出偏好。做过几次审批决定后，CEO 会来归纳。
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {data.items
                .filter((item: ApprovalPreference) => item.status !== "deleted")
                .map((item: ApprovalPreference) => (
                  <li key={item.id} className="flex items-start gap-3 py-2">
                    <span
                      className={`min-w-0 flex-1 ${
                        item.status === "hidden" ? "text-muted-foreground line-through" : ""
                      }`}
                    >
                      {item.text}
                      <span className="ms-2 text-xs text-muted-foreground">
                        {preferenceScopes[item.scope] ?? item.scope} · 依据{" "}
                        {item.evidenceDecisionIds.length} 条
                      </span>
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          localGoals.updatePreference(item.id, {
                            status: item.status === "hidden" ? "active" : "hidden",
                          }),
                        )
                      }
                    >
                      {item.status === "hidden" ? "恢复" : "隐藏"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => void act(() => localGoals.deletePreference(item.id))}
                    >
                      删除
                    </Button>
                  </li>
                ))}
            </ul>
          )}
          {error ? (
            <p role="alert" className="mt-2 text-destructive">
              {error}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/* ------------------------------- hard rules ------------------------------ */

function HardRulesPanel({
  goal,
  goalId,
  onSaved,
}: {
  goal: Goal;
  goalId: string;
  onSaved: () => Promise<void>;
}) {
  const [kinds, setKinds] = useState<GoalActionKind[]>(goal.hardRules.requireUserFor);
  const [paths, setPaths] = useState(goal.hardRules.requireUserPaths.join("\n"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const toggle = (kind: GoalActionKind) => {
    setSaved(false);
    setKinds((current) =>
      current.includes(kind) ? current.filter((item) => item !== kind) : [...current, kind],
    );
  };

  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const rules: GoalHardRules = {
        requireUserFor: kinds,
        requireUserPaths: paths
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      };
      await localGoals.setHardRules(goalId, rules);
      await onSaved();
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-border p-4 text-sm">
      <p className="text-muted-foreground">
        硬规则是你划的红线：命中就必须停下来问你，连 CEO 也不能代批。只能收紧、不能放宽，默认全部关闭。
      </p>
      <div>
        <div className="mb-1.5 text-muted-foreground">这些类型的动作一律问我</div>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {ACTION_KINDS.map((kind) => (
            <label key={kind} className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={kinds.includes(kind)}
                onChange={() => toggle(kind)}
              />
              {kindLabel(kind)}
            </label>
          ))}
        </div>
      </div>
      <label className="block">
        <span className="mb-1.5 block text-muted-foreground">
          动到这些路径（每行一个，绝对路径或以 ~ 开头）一律问我
        </span>
        <Textarea
          aria-label="硬规则路径"
          rows={3}
          placeholder="/Users/me/Documents&#10;~/.ssh"
          value={paths}
          onChange={(event) => {
            setPaths(event.target.value);
            setSaved(false);
          }}
        />
      </label>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => void save()}>
          保存硬规则
        </Button>
        {saved ? <span className="text-xs text-muted-foreground">已保存</span> : null}
      </div>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function kindLabel(kind: GoalActionKind): string {
  const labels: Record<GoalActionKind, string> = {
    delete: "删除",
    move: "移动",
    update: "修改",
    install: "安装",
    uninstall: "卸载",
    system: "系统级",
    network: "联网",
    other: "其它",
  };
  return labels[kind] ?? kind;
}

/** Card kind labels used elsewhere (keeps the export referenced for card-heavy pages). */
export function goalCardKindLabel(kind: string): string {
  return cardTypeLabels[kind] ?? kind;
}
