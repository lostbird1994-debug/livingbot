import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { BotAvatar, toast } from "@livingbot/ui-web";
import { MessageSquareText, Search } from "lucide-react";
import type { ReactNode } from "react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  FeedbackReasonCode,
  FeedbackTicket,
  FeedbackTicketOutcome,
  FeedbackTicketStage,
  UpvoteIntent,
  UpvoteListRow,
  UpvoteRecord,
  UpvoteStatus,
} from "../../../../packages/workbench/src/contracts";
import {
  type LocalFeedbackTicketRow,
  type LocalFeedbackTickets,
  localConnected,
  localFeedbackTicketAction,
  localFeedbackTicketDetail,
  localFeedbackTickets,
  localFeedbackTicketsPage,
  localUpvoteAction,
  localUpvoteDetail,
  localUpvotes,
  useLocalInventoryUpdates,
} from "../lib/local-workbench";
import { FeedbackVizCard } from "./feedback-viz";
import {
  errorMessage,
  RESEND_AFTER_MS,
  shortBotName,
  WorkflowBotDot,
  WorkflowCapsuleDock,
  WorkflowLetters,
  WorkflowLog,
  WorkflowPanelShell,
  WorkflowProgress,
  type WorkflowTone,
  WorkflowWaitBar,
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

// ---- Up-vote tidy-up notices: announce each finished record once, wherever the reader is ----

let upvoteBaseline: Map<string, UpvoteStatus> | null = null;
const upvoteAnnounced = new Set<string>();
let upvoteTimer: number | null = null;
let upvoteCheckInFlight = false;

/**
 * Announces a tidy-up that just finished (skill / preference / failure), once per record. The
 * first look only seeds the baseline so old history does not replay toasts on page load; the SSE
 * `upvotes.changed` event calls this immediately and the interval is only a fallback.
 */
export async function checkUpvoteCompletions(): Promise<void> {
  if (upvoteCheckInFlight || !localConnected()) return;
  upvoteCheckInFlight = true;
  try {
    const page = await localUpvotes({ limit: 100 });
    const previous = upvoteBaseline;
    upvoteBaseline = new Map(page.items.map((row) => [row.id, row.status] as const));
    if (previous === null) return;
    for (const row of page.items) {
      if (upvoteAnnounced.has(row.id) || row.intent === "praise") continue;
      const before = previous.get(row.id);
      const finished = row.status === "done" && before !== "done";
      const failed = row.status === "failed" && before !== "failed";
      if (!finished && !failed) continue;
      upvoteAnnounced.add(row.id);
      if (failed) {
        toast(t`这次没整理成功，可以到「反馈记录」里重试`);
      } else if (row.outcome?.kind === "skill") {
        toast.success(t`已记成技能：${row.outcome.skillName || row.outcome.summary}`);
      } else {
        toast.success(t`记下了，以后会这样对你`);
      }
    }
  } catch {
    // A missed poll is harmless; the next one catches up.
  } finally {
    upvoteCheckInFlight = false;
  }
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
    if (upvoteTimer === null) {
      void checkUpvoteCompletions();
      upvoteTimer = window.setInterval(() => void checkUpvoteCompletions(), 1500);
    }
    return () => {
      listeners.delete(setView);
      if (listeners.size === 0) {
        if (timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
        if (upvoteTimer !== null) {
          window.clearInterval(upvoteTimer);
          upvoteTimer = null;
        }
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

function openStageText(ticket: {
  stage: FeedbackTicketStage;
  round: number;
  allowUnverified?: boolean;
}): string {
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

// ---- Row helpers (shared by the two tabs) ----

type PillTone = "ok" | "warn" | "info" | "gray";

type DotTone = WorkflowTone | "info" | "gray";

function dotClass(tone: DotTone): string {
  switch (tone) {
    case "ok":
      return "bg-emerald-500";
    case "warn":
      return "bg-amber-500";
    case "active":
    case "info":
      return "bg-blue-500";
    default:
      return "bg-muted-foreground/50";
  }
}

function ToneDot({ tone, pulse = false }: { tone: DotTone; pulse?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`size-2 shrink-0 rounded-full ${dotClass(tone)} ${pulse ? "animate-pulse" : ""}`}
    />
  );
}

function RowPill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  const cls =
    tone === "ok"
      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
      : tone === "warn"
        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
        : tone === "info"
          ? "bg-blue-500/10 text-blue-700 dark:text-blue-300"
          : "bg-muted text-muted-foreground";
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}
    >
      {children}
    </span>
  );
}

function outcomeTone(outcome: FeedbackTicketOutcome | undefined): PillTone {
  if (outcome === "resolved") return "ok";
  if (outcome === "withdrawn") return "gray";
  return "warn";
}

function feedbackRowSummary(row: Pick<LocalFeedbackTicketRow, "reasons" | "note">): string {
  if (row.reasons.length > 0) return row.reasons.map(feedbackReasonText).join("、");
  return row.note ?? "";
}

function upvoteIntentText(intent: UpvoteIntent): string {
  switch (intent) {
    case "method":
      return t`存成技能`;
    case "preference":
      return t`记成偏好`;
    default:
      return t`纯赞赏`;
  }
}

function upvoteBadge(status: UpvoteStatus, intent: UpvoteIntent): { text: string; tone: PillTone } {
  switch (status) {
    case "pending":
    case "processing":
      return { text: t`正在整理…`, tone: "info" };
    case "failed":
      return { text: t`未能整理`, tone: "warn" };
    case "withdrawn":
      return { text: t`已撤销`, tone: "gray" };
    case "done":
      if (intent === "method") return { text: t`已记成技能`, tone: "ok" };
      if (intent === "preference") return { text: t`已写入记忆`, tone: "ok" };
      return { text: t`已记录`, tone: "gray" };
    default:
      return { text: t`已移除`, tone: "gray" };
  }
}

function upvoteDotTone(status: UpvoteStatus, intent: UpvoteIntent): DotTone {
  switch (status) {
    case "pending":
    case "processing":
      return "info";
    case "failed":
      return "warn";
    case "withdrawn":
    case "removed":
      return "gray";
    default:
      return intent === "praise" ? "gray" : "ok";
  }
}

function upvoteRowSummary(row: UpvoteListRow): string {
  if (row.status === "done" && row.outcome) {
    return row.outcome.kind === "skill" && row.outcome.skillName
      ? `${row.outcome.skillName} · ${row.outcome.summary}`
      : row.outcome.summary;
  }
  if (row.status === "withdrawn") return row.outcome?.summary ?? row.note ?? "";
  if (row.status === "failed") return row.failure ?? row.note ?? "";
  if (row.intent === "praise") return t`没有改动任何文件`;
  return row.note ?? "";
}

type DayGroup = "today" | "yesterday" | "earlier";
const DAY_ORDER: DayGroup[] = ["today", "yesterday", "earlier"];

function dayGroup(ms: number, now: number): DayGroup {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  if (ms >= today) return "today";
  if (ms >= today - 86_400_000) return "yesterday";
  return "earlier";
}

function dayLabel(group: DayGroup): string {
  switch (group) {
    case "today":
      return t`今天`;
    case "yesterday":
      return t`昨天`;
    default:
      return t`更早`;
  }
}

function listStamp(ms: number, group: DayGroup): string {
  const date = new Date(ms);
  if (group === "earlier") {
    return `${date.getMonth() + 1}-${String(date.getDate()).padStart(2, "0")}`;
  }
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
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

// ---- Server-paged lists ----

type PageResult<T> = {
  items: T[];
  counts: { total: number; active: number };
  nextCursor?: string;
};

type PagedState<T> = {
  active: T[];
  history: T[];
  counts: { total: number; active: number };
  nextCursor: string | undefined;
  loaded: boolean;
  loadingMore: boolean;
  stale: boolean;
};

function emptyPaged<T>(): PagedState<T> {
  return {
    active: [],
    history: [],
    counts: { total: 0, active: 0 },
    nextCursor: undefined,
    loaded: false,
    loadingMore: false,
    stale: false,
  };
}

/**
 * One tab's paged, server-searched list. Active rows always come back whole; history is a cursor
 * walk that appends 20 rows per "load more". A background refresh refetches as many history rows
 * as are currently on screen so loaded rows and scroll position survive live updates.
 */
function usePagedList<T>(options: {
  active: boolean;
  query: string;
  scopeKey: string;
  refreshTick: number;
  isActive: (item: T) => boolean;
  keyOf: (item: T) => string;
  fetchPage: (args: { q: string; cursor?: string; limit?: number }) => Promise<PageResult<T>>;
}) {
  const { active, query, scopeKey, refreshTick } = options;
  const [state, setState] = useState<PagedState<T>>(() => emptyPaged<T>());
  const seq = useRef(0);
  const historyCountRef = useRef(0);
  const loadedKeyRef = useRef("");
  const fetchRef = useRef(options.fetchPage);
  const isActiveRef = useRef(options.isActive);
  const keyOfRef = useRef(options.keyOf);
  fetchRef.current = options.fetchPage;
  isActiveRef.current = options.isActive;
  keyOfRef.current = options.keyOf;

  const reload = useCallback(async () => {
    const token = ++seq.current;
    const previous = historyCountRef.current;
    const limit = previous > 0 ? Math.min(100, Math.max(20, Math.ceil(previous / 20) * 20)) : 20;
    try {
      const page = await fetchRef.current({ q: query, limit });
      if (token !== seq.current) return;
      const activeItems = page.items.filter((item) => isActiveRef.current(item));
      const historyItems = page.items.filter((item) => !isActiveRef.current(item));
      historyCountRef.current = historyItems.length;
      setState({
        active: activeItems,
        history: historyItems,
        counts: { total: page.counts.total, active: page.counts.active },
        nextCursor: page.nextCursor,
        loaded: true,
        loadingMore: false,
        stale: false,
      });
    } catch {
      if (token !== seq.current) return;
      setState((previousState) => ({ ...previousState, stale: true }));
    }
  }, [query]);

  useEffect(() => {
    if (!active) return;
    const key = `${scopeKey}\u0000${query}`;
    if (loadedKeyRef.current !== key) {
      loadedKeyRef.current = key;
      historyCountRef.current = 0;
    }
    void reload();
  }, [active, query, scopeKey, refreshTick, reload]);

  const loadMore = useCallback(async () => {
    if (!state.nextCursor || state.loadingMore) return;
    const token = seq.current;
    setState((previous) => ({ ...previous, loadingMore: true }));
    try {
      const page = await fetchRef.current({ q: query, cursor: state.nextCursor, limit: 20 });
      if (token !== seq.current) return;
      setState((previous) => {
        const seen = new Set(previous.history.map((item) => keyOfRef.current(item)));
        const extra = page.items.filter(
          (item) => !isActiveRef.current(item) && !seen.has(keyOfRef.current(item)),
        );
        const history = [...previous.history, ...extra];
        historyCountRef.current = history.length;
        return {
          active: page.items.filter((item) => isActiveRef.current(item)),
          history,
          counts: { total: page.counts.total, active: page.counts.active },
          nextCursor: page.nextCursor,
          loaded: true,
          loadingMore: false,
          stale: false,
        };
      });
    } catch {
      if (token !== seq.current) return;
      setState((previous) => ({ ...previous, loadingMore: false, stale: true }));
    }
  }, [query, state.nextCursor, state.loadingMore]);

  return { state, reload, loadMore };
}

type PanelTab = "feedback" | "upvotes";

type DetailData =
  | { tab: "feedback"; ticket: FeedbackTicket }
  | { tab: "upvotes"; record: UpvoteRecord & { botColor?: string } };

/**
 * The shared record panel: one Bot's feedback tickets (in its own chat) or every Bot's (global
 * history). The sidebar entry opens on the list (with a "赞过的" tab for up votes); a header
 * capsule opens straight on the record it represents. A clear scope line keeps a record from
 * another Bot from reading as if it belonged to the chat behind the panel.
 */
function FeedbackPanel({
  view,
  defaultTicketId,
  footer,
  scope = "all",
  scopeBotId,
  onClose,
  className,
}: {
  view: FeedbackTicketsView;
  /** A capsule opens directly on its record's detail; the global entry opens on the list. */
  defaultTicketId?: string;
  /** Capsule tickets are dismissed with 收起; history entries are simply closed. */
  footer: "dismiss" | "close";
  /** "bot" narrows the panel to the Bot whose chat is open; the global entry keeps every Bot. */
  scope?: "all" | "bot";
  scopeBotId?: string;
  onClose: () => void;
  className?: string;
}) {
  const { tickets, letters } = view;
  const [tab, setTab] = useState<PanelTab>("feedback");
  const [selectedId, setSelectedId] = useState<string | undefined>(defaultTicketId);
  const [searchText, setSearchText] = useState("");
  const query = searchText.trim();
  const [refreshTick, setRefreshTick] = useState(0);
  const [activeExpanded, setActiveExpanded] = useState(false);
  const [busy, setBusy] = useState<string | undefined>();
  const [confirm, setConfirm] = useState<"undo" | "withdraw" | "remove" | undefined>();
  const [detail, setDetail] = useState<DetailData | undefined>();
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailStale, setDetailStale] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef(0);
  const restoreScrollRef = useRef<number | null>(null);
  const detailSeq = useRef(0);
  // A capsule opened before its ticket arrived still lands on that ticket once it loads.
  const navigatedRef = useRef(false);
  const ticketsRef = useRef(tickets);
  ticketsRef.current = tickets;

  useEffect(() => {
    if (!navigatedRef.current && defaultTicketId) setSelectedId(defaultTicketId);
  }, [defaultTicketId]);

  const feedbackList = usePagedList<LocalFeedbackTicketRow>({
    active: tab === "feedback",
    query,
    scopeKey: `feedback:${scope}:${scopeBotId ?? ""}`,
    refreshTick,
    isActive: (row) => row.stage !== "closed",
    keyOf: (row) => row.id,
    fetchPage: (args) =>
      localFeedbackTicketsPage({
        ...(scope === "bot" && scopeBotId ? { botId: scopeBotId } : {}),
        ...(args.q ? { q: args.q } : {}),
        ...(args.cursor ? { cursor: args.cursor } : {}),
        ...(args.limit ? { limit: args.limit } : {}),
      }),
  });
  const upvoteList = usePagedList<UpvoteListRow>({
    active: tab === "upvotes",
    query,
    scopeKey: "upvotes",
    refreshTick,
    isActive: (row) => row.status === "pending" || row.status === "processing",
    keyOf: (row) => row.id,
    fetchPage: (args) =>
      localUpvotes({
        ...(args.q ? { q: args.q } : {}),
        ...(args.cursor ? { cursor: args.cursor } : {}),
        ...(args.limit ? { limit: args.limit } : {}),
      }),
  });
  const listState = tab === "feedback" ? feedbackList.state : upvoteList.state;

  const loadDetail = useCallback(async () => {
    if (!selectedId) return;
    const token = ++detailSeq.current;
    setDetailLoading(true);
    try {
      if (tab === "feedback") {
        let ticket: FeedbackTicket | undefined;
        if (selectedId.startsWith("pending:")) {
          const messageId = selectedId.slice("pending:".length);
          ticket =
            ticketsRef.current.find((item) => item.id === selectedId) ??
            ticketsRef.current.find((item) => item.messageId === messageId);
        }
        if (!ticket) {
          try {
            ticket = await localFeedbackTicketDetail(selectedId);
          } catch (error) {
            // A just-submitted ticket has no server copy yet; keep its optimistic row readable.
            const fallback = ticketsRef.current.find((item) => item.id === selectedId);
            if (!fallback) throw error;
            ticket = fallback;
          }
        }
        if (token !== detailSeq.current) return;
        setDetail({ tab: "feedback", ticket });
      } else {
        const record = (await localUpvoteDetail(selectedId)) as UpvoteRecord & {
          botColor?: string;
        };
        if (token !== detailSeq.current) return;
        setDetail({ tab: "upvotes", record });
      }
      setDetailStale(false);
    } catch {
      if (token !== detailSeq.current) return;
      setDetailStale(true);
    } finally {
      if (token === detailSeq.current) setDetailLoading(false);
    }
  }, [selectedId, tab]);
  const loadDetailRef = useRef(loadDetail);
  loadDetailRef.current = loadDetail;

  // Opening a record starts from a clean detail; live updates refresh it without a flash.
  useEffect(() => {
    setConfirm(undefined);
    if (!selectedId) {
      detailSeq.current += 1;
      setDetail(undefined);
      setDetailStale(false);
      setDetailLoading(false);
      return;
    }
    setDetail(undefined);
    setDetailStale(false);
    setDetailLoading(true);
    void loadDetailRef.current();
  }, [selectedId, tab]);

  useEffect(() => {
    if (!selectedId || refreshTick === 0) return;
    void loadDetailRef.current();
  }, [refreshTick, selectedId, tab]);

  // A just-submitted ticket is optimistically `pending:<messageId>`; follow it to its saved id.
  useEffect(() => {
    if (tab !== "feedback" || !selectedId?.startsWith("pending:")) return;
    const messageId = selectedId.slice("pending:".length);
    const settled = tickets.find(
      (ticket) => ticket.messageId === messageId && !ticket.id.startsWith("pending:"),
    );
    if (settled) setSelectedId(settled.id);
  }, [tab, selectedId, tickets]);

  // While a record is still being worked on, poll its detail as a fallback under the SSE stream.
  const detailActive =
    detail?.tab === "feedback"
      ? detail.ticket.stage !== "closed"
      : detail?.tab === "upvotes"
        ? detail.record.status === "pending" || detail.record.status === "processing"
        : false;
  useEffect(() => {
    if (!selectedId || !detailActive) return;
    const refresh = window.setInterval(() => void loadDetailRef.current(), 1000);
    return () => window.clearInterval(refresh);
  }, [selectedId, detailActive]);

  useLocalInventoryUpdates(
    async (types) => {
      if (
        types.has("feedbackTickets.changed") ||
        types.has("upvotes.changed") ||
        types.has("journal.reset")
      ) {
        setRefreshTick((tick) => tick + 1);
        void pollFeedbackTickets(true);
        if (types.has("upvotes.changed") || types.has("journal.reset")) {
          void checkUpvoteCompletions();
        }
      }
    },
    ["feedbackTickets.changed", "upvotes.changed"],
  );

  useEffect(() => {
    setActiveExpanded(false);
  }, [query, tab]);

  // Detail opens at the top; going back restores where the reader was in the list.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (selectedId) {
      body.scrollTop = 0;
    } else if (restoreScrollRef.current !== null) {
      body.scrollTop = restoreScrollRef.current;
      restoreScrollRef.current = null;
    }
  }, [selectedId]);

  function openDetail(id: string) {
    navigatedRef.current = true;
    listScrollRef.current = bodyRef.current?.scrollTop ?? 0;
    setConfirm(undefined);
    setSelectedId(id);
  }

  function backToList() {
    navigatedRef.current = true;
    restoreScrollRef.current = listScrollRef.current;
    setConfirm(undefined);
    setSelectedId(undefined);
  }

  function switchTab(next: PanelTab) {
    if (next === tab) return;
    navigatedRef.current = true;
    setTab(next);
    setSelectedId(undefined);
    setSearchText("");
    setActiveExpanded(false);
    setConfirm(undefined);
    restoreScrollRef.current = 0;
  }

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
      setRefreshTick((tick) => tick + 1);
      void pollFeedbackTickets(true);
      if (action === "dismiss") {
        onClose();
        toast(t`已收起，记录可在「反馈记录」查看`);
      } else {
        void loadDetailRef.current();
      }
    } catch (error) {
      toast.error(errorMessage(error, t`操作失败`));
    } finally {
      setBusy(undefined);
    }
  }

  async function upvoteAct(id: string, action: "withdraw" | "retry") {
    setBusy(action);
    try {
      const result = await localUpvoteAction(id, action);
      if (action === "withdraw") {
        setConfirm(undefined);
        if (result.removed) {
          restoreScrollRef.current = listScrollRef.current;
          setSelectedId(undefined);
          toast.success(t`已移除这条记录`);
        } else {
          setDetail({
            tab: "upvotes",
            record: result.record as UpvoteRecord & { botColor?: string },
          });
          toast.success(t`已撤销：这条记录不再生效`);
        }
      } else {
        setDetail({
          tab: "upvotes",
          record: result.record as UpvoteRecord & { botColor?: string },
        });
      }
      setRefreshTick((tick) => tick + 1);
      void pollFeedbackTickets(true);
    } catch (error) {
      toast.error(errorMessage(error, t`操作失败`));
    } finally {
      setBusy(undefined);
    }
  }

  function renderListSections<T>(args: {
    state: PagedState<T>;
    timeOf: (item: T) => number;
    onMore: () => void;
    emptyTitle: ReactNode;
    emptyHint: ReactNode;
    renderActive: (item: T) => ReactNode;
    renderHistory: (item: T, group: DayGroup) => ReactNode;
  }): ReactNode {
    const { state } = args;
    if (state.active.length === 0 && state.history.length === 0) {
      return (
        <div className="space-y-1 py-6 text-center text-muted-foreground">
          <p>{query ? t`没有找到匹配的记录` : args.emptyTitle}</p>
          <p className="text-[11px]">{query ? t`换个词试试，或清空搜索` : args.emptyHint}</p>
        </div>
      );
    }
    const now = Date.now();
    const historyTotal = Math.max(0, state.counts.total - state.counts.active);
    const remaining = Math.max(0, historyTotal - state.history.length);
    const visibleActive = activeExpanded ? state.active : state.active.slice(0, 3);
    const groups = DAY_ORDER.map((group) => ({
      group,
      rows: state.history.filter((item) => dayGroup(args.timeOf(item), now) === group),
    })).filter((entry) => entry.rows.length > 0);
    return (
      <>
        {state.active.length > 0 ? (
          <>
            <div className="flex items-center gap-1.5 px-1.5 pb-1 pt-1.5 text-[11.5px] text-muted-foreground">
              <span>{t`处理中`}</span>
              <span className="rounded-full bg-blue-500/10 px-1.5 text-[11px] leading-relaxed text-blue-700 dark:text-blue-300">
                {state.active.length}
              </span>
            </div>
            {visibleActive.map((item) => args.renderActive(item))}
            {state.active.length > 3 ? (
              <button
                type="button"
                onClick={() => setActiveExpanded((value) => !value)}
                className="mx-auto mt-1 block rounded-md px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {activeExpanded ? t`收起处理中` : t`查看全部 ${state.active.length} 条处理中`}
              </button>
            ) : null}
          </>
        ) : null}
        {state.history.length > 0 ? (
          <>
            <div className="flex items-center gap-1.5 px-1.5 pb-1 pt-2 text-[11.5px] text-muted-foreground">
              <span>{t`历史记录`}</span>
              <span className="ml-auto text-[11px]">
                {query ? t`找到 ${historyTotal} 条` : t`共 ${historyTotal} 条`}
              </span>
            </div>
            {groups.map(({ group, rows }) => (
              <Fragment key={group}>
                <div className="px-1.5 pb-1 pt-2 text-[11px] text-muted-foreground/80">
                  {dayLabel(group)}
                </div>
                {rows.map((item) => args.renderHistory(item, group))}
              </Fragment>
            ))}
            {state.nextCursor ? (
              <button
                type="button"
                data-testid="feedback-load-more"
                disabled={state.loadingMore}
                onClick={args.onMore}
                className="mx-auto mt-2.5 block rounded-lg border border-border bg-background px-4 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
              >
                {remaining > 0 ? t`加载更多（还有 ${remaining} 条）` : t`加载更多`}
              </button>
            ) : null}
          </>
        ) : null}
      </>
    );
  }

  function renderFeedbackList(): ReactNode {
    return renderListSections<LocalFeedbackTicketRow>({
      state: feedbackList.state,
      timeOf: (row) => row.updatedAt,
      onMore: () => void feedbackList.loadMore(),
      emptyTitle: <Trans>还没有反馈记录</Trans>,
      emptyHint: <Trans>在任意回复下点踩，处理进度会显示在这里。</Trans>,
      renderActive: (row) => (
        <button
          key={row.id}
          type="button"
          data-testid="feedback-active-row"
          onClick={() => openDetail(row.id)}
          className="mb-1 flex w-full items-center gap-2 rounded-lg bg-muted/50 px-1.5 py-2 text-left text-[12.5px] transition-colors hover:bg-accent"
        >
          <ToneDot tone="info" pulse />
          <span className="max-w-[6.5rem] shrink-0 truncate font-semibold">
            {row.botName || t`这个 Bot`}
          </span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {feedbackRowSummary(row)}
          </span>
          <span className="shrink-0 whitespace-nowrap text-xs text-blue-700 dark:text-blue-300">
            {openStageText(row)} ›
          </span>
        </button>
      ),
      renderHistory: (row, group) => {
        const tone = outcomeTone(row.outcome);
        return (
          <button
            key={row.id}
            type="button"
            data-testid="feedback-row"
            onClick={() => openDetail(row.id)}
            className="flex w-full items-center gap-2 rounded-lg px-1.5 py-2 text-left text-[12.5px] transition-colors hover:bg-accent"
          >
            <ToneDot tone={tone} />
            <span className="max-w-[6.5rem] shrink-0 truncate font-semibold">
              {row.botName || t`这个 Bot`}
            </span>
            <RowPill tone={tone}>{outcomeText(row.outcome)}</RowPill>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {feedbackRowSummary(row)}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {listStamp(row.updatedAt, group)}
            </span>
          </button>
        );
      },
    });
  }

  function renderUpvoteList(): ReactNode {
    return renderListSections<UpvoteListRow>({
      state: upvoteList.state,
      timeOf: (row) => row.updatedAt,
      onMore: () => void upvoteList.loadMore(),
      emptyTitle: <Trans>还没有赞过的记录</Trans>,
      emptyHint: <Trans>在任意回复下点赞，它记住了什么会显示在这里。</Trans>,
      renderActive: (row) => (
        <button
          key={row.id}
          type="button"
          data-testid="upvote-active-row"
          onClick={() => openDetail(row.id)}
          className="mb-1 flex w-full items-center gap-2 rounded-lg bg-muted/50 px-1.5 py-2 text-left text-[12.5px] transition-colors hover:bg-accent"
        >
          <ToneDot tone="info" pulse />
          <span className="max-w-[6.5rem] shrink-0 truncate font-semibold">
            {row.botName || t`这个 Bot`}
          </span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {upvoteIntentText(row.intent)} · {row.intent === "method" ? t`整理成技能` : t`写入记忆`}
          </span>
          <span className="shrink-0 whitespace-nowrap text-xs text-blue-700 dark:text-blue-300">
            {t`正在整理…`} ›
          </span>
        </button>
      ),
      renderHistory: (row, group) => {
        const badge = upvoteBadge(row.status, row.intent);
        return (
          <button
            key={row.id}
            type="button"
            data-testid="upvote-row"
            onClick={() => openDetail(row.id)}
            className="flex w-full items-center gap-2 rounded-lg px-1.5 py-2 text-left text-[12.5px] transition-colors hover:bg-accent"
          >
            <ToneDot tone={upvoteDotTone(row.status, row.intent)} />
            <span className="max-w-[6.5rem] shrink-0 truncate font-semibold">
              {row.botName || t`这个 Bot`}
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">
              {upvoteIntentText(row.intent)}
            </span>
            <RowPill tone={badge.tone}>{badge.text}</RowPill>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {upvoteRowSummary(row)}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {listStamp(row.updatedAt, group)}
            </span>
          </button>
        );
      },
    });
  }

  function renderFeedbackDetail(ticket: FeedbackTicket): ReactNode {
    const ticketLetters = letters.filter((letter) => letter.ticketId === ticket.id);
    const undoCandidate = ticket.changes.some((change) => !change.undone);
    const outcomeMessage =
      ticket.stage === "closed"
        ? ticket.outcome === "resolved"
          ? ticket.delivery
          : ticket.notice
        : undefined;
    const steps = progressSteps();
    const currentStep = progressIndex(ticket);
    const waitingStale = Date.now() - ticket.updatedAt >= RESEND_AFTER_MS;
    const displayBotName = ticket.botName || t`这个 Bot`;
    const advice = outcomeAdvice(ticket);
    return (
      <>
        <div className="flex items-start gap-2">
          {ticket.botColor ? (
            <BotAvatar
              color={ticket.botColor}
              identity={ticket.botId}
              size={24}
              className="shrink-0"
            />
          ) : (
            <WorkflowBotDot name={displayBotName} />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium">{t`${displayBotName} 的回复被点踩`}</span>
              <TicketBadge ticket={ticket} />
            </div>
            {ticket.reasons.length > 0 ? (
              <div className="mt-1 text-muted-foreground">
                {ticket.reasons.map(feedbackReasonText).join("、")}
              </div>
            ) : null}
            {ticket.note ? (
              <p className="mt-1 whitespace-pre-wrap rounded-md bg-muted/60 px-2 py-1.5 text-foreground/90">
                {ticket.note}
              </p>
            ) : null}
            {ticket.noSecondReview ? (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t`本次没有第二人复核，由它本人核对改动。`}
              </p>
            ) : null}
          </div>
        </div>

        {ticket.stage === "closed" ? (
          outcomeMessage ? (
            <div
              className={`space-y-1.5 rounded-lg border p-3 ${
                ticket.outcome === "resolved"
                  ? "border-emerald-500/30 bg-emerald-500/5"
                  : "border-amber-500/30 bg-amber-500/5"
              }`}
            >
              <div className="font-medium">{outcomeText(ticket.outcome)}</div>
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
          ) : ticket.outcome === "withdrawn" ? (
            <div className="rounded-lg border border-border bg-muted/40 p-2.5 text-muted-foreground">
              {t`你撤回了这次点踩，处理已停止。`}
            </div>
          ) : null
        ) : ticket.stage === "delivering" ? (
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
                ticket.awaiting === "reviewer"
                  ? t`等待 ${ticket.adminBotName} 复核`
                  : ticket.stage === "discussion"
                    ? t`等待 ${displayBotName} 查证并提出方案`
                    : t`等待 ${displayBotName} 处理`
              }
              showNudge={Boolean(ticket.awaiting) && waitingStale}
              busy={busy !== undefined}
              onNudge={() => void act(ticket.id, "resend")}
            />
          </>
        )}

        <WorkflowLetters
          letters={ticketLetters}
          heading={t`Bot 与超级管理员的处理记录（${ticketLetters.length}）`}
          resetKey={ticket.id}
        />

        {ticket.changes.length > 0 ? (
          <section className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium text-muted-foreground">
                <Trans>改过的文件</Trans>
              </h3>
              {undoCandidate ? (
                confirm === "undo" ? (
                  <span className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy !== undefined}
                      onClick={() => {
                        setConfirm(undefined);
                        void act(ticket.id, "undo");
                      }}
                      className="min-h-8 rounded-md border border-destructive/40 px-2.5 text-[11px] font-medium text-destructive hover:bg-destructive/10 disabled:opacity-40 pointer-coarse:min-h-11"
                    >
                      <Trans>确认撤销</Trans>
                    </button>
                    <button
                      type="button"
                      disabled={busy !== undefined}
                      onClick={() => setConfirm(undefined)}
                      className="min-h-8 rounded-md px-2 text-[11px] text-muted-foreground hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
                    >
                      <Trans>取消</Trans>
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== undefined}
                    onClick={() => setConfirm("undo")}
                    className="min-h-8 rounded-md border border-border px-2.5 text-[11px] font-medium hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
                  >
                    <Trans>撤销这次修改</Trans>
                  </button>
                )
              ) : null}
            </div>
            {confirm === "undo" ? (
              <p className="text-[11px] text-muted-foreground">
                {t`撤销会把改过的文件恢复成修改前的内容，确定吗？`}
              </p>
            ) : null}
            <ul className="space-y-1">
              {ticket.changes.map((change) => {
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

        <WorkflowLog entries={ticket.log} resetKey={ticket.id} heading={<Trans>处理过程</Trans>} />
      </>
    );
  }

  function renderUpvoteDetail(record: UpvoteRecord & { botColor?: string }): ReactNode {
    const displayName = record.botName || t`这个 Bot`;
    const working = record.status === "pending" || record.status === "processing";
    const doneOutcome = record.status === "done" ? record.outcome : undefined;
    const hasFileHistory = record.changes.some((change) => change.before !== null);
    return (
      <>
        <div className="flex items-start gap-2">
          {record.botColor ? (
            <BotAvatar
              color={record.botColor}
              identity={record.botId}
              size={24}
              className="shrink-0"
            />
          ) : (
            <WorkflowBotDot name={displayName} />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span>
                <b className="font-semibold">{displayName}</b> {t`被你点赞`}
              </span>
              <RowPill tone="info">{upvoteIntentText(record.intent)}</RowPill>
              {working ? <RowPill tone="info">{t`正在整理…`}</RowPill> : null}
            </div>
          </div>
        </div>

        {record.messageText ? (
          <blockquote className="whitespace-pre-wrap break-words border-l-2 border-border bg-muted/30 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
            {record.messageText}
          </blockquote>
        ) : null}

        {record.note ? (
          <section className="space-y-1">
            <h3 className="text-[11.5px] text-muted-foreground">
              <Trans>你补充的话</Trans>
            </h3>
            <p className="whitespace-pre-wrap rounded-md bg-muted/60 px-2 py-1.5 text-foreground/90">
              {record.note}
            </p>
          </section>
        ) : null}

        {working ? (
          <>
            <div className="space-y-1 rounded-lg border border-border bg-muted/40 p-2.5">
              <div className="flex items-center gap-1.5 font-medium">
                <span
                  aria-hidden="true"
                  className="size-3 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground"
                />
                {t`正在整理…`}
              </div>
              <p className="text-muted-foreground">
                {record.intent === "method"
                  ? t`正在把这次的做法整理成技能（或合并进已有技能）。`
                  : t`正在把这一点写进它对你的了解 / 它的行为习惯。`}
              </p>
            </div>
            <p className="px-1 text-[11.5px] leading-relaxed text-muted-foreground/80">
              {t`正在后台悄悄整理，不用等在这里；完成后会有提示，也在这里更新。`}
            </p>
          </>
        ) : record.status === "failed" ? (
          <>
            <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
              <div className="font-medium">{t`未能整理`}</div>
              <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                {record.failure || t`这次没整理成功。`}
              </p>
              <p className="border-t border-foreground/10 pt-1.5 text-[11px] leading-relaxed text-foreground/75">
                {t`可以点「重试」再试一次，或之后重新点赞。`}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="upvote-retry"
                disabled={busy !== undefined}
                onClick={() => void upvoteAct(record.id, "retry")}
                className="min-h-9 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40 pointer-coarse:min-h-11"
              >
                <Trans>重试</Trans>
              </button>
            </div>
          </>
        ) : record.status === "withdrawn" ? (
          <>
            <div className="space-y-1 rounded-lg border border-border bg-muted/40 p-2.5 text-muted-foreground">
              <div className="font-medium text-foreground/80">{t`已撤销`}</div>
              <p>{t`这条技能 / 偏好不再生效，相关文件已恢复到记录前的内容。`}</p>
              {record.outcome?.summary ? (
                <p className="text-[11px]">{t`当时的记录：${record.outcome.summary}`}</p>
              ) : null}
            </div>
            <p className="px-1 text-[11.5px] leading-relaxed text-muted-foreground/80">
              {t`已撤销，这条技能 / 偏好不再生效。`}
            </p>
          </>
        ) : doneOutcome ? (
          <>
            {doneOutcome.kind === "skill" ? (
              <div className="space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
                <div className="font-medium">✓ {t`已记成技能`}</div>
                {doneOutcome.skillName ? (
                  <p>
                    {t`技能名：`}
                    <span className="font-medium">{doneOutcome.skillName}</span>
                  </p>
                ) : null}
                <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                  {doneOutcome.summary}
                </p>
                <p className="border-t border-foreground/10 pt-1.5 text-[11px] leading-relaxed text-foreground/75">
                  {t`以后：遇到类似的事会照着这样做。`}
                </p>
              </div>
            ) : (
              <div className="space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
                <div className="font-medium">✓ {t`已写入记忆`}</div>
                <p className="whitespace-pre-wrap leading-relaxed text-foreground/90">
                  {doneOutcome.summary}
                </p>
                <p className="border-t border-foreground/10 pt-1.5 text-[11px] leading-relaxed text-foreground/75">
                  {t`以后：它会这样对你，只影响你在这个 Bot 这里的体验。`}
                </p>
              </div>
            )}
            {confirm === "withdraw" ? (
              <div className="w-full rounded-lg border border-destructive/30 bg-destructive/5 p-2.5 text-[11.5px] leading-relaxed text-destructive">
                <p>{t`撤销后，这条技能 / 偏好将不再生效，相关文件会恢复到记录前的内容。`}</p>
                {hasFileHistory ? (
                  <p className="mt-1">{t`其中包含对已有文件的改动，恢复范围以最近一次留档为准。`}</p>
                ) : null}
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    data-testid="upvote-withdraw-confirm"
                    disabled={busy !== undefined}
                    onClick={() => void upvoteAct(record.id, "withdraw")}
                    className="min-h-8 rounded-md bg-destructive px-2.5 text-[11px] font-medium text-white hover:bg-destructive/90 disabled:opacity-40 pointer-coarse:min-h-11"
                  >
                    <Trans>确认撤销</Trans>
                  </button>
                  <button
                    type="button"
                    disabled={busy !== undefined}
                    onClick={() => setConfirm(undefined)}
                    className="min-h-8 rounded-md border border-border bg-background px-2.5 text-[11px] hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
                  >
                    <Trans>取消</Trans>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="upvote-withdraw"
                  disabled={busy !== undefined}
                  onClick={() => setConfirm("withdraw")}
                  className="min-h-9 rounded-lg border border-border px-3 text-xs hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
                >
                  <Trans>撤销</Trans>
                </button>
              </div>
            )}
          </>
        ) : record.status === "done" && record.intent === "praise" ? (
          <>
            <div className="space-y-1 rounded-lg border border-border bg-muted/40 p-2.5 text-muted-foreground">
              <div className="font-medium text-foreground/80">{t`纯赞赏 · 已记录`}</div>
              <p>{t`它知道了，没有改动任何文件。复盘时会把这类被夸的回答当作参考。`}</p>
            </div>
            {confirm === "remove" ? (
              <div className="w-full rounded-lg border border-destructive/30 bg-destructive/5 p-2.5 text-[11.5px] leading-relaxed text-destructive">
                <p>{t`移除这条记录后，就不会再出现在「赞过的」列表里。`}</p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    data-testid="upvote-remove-confirm"
                    disabled={busy !== undefined}
                    onClick={() => void upvoteAct(record.id, "withdraw")}
                    className="min-h-8 rounded-md bg-destructive px-2.5 text-[11px] font-medium text-white hover:bg-destructive/90 disabled:opacity-40 pointer-coarse:min-h-11"
                  >
                    <Trans>确认移除</Trans>
                  </button>
                  <button
                    type="button"
                    disabled={busy !== undefined}
                    onClick={() => setConfirm(undefined)}
                    className="min-h-8 rounded-md border border-border bg-background px-2.5 text-[11px] hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
                  >
                    <Trans>取消</Trans>
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="upvote-remove"
                  disabled={busy !== undefined}
                  onClick={() => setConfirm("remove")}
                  className="min-h-9 rounded-lg border border-border px-3 text-xs hover:bg-accent disabled:opacity-40 pointer-coarse:min-h-11"
                >
                  <Trans>移除记录</Trans>
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="space-y-1 rounded-lg border border-border bg-muted/40 p-2.5 text-muted-foreground">
            <div className="font-medium text-foreground/80">{t`已记录`}</div>
          </div>
        )}
      </>
    );
  }

  const subtitle = listState.loaded
    ? scope === "bot"
      ? t`这个 Bot · 共 ${listState.counts.total} 条`
      : t`全部 Bot · 共 ${listState.counts.total} 条`
    : scope === "bot"
      ? t`这个 Bot`
      : t`全部 Bot`;

  const toolbar = selectedId ? (
    <div className="border-b border-border px-3.5 py-2">
      <button
        type="button"
        data-testid="feedback-back"
        onClick={backToList}
        className="-ml-2 inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <span aria-hidden="true">←</span>
        {t`返回记录列表`}
      </button>
    </div>
  ) : (
    <div className="border-b border-border">
      <div role="tablist" aria-label={t`反馈记录分类`} className="flex gap-4 px-3.5">
        {(["feedback", "upvotes"] as const).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            data-testid={`feedback-tab-${key}`}
            aria-selected={tab === key}
            onClick={() => switchTab(key)}
            className={`-mb-px border-b-2 pb-1.5 text-xs transition-colors ${
              tab === key
                ? "border-foreground font-semibold text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {key === "feedback" ? <Trans>反馈处理</Trans> : <Trans>赞过的</Trans>}
          </button>
        ))}
      </div>
      <div className="px-3.5 pb-2 pt-2.5">
        <div className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-muted-foreground focus-within:border-foreground/30">
          <Search size={13} aria-hidden="true" />
          <input
            type="search"
            data-testid="feedback-search"
            value={searchText}
            aria-label={tab === "feedback" ? t`搜索反馈记录` : t`搜索赞过的记录`}
            placeholder={tab === "feedback" ? t`搜索 Bot、原因或说明…` : t`搜索 Bot、意图或结果…`}
            onChange={(event) => setSearchText(event.target.value)}
            className="w-full bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
      </div>
    </div>
  );

  let body: ReactNode;
  if (selectedId) {
    if (detail?.tab === "feedback") {
      body = renderFeedbackDetail(detail.ticket);
    } else if (detail?.tab === "upvotes") {
      body = renderUpvoteDetail(detail.record);
    } else {
      body = (
        <p role="status" className="py-8 text-center text-muted-foreground">
          {detailStale && !detailLoading ? t`暂时连不上，正在继续重试…` : t`正在加载…`}
        </p>
      );
    }
  } else if (!listState.loaded) {
    body = (
      <p role="status" className="py-8 text-center text-muted-foreground">
        {listState.stale ? t`暂时连不上，正在继续重试…` : t`正在加载反馈记录…`}
      </p>
    );
  } else {
    body = tab === "feedback" ? renderFeedbackList() : renderUpvoteList();
  }

  const dismissFooter =
    footer === "dismiss" && detail?.tab === "feedback" && detail.ticket.stage === "closed" ? (
      <button
        type="button"
        disabled={busy !== undefined}
        onClick={() => void act(detail.ticket.id, "dismiss")}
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
      subtitle={subtitle}
      loaded={listState.loaded || detail !== undefined}
      stale={view.stale || listState.stale || detailStale}
      toolbar={toolbar}
      footer={dismissFooter}
      onClose={onClose}
      bodyRef={bodyRef}
      bodyClassName={selectedId ? "space-y-3" : ""}
      bodyTestId="feedback-panel-body"
    >
      {body}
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
      if (types.has("upvotes.changed") || types.has("journal.reset")) {
        void checkUpvoteCompletions();
      }
    },
    ["feedbackTickets.changed", "upvotes.changed"],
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
              ariaLabel: foreignOwner ? t`${foreignOwner} 的反馈处理记录` : t`查看反馈处理进度`,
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
        scopeBotId={contextBotId}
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
