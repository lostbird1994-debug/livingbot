import { Button } from "@livingbot/ui-web";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Interaction } from "../../../../../packages/workbench/src/contracts";
import { desktopBridge } from "../../lib/desktop";
import {
  localConnected,
  localInteractionClient,
  localPendingGroupApprovals,
  useLocalJournalRefresh,
} from "../../lib/local-workbench";

const SEVERITY_STYLE: Record<string, { card: string; icon: string; label: string }> = {
  critical: {
    card: "border-destructive/60",
    icon: "text-destructive",
    label: "高风险",
  },
  warning: {
    card: "border-warning/60",
    icon: "text-warning",
    label: "需要确认",
  },
  info: {
    card: "border-border",
    icon: "text-muted-foreground",
    label: "需要确认",
  },
};

function remainingSeconds(prompt: Interaction, now: number): number {
  if (!prompt.expiresAt) return 0;
  return Math.max(0, Math.ceil((prompt.expiresAt - now) / 1000));
}

/** Turn the local service's protocol errors into something a group owner can act on. */
function approvalErrorText(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/no longer available/i.test(message)) {
    return "这个审批已经失效（可能已处理、已过期或 Bot 已不再等待），已为你刷新。";
  }
  if (/has expired/i.test(message)) return "这个审批已超时失效，已为你刷新。";
  if (/awaiting confirmation/i.test(message)) {
    return "上一次提交还在确认中，请稍等片刻再试一次。";
  }
  if (/Another answer is being submitted/i.test(message)) {
    return "已有一次提交正在处理，请稍等片刻。";
  }
  if (/no longer awaiting an answer/i.test(message)) {
    return "这个任务已经不在等待审批了，已为你刷新。";
  }
  if (/超时|timed? out|abort/i.test(message)) {
    return "提交超时了，请再试一次。";
  }
  if (/Failed to fetch|fetch|network|load failed/i.test(message)) {
    return "连接本机服务失败，请再试一次。";
  }
  return message;
}

/**
 * The group owner's decision desk for shared groups. A Bot answering in a shared
 * group keeps its full identity, but a tool call that steps outside its workspace
 * (another path, an app, browser or network) is held by the kernel until the owner
 * answers here. It stays on top of every page so a pending request is never missed,
 * encourages the safe default (focus on Deny), and bounces the Dock when unattended.
 */
export function GroupApprovalPrompt() {
  const [prompts, setPrompts] = useState<Interaction[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sendingRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setPrompts(await localPendingGroupApprovals());
    } catch {
      // A transient read failure leaves the current prompt in place; the next
      // journal event refreshes it.
    }
  }, []);

  useEffect(() => {
    if (localConnected()) void refresh();
  }, [refresh]);

  useLocalJournalRefresh(["interactions.changed", "journal.reset"], refresh);

  const visible = prompts
    .filter((prompt) => prompt.status === "pending" || prompt.status === "answering")
    .filter((prompt) => !prompt.expiresAt || prompt.expiresAt > now)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const top = visible[0];

  // A fresh request starts without the previous request's error message.
  useEffect(() => {
    setError(null);
  }, [top?.id]);

  useEffect(() => {
    if (!top) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [top?.id]);

  // Keep the OS-level nudge in step with whether a request is still waiting.
  const waiting = Boolean(top);
  useEffect(() => {
    void desktopBridge()?.approvalAlert?.(waiting);
    return () => {
      if (waiting) void desktopBridge()?.approvalAlert?.(false);
    };
  }, [waiting]);

  const decide = useCallback(
    async (decision: "allow-once" | "allow-always" | "deny") => {
      if (!top || sendingRef.current) return;
      sendingRef.current = true;
      setSending(decision);
      setError(null);
      try {
        await localInteractionClient.resolveInteraction(top.taskId, top.id, {
          resolutionId: crypto.randomUUID(),
          decision,
        });
        await refresh();
      } catch (cause) {
        setError(approvalErrorText(cause));
        await refresh();
      } finally {
        sendingRef.current = false;
        setSending(null);
      }
    },
    [top, refresh],
  );

  if (!top) return null;
  const meta = top.pluginApproval;
  const severity = SEVERITY_STYLE[meta?.severity ?? "warning"] ?? SEVERITY_STYLE.warning!;
  const seconds = remainingSeconds(top, now);
  const decisionLabel = {
    "allow-once": "允许一次",
    "allow-always": "本会话允许",
    deny: "拒绝",
  } as const;
  const allowed = new Set(top.decisions);
  // Only freeze while this window is submitting. A persisted "answering" status
  // without a local request means an earlier attempt never confirmed; the service
  // releases it, and even if it is still settling the server answers with a clear
  // reason instead of leaving the dialog dead until it expires.
  const frozen = sending !== null;

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-start justify-center bg-overlay/50 p-4 pt-[10vh]">
      <section
        key={top.id}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="group-approval-title"
        aria-describedby="group-approval-detail"
        className={`w-full max-w-lg rounded-2xl border bg-background p-5 shadow-xl ${severity.card}`}
      >
        <header className="flex items-start gap-3">
          <span className={`mt-0.5 shrink-0 ${severity.icon}`} aria-hidden="true">
            {severity.label === "高风险" ? <ShieldAlert size={20} /> : <ShieldCheck size={20} />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-muted-foreground">
              共享群「{meta?.groupTitle ?? "共享群"}」· {meta?.botName ?? "Bot"} 需要你的同意
            </p>
            <h2
              id="group-approval-title"
              className="mt-1 break-words text-base font-semibold text-foreground"
            >
              {meta?.title ?? top.title}
            </h2>
          </div>
          <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground tabular-nums">
            剩余 {seconds} 秒
          </span>
        </header>

        {meta?.description ? (
          <pre
            id="group-approval-detail"
            className="mt-3 max-h-56 min-w-0 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
          >
            <code>{meta.description}</code>
          </pre>
        ) : (
          <p id="group-approval-detail" className="mt-3 text-sm text-muted-foreground">
            这个 Bot 想在自己工作区之外操作，只有你同意后它才会继续。
          </p>
        )}

        <p className="mt-2 text-xs text-muted-foreground">
          {meta?.toolName ? `工具：${meta.toolName} · ` : ""}
          写文件到工作区外、改动记忆这类操作会被直接拒绝，不会在这里弹窗。
        </p>
        {visible.length > 1 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            后面还有 {visible.length - 1} 个请求在排队。
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            提交失败：{error}
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {allowed.has("deny") ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              autoFocus
              disabled={frozen}
              onClick={() => void decide("deny")}
            >
              {sending === "deny" ? "正在拒绝…" : decisionLabel.deny}
            </Button>
          ) : null}
          {allowed.has("allow-always") ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={frozen}
              onClick={() => void decide("allow-always")}
            >
              {sending === "allow-always" ? "正在提交…" : decisionLabel["allow-always"]}
            </Button>
          ) : null}
          {allowed.has("allow-once") ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={frozen}
              onClick={() => void decide("allow-once")}
            >
              {sending === "allow-once" ? "正在提交…" : decisionLabel["allow-once"]}
            </Button>
          ) : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}
