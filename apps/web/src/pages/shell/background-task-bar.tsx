import type { BackgroundTask } from "@livingbot/contracts";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@livingbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Loader2, Square, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocalJournalRefresh } from "../../lib/local-workbench";
import type { SpaceQueries } from "../../lib/query";
import type { RpcClient } from "../../lib/rpc";

/** What the strip says, separated from the JSX so it can be checked without mounting. */
export function backgroundTaskSummary(tasks: readonly BackgroundTask[]): {
  label: string; active: number; shown: BackgroundTask[];
} {
  const active = tasks.filter((task) => task.active);
  const shown = active.length ? active : tasks.slice(0, 1);
  const label = active.length
    ? `${active.length} 个后台任务运行中`
    : `后台任务 · ${statusWords[shown[0]!.status] ?? shown[0]!.status}`;
  return { label, active: active.length, shown };
}

const statusWords: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  waiting: "等待中",
  stopping: "正在停止",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "已中断",
};

function elapsed(createdAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - createdAt) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

/**
 * The conversation's background helpers, as a compact strip above the composer. One line per
 * helper with its status and elapsed time, and a stop button while it is still running.
 * The list is read from the same tasks the rest of the product uses; stopping is the ordinary
 * task cancel endpoint. It renders nothing when the conversation has no helper to show.
 */
export function BackgroundTaskBar({
  rpc,
  queries,
  conversationId,
}: {
  rpc: RpcClient;
  queries: SpaceQueries;
  conversationId: string | null | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const query = useQuery({
    ...queries.taskSessions.background.queryOptions({ input: { conversationId: conversationId ?? "" } }),
    enabled: Boolean(conversationId),
    refetchInterval: open ? 5_000 : 15_000,
  });
  useLocalJournalRefresh(
    ["tasks.changed"],
    () => {
      void query.refetch();
    },
    (event) => {
      const source = (event as { data?: { conversationId?: string; reportConversationId?: string } }).data;
      return !source?.conversationId && !source?.reportConversationId
        ? true
        : source.conversationId === conversationId || source.reportConversationId === conversationId;
    },
  );
  const tasks = query.data?.tasks ?? [];
  const active = tasks.filter((task) => task.active);
  useEffect(() => {
    if (!active.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active.length]);
  if (!tasks.length) return null;
  async function stop(task: BackgroundTask) {
    setStopping((previous) => new Set(previous).add(task.taskId));
    try {
      await rpc.taskSessions.stopBackground({ taskId: task.taskId });
      await query.refetch();
    } finally {
      setStopping((previous) => {
        const next = new Set(previous);
        next.delete(task.taskId);
        return next;
      });
    }
  }
  const summary = backgroundTaskSummary(tasks);
  return (
    <div className="pointer-events-auto flex justify-center px-4 pb-1">
      <Popover open={open} onOpenChange={(value) => setOpen(Boolean(value))}>
        <PopoverTrigger
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground"
          aria-label={active.length ? `${active.length} 个后台任务运行中` : "查看后台任务"}
        >
          {active.length ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Workflow className="size-3.5" aria-hidden />
          )}
          <span>{summary.label}</span>
          <ChevronDown className="size-3" aria-hidden />
        </PopoverTrigger>
        <PopoverContent side="top" align="center" className="w-80 p-0">
          <div className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
            后台任务
          </div>
          <ul className="max-h-72 overflow-y-auto py-1">
            {tasks.map((task) => {
              const stops = task.active && !stopping.has(task.taskId);
              return (
                <li key={task.taskId} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                  <StatusMark active={task.active} status={task.status} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-foreground" title={task.title}>
                      {task.title || "后台任务"}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {statusWords[task.status] ?? task.status}
                      {task.active ? ` · ${elapsed(task.createdAt, now)}` : ""}
                      {task.error ? ` · ${task.error}` : ""}
                    </div>
                  </div>
                  {stops ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title="停止"
                      aria-label={`停止后台任务「${task.title || ""}」`}
                      onClick={() => void stop(task)}
                    >
                      <Square className="size-3" aria-hidden />
                    </Button>
                  ) : task.active ? (
                    <span className="text-[11px] text-muted-foreground">停止中…</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function StatusMark({ active, status }: { active: boolean; status: string }) {
  if (active) return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />;
  if (status === "failed" || status === "interrupted")
    return <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden />;
  return <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" aria-hidden />;
}
