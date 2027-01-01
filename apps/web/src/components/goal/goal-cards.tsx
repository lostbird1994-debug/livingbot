import { Badge, Button, Input, Textarea } from "@livingbot/ui-web";
import { useState } from "react";
import type {
  GoalAcceptance,
  GoalAction,
  GoalBrief,
  GoalPlan,
  GoalRecruitment,
  GoalReport,
  GoalTask,
} from "../../../../../packages/workbench/src/contracts";
import {
  GoalApiError,
  actionKindLabels,
  formatCny,
  formatTime,
  localGoals,
  metricTargetText,
  riskLabels,
  taskStatusDetail,
} from "../../lib/local-goals";

type CardProps = { goalId: string; onChanged?: () => void | Promise<void> };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Shared busy + error handling for one card's buttons. */
function useCardAction(onChanged?: () => void | Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      await onChanged?.();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function CardShell({
  kind,
  title,
  status,
  active,
  children,
}: {
  kind: string;
  title: string;
  status?: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <section
      data-goal-card={kind}
      data-goal-card-active={active ? "true" : "false"}
      className={`rounded-xl border px-4 py-3 text-sm ${
        active ? "border-primary/30 bg-card shadow-sm" : "border-border bg-muted/30 text-muted-foreground"
      }`}
    >
      <header className="mb-2 flex flex-wrap items-center gap-2">
        <span className={`font-medium ${active ? "text-foreground" : ""}`}>{title}</span>
        {status ? <Badge variant={active ? "secondary" : "outline"}>{status}</Badge> : null}
      </header>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}

/* -------------------------------- brief --------------------------------- */

export function GoalBriefCard({
  goalId,
  brief,
  active,
  onChanged,
}: CardProps & { brief: GoalBrief; active: boolean }) {
  const [note, setNote] = useState("");
  const [revising, setRevising] = useState(false);
  const { busy, error, run } = useCardAction(onChanged);
  const pending = active && brief.status === "pending_user";
  const status =
    brief.status === "confirmed" ? "已确认" : brief.status === "withdrawn" ? "已撤回" : "待你确认";
  return (
    <CardShell kind="brief" title={`实施方案 v${brief.version}`} status={status} active={pending}>
      <p className="text-foreground">{brief.summary}</p>
      <Field label="目标类型">{brief.kind === "maintain" ? "保持（守住现状）" : "达成（冲到目标值）"}</Field>
      <div className="space-y-1.5">
        {brief.metrics.map((metric) => (
          <div key={metric.id} className="rounded-lg border border-border px-3 py-2">
            <div className="font-medium text-foreground">
              {metric.name}
              <span className="ms-2 font-normal text-muted-foreground">
                目标 {metricTargetText(metric)}
                {metric.currentValue !== undefined ? ` · 现在 ${metric.currentValue}${metric.unit}` : ""}
              </span>
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground break-words">
              测法：{metric.measure}
            </div>
          </div>
        ))}
      </div>
      {brief.constraints.length ? <Field label="禁区">{brief.constraints.join("；")}</Field> : null}
      <Field label="验收标准">{brief.acceptance}</Field>
      {brief.inspection ? (
        <Field label="巡检节奏">每 {Math.max(1, Math.round(brief.inspection.cadenceMinutes / 60))} 小时巡检一次</Field>
      ) : null}
      {pending ? (
        <div className="space-y-2 border-t border-border pt-2">
          {revising ? (
            <div className="space-y-2">
              <Textarea
                aria-label="修改意见"
                placeholder="哪里不对、要改成什么"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={busy || !note.trim()}
                  onClick={() =>
                    void run(async () => {
                      await localGoals.reviseBrief(goalId, brief.id, note.trim());
                      setNote("");
                      setRevising(false);
                    })
                  }
                >
                  把意见发给 CEO
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRevising(false)}>
                  取消
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void run(() => localGoals.confirmBrief(goalId, brief.id))}
              >
                就按这个来
              </Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setRevising(true)}>
                再说两句
              </Button>
            </div>
          )}
        </div>
      ) : null}
      {brief.status === "withdrawn" && brief.note ? <Field label="修改意见">{brief.note}</Field> : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </CardShell>
  );
}

/* --------------------------------- plan --------------------------------- */

export function GoalPlanCard({
  goalId,
  task,
  plan,
  active,
  onChanged,
}: CardProps & { task?: GoalTask; plan: GoalPlan; active: boolean }) {
  const pending = active && plan.status === "pending_user";
  const [amount, setAmount] = useState(String(plan.budget.quotedCny));
  const [days, setDays] = useState(String(plan.durationDays));
  const [rejectMode, setRejectMode] = useState<"revise" | "reassign" | "cancel">("revise");
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const { busy, error, run } = useCardAction(onChanged);
  const status =
    plan.status === "approved"
      ? "已批准"
      : plan.status === "rejected"
        ? "已拒绝"
        : plan.status === "superseded"
          ? "已被新方案取代"
          : plan.status === "revision_requested"
            ? "已退回修改"
            : plan.status === "pending_superadmin"
              ? "等 CEO 预审"
              : plan.status === "pending_user"
                ? "等你批准"
                : plan.status;
  return (
    <CardShell
      kind="plan"
      title={`任务「${task?.title ?? plan.taskId}」的实施方案 v${plan.version}`}
      status={status}
      active={pending}
    >
      <Field label="做什么">
        <ul className="list-disc space-y-0.5 ps-4">
          {plan.what.steps.map((step, index) => (
            <li key={index}>{step}</li>
          ))}
        </ul>
      </Field>
      {plan.what.touches.length ? (
        <Field label="动哪里">
          <div className="flex flex-wrap gap-1.5">
            {plan.what.touches.map((target) => (
              <code key={target} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {target}
              </code>
            ))}
          </div>
        </Field>
      ) : null}
      <Field label="量化目标">
        {plan.objective.statement}
        <span className="text-muted-foreground">
          {" "}
          · 目标 {Array.isArray(plan.objective.target) ? plan.objective.target.join("–") : plan.objective.target}
        </span>
        <div className="text-xs text-muted-foreground break-words">
          测法：{plan.objective.measure}；怎么证明：{plan.objective.howToProve}
        </div>
      </Field>
      <div className="space-y-1">
        {plan.actions.map((item) => (
          <div key={item.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-1.5">
            <span className="font-medium text-foreground">{item.target}</span>
            <Badge variant="outline">{actionKindLabels[item.kind] ?? item.kind}</Badge>
            <Badge variant={item.risk === "reversible" ? "secondary" : "destructive"}>
              {riskLabels[item.risk] ?? item.risk}
            </Badge>
            <span className="text-xs text-muted-foreground">
              {item.tool}
              {item.budgetCny !== undefined ? ` · 预计 ${formatCny(item.budgetCny)}` : ""}
            </span>
          </div>
        ))}
      </div>
      <Field label="预算报价">
        <span className="font-medium text-foreground">{formatCny(plan.budget.quotedCny)}</span>
        <span className="text-muted-foreground">
          {" "}
          · {plan.budget.basis} · 预计 {plan.budget.estimatedRuns} 轮
        </span>
      </Field>
      <Field label="期限">{plan.durationDays} 天</Field>
      <Field label="风险与回滚">
        {plan.risk.reversible ? "可回滚" : "不可逆"}
        {plan.risk.rollback ? `：${plan.risk.rollback}` : ""}
        {plan.risk.backups.length ? `（备份：${plan.risk.backups.join("；")}）` : ""}
      </Field>
      {plan.checkpoints.length ? <Field label="检查点">{plan.checkpoints.join("；")}</Field> : null}
      {plan.stopAndAsk.length ? <Field label="会停下问你">{plan.stopAndAsk.join("；")}</Field> : null}
      {plan.superadminReview ? (
        <Field label="CEO 意见">
          {plan.superadminReview.recommendation === "approve"
            ? "建议批准"
            : plan.superadminReview.recommendation === "reject"
              ? "建议拒绝"
              : "建议修改"}
          ：{plan.superadminReview.note}
          {plan.superadminReview.preferenceNote ? (
            <span className="text-muted-foreground">（{plan.superadminReview.preferenceNote}）</span>
          ) : null}
        </Field>
      ) : null}
      {pending ? (
        <div className="space-y-2 border-t border-border pt-2">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-muted-foreground">
              批准金额（¥）
              <Input
                aria-label="批准金额"
                className="mt-1 w-28"
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </label>
            <label className="text-xs text-muted-foreground">
              期限（天）
              <Input
                aria-label="期限（天）"
                className="mt-1 w-20"
                inputMode="numeric"
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
            </label>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  localGoals.approvePlan(goalId, plan.taskId, plan.id, {
                    ...(amount.trim() ? { amountCny: Number(amount) } : {}),
                    ...(days.trim() ? { durationDays: Number(days) } : {}),
                  }),
                )
              }
            >
              批准这份方案
            </Button>
          </div>
          {rejecting ? (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["revise", "退回修改"],
                    ["reassign", "换人重派"],
                    ["cancel", "拒绝并取消任务"],
                  ] as const
                ).map(([mode, label]) => (
                  <Button
                    key={mode}
                    size="sm"
                    variant={rejectMode === mode ? "secondary" : "outline"}
                    onClick={() => setRejectMode(mode)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <Textarea
                aria-label="退回意见"
                placeholder="告诉对方哪里不行、要改成什么（可选）"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await localGoals.rejectPlan(goalId, plan.taskId, plan.id, {
                        mode: rejectMode,
                        ...(note.trim() ? { note: note.trim() } : {}),
                      });
                      setRejecting(false);
                      setNote("");
                    })
                  }
                >
                  {rejectMode === "revise"
                    ? "退回修改"
                    : rejectMode === "reassign"
                      ? "换个人来做"
                      : "拒绝并取消任务"}
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRejecting(false)}>
                  取消
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setRejecting(true)}>
              退回 / 不批准…
            </Button>
          )}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </CardShell>
  );
}

/* -------------------------------- action -------------------------------- */

export function GoalActionCard({
  goalId,
  action,
  active,
  onChanged,
}: CardProps & { action: GoalAction; active: boolean }) {
  const pending = active && action.state === "pending";
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const { busy, error, run } = useCardAction(onChanged);
  const status =
    action.state === "pending"
      ? "等你决定"
      : action.state === "approved"
        ? "已批准（一次性有效）"
        : action.state === "rejected"
          ? "已拒绝"
          : action.state === "executed"
            ? "已执行"
            : "执行失败";
  return (
    <CardShell kind="action" title={action.summary} status={status} active={pending}>
      <Field label="动作">
        {actionKindLabels[action.kind] ?? action.kind} · {riskLabels[action.risk] ?? action.risk}
        {action.tool ? ` · ${action.tool}` : ""}
      </Field>
      {action.targets.length ? (
        <Field label="目标">
          <div className="flex flex-wrap gap-1.5">
            {action.targets.map((target) => (
              <code key={target} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                {target}
              </code>
            ))}
          </div>
        </Field>
      ) : null}
      {action.budgetImpactCny !== undefined ? (
        <Field label="花费影响">约 {formatCny(action.budgetImpactCny)}</Field>
      ) : null}
      {!action.inApprovedPlan ? (
        <p className="text-xs text-muted-foreground">这个动作不在已批准的方案清单里。</p>
      ) : null}
      {pending ? (
        <div className="flex flex-wrap gap-2 border-t border-border pt-2">
          {declining ? (
            <>
              <Input
                aria-label="拒绝原因"
                placeholder="为什么不做（可选）"
                className="max-w-xs"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    localGoals.rejectAction(goalId, action.id, note.trim() || undefined),
                  )
                }
              >
                确认拒绝
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDeclining(false)}>
                取消
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" disabled={busy} onClick={() => void run(() => localGoals.approveAction(goalId, action.id))}>
                允许一次（24 小时内有效）
              </Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setDeclining(true)}>
                拒绝
              </Button>
            </>
          )}
        </div>
      ) : null}
      {action.note ? <Field label="备注">{action.note}</Field> : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </CardShell>
  );
}

/* ------------------------------ recruitment ------------------------------ */

export function GoalRecruitmentCard({
  goalId,
  recruitment,
  active,
  onChanged,
}: CardProps & { recruitment: GoalRecruitment; active: boolean }) {
  const pending = active && recruitment.status === "pending_user";
  const [note, setNote] = useState("");
  const { busy, error, run } = useCardAction(onChanged);
  const status =
    recruitment.status === "pending_user"
      ? "等你决定"
      : recruitment.status === "created"
        ? "已同意并创建"
        : recruitment.status === "approved"
          ? "已同意"
          : recruitment.status === "rejected"
            ? "已拒绝"
            : "已取消";
  return (
    <CardShell kind="recruitment" title={`招募申请：${recruitment.proposedBot.name}`} status={status} active={pending}>
      <Field label="需要什么">{recruitment.need}</Field>
      <Field label="为什么现有不行">{recruitment.whyExistingUnsuitable}</Field>
      <Field label="试过哪些现有办法">{recruitment.triedExistingAlternatives}</Field>
      <Field label="拟新建 Bot">
        {recruitment.proposedBot.name}（{recruitment.proposedBot.role}）· 预算{" "}
        {formatCny(recruitment.proposedBot.budgetCny)}
        <div className="text-muted-foreground">{recruitment.proposedBot.description}</div>
        {recruitment.proposedBot.skills.length ? (
          <div className="text-xs text-muted-foreground">
            技能：{recruitment.proposedBot.skills.join("、")}
          </div>
        ) : null}
      </Field>
      {pending ? (
        <div className="flex flex-wrap gap-2 border-t border-border pt-2">
          <Input
            aria-label="招募备注"
            placeholder="备注（可选）"
            className="max-w-xs"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <Button
            size="sm"
            disabled={busy}
            onClick={() => void run(() => localGoals.approveRecruitment(goalId, recruitment.id, note.trim() || undefined))}
          >
            同意招募
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void run(() => localGoals.rejectRecruitment(goalId, recruitment.id, note.trim() || undefined))}
          >
            不同意
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </CardShell>
  );
}

/* ------------------------------- budget card ------------------------------ */

export function GoalBudgetCard({
  goalId,
  task,
  spentCny,
  active,
  onChanged,
}: CardProps & { task: GoalTask; spentCny: number; active: boolean }) {
  const [amount, setAmount] = useState("");
  const [needsConfirm, setNeedsConfirm] = useState<{ minimum: number } | null>(null);
  const { busy, error, setError, run } = useCardAction(onChanged);
  const unpriced = task.suspendedOn === "unpriced";
  const cap = task.approvedBudgetCny ?? 0;
  const submit = (confirmLow: boolean) => {
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      setError("请填写要追加的金额");
      return;
    }
    void run(async () => {
      try {
        await localGoals.topUp(goalId, task.id, {
          amountCny: value,
          ...(confirmLow ? { confirmLow: true } : {}),
        });
        setAmount("");
        setNeedsConfirm(null);
      } catch (cause) {
        if (cause instanceof GoalApiError && cause.code === "topup_below_minimum") {
          setNeedsConfirm({ minimum: cause.minimumTopUpCny ?? value });
          return;
        }
        setError(errorText(cause));
      }
    });
  };
  return (
    <CardShell
      kind="budget"
      title={`任务「${task.title}」${unpriced ? "达到未计价兜底上限" : "预算已用完"}`}
      status={active ? "已挂起" : taskStatusDetail(task)}
      active={active}
    >
      <Field label="任务状态">{taskStatusDetail(task)}</Field>
      <Field label="花费">
        已花 {formatCny(spentCny)} / 批准 {formatCny(cap)}
      </Field>
      {unpriced ? (
        <p className="text-xs text-muted-foreground">
          这个任务用的是未配置单价的模型，只能按轮数与 token 数封顶。可以追加预算继续，或换一个已计价的模型重新开始。
        </p>
      ) : null}
      {active ? (
        <div className="space-y-2 border-t border-border pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="追加金额（¥）"
              placeholder="追加金额 ¥"
              inputMode="decimal"
              className="w-36"
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                setNeedsConfirm(null);
              }}
            />
            <Button size="sm" disabled={busy} onClick={() => submit(false)}>
              追加预算并恢复任务
            </Button>
          </div>
          {needsConfirm ? (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
              <p>
                追加金额低于最低可行额 {formatCny(needsConfirm.minimum)}，任务恢复后可能马上又会被停下。确定仍按{" "}
                {formatCny(Number(amount))} 追加吗？
              </p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => submit(true)}>
                  仍然追加 {formatCny(Number(amount))}
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setNeedsConfirm(null)}>
                  改一下金额
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </CardShell>
  );
}

/* ------------------------------- escalation ------------------------------ */

export function GoalEscalationCard({
  goalId,
  task,
  active,
  onChanged,
}: CardProps & { task: GoalTask; active: boolean }) {
  const [intent, setIntent] = useState("");
  const { busy, error, run } = useCardAction(onChanged);
  const choose = (choice: "continue" | "reassign" | "change_scope" | "terminate") =>
    void run(() =>
      localGoals.escalation(goalId, task.id, {
        choice,
        ...(choice === "change_scope" && intent.trim() ? { intent: intent.trim() } : {}),
      }),
    );
  return (
    <CardShell
      kind="escalation"
      title={`任务「${task.title}」需要你决定`}
      status={active ? "已升级" : taskStatusDetail(task)}
      active={active}
    >
      <p className="text-xs text-muted-foreground">
        这个任务被打回满 3 次、超期或复测不符，已经停下来了。由你决定接下来怎么办。
      </p>
      {active ? (
        <div className="space-y-2 border-t border-border pt-2">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => choose("continue")}>
              继续（顺延 24 小时）
            </Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => choose("reassign")}>
              换人重派
            </Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => choose("terminate")}>
              终止目标
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="新的口径"
              placeholder="或者写一句新的口径，另开一个目标…"
              className="min-w-60 flex-1"
              value={intent}
              onChange={(event) => setIntent(event.target.value)}
            />
            <Button variant="outline" size="sm" disabled={busy || !intent.trim()} onClick={() => choose("change_scope")}>
              改口径
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </CardShell>
  );
}

/* -------------------------------- report --------------------------------- */

export function GoalReportCard({ report }: { report: GoalReport }) {
  return (
    <CardShell kind="report" title={report.title} active={false}>
      <ul className="list-disc space-y-0.5 ps-4">
        {report.lines.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
      <div className="text-xs">{formatTime(report.at)}</div>
    </CardShell>
  );
}

/* ------------------------------ acceptance ------------------------------- */

export function GoalAcceptanceCard({ acceptance }: { acceptance: GoalAcceptance }) {
  return (
    <CardShell
      kind="acceptance"
      title={`验收复测：${acceptance.pass ? "通过" : "未通过"}`}
      status={acceptance.result === "pass" ? "通过" : "打回"}
      active={false}
    >
      <Field label="复测时间">{formatTime(acceptance.recheckAt)}</Field>
      {acceptance.note ? <Field label="说明">{acceptance.note}</Field> : null}
      {acceptance.reworkRequest ? <Field label="返工要求">{acceptance.reworkRequest}</Field> : null}
    </CardShell>
  );
}
