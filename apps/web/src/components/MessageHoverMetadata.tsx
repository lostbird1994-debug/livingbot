import type { ReactNode } from "react";

/**
 * The rail's own height, reserved whether or not it has buttons. A row must keep the same
 * height before and after its message lands, so arriving actions never shove the bubble.
 */
const RAIL_HEIGHT = "min-h-11 [@media(hover:hover)_and_(pointer:fine)]:min-h-7";

export function MessageHoverMetadata({
  align,
  pinned = false,
  reserved = false,
  children,
}: {
  /** The bubble edge the rail hugs: the bot bubble's start, the user bubble's end. */
  align: "start" | "end";
  pinned?: boolean;
  /** A live message keeps the rail's space but never offers it. */
  reserved?: boolean;
  children?: ReactNode;
}) {
  // The rail always sits in flow under the bubble, so it never eats the bubble's width.
  // Touch keeps it shown; a hovering pointer reveals it on demand.
  const reveal = reserved
    ? "pointer-events-none opacity-0"
    : pinned
      ? "pointer-events-auto opacity-100"
      : "pointer-events-auto opacity-100 [@media(hover:hover)_and_(pointer:fine)]:pointer-events-none [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/message:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:group-hover/message:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:focus-within:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:focus-within:opacity-100";

  return (
    <div
      data-testid="message-hover-rail"
      // `invisible` rather than `hidden`: a streaming reply takes the rail away without
      // collapsing its space and shifting what the reader is looking at.
      className={`relative mt-2 flex w-full items-center transition-opacity ${RAIL_HEIGHT} group-has-[.rk-chat-markdown-streaming]/message:invisible ${
        align === "end" ? "justify-end" : "justify-start"
      } ${reveal}`}
    >
      {children}
    </div>
  );
}
