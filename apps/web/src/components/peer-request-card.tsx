import { ChatMarkdown } from "@livingbot/chat-ui/web";
import type { PeerLetter } from "../../../../packages/workbench/src/contracts";
import { ChevronDown, Send } from "lucide-react";
import { useId, useState } from "react";
import { peerStatusLabel } from "./peer-letters";

function statusPill(letter: PeerLetter): string {
  if (letter.status === "answered") return "bg-success/12 text-success";
  if (letter.status === "sent") return "bg-warning/12 text-warning";
  return "bg-muted text-muted-foreground";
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
  const bodyId = useId();
  const waiting = letter.status === "sent";
  const answered = letter.status === "answered";
  const answer = letter.answer?.text?.trim();
  const heading =
    letter.type === "question" ? `已向 ${letter.toBotName} 提问` : `已移交给 ${letter.toBotName}`;

  return (
    <div className="mx-auto flex w-full max-w-[44rem] flex-col items-center px-1 py-1.5">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex max-w-full items-center gap-2 rounded-full border border-border/70 bg-muted/70 py-[7px] pr-3 pl-2 text-[12.5px] leading-[1.45] text-muted-foreground shadow-[0_1px_1px_rgba(0,0,0,0.03)] transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
          <span
            className={`inline-flex items-center gap-1 rounded-full px-1.5 py-[3px] text-[11px] leading-none whitespace-nowrap ${statusPill(letter)}`}
          >
            {waiting ? (
              <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-warning/70" />
            ) : null}
            {peerStatusLabel(letter)}
          </span>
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
            ) : waiting ? (
              <p className="mt-1 text-[14px] leading-[1.65] text-muted-foreground">
                {letter.toBotName} 还在处理，回信会自动出现在这里。
              </p>
            ) : (
              <p className="mt-1 text-[14px] leading-[1.65] text-muted-foreground">
                {letter.status === "cancelled"
                  ? `${letter.toBotName} 的那一轮被取消了，没有留下答复。`
                  : `${letter.toBotName} 没有给出答复。`}
              </p>
            )}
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
    </div>
  );
}
