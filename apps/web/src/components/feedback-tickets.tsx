import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { BotAvatar, toast } from "@livingbot/ui-web";
import { MessageSquareText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  FeedbackReasonCode,
  FeedbackTicket,
  FeedbackTicketOutcome,
} from "../../../../packages/workbench/src/contracts";
import {
  type LocalFeedbackTickets,
  localConnected,
  localFeedbackTicketAction,
  localFeedbackTickets,
  useLocalInventoryUpdates,
} from "../lib/local-workbench";
import { FeedbackVizCard } from "./feedback-viz";
import {
  RESEND_AFTER_MS,
  WorkflowBotDot,
  WorkflowCapsuleDock,
  WorkflowChip,
  WorkflowChips,
  WorkflowLetters,
  WorkflowLog,
  WorkflowPanelShell,
  WorkflowProgress,
  WorkflowWaitBar,
  errorMessage,
  shortBotName,
  shortTime,
  type WorkflowTone,
} from "./workflow-tickets";

const EMPTY: LocalFeedbackTickets = { tickets: [], letters: [] };
export type FeedbackTicketsView = LocalFeedbackTickets & { stale: boolean; loaded: boolean };
type Listener = (view: FeedbackTicketsView) => void;
const listeners = new Set<Listener>();
let cache: LocalFeedbackTickets = EMPTY;
let timer: number | null = null;
let inFlight = false;
let stale = false;
let loaded = false;
/** A submit that just succeeded is shown before the service has saved its ticket. */
type PendingTicket = { ticket: FeedbackTicket; at: number };
let pending: PendingTicket[] = [];
/** The capsule pulses briefly when a fresh down vote creates it, so the reader sees where it went. */
let attentionMessageId: string | null = null;

function mergedView(): LocalFeedbackTickets {
  if (pending.length === 0) return cache;
  const tickets = cache.tickets.map((ticket) => {
    const optimistic = pending.find((entry) => entry.ticket.messageId === ticket.messageId);
    // A closed ticket on the same message is shadowed by the reopen in flight; an open one already shows the work.
    return optimistic && ticket.stage === "closed" && ticket.updatedAt < optimistic.at
      ? { ...optimistic.ticket, id: ticket.id }
      : ticket;
  });
  for (const entry of pending) {
    if (!cache.tickets.some((ticket) => ticket.messageId === entry.ticket.messageId)) {
      tickets.push(entry.ticket);
    }
  }
  return { tickets, letters: cache.letters };
}

function emit(): void {
  const view: FeedbackTicketsView = { ...mergedView(), stale, loaded };
  for (const listener of listeners) listener(view);
}

function prunePending(): void {
  pending = pending.filter((entry) => {
    const server = cache.tickets.find((ticket) => ticket.messageId === entry.ticket.messageId);
    if (!server) return true;
    return server.stage === "closed" && server.updatedAt < entry.at;
  });
}

async function pollFeedbackTickets(force = false): Promise<void> {
  if ((inFlight && !force) || !localConnected()) return;
  inFlight = true;
  try {
    const next = await localFeedbackTickets();
    cache = next;
    loaded = true;
    prunePending();
    stale = false;
    emit();
  } catch {
    // Keep the last known view; tell the reader when it stops being fresh.
    stale = true;
    emit();
  } finally {
    inFlight = false;
  }
}

/** A down vote was accepted by the service: show its capsule at once and fetch the real ticket. */
export function noteFeedbackSubmitted(
  messageId: string,
  reasons: readonly FeedbackReasonCode[],
  note: string,
): void {
  const at = Date.now();
  attentionMessageId = messageId;
  const ticket: FeedbackTicket = {
    id: `pending:${messageId}`,
    messageId,
    conversationId: "",
    botId: "",
    botName: "",
    adminBotId: "",
    adminBotName: t`超级管理员`,
    reasons: [...reasons],
    ...(note ? { note } : {}),
    stage: "discussion",
    awaiting: "owner",
    round: 0,
    reworkCount: 0,
    internalConversationId: "",
    changes: [],
    log: [],
    createdAt: at,
    updatedAt: at,
  };
  pending = [...pending.filter((entry) => entry.ticket.messageId !== messageId), { ticket, at }];
  emit();
  void pollFeedbackTickets(true);
}

/** A verdict was taken back or changed to a thumbs-up: its open capsule goes away at once. */
export function noteFeedbackWithdrawn(messageId: string): void {
  pending = pending.filter((entry) => entry.ticket.messageId !== messageId);
  cache = {
    ...cache,
    tickets: cache.tickets.filter(
      (ticket) => !(ticket.messageId === messageId && ticket.stage !== "closed"),
    ),
  };
  emit();
  void pollFeedbackTickets(true);
}

/** One shared feed for the header capsule, the global history entry and their panels. */
export function useFeedbackTickets(pollMs = 1000): FeedbackTicketsView {
  const [view, setView] = useState<FeedbackTicketsView>(() => ({
    ...mergedView(),
    stale,
    loaded,
  }));
  useEffect(() => {
    if (!localConnected()) return;
    listeners.add(setView);
    setView({ ...mergedView(), stale, loaded });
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

function outcomeText(outcome: FeedbackTicketOutcome | undefined): string {
  switch (outcome) {
    case "resolved":
      return t`已解决`;
    case "not_root_fixable":
      return t`无法根本修复`;
    case "unverifiable":
      return t`已修改，未能验证`;
    case "withdrawn":
      return t`已撤回`;
    case "no_agreement":
      return t`未达成一致`;
    default:
      return t`暂未解决`;
  }
}

function openStageText(ticket: FeedbackTicket): string {
  switch (ticket.stage) {
    case "discussion":
      return ticket.round > 0 ? t`正在讨论方案` : t`正在查证`;
    case "fixing":
      return ticket.allowUnverified ? t`正在修改` : t`正在修复并自验`;
    case "verifying":
      return t`等待复核结果`;
    case "delivering":
      return t`正在整理结论`;
    default:
      return "";
  }
}

function ticketTone(ticket: FeedbackTicket): WorkflowTone {
  if (ticket.stage !== "closed") return "active";
  return ticket.outcome === "resolved" ? "ok" : "warn";
}

function ticketStatusText(ticket: FeedbackTicket): string {
  if (ticket.stage === "closed") return outcomeText(ticket.outcome);
  return openStageText(ticket);
}

/** The four steps a reader can follow, mapped onto the internal stage machine. */
function progressIndex(ticket: FeedbackTicket): number {
  switch (ticket.stage) {
    case "discussion":
      return 0;
    case "fixing":
      return 1;
    case "verifying":
      return 2;
    case "delivering":
      return 3;
    default:
      return 4;
  }
}

function progressSteps(): string[] {
  return [t`查证`, t`修复`, t`验证`, t`交付`];
}

/** What the reader can do next when the outcome is not "resolved". */
function outcomeAdvice(ticket: FeedbackTicket): string | undefined {
  switch (ticket.outcome) {
    case "not_root_fixable":
      return t`这件事需要平台层面处理，这个 Bot 自己改不了。可以把这条结论转给管理员，等平台修复后再试。`;
    case "unverifiable":
      return t`改动已经完成，但没法安全地重新跑一遍验证。建议你亲手试一次刚才的操作，有问题可以再次点踩。`;
    case "unresolved":
      return t`这次没能修好。你可以再次点踩补充信息，或换一种说法再试一次。`;
    case "no_agreement":
      return t`修复方案没有谈成。你可以补充更具体的要求后再点踩，或直接找管理员反馈。`;
    default:
      return undefined;
  }
}

function orderTickets(tickets: FeedbackTicket[]): FeedbackTicket[] {
  return [...tickets].sort((a, b) => {
    const openA = a.stage === "closed" ? 1 : 0;
    const openB = b.stage === "closed" ? 1 : 0;
    return openA - openB || b.updatedAt - a.updatedAt;
  });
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

/**
 * The shared record panel: one Bot's tickets (in its own chat) or every Bot's (global history),
 * one at a time, with a clear scope line so a record from another Bot never reads as if it
 * belonged to the chat behind the panel.
 */
function FeedbackPanel({
  view,
  defaultTicketId,
  footer,
  scope = "all",
  onClose,
  className,
}: {
  view: FeedbackTicketsView;
  defaultTicketId?: string;
  /** Capsule tickets are dismissed with 收起; history entries are simply closed. */
  footer: "dismiss" | "close";
  /** "bot" narrows the panel to the Bot whose chat is open; the global entry keeps every Bot. */
  scope?: "all" | "bot";
  onClose: () => void;
  className?: string;
}) {
  const { tickets, letters, stale, loaded } = view;
  const [selectedId, setSelectedId] = useState<string | undefined>(defaultTicketId);
  const [busy, setBusy] = useState<string>();
  const [confirmUndo, setConfirmUndo] = useState(false);

  const ordered = orderTickets(tickets);
  const selected =
    ordered.find((ticket) => ticket.id === selectedId) ??
    ordered.find((ticket) => ticket.id === defaultTicketId) ??
    ordered.find((ticket) => ticket.stage !== "closed") ??
    ordered[0];

  // Reset the undo confirmation when the reader switches tickets.
  const selectedTicketId = selected?.id;
  useEffect(() => {
    setConfirmUndo(false);
  }, [selectedTicketId]);

  async function act(ticketId: string, action: "resend" | "undo" | "dismiss") {
    setBusy(action);
    try {
      const result = (await localFeedbackTicketAction(ticketId, action)) as
        | { alreadyRunning?: boolean }
        | undefined;
      if (action === "resend") {
        toast(result?.alreadyRunning ? t`对方正在处理中` : t`已经催了，正在处理中`);
      } else if (action === "undo") {
        toast.success(t`已撤销修改，文件已恢复`);
      }
      await pollFeedbackTickets(true);
      if (action === "dismiss") {
        onClose();
        toast(t`已收起，记录可在「反馈记录」查看`);
      }
    } catch (error) {
      toast.error(errorMessage(error, t`操作失败`));
    } finally {
      setBusy(undefined);
    }
  }

  const ticketLetters = selected ? letters.filter((letter) => letter.ticketId === selected.id) : [];
  const undoCandidate = selected?.changes.some((change) => !change.undone);
  const outcomeMessage =
    selected?.stage === "closed"
      ? selected.outcome === "resolved"
        ? selected.delivery
        : selected.notice
      : undefined;
  const steps = progressSteps();
  const currentStep = selected ? progressIndex(selected) : 0;
  const waitingStale = selected ? Date.now() - selected.updatedAt >= RESEND_AFTER_MS : false;
  const displayBotName = selected?.botName || t`这个 Bot`;
  const advice = selected ? outcomeAdvice(selected) : undefined;
  const chips =
    loaded && ordered.length > 1 ? (
      <WorkflowChips>
        {ordered.map((ticket) => {
          const reason = ticket.reasons.map(feedbackReasonText).slice(0, 2).join("、");
          return (
            <WorkflowChip
              key={ticket.id}
              selected={ticket.id === selected?.id}
              onClick={() => setSelectedId(ticket.id)}
            >
              {[ticket.botName, reason, shortTime(ticket.createdAt)].filter(Boolean).join(" · ")}
            </WorkflowChip>
          );
        })}
      </WorkflowChips>
    ) : null;
  const dismissFooter =
    loaded && selected && selected.stage === "closed" && footer === "dismiss" ? (
      <button
        type="button"
        disabled={busy !== undefined}
        onClick={() => void act(selected.id, "dismiss")}
        className="min-h-9 rounded-md bg-primary px-3.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40 pointer-coarse:min-h-11"
      >
        <Trans>收起</Trans>
      </button>
    ) : null;

  return (
    <WorkflowPanelShell
      ariaLabel={t`反馈记录`}
      testId="feedback-ticket-panel"
      className={className}
      title={<Trans>反馈记录</Trans>}
      subtitle={
        loaded
          ? scope === "bot"
            ? t`这个 Bot · 共 ${ordered.length} 条`
            : t`全部 Bot · 共 ${ordered.length} 条`
          : scope === "bot"
            ? t`这个 Bot`
            : t`全部 Bot`
      }
      loaded={loaded}
      stale={stale}
      chips={chips}
      footer={dismissFooter}
      onClose={onClose}
    >
      {!loaded ? (
        <p role="status" className="py-8 text-center text-muted-foreground">
          {stale ? t`暂时连不上，正在继续重试…` : t`正在加载反馈记录…`}
        </p>
      ) : !selected ? (
        <div className="space-y-1 py-6 text-center text-muted-foreground">
          <p>
            <Trans>还没有反馈记录</Trans>
          </p>
          <p className="text-[11px]">
            <Trans>在任意回复下点踩，处理进度会显示在这里。</Trans>
          </p>
        </div>
      ) : (
          <>
            <div className="flex items-start gap-2">
              {selected.botColor ? (
                <BotAvatar
                  color={selected.botColor}
                  identity={selected.botId}
                  size={24}
                  className="shrink-0"
                />
              ) : (
                <WorkflowBotDot name={displayBotName} />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{displayBotName} 的回复被点踩</span>
                  <TicketBadge ticket={selected} />
                </div>
                {selected.reasons.length > 0 ? (
                  <div className="mt-1 text-muted-foreground">
                    {selected.reasons.map(feedbackReasonText).join("、")}
                  </div>
                ) : null}
                {selected.note ? (
                  <p className="mt-1 whitespace-pre-wrap rounded-md bg-muted/60 px-2 py-1.5 text-foreground/90">
                    {selected.note}
                  </p>
                ) : null}
                {selected.noSecondReview ? (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {t`本次没有第二人复核，由它本人核对改动。`}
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
                  <div className="font-medium">{outcomeText(selected.outcome)}</div>
                  <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                    {outcomeMessage.text}
                  </p>
                  {outcomeMessage.viz ? <FeedbackVizCard viz={outcomeMessage.viz} /> : null}
                  {advice ? (
                    <p className="border-t border-foreground/10 pt-1.5 text-[11px] leading-relaxed text-foreground/75">
                      {advice}
                    </p>
                  ) : null}
                </div>
              ) : selected.outcome === "withdrawn" ? (
                <div className="rounded-lg border border-border bg-muted/40 p-2.5 text-muted-foreground">
                  {t`你撤回了这次点踩，处理已停止。`}
                </div>
              ) : null
            ) : selected.stage === "delivering" ? (
              <div className="rounded-lg border border-border bg-muted/40 p-2.5 text-muted-foreground">
                {t`结论已确定，正在整理说明…`}
              </div>
            ) : (
              <>
                <WorkflowProgress
                  steps={steps}
                  current={currentStep}
                  testId="feedback-progress"
                  ariaLabel={t`处理进度`}
                />
                <WorkflowWaitBar
                  text={
                    selected.awaiting === "reviewer"
                      ? t`等待 ${selected.adminBotName} 复核`
                      : selected.stage === "discussion"
                        ? t`等待 ${displayBotName} 查证并提出方案`
                        : t`等待 ${displayBotName} 处理`
                  }
                  showNudge={Boolean(selected.awaiting) && waitingStale}
                  busy={busy !== undefined}
                  onNudge={() => void act(selected.id, "resend")}
                />
              </>
            )}

            <WorkflowLetters
              letters={ticketLetters}
              heading={t`Bot 与超级管理员的处理记录（${ticketLetters.length}）`}
              resetKey={selected.id}
            />

            {selected.changes.length > 0 ? (
              <section className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-medium text-muted-foreground">
                    <Trans>改过的文件</Trans>
                  </h3>
                  {undoCandidate ? (
                    confirmUndo ? (
                      <span className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy !== undefined}
                          onClick={() => {
                            setConfirmUndo(false);
                            void act(selected.id, "undo");
                          }}
                          className="min-h-8 rounded-md border border-destructive/40 px-2.5 text-[11px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-40 pointer-coarse:min-h-11"
                        >
                          <Trans>确认撤销</Trans>
                        </button>
                        <button
                          type="button"
                          disabled={busy !== undefined}
                          onClick={() => setConfirmUndo(false)}
                          className="min-h-8 rounded-md px-2 text-[11px] text-muted-foreground hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
                        >
                          <Trans>取消</Trans>
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy !== undefined}
                        onClick={() => setConfirmUndo(true)}
                        className="min-h-8 rounded-md border border-border px-2.5 text-[11px] font-medium hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
                      >
                        <Trans>撤销这次修改</Trans>
                      </button>
                    )
                  ) : null}
                </div>
                {confirmUndo ? (
                  <p className="text-[11px] text-muted-foreground">
                    {t`撤销会把改过的文件恢复成修改前的内容，确定吗？`}
                  </p>
                ) : null}
                <ul className="space-y-1">
                  {selected.changes.map((change) => {
                    const baseName = change.path.split(/[\\/]/).pop() || change.path;
                    const dirName = change.path
                      .slice(0, Math.max(0, change.path.length - baseName.length))
                      .replace(/[\\/]$/, "");
                    return (
                      <li
                        key={change.id}
                        className="flex items-center gap-1.5 rounded-md bg-muted/50 px-2 py-1"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{baseName}</span>
                          {dirName ? (
                            <span className="block truncate text-[10px] text-muted-foreground">
                              {dirName}
                            </span>
                          ) : null}
                        </span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {change.undone ? t`已撤销` : change.before === null ? t`新建` : t`已修改`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            <WorkflowLog
              entries={selected.log}
              resetKey={selected.id}
              heading={<Trans>处理过程</Trans>}
            />
          </>
      )}
    </WorkflowPanelShell>
  );
}

/** The header capsule plus its drop-down panel for the ticket the reader is following. */
export function FeedbackTicketWidget({
  open,
  onOpenChange,
  contextBotId,
  contextBotName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The Bot whose chat is showing: only its tickets belong in this window's capsule and panel. */
  contextBotId?: string;
  /** The Bot whose chat is showing: a capsule from another Bot names its owner instead of posing as this one. */
  contextBotName?: string;
}) {
  const view = useFeedbackTickets();

  useLocalInventoryUpdates(
    async (types) => {
      if (types.has("feedbackTickets.changed") || types.has("journal.reset")) {
        await pollFeedbackTickets(true);
      }
    },
    ["feedbackTickets.changed"],
  );

  // A just-submitted ticket is still waiting for its server copy (botId is empty), so it stays in scope.
  const scopedView = contextBotId
    ? {
        ...view,
        tickets: view.tickets.filter(
          (ticket) => ticket.botId === contextBotId || ticket.id.startsWith("pending:"),
        ),
      }
    : view;
  const ordered = orderTickets(scopedView.tickets);
  const undismissed = ordered.filter((ticket) => ticket.dismissedAt === undefined);
  const capsuleTicket = undismissed.find((ticket) => ticket.stage !== "closed") ?? undismissed[0];

  const tone = capsuleTicket ? ticketTone(capsuleTicket) : "active";
  // Only name the owner when we know which chat this is and the ticket belongs to someone else.
  const foreignOwner =
    contextBotName !== undefined &&
    capsuleTicket?.botName &&
    capsuleTicket.botName !== contextBotName
      ? shortBotName(capsuleTicket.botName)
      : undefined;
  const attention = capsuleTicket !== undefined && capsuleTicket.messageId === attentionMessageId;
  const capsuleText = capsuleTicket
    ? tone === "active"
      ? foreignOwner
        ? t`${foreignOwner} 的反馈 · ${ticketStatusText(capsuleTicket)}`
        : t`反馈处理中 · ${ticketStatusText(capsuleTicket)}`
      : foreignOwner
        ? t`${foreignOwner} 的反馈：${ticketStatusText(capsuleTicket)}`
        : t`反馈结果：${ticketStatusText(capsuleTicket)}`
    : "";

  return (
    <WorkflowCapsuleDock
      open={open}
      onOpenChange={onOpenChange}
      onCapsuleClick={() => {
        attentionMessageId = null;
      }}
      capsule={
        capsuleTicket
          ? {
              text: capsuleText,
              tone,
              attention,
              ariaLabel: foreignOwner
                ? t`${foreignOwner} 的反馈处理记录`
                : t`查看反馈处理进度`,
              testId: "feedback-ticket-capsule",
              dataAttr: "data-feedback-capsule",
            }
          : null
      }
    >
      <FeedbackPanel
        view={scopedView}
        defaultTicketId={capsuleTicket?.id}
        footer="dismiss"
        scope={contextBotId ? "bot" : "all"}
        onClose={() => onOpenChange(false)}
        className="absolute right-0 top-[calc(100%+6px)] z-50 w-[min(420px,calc(100vw-1.5rem))]"
      />
    </WorkflowCapsuleDock>
  );
}

/**
 * The one global way into feedback history. It lives outside any Bot's menu because the records
 * cover every Bot; a badge shows how many are still running.
 */
export function FeedbackHistoryEntry({ variant }: { variant: "rail" | "list" }) {
  const view = useFeedbackTickets();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);

  const ordered = orderTickets(view.tickets);
  const openCount = ordered.filter((ticket) => ticket.stage !== "closed").length;
  const total = ordered.length;
  const label =
    openCount > 0
      ? t`反馈记录（${openCount} 条处理中）`
      : total > 0
        ? t`反馈记录（${total} 条）`
        : t`反馈记录`;
  const toggleLabel = open
    ? t`关闭反馈记录`
    : openCount > 0
      ? t`打开反馈记录，${openCount} 条处理中`
      : total > 0
        ? t`打开反馈记录，共 ${total} 条`
        : t`打开反馈记录`;

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (portalRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    return () => window.removeEventListener("pointerdown", onPointer);
  }, [open]);

  // Only tickets still being worked on earn a badge; settled history stays quiet.
  const badge =
    openCount > 0 ? (
      <span
        aria-hidden="true"
        className={`grid place-items-center rounded-full bg-primary font-semibold leading-none text-primary-foreground ${
          variant === "rail"
            ? "absolute right-0.5 top-0.5 size-4 text-[10px]"
            : "min-w-4 px-1 py-0.5 text-[10px]"
        }`}
      >
        {openCount > 9 ? "9+" : openCount}
      </span>
    ) : null;

  return (
    <>
      {variant === "rail" ? (
        <button
          ref={triggerRef}
          type="button"
          data-testid="feedback-history-entry"
          data-feedback-history-entry
          aria-label={toggleLabel}
          title={label}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => (open ? close() : setOpen(true))}
          className={`app-no-drag relative grid size-10 place-items-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            open
              ? "bg-primary/12 text-primary hover:bg-primary/18"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          }`}
        >
          <MessageSquareText className="size-5" strokeWidth={1.7} />
          {badge}
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          data-testid="feedback-history-entry"
          data-feedback-history-entry
          aria-label={toggleLabel}
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => (open ? close() : setOpen(true))}
          className={`flex h-9 w-full items-center gap-3 rounded-xl px-3 text-start text-sm font-normal ${
            open
              ? "bg-primary/12 text-primary hover:bg-primary/18"
              : "text-muted-foreground hover:bg-accent hover:text-foreground"
          }`}
        >
          <MessageSquareText className="size-[18px] shrink-0" strokeWidth={1.7} />
          <span className="flex-1">{t`反馈记录`}</span>
          {badge}
        </button>
      )}
      {open
        ? createPortal(
            <div ref={portalRef}>
              <FeedbackPanel
                view={view}
                footer="close"
                onClose={close}
                className={
                  variant === "rail"
                    ? "fixed bottom-3 left-[64px] z-50 w-[min(420px,calc(100vw-4rem))]"
                    : "fixed inset-x-3 bottom-3 z-[60] w-auto"
                }
              />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
