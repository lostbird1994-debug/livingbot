import { Button } from "@livingbot/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import type { GoalDraft } from "../../../../../packages/workbench/src/contracts";
import {
  formatCny,
  goalStatusLabel,
  localGoals,
  metricTargetText,
  useGoalDetailQuery,
} from "../../lib/local-goals";

function focusComposer() {
  const field = document.querySelector<HTMLTextAreaElement>(
    '[data-testid="composer-field"] textarea',
  );
  field?.focus();
}

/**
 * The implementation plan the CEO proposes inside the goal home chat. Nothing exists yet:
 * no goal, no project group. 「确认，开项目」 is the one click that creates both.
 */
export function GoalDraftCard({
  draft,
  onChanged,
}: {
  draft: GoalDraft;
  onChanged?: () => Promise<void> | void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const pending = draft.status === "pending_user";
  const withdrawn = draft.status === "withdrawn";
  const title = pending
    ? "实施方案 · 等你确认"
    : withdrawn
      ? "实施方案 · 已作废"
      : "实施方案 · 已确认";
  const badge = pending ? "待确认" : withdrawn ? "已作废" : "已确认";

  const metricText = draft.metrics
    .map((metric) => `${metric.name} ${metricTargetText(metric)}`)
    .join("、");
  const budgetText = draft.budget.items.length
    ? draft.budget.items.map((item) => `${item.label} ${formatCny(item.amountCny)}`).join("、")
    : "";

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await localGoals.confirmDraft(draft.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["local-goal-draft"] }),
        queryClient.invalidateQueries({ queryKey: ["local-goal-drafts"] }),
        queryClient.invalidateQueries({ queryKey: ["local-goals"] }),
        queryClient.invalidateQueries({ queryKey: ["local-goal-detail"] }),
      ]);
      await onChanged?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      data-testid="goal-draft-card"
      data-draft-id={draft.id}
      data-draft-status={draft.status}
      aria-label={title}
      className={`overflow-hidden rounded-2xl border bg-card text-sm ${
        pending ? "border-border" : "border-border/70"
      }`}
    >
      <header className="flex flex-wrap items-center gap-2 px-4 pb-2 pt-3">
        <span className="font-semibold text-foreground">{title}</span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
            pending
              ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              : withdrawn
                ? "border-border bg-muted text-muted-foreground"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          }`}
        >
          {badge}
        </span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{draft.title}</span>
      </header>
      <dl className="px-4">
        <Row label="目标">{draft.intent || draft.title}</Row>
        <Row label="方案">{draft.summary}</Row>
        {metricText ? <Row label="指标">{metricText}</Row> : null}
        <Row label="步骤">{draft.steps.join(" → ")}</Row>
        <Row label="预算">
          合计 {formatCny(draft.budget.totalCny)}
          {budgetText ? <span className="text-muted-foreground">（{budgetText}）</span> : null}
          {draft.budget.note ? (
            <span className="ml-1 text-xs text-muted-foreground">· {draft.budget.note}</span>
          ) : null}
        </Row>
        <Row label="怎么算达成">{draft.acceptance}</Row>
        {draft.constraints.length ? (
          <Row label="不做的事">{draft.constraints.join("；")}</Row>
        ) : null}
      </dl>
      {pending ? (
        <div className="mt-1 flex flex-wrap items-center gap-2 border-t border-border/60 px-4 py-3">
          <Button size="sm" disabled={busy} onClick={() => void confirm()}>
            {busy ? "正在开项目…" : "确认，开项目"}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => focusComposer()}>
            再说两句
          </Button>
          {error ? (
            <span role="alert" className="text-xs text-destructive">
              {error}
            </span>
          ) : null}
        </div>
      ) : null}
      {!pending && !withdrawn ? (
        <div className="mt-1 flex items-center gap-1.5 border-t border-border/60 px-4 py-3 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <Check className="size-4" aria-hidden="true" />
          已确认 · 项目已开好
        </div>
      ) : null}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2.5 border-t border-border/50 py-2 text-[13px] leading-relaxed first:border-t-0">
      <dt className="w-[72px] shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-foreground">{children}</dd>
    </div>
  );
}

/** The "project is open" card the home chat gets the moment a draft is confirmed. */
export function GoalOpenedCard({ goalId }: { goalId: string }) {
  const navigate = useNavigate();
  const detail = useGoalDetailQuery(goalId);
  const data = detail.data;
  if (!data) return null;
  const { goal } = data;
  const open = !["achieved", "aborted", "superseded"].includes(goal.status);
  return (
    <section
      data-testid="goal-opened-card"
      data-goal-id={goal.id}
      className="rounded-2xl border border-border bg-card px-4 py-3.5 text-sm"
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ${
            open ? "bg-primary" : "bg-muted-foreground/50"
          }`}
        />
        <span className="font-semibold text-foreground">项目已开：{goal.title}</span>
        <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
          {goalStatusLabel(goal.status)}
        </span>
      </div>
      <p className="mb-2.5 text-xs leading-relaxed text-muted-foreground">
        项目群已经建好，CEO 已进群开工。执行 Bot 动手前会先交一份具体方案和预算，CEO
        初审后呈给你，你批准就开工。
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => navigate(`/app/goals/${encodeURIComponent(goal.id)}`)}>
          查看项目详情
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => navigate(`/app/g/${encodeURIComponent(goal.conversationId)}`)}
        >
          进入项目群 →
        </Button>
      </div>
    </section>
  );
}
