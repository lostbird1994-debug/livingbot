import type { BackgroundTask } from "@livingbot/contracts";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Popover, PopoverContent, PopoverTrigger } from "@livingbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Loader2, Square, Workflow, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocalJournalRefresh } from "../../lib/local-workbench";
import type { SpaceQueries } from "../../lib/query";
import type { RpcClient } from "../../lib/rpc";
import { readableError } from "../../lib/readable-error";

/** How long a finished-successfully helper keeps its "just finished" confirmation on screen. */
export const SETTLED_LINGER_MS = 5_000;

const reviewStatuses = new Set(["failed", "interrupted"]);

/**
 * What the strip says, separated from the JSX so it can be checked without mounting.
 * Callers pass the helpers that are actually on stage (see visibleBackgroundTasks).
 */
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

/**
 * Helpers that belong on screen right now. Running ones stay for as long as they run;
 * a success lingers for a moment after finishing so the strip does not vanish mid-read;
 * a failure or interruption waits until the user dismisses it; dismissed ones stay gone.
 */
export function visibleBackgroundTasks(
  tasks: readonly BackgroundTask[],
  now: number,
  dismissed: ReadonlySet<string>,
): BackgroundTask[] {
  const latestSuccess = [...tasks]
    .filter((task) => task.status === "completed")
    .sort((a, b) => b.updatedAt - a.updatedAt || b.taskId.localeCompare(a.taskId))[0];
  return tasks.filter((task) => {
    if (dismissed.has(task.taskId)) return false;
    if (task.active || reviewStatuses.has(task.status)) return true;
    // Keep the newest success available until dismissed; older successes need no permanent UI.
    if (task.taskId === latestSuccess?.taskId) return true;
    return now - task.updatedAt < SETTLED_LINGER_MS;
  });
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

const DISMISSED_KEY = "livingbot:background-tasks:dismissed";

function readDismissed(): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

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
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(readDismissed);
  const query = useQuery({
    ...queries.taskSessions.background.queryOptions({ input: { conversationId: conversationId ?? "" } }),
    enabled: Boolean(conversationId),
    refetchInterval: open ? 5_000 : 15_000,
  });
  const detailQuery = useQuery({
    ...queries.taskSessions.backgroundDetail.queryOptions({ input: { taskId: selectedTaskId ?? "" } }),
    enabled: Boolean(selectedTaskId),
    refetchInterval: selectedTaskId ? 2_000 : false,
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
  const visible = useMemo(() => visibleBackgroundTasks(tasks, now, dismissed), [tasks, now, dismissed]);
  const active = visible.filter((task) => task.active);
  useEffect(() => {
    if (!active.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active.length]);
  // Wake exactly when the newest "just finished" confirmation ages out.
  const nextExpiry = useMemo(() => {
    const expiries = visible
      .filter((task) => !task.active && !reviewStatuses.has(task.status))
      .map((task) => task.updatedAt + SETTLED_LINGER_MS);
    return expiries.length ? Math.min(...expiries) : null;
  }, [visible]);
  useEffect(() => {
    if (nextExpiry === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);
  if (!visible.length) return null;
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
  function dismiss(task: BackgroundTask) {
    const next = new Set(dismissed).add(task.taskId);
    setDismissed(next);
    try {
      window.localStorage.setItem(DISMISSED_KEY, JSON.stringify([...next]));
    } catch {
      // Storage unavailable: the dismissal still holds for this mount.
    }
  }
  const summary = backgroundTaskSummary(visible);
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
            {visible.map((task) => {
              const stops = task.active && !stopping.has(task.taskId);
              return (
                <li key={task.taskId} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                  <StatusMark active={task.active} status={task.status} />
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      className="block max-w-full truncate text-left text-foreground hover:underline"
                      title={`查看「${task.title || "后台任务"}」的执行记录`}
                      onClick={() => { setSelectedTaskId(task.taskId); setOpen(false); }}
                    >
                      {task.title || "后台任务"}
                    </button>
                    <div className="text-[11px] text-muted-foreground">
                      {statusWords[task.status] ?? task.status}
                      {task.active ? ` · ${elapsed(task.createdAt, now)}` : ""}
                      {task.error ? ` · ${readableError(task.error)}` : ""}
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
                  ) : (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title="关闭"
                      aria-label={`关闭后台任务「${task.title || ""}」`}
                      onClick={() => dismiss(task)}
                    >
                      <X className="size-3" aria-hidden />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </PopoverContent>
      </Popover>
      <Dialog open={selectedTaskId !== null} onOpenChange={(value) => { if (!value) setSelectedTaskId(null); }}>
        <DialogContent className="max-h-[min(80vh,48rem)] w-[min(44rem,calc(100vw-2rem))] overflow-hidden p-0">
          <DialogHeader className="border-b border-border px-4 py-3">
            <DialogTitle>{detailQuery.data?.task.title ?? "后台任务"}</DialogTitle>
            <div className="text-xs text-muted-foreground">
              {detailQuery.data ? `${statusWords[detailQuery.data.task.status] ?? detailQuery.data.task.status} · 独立执行记录` : "正在读取执行记录…"}
            </div>
          </DialogHeader>
          <div className="max-h-[65vh] space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
            {detailQuery.isError ? <p className="text-sm text-destructive">执行记录暂时无法读取。</p> : null}
            {(detailQuery.data?.snapshot.messages ?? []).map((message) => {
              const body = message.blocks.map((block) => {
                if (block.kind === "text") return block.text;
                if (block.kind === "ask") return block.text;
                if (block.kind === "card") return block.lines.map((line) => `${line.k}：${line.v}`).join("\n");
                if (block.kind === "figure") return `图表：${block.title}`;
                if (block.kind === "progress") return block.text;
                if (block.kind === "steps") return block.steps.map((step) =>
                  [step.action ?? step.label, step.detail].filter(Boolean).join(" · ")).join("\n");
                if (block.kind === "subagent") return `协作：${block.name} · ${block.task}`;
                return "";
              }).filter(Boolean).join("\n");
              if (!body) return null;
              return (
                <article key={message.id} className="border-b border-border/60 pb-3 last:border-0">
                  <div className="mb-1 text-[11px] text-muted-foreground">{message.role === "user" ? "任务指令" : detailQuery.data?.task.executor === "livingbot" ? "Bot" : "执行过程"}</div>
                  <p className="whitespace-pre-wrap break-words text-sm leading-6">{body}</p>
                </article>
              );
            })}
            {detailQuery.data && !detailQuery.data.snapshot.messages.length ? <p className="text-sm text-muted-foreground">任务已启动，等待执行记录。</p> : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatusMark({ active, status }: { active: boolean; status: string }) {
  if (active) return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />;
  if (status === "failed" || status === "interrupted")
    return <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden />;
  return <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/40" aria-hidden />;
}
