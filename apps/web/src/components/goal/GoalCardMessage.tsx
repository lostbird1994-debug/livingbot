import { useCallback } from "react";
import {
  useGoalDetailQuery,
  useGoalDraftQuery,
  useGoalSummaryForConversation,
} from "../../lib/local-goals";
import { GoalDraftCard, GoalOpenedCard } from "./GoalDraftCard";
import {
  GoalAcceptanceCard,
  GoalActionCard,
  GoalBriefCard,
  GoalBudgetCard,
  GoalEscalationCard,
  GoalPlanCard,
  GoalRecruitmentCard,
  GoalReportCard,
} from "./goal-cards";

function CardLoading() {
  return (
    <div className="rounded-xl border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
      正在加载卡片…
    </div>
  );
}

function CardError({ error }: { error: unknown }) {
  return (
    <div className="rounded-xl border border-destructive/40 px-4 py-3 text-sm text-destructive">
      卡片加载失败：
      {error instanceof Error ? error.message : "请稍后重试"}
    </div>
  );
}

/**
 * One goal card message row. The message only stores the card kind and record id; the live
 * record comes from the same goal detail the goal page reads. Draft and opened cards live in
 * the CEO's home chat, where no goal exists yet (or the goal is not that conversation's goal).
 */
export function GoalCardMessage({
  conversationId,
  cardType,
  cardId,
  onRefresh,
}: {
  conversationId: string;
  cardType: string;
  cardId: string;
  onRefresh?: () => Promise<void> | void;
}) {
  if (cardType === "draft") return <GoalDraftMessage draftId={cardId} onRefresh={onRefresh} />;
  if (cardType === "opened") return <GoalOpenedMessage goalId={cardId} onRefresh={onRefresh} />;
  return (
    <GoalGroupCardMessage
      conversationId={conversationId}
      cardType={cardType}
      cardId={cardId}
      onRefresh={onRefresh}
    />
  );
}

function GoalDraftMessage({
  draftId,
  onRefresh,
}: {
  draftId: string;
  onRefresh?: () => Promise<void> | void;
}) {
  const draftQuery = useGoalDraftQuery(draftId);
  if (draftQuery.isPending) return <CardLoading />;
  if (draftQuery.isError) return <CardError error={draftQuery.error} />;
  if (!draftQuery.data) return null;
  return (
    <GoalDraftCard
      draft={draftQuery.data}
      onChanged={async () => {
        await draftQuery.refetch();
        await onRefresh?.();
      }}
    />
  );
}

function GoalOpenedMessage({
  goalId,
}: {
  goalId: string;
  onRefresh?: () => Promise<void> | void;
}) {
  const detailQuery = useGoalDetailQuery(goalId);
  if (detailQuery.isPending) return <CardLoading />;
  if (detailQuery.isError) return <CardError error={detailQuery.error} />;
  return <GoalOpenedCard goalId={goalId} />;
}

function GoalGroupCardMessage({
  conversationId,
  cardType,
  cardId,
  onRefresh,
}: {
  conversationId: string;
  cardType: string;
  cardId: string;
  onRefresh?: () => Promise<void> | void;
}) {
  const summaryQuery = useGoalSummaryForConversation(conversationId);
  const goalId = summaryQuery.data?.goal.id;
  const detailQuery = useGoalDetailQuery(goalId);
  const detail = detailQuery.data;

  const onChanged = useCallback(async () => {
    await Promise.all([summaryQuery.refetch(), detailQuery.refetch()]);
    await onRefresh?.();
  }, [summaryQuery, detailQuery, onRefresh]);

  if (summaryQuery.isPending || (goalId && detailQuery.isPending)) return <CardLoading />;
  if (summaryQuery.isError || detailQuery.isError) {
    return <CardError error={summaryQuery.error ?? detailQuery.error} />;
  }
  if (!goalId || !detail) return null;
  const open = !["achieved", "aborted", "superseded"].includes(detail.goal.status);
  const paused = detail.goal.status === "paused";

  if (cardType === "brief") {
    const brief = detail.briefs.find((item) => item.id === cardId);
    if (!brief) return null;
    return (
      <GoalBriefCard
        goalId={goalId}
        brief={brief}
        active={open && !paused && brief.status === "pending_user"}
        onChanged={onChanged}
      />
    );
  }
  if (cardType === "plan") {
    const plan = detail.plans.find((item) => item.id === cardId);
    if (!plan) return null;
    const task = detail.tasks.find((item) => item.id === plan.taskId);
    return (
      <GoalPlanCard
        goalId={goalId}
        task={task}
        plan={plan}
        active={open && !paused && plan.status === "pending_user"}
        onChanged={onChanged}
      />
    );
  }
  if (cardType === "action") {
    const action = detail.actions.find((item) => item.id === cardId);
    if (!action) return null;
    return (
      <GoalActionCard
        goalId={goalId}
        action={action}
        active={open && !paused && action.state === "pending"}
        onChanged={onChanged}
      />
    );
  }
  if (cardType === "recruitment") {
    const recruitment = detail.recruitments.find((item) => item.id === cardId);
    if (!recruitment) return null;
    return (
      <GoalRecruitmentCard
        goalId={goalId}
        recruitment={recruitment}
        active={open && !paused && recruitment.status === "pending_user"}
        onChanged={onChanged}
      />
    );
  }
  if (cardType === "escalation") {
    const task = detail.tasks.find((item) => item.id === cardId);
    if (!task) return null;
    const active = open && task.status === "blocked" && task.suspendedOn === "escalated";
    return (
      <GoalEscalationCard goalId={goalId} task={task} active={active} onChanged={onChanged} />
    );
  }
  if (cardType === "budget") {
    const taskId = cardId.split(":")[0] ?? cardId;
    const task = detail.tasks.find((item) => item.id === taskId);
    if (!task) return null;
    const spentCny = detail.ledger
      .filter((entry) => entry.taskId === task.id)
      .reduce((sum, entry) => sum + entry.amountCny, 0);
    const active =
      open &&
      task.status === "blocked" &&
      (task.suspendedOn === "budget" || task.suspendedOn === "unpriced");
    return (
      <GoalBudgetCard
        goalId={goalId}
        task={task}
        spentCny={spentCny}
        active={active}
        onChanged={onChanged}
      />
    );
  }
  if (cardType === "report") {
    const report = detail.reports.find((item) => item.id === cardId);
    if (!report) return null;
    return <GoalReportCard report={report} />;
  }
  if (cardType === "acceptance") {
    const acceptance = detail.acceptances.find((item) => item.id === cardId);
    if (!acceptance) return null;
    return <GoalAcceptanceCard acceptance={acceptance} />;
  }
  return null;
}
