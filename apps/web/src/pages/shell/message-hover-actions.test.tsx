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
      onFeedback={async () => true}
      turnId="question-1"
      canRetry={overrides.canRetry ?? false}
      onRetry={overrides.onRetry === false ? undefined : () => undefined}
    />,
  );
}

describe("MessageHoverActions", () => {
  it("puts copy first, then feedback, share, reply and the id menu", () => {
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

describe("MessageHoverActions on a question", () => {
  const question: ThreadMessage = {
    id: "question-1",
    threadId: "thread-1",
    seq: 3,
    role: "user",
    blocks: [{ kind: "text", text: "帮我算一下这个报价" }],
    createdAt: "2026-11-28T03:05:00.000Z",
  };

  function renderQuestion(onEdit?: (message: ThreadMessage) => void) {
    return renderToStaticMarkup(
      <MessageHoverActions
        message={question}
        align="end"
        onReply={() => undefined}
        onFeedback={async () => true}
        onEdit={onEdit}
      />,
    );
  }

  it("keeps only copy and edit beside the time, with no share or reply", () => {
    const html = renderQuestion(() => undefined);
    expect(labels(html)).toEqual(["Copy", "Edit"]);
    expect(html).toContain("<time");
    expect(html).not.toContain("Share");
    expect(html).not.toContain("More");
  });

  it("hides edit when nothing can rewrite the question", () => {
    expect(labels(renderQuestion())).toEqual(["Copy"]);
  });
});

describe("MessageHoverActions on a live reply", () => {
  function renderLive(overrides: { active?: boolean; id?: string } = {}) {
    return renderToStaticMarkup(
      <MessageHoverActions
        message={{ ...reply, id: overrides.id ?? reply.id }}
        active={overrides.active ?? true}
        align="start"
        onReply={() => undefined}
        onFeedback={async () => true}
      />,
    );
  }

  it("keeps the rail's space while a streaming reply has no actions to offer", () => {
    for (const html of [renderLive(), renderLive({ active: false, id: "progress:1" })]) {
      expect(html).toContain('data-testid="message-hover-rail"');
      expect(html).toContain("min-h-11");
      expect(labels(html)).toEqual([]);
    }
  });
});
