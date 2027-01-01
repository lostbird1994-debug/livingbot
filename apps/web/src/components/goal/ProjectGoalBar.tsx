import { Button } from "@livingbot/ui-web";
import { Target } from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { GoalSummary } from "../../lib/local-goals";
import {
  formatCny,
  goalStatusDotClass,
  goalStatusLabel,
  metricCurrentText,
  metricTargetText,
} from "../../lib/local-goals";

/**
 * The project group's status strip under its title: goal state, live metric readings against
 * their targets, and total spend (with no budget ceiling shown). Only rendered for goal groups.
 */
export function ProjectGoalBar({ summary }: { summary: GoalSummary | undefined }) {
  const navigate = useNavigate();
  if (!summary) return null;
  const { goal, metrics } = summary;
  const status = goalStatusLabel(goal.status);
  const shown = metrics.slice(0, 2);
  return (
    <div
      data-testid="project-goal-bar"
      data-goal-id={goal.id}
      data-goal-status={goal.status}
      className="relative z-10 flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border bg-card/60 px-4 py-2 text-xs md:px-[22px]"
    >
      <span className="inline-flex shrink-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ${goalStatusDotClass(goal.status)}`}
        />
        <span className="font-medium text-foreground">{status}</span>
      </span>
      {shown.length > 0 ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
          {shown.map((metric) => (
            <span key={metric.id} className="inline-flex items-center gap-1 whitespace-nowrap">
              <span>{metric.name}</span>
              <span className="tabular-nums text-foreground">
                {metricCurrentText(metric)} → {metricTargetText(metric)}
              </span>
              {metric.satisfied ? <span className="text-emerald-600">已达标</span> : null}
            </span>
          ))}
        </span>
      ) : null}
      <span className="whitespace-nowrap text-muted-foreground">
        累计已花{" "}
        <span className="tabular-nums text-foreground">{formatCny(summary.spentCny)}</span>
      </span>
      {summary.pendingForUser > 0 ? (
        <span className="inline-flex shrink-0 items-center rounded-full bg-primary/12 px-2 py-0.5 text-primary">
          待你处理 {summary.pendingForUser}
        </span>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        className="ms-auto h-7 shrink-0 gap-1 rounded-lg px-2 text-xs"
        onClick={() => navigate(`/app/goals/${encodeURIComponent(goal.id)}`)}
      >
        <Target className="size-3.5" strokeWidth={1.7} aria-hidden="true" />
        打开目标面板
      </Button>
    </div>
  );
}
