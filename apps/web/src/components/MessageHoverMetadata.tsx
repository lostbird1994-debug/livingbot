import type { ReactNode } from "react";

export function MessageHoverMetadata({
  align,
  pinned = false,
  children,
}: {
  /** The bubble edge the rail hugs: the bot bubble's start, the user bubble's end. */
  align: "start" | "end";
  pinned?: boolean;
  children: ReactNode;
}) {
  // The rail always sits in flow under the bubble, so it never eats the bubble's width.
  // Touch keeps it shown; a hovering pointer reveals it on demand.
  const reveal = pinned
    ? "pointer-events-auto opacity-100"
    : "pointer-events-auto opacity-100 [@media(hover:hover)_and_(pointer:fine)]:pointer-events-none [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/message:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:group-hover/message:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:focus-within:pointer-events-auto [@media(hover:hover)_and_(pointer:fine)]:focus-within:opacity-100";

  return (
    <div
      data-testid="message-hover-rail"
      className={`relative mt-2 flex w-full items-center transition-opacity group-has-[.rk-chat-markdown-streaming]/message:hidden ${
        align === "end" ? "justify-end" : "justify-start"
      } ${reveal}`}
    >
      {children}
    </div>
  );
}
