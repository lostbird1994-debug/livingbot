import { ChevronDown } from "lucide-react";
import type { GoalSummary } from "../../lib/local-goals";
import {
  goalIsClosed,
  goalStatusDotClass,
  goalStatusLabel,
} from "../../lib/local-goals";

/** One-line description of the project under its name: the confirmed brief, else the user's ask. */
function projectSummaryLine(summary: GoalSummary): string {
  const brief = summary.goal.brief;
  if (brief?.summary) return brief.summary;
  return summary.goal.intent;
}

function ProjectRow({
  summary,
  active,
  onNavigate,
}: {
  summary: GoalSummary;
  active: boolean;
  onNavigate: (conversationId: string) => void;
}) {
  const { goal } = summary;
  const status = goalStatusLabel(goal.status);
  const line = projectSummaryLine(summary);
  return (
    <li>
      <button
        type="button"
        data-testid="project-sidebar-row"
        data-goal-id={goal.id}
        data-goal-status={goal.status}
        data-goal-conversation-id={goal.conversationId}
        aria-label={`${goal.title}（${status}）`}
        aria-current={active ? "page" : undefined}
        onClick={() => onNavigate(goal.conversationId)}
        className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-start text-sm ${
          active ? "bg-accent text-foreground" : "text-foreground/90 hover:bg-accent/60"
        }`}
      >
        <span
          aria-hidden="true"
          title={status}
          className={`mt-[7px] size-2 shrink-0 rounded-full ${goalStatusDotClass(goal.status)}`}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{goal.title}</span>
            {summary.pendingForUser > 0 ? (
              <span
                aria-label={`${summary.pendingForUser} 项待你处理`}
                className="shrink-0 rounded-full bg-primary px-1.5 text-[10px] font-medium leading-4 text-primary-foreground"
              >
                {summary.pendingForUser}
              </span>
            ) : null}
          </span>
          <span
            title={`${status} · ${line}`}
            className="mt-0.5 block truncate text-[11px] text-muted-foreground"
          >
            {status} · {line}
          </span>
        </span>
      </button>
    </li>
  );
}

/**
 * The 「项目」 partition in the sidebar: one row per goal-driven project group, open ones first
 * and finished ones folded away. Closed state follows `Goal.status`, never conversation archiving.
 */
export function ProjectSidebarSection({
  goals,
  activeConversationId,
  onNavigate,
  mini,
}: {
  goals: readonly GoalSummary[];
  activeConversationId?: string;
  onNavigate: (conversationId: string) => void;
  mini?: boolean;
}) {
  if (mini || goals.length === 0) return null;
  const open = goals.filter((summary) => !goalIsClosed(summary.goal.status));
  const closed = goals.filter((summary) => goalIsClosed(summary.goal.status));
  return (
    <div className="mt-2 flex flex-col gap-1 px-1" data-testid="project-sidebar-section">
      <div className="flex items-center justify-between px-1.5 pb-1 text-xs text-muted-foreground">
        <span>项目</span>
        <span className="tabular-nums">{open.length}</span>
      </div>
      {open.length === 0 ? (
        <p className="px-2.5 py-1.5 text-xs text-muted-foreground">还没有进行中的项目</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {open.map((summary) => (
            <ProjectRow
              key={summary.goal.id}
              summary={summary}
              active={summary.goal.conversationId === activeConversationId}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      )}
      {closed.length > 0 ? (
        <details className="group/closed mt-0.5" data-testid="project-sidebar-closed">
          <summary className="flex cursor-pointer list-none select-none items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent/60 [&::-webkit-details-marker]:hidden">
            <ChevronDown
              aria-hidden="true"
              className="size-3.5 transition-transform group-open/closed:rotate-180"
            />
            <span>已结束</span>
            <span className="tabular-nums">{closed.length}</span>
          </summary>
          <ul className="mt-0.5 flex flex-col gap-0.5">
            {closed.map((summary) => (
              <ProjectRow
                key={summary.goal.id}
                summary={summary}
                active={summary.goal.conversationId === activeConversationId}
                onNavigate={onNavigate}
              />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
