import { ChatMarkdown } from "@livingbot/chat-ui/web";
import type { PeerLetter } from "../../../../packages/workbench/src/contracts";
import { ChevronDown, Inbox, MessageCircle, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  localConnected,
  localPeerLetters,
  localRpc,
  openLocalThreadEvents,
} from "../lib/local-workbench";

/**
 * Bot-to-Bot letters keep talking while a turn runs, so the view follows the local event
 * journal instead of waiting for a poll tick: a fresh letter (and every status change) shows
 * up as soon as the backend writes it. One shared feed serves every reader on the page.
 * Nothing here writes the letters themselves: cancel/retry live on the request card.
 */
const peerLetterListeners = new Set<(letters: PeerLetter[]) => void>();
let peerLetterCache: PeerLetter[] = [];
let peerLetterFeed: AbortController | null = null;
let peerLetterFeedUsers = 0;

function publishPeerLetters(next: PeerLetter[]): void {
  peerLetterCache = next;
  for (const listener of peerLetterListeners) listener(next);
}

function mergePeerLetter(letter: PeerLetter): void {
  const index = peerLetterCache.findIndex((item) => item.id === letter.id);
  if (index === -1) {
    publishPeerLetters([...peerLetterCache, letter]);
    return;
  }
  if (peerLetterCache[index] === letter) return;
  const next = [...peerLetterCache];
  next[index] = letter;
  publishPeerLetters(next);
}

async function refreshPeerLetters(): Promise<void> {
  if (!localConnected()) return;
  try {
    publishPeerLetters(await localPeerLetters());
  } catch {
    // A transient service gap keeps the last known view; the journal reconnects.
  }
}

// The journal is the app's realtime channel; reconnects replay from the last cursor and a
// reset asks for one full read, so no timer is needed to keep letters fresh.
async function runPeerLetterFeed(signal: AbortSignal): Promise<void> {
  let after = 0;
  try {
    const head = (await localRpc("events.head", {})) as { cursor?: number } | undefined;
    if (typeof head?.cursor === "number") after = head.cursor;
  } catch {
    // Fall through: starting from zero only replays old events, which merge harmlessly.
  }
  await refreshPeerLetters();
  let backoff = 500;
  while (!signal.aborted) {
    try {
      for await (const event of openLocalThreadEvents(signal, after)) {
        if (event.type === "heartbeat") continue;
        if (event.cursor > after) after = event.cursor;
        if (event.type === "journal.reset") {
          await refreshPeerLetters();
          backoff = 500;
          continue;
        }
        if (event.type !== "peerLetters.changed") continue;
        const data = event.data as Partial<PeerLetter> | undefined;
        if (
          data &&
          typeof data.id === "string" &&
          typeof data.status === "string" &&
          typeof data.fromBotId === "string" &&
          typeof data.toBotId === "string"
        ) {
          mergePeerLetter(data as PeerLetter);
          backoff = 500;
        } else {
          await refreshPeerLetters();
        }
      }
    } catch {
      // Connection dropped; wait and reconnect below.
    }
    if (signal.aborted) break;
    await new Promise<void>((resolve) => window.setTimeout(resolve, backoff));
    backoff = Math.min(backoff * 2, 5000);
    if (!signal.aborted) await refreshPeerLetters();
  }
}

function ensurePeerLetterFeed(): void {
  if (peerLetterFeed) return;
  const controller = new AbortController();
  peerLetterFeed = controller;
  void runPeerLetterFeed(controller.signal).finally(() => {
    if (peerLetterFeed === controller) peerLetterFeed = null;
  });
}

export function usePeerLetters(): PeerLetter[] {
  const [letters, setLetters] = useState<PeerLetter[]>(peerLetterCache);
  useEffect(() => {
    if (!localConnected()) return;
    peerLetterListeners.add(setLetters);
    peerLetterFeedUsers += 1;
    setLetters(peerLetterCache);
    ensurePeerLetterFeed();
    return () => {
      peerLetterListeners.delete(setLetters);
      peerLetterFeedUsers -= 1;
      if (peerLetterFeedUsers === 0) {
        peerLetterFeed?.abort();
        peerLetterFeed = null;
      }
    };
  }, []);
  return letters;
}

export type PeerPerspective = "sender" | "receiver";

export function peerTypeLabel(type: PeerLetter["type"]): string {
  return type === "question" ? "提问" : "移交";
}

export function peerStatusLabel(letter: PeerLetter, perspective: PeerPerspective = "sender"): string {
  if (letter.status === "answered") return "已答复";
  if (letter.status === "failed") return "未答复";
  if (letter.status === "cancelled") return letter.withdrawnAt ? "已撤回" : "已取消";
  if (letter.processingAt !== undefined) {
    return perspective === "sender" ? "对方处理中" : "处理中";
  }
  return perspective === "sender" ? "等待答复" : "排队中";
}

/** One line under the status explaining what is happening or why nothing came back. */
export function peerStatusDetail(
  letter: PeerLetter,
  perspective: PeerPerspective = "sender",
): string {
  const peer = perspective === "sender" ? letter.toBotName : letter.fromBotName;
  if (letter.status === "sent") {
    if (letter.processingAt !== undefined) {
      return perspective === "sender"
        ? `${peer} 还在处理，回信会自动出现在这里。`
        : `${peer} 的${peerTypeLabel(letter.type)}正在处理，答复会自动回给对方。`;
    }
    return perspective === "sender"
      ? `${peer} 还没开始处理，信已经送到，正在排队。`
      : `已收到 ${peer} 的${peerTypeLabel(letter.type)}，还在排队，开始处理后会显示在这里。`;
  }
  if (letter.status === "cancelled") {
    if (letter.withdrawnAt) return "你已经撤回这次提问，不再等待答复。";
    return `${peer} 的那一轮被取消了，没有留下答复。`;
  }
  if (letter.status === "failed") {
    const reason = letter.failure ? `（${letter.failure}）` : "";
    return perspective === "sender"
      ? `${peer} 没有给出答复${reason}。`
      : `这一轮没有完成，没有生成答复${reason}。`;
  }
  return "";
}

/** Destructive feedback: a failed letter must not look like a neutral "cancelled" one. */
export function peerStatusTone(letter: PeerLetter): string {
  if (letter.status === "answered") return "bg-success/12 text-success";
  if (letter.status === "sent") return "bg-warning/12 text-warning";
  if (letter.status === "failed") return "bg-destructive/10 text-destructive";
  return "bg-muted text-muted-foreground";
}

/** How long the sender has been waiting, refreshed by callers that tick while waiting. */
export function peerWaitingText(letter: PeerLetter, now = Date.now()): string | undefined {
  if (letter.status !== "sent") return undefined;
  const minutes = Math.floor(Math.max(0, now - letter.createdAt) / 60_000);
  return minutes < 1 ? "刚发出不到 1 分钟" : `已等待 ${minutes} 分钟`;
}

export function useWaitingClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

export function PeerStatusBadge({
  letter,
  perspective = "sender",
}: {
  letter: PeerLetter;
  perspective?: PeerPerspective;
}) {
  const waiting = letter.status === "sent";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-1.5 py-[3px] text-[11px] leading-none whitespace-nowrap ${peerStatusTone(letter)}`}
    >
      {waiting ? (
        <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-current opacity-60" />
      ) : null}
      {peerStatusLabel(letter, perspective)}
    </span>
  );
}

export function peerStatusLine(letter: PeerLetter): string {
  if (letter.status === "answered") return `${letter.fromBotName} 已收到 ${letter.toBotName} 的回复`;
  if (letter.status === "cancelled" && letter.withdrawnAt) {
    return `${letter.fromBotName} 撤回了对 ${letter.toBotName} 的${peerTypeLabel(letter.type)}`;
  }
  if (letter.status === "failed" || letter.status === "cancelled") {
    return `${letter.toBotName} 没有给出答复`;
  }
  return `${letter.fromBotName} 向 ${letter.toBotName} ${peerTypeLabel(letter.type)}`;
}

/** Resolves the letter a rendered peer line/answer message stands for. */
export function peerLetterForMessage(
  letters: readonly PeerLetter[],
  messageId: string,
): PeerLetter | undefined {
  if (messageId.startsWith("peer-answer:")) {
    const id = messageId.slice("peer-answer:".length);
    return letters.find((letter) => letter.id === id);
  }
  if (messageId.startsWith("peer-line:")) {
    const rest = messageId.slice("peer-line:".length);
    const cut = rest.lastIndexOf(":");
    const id = cut === -1 ? rest : rest.slice(0, cut);
    return letters.find((letter) => letter.id === id);
  }
  return undefined;
}

/** What the sidebar shows while a Bot is waiting on a peer, or undefined when idle. */
export function peerRosterStatus(
  letters: readonly PeerLetter[],
  kind: "bot" | "group",
  id: string,
): string | undefined {
  const active = letters
    .filter((letter) => letter.status === "sent")
    .sort((a, b) => b.createdAt - a.createdAt);
  if (kind === "bot") {
    const letter = active.find((item) => item.fromBotId === id);
    if (!letter) return undefined;
    return letter.type === "question"
      ? `正在向 ${letter.toBotName} 提问`
      : `已移交给 ${letter.toBotName}`;
  }
  const letter = active.find((item) => item.roomId === id);
  if (!letter) return undefined;
  return letter.type === "question"
    ? `正在向 ${letter.toBotName} 提问`
    : `${letter.fromBotName} 已移交给 ${letter.toBotName}`;
}

export type PeerActivity = { direction: "out" | "in"; text: string };

/**
 * A chat row's live Bot-to-Bot status from that chat's own side: sending ("out") or
 * receiving ("in") a letter. The newest active letter wins when both happen at once.
 */
export function peerActivity(
  letters: readonly PeerLetter[],
  kind: "bot" | "group",
  id: string,
): PeerActivity | undefined {
  const active = letters
    .filter((letter) => letter.status === "sent")
    .sort((a, b) => b.createdAt - a.createdAt);
  if (kind === "bot") {
    const latest = active.find((letter) => letter.fromBotId === id || letter.toBotId === id);
    if (!latest) return undefined;
    if (latest.toBotId === id) {
      return {
        direction: "in",
        text:
          latest.type === "question"
            ? `正在回答 ${latest.fromBotName} 的提问`
            : `正在接手 ${latest.fromBotName} 的移交`,
      };
    }
    return {
      direction: "out",
      text:
        latest.type === "question"
          ? `正在向 ${latest.toBotName} 提问`
          : `已移交给 ${latest.toBotName}`,
    };
  }
  const letter = active.find((item) => item.roomId === id);
  if (!letter) return undefined;
  return {
    direction: "out",
    text:
      letter.type === "question"
        ? `正在向 ${letter.toBotName} 提问`
        : `${letter.fromBotName} 已移交给 ${letter.toBotName}`,
  };
}

function peerTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "";
  }
}

/** Centered gray line in the room: "A 向 B 提问 / 移交", "A 已收到 B 的回复". */
export function PeerRequestLine({
  text,
  onOpen,
}: {
  text: string;
  onOpen?: () => void;
}) {
  return (
    <div className="flex justify-center px-4 py-1.5 text-xs text-muted-foreground">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          title="查看往来记录"
          className="inline-flex max-w-[80%] items-center gap-1 rounded text-center underline decoration-dotted underline-offset-2 hover:text-foreground hover:decoration-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MessageCircle aria-hidden="true" className="size-3 shrink-0" />
          <span>{text}</span>
        </button>
      ) : (
        <span className="max-w-[80%] text-center">{text}</span>
      )}
    </div>
  );
}

/**
 * One letter the receiver's own chat shows: who asked, what, and where it stands.
 * Open by default while it still needs an answer; folded once it is settled.
 */
function PeerInboxCard({
  letter,
  onOpenThread,
}: {
  letter: PeerLetter;
  onOpenThread?: () => void;
}) {
  const waiting = letter.status === "sent";
  const [open, setOpen] = useState(waiting);
  const bodyId = useId();
  const now = useWaitingClock(waiting);
  const answer = letter.answer?.text?.trim();
  const waited = peerWaitingText(letter, now);
  return (
    <article className="rounded-[14px] border border-border/70 bg-card text-card-foreground shadow-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-2 text-start text-[12.5px] leading-[1.45] text-muted-foreground hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className="grid size-[22px] shrink-0 place-items-center rounded-full bg-muted text-primary"
        >
          <Inbox className="size-3.5" strokeWidth={2} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5 whitespace-nowrap">
          <span className="shrink-0 font-semibold text-foreground">
            {letter.fromBotName} 的{peerTypeLabel(letter.type)}
          </span>
          {letter.subject ? (
            <span className="truncate" title={letter.subject}>
              {letter.subject}
            </span>
          ) : null}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <PeerStatusBadge letter={letter} perspective="receiver" />
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
          />
        </span>
      </button>
      {open ? (
        <div id={bodyId} className="border-t border-border/70 px-3.5 pt-3 pb-3.5 text-start">
          {letter.body ? (
            <p className="whitespace-pre-wrap text-[14px] leading-[1.65] text-foreground/90">
              {letter.body}
            </p>
          ) : null}
          {letter.status === "answered" && answer ? (
            <div className="mt-3">
              <h3 className="text-[12px] font-medium text-muted-foreground">你的答复</h3>
              <div className="mt-1 text-[14px] leading-[1.65]">
                <ChatMarkdown>{answer}</ChatMarkdown>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-[13px] leading-[1.6] text-muted-foreground">
              {peerStatusDetail(letter, "receiver")}
              {waiting && waited ? ` · ${waited}` : ""}
            </p>
          )}
          <div className="mt-2 flex items-center gap-3 text-[11px] text-muted-foreground">
            <span>{peerTime(letter.createdAt)}</span>
            {onOpenThread ? (
              <button
                type="button"
                onClick={onOpenThread}
                className="rounded font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                查看往来记录
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}

/** The receiver's letters in its own chat: one card per letter, newest at the bottom. */
export function PeerInboxCards({
  letters,
  onOpenThread,
}: {
  letters: readonly PeerLetter[];
  onOpenThread?: (rootRequestId: string) => void;
}) {
  const visible = useMemo(
    () =>
      [...letters]
        .filter((letter) => letter.source === "tool")
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-12),
    [letters],
  );
  if (!visible.length) return null;
  return (
    <div className="mx-auto w-full max-w-[44rem] space-y-2 px-1 py-2" data-testid="peer-inbox">
      {visible.map((letter) => (
        <PeerInboxCard
          key={letter.id}
          letter={letter}
          onOpenThread={onOpenThread ? () => onOpenThread(letter.rootRequestId) : undefined}
        />
      ))}
    </div>
  );
}

/** Read-only view of the letters exchanged for one request. */
export function PeerThreadDialog({
  letters,
  onClose,
}: {
  letters: readonly PeerLetter[];
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [onClose]);
  const sorted = [...letters].sort((a, b) => a.createdAt - b.createdAt);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Bot 之间的往来"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-background text-foreground shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold">Bot 之间的往来</h2>
          <button
            ref={closeRef}
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {sorted.length === 0 ? (
            <p className="text-center text-xs text-muted-foreground">还没有往来记录</p>
          ) : (
            sorted.map((letter) => (
              <article key={letter.id} className="rounded-xl border border-border bg-card p-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">
                    {letter.fromBotName}
                    <span className="text-muted-foreground"> → </span>
                    {letter.toBotName}
                  </span>
                  <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {peerTypeLabel(letter.type)}
                  </span>
                  <span className="ms-auto text-[10px] text-muted-foreground">
                    {peerStatusLabel(letter)}
                  </span>
                </div>
                {letter.subject ? (
                  <div className="mt-1.5 font-medium">主题：{letter.subject}</div>
                ) : null}
                {letter.body ? (
                  <p className="mt-1 whitespace-pre-wrap text-foreground/90">{letter.body}</p>
                ) : null}
                {letter.answer ? (
                  <div className="mt-2 rounded-lg bg-muted/60 px-2.5 py-2">
                    <div className="mb-0.5 text-[10px] font-medium text-muted-foreground">
                      {letter.toBotName} 的答复 · {peerTime(letter.answer.answeredAt)}
                    </div>
                    <p className="whitespace-pre-wrap">{letter.answer.text}</p>
                  </div>
                ) : null}
                <div className="mt-2 flex items-center gap-2 text-[10px] text-muted-foreground">
                  <span>{peerTime(letter.createdAt)}</span>
                </div>
              </article>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
