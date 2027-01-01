import { useState } from "react";
import { useGoalDetailQuery } from "../../lib/local-goals";

/**
 * Project-scoped to-do list inside a project group. These items carry `goalId`, so they are
 * kept out of the global to-do board and only surface here (and on the goal detail page).
 */
export function ProjectGoalTodos({ goalId }: { goalId: string }) {
  const detail = useGoalDetailQuery(goalId);
  const [expanded, setExpanded] = useState(false);
  const todos = detail.data?.todos ?? [];
  if (todos.length === 0) return null;
  const openCount = todos.filter((item) => item.status !== "done").length;
  const open = todos.filter((item) => item.status !== "done");
  const visible = expanded ? [...open, ...todos.filter((item) => item.status === "done")] : open.slice(0, 3);
  if (visible.length === 0) return null;
  const canExpand = todos.length > visible.length || expanded;
  return (
    <div
      data-testid="project-goal-todos"
      className="relative z-10 border-b border-border bg-background/60 px-4 py-1.5 text-xs md:px-[22px]"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
        <span className="font-medium text-muted-foreground">项目待办</span>
        <span className="tabular-nums">
          {openCount} 项未完成 / 共 {todos.length} 项
        </span>
        {canExpand ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="text-primary hover:underline"
          >
            {expanded ? "收起" : "展开全部"}
          </button>
        ) : null}
      </div>
      <ul className="mt-1 flex flex-col gap-0.5">
        {visible.map((item) => {
          const done = item.status === "done";
          return (
            <li key={item.id} className="flex items-start gap-1.5" data-todo-status={item.status}>
              <span
                aria-hidden="true"
                className={`mt-[5px] size-1.5 shrink-0 rounded-full ${done ? "bg-emerald-500" : "bg-amber-500"}`}
              />
              <span
                className={
                  done ? "text-muted-foreground line-through" : "text-foreground/90"
                }
              >
                {item.title}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
