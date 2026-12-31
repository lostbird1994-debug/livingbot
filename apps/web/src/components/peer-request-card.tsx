import { ChatMarkdown } from "@livingbot/chat-ui/web";
import type { PeerLetter } from "../../../../packages/workbench/src/contracts";
import { ChevronDown, Mail, Send } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  getMotionArcLift,
  getMotionFlightMs,
  getMotionSoundEnabled,
  motionAllowed,
  useMotionPreference,
} from "../lib/motion-preference";
import { playPeerChime } from "../lib/motion-sound";
import { schedulePeerFlight } from "../lib/peer-flight-queue";
import { localCancelPeerLetter, localRetryPeerLetter } from "../lib/local-workbench";
import {
  PeerStatusBadge,
  peerStatusDetail,
  peerWaitingText,
  useWaitingClock,
} from "./peer-letters";

type FlightKind = "send" | "reply";

interface Flight {
  /** Changes every flight, so a reply gets a fresh element and restarts its animations. */
  seq: number;
  kind: FlightKind;
  x1: number;
  y1: number;
  cx: number;
  cy: number;
  x2: number;
  y2: number;
}

/** The row of the Bot a letter is addressed to, so the envelope knows where to land. */
function peerRosterRow(botId: string): HTMLElement | null {
  for (const row of document.querySelectorAll<HTMLElement>("[data-roster-row-id]")) {
    if (row.dataset.rosterRowKind === "bot" && row.dataset.rosterRowId === botId) return row;
  }
  for (const row of document.querySelectorAll<HTMLElement>("[data-roster-bot-id]")) {
    if (row.dataset.rosterBotId === botId) return row;
  }
  return null;
}

function centerOf(rect: DOMRect): { x: number; y: number } {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/**
 * One compact pill for one request between Bots: it starts as "已向 X 提问" and the
 * peer's answer opens in a panel underneath, so the room never shows a second card.
 */
export function PeerRequestCard({
  letter,
  onOpenThread,
}: {
  letter: PeerLetter;
  onOpenThread?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [acting, setActing] = useState<"cancel" | "retry" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const sentFlown = useRef(false);
  const lastStatus = useRef(letter.status);
  // A letter flies across the window from the pill to the peer's sidebar row, and its
  // answer flies the arc back. The pill glow stays while the envelope is in the air.
  const [flight, setFlight] = useState<Flight | null>(null);
  const motion = useMotionPreference();
  const mounted = useRef(true);
  const flightSeq = useRef(0);
  const cancellations = useRef<Array<() => void>>([]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const cancel of cancellations.current) cancel();
      cancellations.current = [];
    };
  }, []);

  const launch = useCallback(
    (kind: FlightKind) => {
      if (typeof window === "undefined" || !motionAllowed()) return;
      // Flights queue up: only one envelope crosses the window at a time.
      const cancel = schedulePeerFlight(async (cancelled) => {
        if (cancelled() || !mounted.current) return;
        const pill = buttonRef.current?.getBoundingClientRect();
        const row = peerRosterRow(letter.toBotId)?.getBoundingClientRect();
        if (!pill || !row || pill.width <= 0 || row.width <= 0) return;
        const pillPoint = centerOf(pill);
        const rowPoint = centerOf(row);
        const from = kind === "send" ? pillPoint : rowPoint;
        const to = kind === "send" ? rowPoint : pillPoint;
        const lift = getMotionArcLift(to.x - from.x);
        const seq = ++flightSeq.current;
        setFlight({
          seq,
          kind,
          x1: from.x,
          y1: from.y,
          cx: (from.x + to.x) / 2,
          cy: Math.max(24, Math.min(from.y, to.y) - lift),
          x2: to.x,
          y2: to.y,
        });
        if (getMotionSoundEnabled()) playPeerChime(kind);
        // Hold the runway until the envelope lands, with a short breath before the next one.
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, getMotionFlightMs(kind) + 120);
        });
        if (mounted.current && flightSeq.current === seq) setFlight(null);
      });
      cancellations.current.push(cancel);
    },
    [letter.toBotId],
  );

  useEffect(() => {
    if (sentFlown.current) return;
    // History reloads replay old letters; only a freshly written one takes off.
    const fresh = Date.now() - letter.createdAt < 8000;
    if (!fresh) return;
    if (letter.status === "sent") {
      sentFlown.current = true;
      const timer = window.setTimeout(() => launch("send"), 40);
      return () => window.clearTimeout(timer);
    }
    // A very quick reply can land before the first poll sees it waiting; still fly the
    // letter out and back so the exchange does not happen invisibly.
    if (letter.status === "answered") {
      sentFlown.current = true;
      const outbound = window.setTimeout(() => launch("send"), 40);
      const inbound = window.setTimeout(
        () => launch("reply"),
        40 + getMotionFlightMs("send") + 80,
      );
      return () => {
        window.clearTimeout(outbound);
        window.clearTimeout(inbound);
      };
    }
  }, [letter.status, letter.createdAt, launch]);

  useEffect(() => {
    const previous = lastStatus.current;
    lastStatus.current = letter.status;
    if (previous === "sent" && letter.status === "answered") {
      const timer = window.setTimeout(() => launch("reply"), 60);
      return () => window.clearTimeout(timer);
    }
  }, [letter.status, launch]);

  const bodyId = useId();
  const waiting = letter.status === "sent";
  const now = useWaitingClock(waiting);
  const waited = peerWaitingText(letter, now);
  const answered = letter.status === "answered";
  const answer = letter.answer?.text?.trim();
  const heading =
    letter.type === "question" ? `已向 ${letter.toBotName} 提问` : `已移交给 ${letter.toBotName}`;
  const act = async (kind: "cancel" | "retry") => {
    setActing(kind);
    setActionError(null);
    try {
      if (kind === "cancel") await localCancelPeerLetter(letter.id);
      else await localRetryPeerLetter(letter.id);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "操作没有完成，请重试");
    } finally {
      setActing(null);
    }
  };
  const path = flight
    ? `M ${flight.x1} ${flight.y1} Q ${flight.cx} ${flight.cy} ${flight.x2} ${flight.y2}`
    : "";
  const flightMs = flight ? getMotionFlightMs(flight.kind) : 0;

  return (
    <div className="mx-auto flex w-full max-w-[44rem] flex-col items-center px-1 py-1.5">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
        style={flight ? { animationDuration: `${flightMs}ms` } : undefined}
        className={`relative inline-flex max-w-full items-center gap-2 overflow-hidden rounded-full border border-border/70 bg-muted/70 py-[7px] pr-3 pl-2 text-[12.5px] leading-[1.45] text-muted-foreground shadow-[0_1px_1px_rgba(0,0,0,0.03)] transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          flight?.kind === "send"
            ? "peer-pill-send"
            : flight?.kind === "reply"
              ? "peer-pill-reply"
              : ""
        }`}
      >
        <span
          aria-hidden="true"
          className="grid size-[22px] shrink-0 place-items-center rounded-full bg-background text-primary shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
        >
          <Send className="size-3.5" strokeWidth={2} />
        </span>
        <span className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap">
          <span className="shrink-0 font-semibold text-foreground">{heading}</span>
          {letter.subject ? (
            <span className="truncate text-muted-foreground" title={letter.subject}>
              {letter.subject}
            </span>
          ) : null}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <PeerStatusBadge letter={letter} />
          <ChevronDown
            aria-hidden="true"
            className={`size-3.5 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
          />
        </span>
      </button>
      {open ? (
        <div
          id={bodyId}
          className="mt-3 w-full max-w-[35rem] rounded-[14px] border border-border/70 bg-card px-4 pt-4 pb-[17px] text-start text-card-foreground shadow-sm"
        >
          {letter.body ? (
            <section>
              <h3 className="text-[12px] font-medium text-muted-foreground">
                {letter.type === "question" ? "发出的问题" : "移交的内容"}
              </h3>
              <p className="mt-1 whitespace-pre-wrap text-[14px] leading-[1.65] text-foreground/90">
                {letter.body}
              </p>
            </section>
          ) : null}
          <section className={letter.body ? "mt-4" : undefined}>
            <h3 className="text-[12px] font-medium text-muted-foreground">
              {letter.toBotName} 的答复
            </h3>
            {answered && answer ? (
              <div className="mt-1.5 text-[14px] leading-[1.65] text-foreground">
                <ChatMarkdown>{answer}</ChatMarkdown>
              </div>
            ) : (
              <p className="mt-1 text-[14px] leading-[1.65] text-muted-foreground">
                {peerStatusDetail(letter, "sender")}
                {waiting && waited ? ` · ${waited}` : ""}
              </p>
            )}
            {actionError ? (
              <p role="alert" className="mt-2 text-[12px] text-destructive">
                {actionError}
              </p>
            ) : null}
            {waiting ? (
              <button
                type="button"
                disabled={acting !== null}
                onClick={() => void act("cancel")}
                className="mt-2.5 rounded-lg border border-border px-2.5 py-1 text-[12px] font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              >
                {acting === "cancel" ? "正在停止…" : "不等了"}
              </button>
            ) : letter.status === "failed" || (letter.status === "cancelled" && !letter.withdrawnAt) ? (
              <button
                type="button"
                disabled={acting !== null}
                onClick={() => void act("retry")}
                className="mt-2.5 rounded-lg border border-border px-2.5 py-1 text-[12px] font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              >
                {acting === "retry" ? "正在重发…" : "再问一次"}
              </button>
            ) : null}
          </section>
          {onOpenThread ? (
            <button
              type="button"
              onClick={onOpenThread}
              className="mt-3 rounded text-[12px] font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              查看往来记录
            </button>
          ) : null}
        </div>
      ) : null}
      {flight && typeof document !== "undefined"
        ? createPortal(
            <div
              key={flight.seq}
              aria-hidden="true"
              data-peer-flight={flight.kind}
              className={`peer-flight peer-flight-${flight.kind}`}
              style={{ "--peer-flight-duration": `${flightMs}ms` } as CSSProperties}
            >
              {motion.trail ? (
                <svg className="peer-flight-svg">
                  <path className="peer-flight-trail" d={path} pathLength={1} fill="none" />
                </svg>
              ) : null}
              <span
                className="peer-flight-icon"
                style={{
                  offsetPath: `path("${path}")`,
                  offsetRotate: "0deg",
                }}
              >
                <Mail className="peer-flight-mail" strokeWidth={2.2} />
              </span>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
