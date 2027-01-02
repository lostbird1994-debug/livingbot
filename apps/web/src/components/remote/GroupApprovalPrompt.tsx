import { Button, Switch } from "@livingbot/ui-web";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Interaction } from "../../../../../packages/workbench/src/contracts";
import { desktopBridge } from "../../lib/desktop";
import {
  addFileFencePathToWarehouse,
  type FileFenceIntent,
  readFileFenceSettings,
  saveFileFenceSettings,
  type FileFenceTarget,
  takeFileFenceIntent,
} from "../../lib/file-fence-api";
import {
  localConnected,
  localInteractionClient,
  localPendingGroupApprovals,
  useLocalJournalRefresh,
} from "../../lib/local-workbench";
import { warehouseRequest } from "../../pages/warehouse/api";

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

function uniqueTargets(intent: FileFenceIntent): FileFenceTarget[] {
  const seen = new Set<string>();
  const list: FileFenceTarget[] = [];
  for (const target of intent.targets ?? []) {
    if (!target?.path) continue;
    const key = `${target.kind}:${target.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(target);
  }
  return list;
}

function promptLabel(intent: FileFenceIntent): string {
  const targets = uniqueTargets(intent);
  if (!targets.length) return "这个位置";
  const first = targets[0]!;
  const name = first.raw || first.path;
  return targets.length > 1 ? `${name} 等 ${targets.length} 个位置` : name;
}

/**
 * The owner's decision desk for tool approvals. A Bot answering in a shared group keeps
 * its full identity, but a tool call that steps outside its workspace is held by the
 * kernel until the owner answers here. Private chats and ordinary groups use the same
 * desk for the file access fence: "本次会话总是允许" may then offer to add the approved
 * folder or file to 资料仓库 as a permanent grant. It stays on top of every page so a
 * pending request is never missed, encourages the safe default (focus on Deny), and
 * bounces the Dock when unattended.
 */
export function GroupApprovalPrompt() {
  const [prompts, setPrompts] = useState<Interaction[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sendingRef = useRef(false);
  // File-fence intent of the approval on screen; undefined while still loading, null = not a fence approval.
  const [fenceIntent, setFenceIntent] = useState<FileFenceIntent | null | "loading">("loading");
  // Second question after "本次会话总是允许": add the approved path(s) to 资料仓库?
  const [followUp, setFollowUp] = useState<FileFenceIntent | null>(null);
  const [neverAsk, setNeverAsk] = useState(false);
  const [scanChoice, setScanChoice] = useState<boolean | null>(null);
  const [followBusy, setFollowBusy] = useState(false);
  const [followError, setFollowError] = useState<string | null>(null);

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

  // Identify whether this approval comes from the file access fence (and which paths it
  // is about) or from a shared group's fence. Shared-group approvals have no intent.
  useEffect(() => {
    const sessionKey = top?.sessionKey;
    if (!sessionKey) {
      setFenceIntent("loading");
      return;
    }
    let active = true;
    setFenceIntent("loading");
    void takeFileFenceIntent(sessionKey)
      .then((intent) => {
        if (active) setFenceIntent(intent);
      })
      .catch(() => {
        if (active) setFenceIntent(null);
      });
    return () => {
      active = false;
    };
  }, [top?.id, top?.sessionKey]);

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

  async function joinWarehouse(intent: FileFenceIntent) {
    const agentId = intent.agentId ?? "";
    for (const target of uniqueTargets(intent)) {
      await addFileFencePathToWarehouse({ agentId, path: target.path });
    }
  }

  const decide = useCallback(
    async (decision: "allow-once" | "allow-always" | "deny") => {
      if (!top || sendingRef.current) return;
      sendingRef.current = true;
      setSending(decision);
      setError(null);
      try {
        // Even if the prefetch is still running, ask once more so "本次会话总是允许"
        // never skips the "add to 资料仓库?" follow-up for a file-fence approval.
        let intent = fenceIntent === "loading" ? null : fenceIntent;
        if (decision === "allow-always" && intent === null && top.sessionKey) {
          intent = await takeFileFenceIntent(top.sessionKey).catch(() => null);
        }
        await localInteractionClient.resolveInteraction(top.taskId, top.id, {
          resolutionId: crypto.randomUUID(),
          decision,
        });
        await refresh();
        if (decision === "allow-always" && intent && uniqueTargets(intent).length) {
          const settings = await readFileFenceSettings().catch(() => null);
          if (settings?.autoAddToWarehouse) {
            await joinWarehouse(intent).catch(() => undefined);
          } else if (settings) {
            setNeverAsk(false);
            setScanChoice(null);
            setFollowError(null);
            setFollowUp(intent);
          }
        }
      } catch (cause) {
        setError(approvalErrorText(cause));
        await refresh();
      } finally {
        sendingRef.current = false;
        setSending(null);
      }
    },
    [top, fenceIntent, refresh],
  );

  async function rememberNeverAsk() {
    if (!neverAsk) return;
    await saveFileFenceSettings({ autoAddToWarehouse: true }).catch(() => undefined);
  }

  async function confirmAddToWarehouse() {
    if (!followUp || followBusy) return;
    setFollowBusy(true);
    setFollowError(null);
    try {
      if (scanChoice !== null) {
        await warehouseRequest("/api/warehouse/settings", {
          method: "PUT",
          body: { autoScanOnAdd: scanChoice },
        });
        await saveFileFenceSettings({ askedAutoScan: true });
      }
      await rememberNeverAsk();
      await joinWarehouse(followUp);
      setFollowUp(null);
    } catch (cause) {
      setFollowError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setFollowBusy(false);
    }
  }

  async function skipWarehouse() {
    if (followBusy) return;
    setFollowBusy(true);
    try {
      await rememberNeverAsk();
      setFollowUp(null);
    } finally {
      setFollowBusy(false);
    }
  }

  if (!top && !followUp) return null;

  const meta = top?.pluginApproval;
  const isFence = Boolean(top && fenceIntent !== "loading" && fenceIntent);
  // Only an approval with no fence intent is treated as a shared-group approval; while the
  // intent is still being read, use the neutral wording so the header does not flicker. A
  // private chat's own approval (e.g. editing the prompt library) is not a shared group.
  const isShared = Boolean(top && fenceIntent === null && meta?.sharedGroup !== false);
  const toolLabel =
    meta?.toolName && !/^dispatch_action$|^livingbot_/.test(meta.toolName)
      ? `工具：${meta.toolName} · `
      : "";
  const severity = SEVERITY_STYLE[meta?.severity ?? "warning"] ?? SEVERITY_STYLE.warning!;
  const seconds = top ? remainingSeconds(top, now) : 0;
  const decisionLabel = {
    "allow-once": "允许一次",
    "allow-always": "本次会话总是允许",
    deny: "拒绝",
  } as const;
  const allowed = new Set(top?.decisions ?? []);
  // Only freeze while this window is submitting. A persisted "answering" status
  // without a local request means an earlier attempt never confirmed; the service
  // releases it, and even if it is still settling the server answers with a clear
  // reason instead of leaving the dialog dead until it expires.
  const frozen = sending !== null;

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-start justify-center bg-overlay/50 p-4 pt-[10vh]">
      {top ? (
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
                {isShared
                  ? `共享群「${meta?.groupTitle ?? "共享群"}」· ${meta?.botName ?? "Bot"} 需要你的同意`
                  : `${meta?.botName ?? "Bot"} 需要你的同意`}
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
              className="mt-3 max-h-56 min-w-0 overflow-auto rounded-lg bg-muted px-3 py-2 font-sans text-sm leading-relaxed break-words whitespace-pre-wrap"
            >
              <code>{meta.description}</code>
            </pre>
          ) : (
            <p id="group-approval-detail" className="mt-3 text-sm text-muted-foreground">
              {isShared
                ? "这个 Bot 想在自己工作区之外操作，只有你同意后它才会继续。"
                : isFence
                  ? "这个 Bot 想访问允许范围之外的位置，只有你同意后它才会继续。"
                  : "这个 Bot 想请你确认一项操作，只有你同意后它才会继续。"}
            </p>
          )}

          <p className="mt-2 text-xs text-muted-foreground">
            {toolLabel}
            {isShared
              ? "写文件到工作区外、改动记忆这类操作会被直接拒绝，不会在这里弹窗。"
              : isFence
                ? "只有你同意后它才会继续；Bot 工作区和资料仓库已授权的位置不会打扰你。"
                : "只有你同意后它才会继续。"}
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
      ) : null}

      {!top && followUp ? (
        <section
          role="dialog"
          aria-modal="true"
          aria-labelledby="warehouse-followup-title"
          className="w-full max-w-md rounded-2xl border border-border bg-background p-5 shadow-xl"
        >
          {scanChoice === null ? (
            <>
              <div className="flex items-start gap-2">
                <h2
                  id="warehouse-followup-title"
                  className="min-w-0 flex-1 break-all text-base font-semibold leading-snug text-foreground"
                >
                  要把「{promptLabel(followUp)}」加入资料仓库吗？
                </h2>
                <span
                  title="资料仓库是永久授权：加入后这个位置会一直对该 Bot 开放读写，并出现在资料仓库里；以后随时可以在那里取消。"
                  aria-label="资料仓库是永久授权：加入后这个位置会一直对该 Bot 开放读写，并出现在资料仓库里；以后随时可以在那里取消。"
                  className="mt-0.5 grid size-5 shrink-0 cursor-help place-items-center rounded-full border border-border text-[11px] font-semibold text-muted-foreground"
                >
                  ?
                </span>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                加入后会一直允许这个 Bot 读写它；不加入就只在本次会话有效，重启后失效。
              </p>
              {followError ? (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  操作失败：{followError}
                </p>
              ) : null}
              <div className="mt-4 flex items-center justify-between gap-3">
                <label className="flex min-w-0 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={neverAsk}
                    disabled={followBusy}
                    onChange={(event) => setNeverAsk(event.target.checked)}
                    className="size-3.5 shrink-0 accent-foreground"
                  />
                  <span className="leading-snug">按默认加入资料仓库处理，以后不再询问</span>
                </label>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={followBusy}
                    onClick={() => void skipWarehouse()}
                  >
                    不用了
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={followBusy}
                    onClick={() => {
                      setFollowError(null);
                      void readFileFenceSettings()
                        .then((settings) => {
                          if (settings.askedAutoScan) {
                            void confirmAddToWarehouse();
                          } else {
                            setScanChoice(true);
                          }
                        })
                        .catch((cause: unknown) => {
                          setFollowError(cause instanceof Error ? cause.message : String(cause));
                        });
                    }}
                  >
                    加入资料仓库
                  </Button>
                </div>
              </div>
            </>
          ) : (
            <>
              <h2
                id="warehouse-followup-title"
                className="break-words text-base font-semibold leading-snug text-foreground"
              >
                加入后要自动扫描建档吗？
              </h2>
              <p className="mt-2 text-xs text-muted-foreground">
                自动扫描会马上读取里面的内容并建立目录，之后随时可以在资料仓库里手动刷新或改这个设置。
              </p>
              <label className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-muted px-3 py-2 text-sm text-foreground">
                <span>加入后自动扫描建档</span>
                <Switch
                  id="warehouse-followup-scan"
                  checked={scanChoice}
                  disabled={followBusy}
                  onCheckedChange={(checked) => setScanChoice(checked)}
                />
              </label>
              {followError ? (
                <p role="alert" className="mt-2 text-xs text-destructive">
                  操作失败：{followError}
                </p>
              ) : null}
              <div className="mt-4 flex items-center justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={followBusy}
                  onClick={() => {
                    setScanChoice(null);
                    setFollowError(null);
                  }}
                >
                  返回
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={followBusy}
                  onClick={() => void confirmAddToWarehouse()}
                >
                  {followBusy ? "正在加入…" : "确定加入"}
                </Button>
              </div>
            </>
          )}
        </section>
      ) : null}
    </div>,
    document.body,
  );
}
