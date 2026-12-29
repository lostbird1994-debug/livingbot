import { toast } from "@livingbot/ui-web";
import { useEffect, useRef, useState } from "react";
import type {
  FeedbackLetter,
  FeedbackReasonCode,
  FeedbackTicket,
  FeedbackTicketOutcome,
} from "../../../../packages/workbench/src/contracts";
import {
  type LocalFeedbackTickets,
  localConnected,
  localFeedbackTicketAction,
  localFeedbackTickets,
} from "../lib/local-workbench";
import { FeedbackVizCard } from "./feedback-viz";

const EMPTY: LocalFeedbackTickets = { tickets: [], letters: [] };
const listeners = new Set<(view: LocalFeedbackTickets) => void>();
let cache: LocalFeedbackTickets = EMPTY;
let timer: number | null = null;
let inFlight = false;

async function pollFeedbackTickets(force = false): Promise<void> {
  if ((inFlight && !force) || !localConnected()) return;
  inFlight = true;
  try {
    const next = await localFeedbackTickets();
    cache = next;
    for (const listener of listeners) listener(next);
  } catch {
    // A transient gap keeps the last known view; the next tick retries.
  } finally {
    inFlight = false;
  }
}

/** One shared short poll feeds the header capsule and its panel, like peer letters. */
export function useFeedbackTickets(pollMs = 1000): LocalFeedbackTickets {
  const [view, setView] = useState<LocalFeedbackTickets>(cache);
  useEffect(() => {
    if (!localConnected()) return;
    listeners.add(setView);
    setView(cache);
    if (timer === null) {
      void pollFeedbackTickets();
      timer = window.setInterval(() => void pollFeedbackTickets(), pollMs);
    }
    return () => {
      listeners.delete(setView);
      if (listeners.size === 0 && timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
  }, [pollMs]);
  return view;
}

const REASON_TEXT: Record<string, string> = {
  misunderstood_question: "没听懂我的问题",
  wrong_context: "用错了上下文",
  vague_answer: "回答模糊、不具体",
  unprofessional: "态度或表达不专业",
  too_slow: "太慢",
  repeated_mistake: "重复犯错",
  forgot: "忘了之前说过的",
  code_error: "代码写错了",
  code_format: "代码格式问题",
  other: "其他",
};

export function feedbackReasonText(reason: FeedbackReasonCode): string {
  return REASON_TEXT[reason] ?? reason;
}

const OUTCOME_TEXT: Record<FeedbackTicketOutcome, string> = {
  resolved: "已解决",
  not_root_fixable: "无法根本修复",
  unverifiable: "已修改，未能验证",
  unresolved: "暂未解决",
  no_agreement: "未达成一致",
};

function openStageText(ticket: FeedbackTicket): string {
  switch (ticket.stage) {
    case "discussion":
      return ticket.round > 0 ? `讨论方案 ${ticket.round}/3` : "正在查证";
    case "fixing":
      return ticket.allowUnverified ? "修改中" : "修复并自验";
    case "verifying":
      return "等待复核";
    case "delivering":
      return "整理说明";
    default:
      return "";
  }
}

function ticketTone(ticket: FeedbackTicket): "active" | "ok" | "warn" {
  if (ticket.stage !== "closed") return "active";
  return ticket.outcome === "resolved" ? "ok" : "warn";
}

function ticketStatusText(ticket: FeedbackTicket): string {
  if (ticket.stage === "closed") return OUTCOME_TEXT[ticket.outcome ?? "unresolved"];
  return openStageText(ticket);
}

function shortTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString("zh-CN", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function clockTime(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function BotDot({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground"
    >
      {name.slice(0, 1) || "?"}
    </span>
  );
}

function TicketBadge({ ticket }: { ticket: FeedbackTicket }) {
  const tone = ticketTone(ticket);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
        tone === "ok"
          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          : tone === "warn"
            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
            : "bg-primary/10 text-primary"
      }`}
    >
      {tone === "active" ? (
        <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-primary" />
      ) : null}
      {ticketStatusText(ticket)}
    </span>
  );
}

/** The header capsule plus the drop-down panel showing one feedback ticket end to end. */
export function FeedbackTicketWidget({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { tickets, letters } = useFeedbackTickets();
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [busy, setBusy] = useState<string>();
  const panelRef = useRef<HTMLDivElement>(null);

  const ordered = [...tickets].sort((a, b) => {
    const openA = a.stage === "closed" ? 1 : 0;
    const openB = b.stage === "closed" ? 1 : 0;
    return openA - openB || b.updatedAt - a.updatedAt;
  });
  const undismissed = ordered.filter((ticket) => ticket.dismissedAt === undefined);
  const capsuleTicket = undismissed.find((ticket) => ticket.stage !== "closed") ?? undismissed[0];
  const selected =
    ordered.find((ticket) => ticket.id === selectedId) ?? capsuleTicket ?? ordered[0];

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && panelRef.current?.contains(target)) return;
      // A click on the capsule itself toggles the panel; ignore it here so it does not reopen.
      if ((target as HTMLElement | null)?.closest?.("[data-feedback-capsule]")) return;
      onOpenChange(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [open, onOpenChange]);

  async function act(ticketId: string, action: "resend" | "undo" | "dismiss") {
    setBusy(action);
    try {
      const result = (await localFeedbackTicketAction(ticketId, action)) as
        | { alreadyRunning?: boolean }
        | undefined;
      if (action === "resend") {
        toast(result?.alreadyRunning ? "对方正在处理中" : "已重新发送");
      } else if (action === "undo") {
        toast.success("已撤销修改，文件已恢复");
      }
      await pollFeedbackTickets(true);
      if (action === "dismiss") onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    } finally {
      setBusy(undefined);
    }
  }

  if (!capsuleTicket && !open) return null;

  const tone = capsuleTicket ? ticketTone(capsuleTicket) : "active";
  const ticketLetters = selected ? letters.filter((letter) => letter.ticketId === selected.id) : [];
  const undoCandidate = selected?.changes.some((change) => !change.undone);
  const outcomeMessage =
    selected?.stage === "closed"
      ? selected.outcome === "resolved"
        ? selected.delivery
        : selected.notice
      : undefined;

  return (
    <>
      {capsuleTicket ? (
        <button
          type="button"
          data-feedback-capsule
          data-testid="feedback-ticket-capsule"
          aria-label="查看反馈处理进度"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          className={`app-no-drag inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors ${
            tone === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
              : tone === "warn"
                ? "border-amber-500/30 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
                : "border-primary/30 bg-primary/5 text-foreground hover:bg-primary/10"
          }`}
        >
          {tone === "active" ? (
            <span
              aria-hidden="true"
              className="size-2 shrink-0 animate-pulse rounded-full bg-primary"
            />
          ) : (
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${tone === "ok" ? "bg-emerald-500" : "bg-amber-500"}`}
            />
          )}
          <span className="max-w-56 truncate">
            {tone === "active"
              ? `反馈处理中 · ${ticketStatusText(capsuleTicket)}`
              : `反馈结果：${ticketStatusText(capsuleTicket)}`}
          </span>
        </button>
      ) : null}
      {open ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="反馈处理"
          data-testid="feedback-ticket-panel"
          className="app-no-drag fixed right-3 top-14 z-50 flex max-h-[70vh] w-[min(420px,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border border-border bg-background text-xs text-foreground shadow-xl"
        >
          <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
            <h2 className="text-sm font-semibold">反馈处理</h2>
            <button
              type="button"
              aria-label="关闭"
              onClick={() => onOpenChange(false)}
              className="rounded-md px-1.5 py-0.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              ×
            </button>
          </div>
          {ordered.length > 1 ? (
            <div className="flex flex-wrap gap-1 border-b border-border px-3 py-2">
              {ordered.map((ticket) => (
                <button
                  key={ticket.id}
                  type="button"
                  onClick={() => setSelectedId(ticket.id)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                    ticket.id === selected?.id
                      ? "border-primary bg-accent text-foreground"
                      : "border-border text-muted-foreground hover:bg-accent"
                  }`}
                >
                  {ticket.botName} · {shortTime(ticket.createdAt)}
                </button>
              ))}
            </div>
          ) : null}
          <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
            {!selected ? (
              <p className="py-6 text-center text-muted-foreground">还没有反馈记录</p>
            ) : (
              <>
                <div className="flex items-start gap-2">
                  <BotDot name={selected.botName} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{selected.botName} 的回复被点踩</span>
                      <TicketBadge ticket={selected} />
                    </div>
                    <div className="mt-1 text-muted-foreground">
                      {selected.reasons.map(feedbackReasonText).join("、") || "未选具体原因"}
                    </div>
                    {selected.note ? (
                      <p className="mt-1 whitespace-pre-wrap rounded-md bg-muted/60 px-2 py-1.5 text-foreground/90">
                        {selected.note}
                      </p>
                    ) : null}
                    {selected.noSecondReview ? (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        本次没有第二人复核，由它本人核对改动。
                      </p>
                    ) : null}
                  </div>
                </div>

                {selected.stage === "closed" ? (
                  outcomeMessage ? (
                    <div
                      className={`space-y-1.5 rounded-lg border p-3 ${
                        selected.outcome === "resolved"
                          ? "border-emerald-500/30 bg-emerald-500/5"
                          : "border-amber-500/30 bg-amber-500/5"
                      }`}
                    >
                      <div className="font-medium">
                        {OUTCOME_TEXT[selected.outcome ?? "unresolved"]}
                      </div>
                      <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                        {outcomeMessage.text}
                      </p>
                      {outcomeMessage.viz ? <FeedbackVizCard viz={outcomeMessage.viz} /> : null}
                    </div>
                  ) : null
                ) : selected.stage === "delivering" ? (
                  <div className="rounded-lg border border-border bg-muted/40 p-2.5 text-muted-foreground">
                    结论已确定，正在整理给您的说明…
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
                    <span className="min-w-0 text-muted-foreground">
                      {selected.awaiting === "reviewer"
                        ? `等待 ${selected.adminBotName} 复核`
                        : selected.stage === "discussion"
                          ? `等待 ${selected.botName} 查证并提出方案`
                          : `等待 ${selected.botName} 处理`}
                    </span>
                    {selected.awaiting ? (
                      <button
                        type="button"
                        disabled={busy !== undefined}
                        onClick={() => void act(selected.id, "resend")}
                        className="shrink-0 rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:bg-accent disabled:opacity-40"
                      >
                        重新发送
                      </button>
                    ) : null}
                  </div>
                )}

                {ticketLetters.length > 0 ? (
                  <section className="space-y-1.5">
                    <h3 className="font-medium text-muted-foreground">
                      Bot 与超级管理员的处理记录（{ticketLetters.length}）
                    </h3>
                    {ticketLetters.map((letter: FeedbackLetter) => (
                      <article
                        key={letter.id}
                        className="space-y-1 rounded-lg border border-border bg-card p-2.5 text-card-foreground"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">
                            {letter.fromBotName}
                            <span className="text-muted-foreground"> → </span>
                            {letter.toBotName}
                          </span>
                          <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {letter.verdict}
                          </span>
                          <span className="ms-auto text-[10px] text-muted-foreground">
                            {clockTime(letter.createdAt)}
                          </span>
                        </div>
                        {letter.subject ? (
                          <div className="font-medium">{letter.subject}</div>
                        ) : null}
                        <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                          {letter.body}
                        </p>
                      </article>
                    ))}
                  </section>
                ) : null}

                {selected.changes.length > 0 ? (
                  <section className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-medium text-muted-foreground">改过的文件</h3>
                      {undoCandidate ? (
                        <button
                          type="button"
                          disabled={busy !== undefined}
                          onClick={() => void act(selected.id, "undo")}
                          className="rounded-md border border-border px-2 py-0.5 text-[11px] font-medium hover:bg-accent disabled:opacity-40"
                        >
                          撤销这次修改
                        </button>
                      ) : null}
                    </div>
                    <ul className="space-y-1">
                      {selected.changes.map((change) => (
                        <li
                          key={change.id}
                          className="flex items-center gap-1.5 rounded-md bg-muted/50 px-2 py-1"
                        >
                          <span className="min-w-0 flex-1 break-all font-mono text-[11px]">
                            {change.path}
                          </span>
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {change.undone ? "已撤销" : change.before === null ? "新建" : "已修改"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {selected.log.length > 0 ? (
                  <section className="space-y-1">
                    <h3 className="font-medium text-muted-foreground">处理过程</h3>
                    <ol className="space-y-1">
                      {selected.log.map((entry, index) => (
                        <li key={index} className="flex items-start gap-2">
                          <span
                            aria-hidden="true"
                            className={`mt-1.5 size-1.5 shrink-0 rounded-full ${
                              entry.tone === "ok"
                                ? "bg-emerald-500"
                                : entry.tone === "warn"
                                  ? "bg-amber-500"
                                  : "bg-muted-foreground/50"
                            }`}
                          />
                          <span className="min-w-0 flex-1 leading-snug">{entry.text}</span>
                          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                            {clockTime(entry.at)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </section>
                ) : null}
              </>
            )}
          </div>
          {selected && selected.stage === "closed" ? (
            <div className="flex justify-end border-t border-border px-3.5 py-2.5">
              <button
                type="button"
                disabled={busy !== undefined}
                onClick={() => void act(selected.id, "dismiss")}
                className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
              >
                知道了
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
