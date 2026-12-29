import type { PeerLetter } from "../../../../packages/workbench/src/contracts";
import { useEffect, useMemo, useState } from "react";
import { localConnected, localPeerLetters } from "../lib/local-workbench";

/**
 * Bot-to-Bot letters keep talking while a turn runs, so the view refreshes on a short clock
 * instead of waiting for a snapshot push. One shared poll feeds every reader on the page:
 * a fresh letter has to show up while it is still waiting, not after its answer landed.
 * Nothing here writes: the letters are read-only.
 */
const peerLetterListeners = new Set<(letters: PeerLetter[]) => void>();
let peerLetterCache: PeerLetter[] = [];
let peerLetterTimer: number | null = null;
let peerLetterInFlight = false;

async function pollPeerLetters(): Promise<void> {
  if (peerLetterInFlight || !localConnected()) return;
  peerLetterInFlight = true;
  try {
    const next = await localPeerLetters();
    peerLetterCache = next;
    for (const listener of peerLetterListeners) listener(next);
  } catch {
    // A transient service gap keeps the last known view; the next tick retries.
  } finally {
    peerLetterInFlight = false;
  }
}

export function usePeerLetters(pollMs = 1000): PeerLetter[] {
  const [letters, setLetters] = useState<PeerLetter[]>(peerLetterCache);
  useEffect(() => {
    if (!localConnected()) return;
    peerLetterListeners.add(setLetters);
    setLetters(peerLetterCache);
    if (peerLetterTimer === null) {
      void pollPeerLetters();
      peerLetterTimer = window.setInterval(() => void pollPeerLetters(), pollMs);
    }
    return () => {
      peerLetterListeners.delete(setLetters);
      if (peerLetterListeners.size === 0 && peerLetterTimer !== null) {
        window.clearInterval(peerLetterTimer);
        peerLetterTimer = null;
      }
    };
  }, [pollMs]);
  return letters;
}

export function peerTypeLabel(type: PeerLetter["type"]): string {
  return type === "question" ? "提问" : "移交";
}

export function peerStatusLabel(letter: PeerLetter): string {
  if (letter.status === "answered") return "已答复";
  if (letter.status === "failed") return "未答复";
  if (letter.status === "cancelled") return "已取消";
  return "等待答复";
}

export function peerStatusLine(letter: PeerLetter): string {
  if (letter.status === "answered") return `${letter.fromBotName} 已读 ${letter.toBotName} 的回复`;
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

function PeerDot({ label, tone = "muted" }: { label: string; tone?: "muted" | "strong" }) {
  return (
    <span
      aria-hidden="true"
      className={`grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${
        tone === "strong" ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"
      }`}
    >
      {label.slice(0, 1) || "?"}
    </span>
  );
}

function peerTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return "";
  }
}

/** Centered gray line in the room: "A 向 B 提问 / 移交", "A 已读 B 的回复". */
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
          className="max-w-[80%] rounded text-center underline-offset-2 hover:text-foreground hover:underline"
        >
          {text}
        </button>
      ) : (
        <span className="max-w-[80%] text-center">{text}</span>
      )}
    </div>
  );
}

/** The receiver's letters in its own chat, folded per sender when more than one arrived. */
export function PeerInboxCards({ letters }: { letters: readonly PeerLetter[] }) {
  const groups = useMemo(() => {
    const bySender = new Map<string, PeerLetter[]>();
    for (const letter of [...letters].sort((a, b) => a.createdAt - b.createdAt)) {
      const key = letter.fromBotId;
      bySender.set(key, [...(bySender.get(key) ?? []), letter]);
    }
    return [...bySender.values()];
  }, [letters]);
  if (!groups.length) return null;
  return (
    <div className="mx-auto mb-3 w-full max-w-[42rem] space-y-2 px-1">
      {groups.map((group) => {
        const first = group[0]!;
        const title =
          group.length > 1
            ? `${group.length} 封来自 ${first.fromBotName} 的信`
            : `来自 ${first.fromBotName} 的${peerTypeLabel(first.type)}：${first.subject || "（无主题）"}`;
        return (
          <details
            key={first.fromBotId}
            open={group.length === 1}
            className="rounded-xl border border-border bg-card text-xs text-card-foreground shadow-sm"
          >
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
              <PeerDot label={first.fromBotName} />
              <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
              <span className="text-[10px] text-muted-foreground">{peerTime(first.createdAt)}</span>
            </summary>
            <div className="space-y-2 border-t border-border px-3 py-2">
              {group.map((letter) => (
                <article key={letter.id} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {peerTypeLabel(letter.type)}
                    </span>
                    <span className="font-medium">{letter.subject || "（无主题）"}</span>
                    <span className="ms-auto text-[10px] text-muted-foreground">
                      {peerStatusLabel(letter)}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-foreground/90">{letter.body}</p>
                  {letter.answer ? (
                    <div className="mt-1 rounded-lg bg-muted/60 px-2.5 py-2">
                      <div className="mb-0.5 text-[10px] font-medium text-muted-foreground">
                        {letter.toBotName} 的答复
                      </div>
                      <p className="whitespace-pre-wrap">{letter.answer.text}</p>
                    </div>
                  ) : null}
                  <div className="text-[10px] text-muted-foreground">{peerTime(letter.createdAt)}</div>
                </article>
              ))}
            </div>
          </details>
        );
      })}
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
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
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
        className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-background text-foreground shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold">Bot 之间的往来</h2>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            ×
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
