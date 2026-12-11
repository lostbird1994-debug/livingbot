import type { ThreadMessage } from "@livingbot/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

const { MessageHoverActions } = await import("./message-hover-actions");

const reply: ThreadMessage = {
  id: "reply-1",
  threadId: "thread-1",
  seq: 4,
  role: "bot",
  blocks: [{ kind: "text", text: "回答" }],
  runId: "run-1",
  createdAt: "2026-11-28T00:00:00.000Z",
};

function labels(html: string): string[] {
  return Array.from(html.matchAll(/aria-label="([^"]+)"/g)).map((match) => match[1]!);
}

function render(overrides: { canRetry?: boolean; onRetry?: boolean } = {}) {
  return renderToStaticMarkup(
    <MessageHoverActions
      message={reply}
      align="end"
      onReply={() => undefined}
      onMarkUnread={() => undefined}
      onFeedback={async () => true}
      turnId="question-1"
      canRetry={overrides.canRetry ?? false}
      onRetry={overrides.onRetry === false ? undefined : () => undefined}
    />,
  );
}

describe("MessageHoverActions", () => {
  it("puts copy first, then feedback, share, reply and more", () => {
    expect(labels(render())).toEqual([
      "Copy",
      "Helpful",
      "Not helpful",
      "Share",
      "Reply",
      "More",
    ]);
  });

  it("offers retry only when the turn can run again", () => {
    expect(labels(render({ canRetry: true }))).toEqual([
      "Copy",
      "Helpful",
      "Not helpful",
      "Retry",
      "Share",
      "Reply",
      "More",
    ]);
    // The flag alone is not enough: without a handler nothing can run again.
    expect(labels(render({ canRetry: true, onRetry: false }))).not.toContain("Retry");
  });
});
