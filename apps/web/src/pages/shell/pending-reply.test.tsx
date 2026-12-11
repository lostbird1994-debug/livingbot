import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PendingReply } from "./pending-reply";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

describe("the reply that has not started yet", () => {
  it("draws the bot's own head over three marks that move", () => {
    const html = renderToString(<PendingReply botId="bot-1" name="Captain" color="#14B8A6" />);

    expect(html).toContain('data-testid="pending-reply"');
    expect(html).toContain('data-testid="pending-reply-heading"');
    expect(html).toContain("Captain");
    expect(html).toContain("livingbot-organic-avatar");
    expect(html).toContain('role="status"');
    expect(html).toContain('data-testid="pending-reply-dots"');
    expect(html.match(/<span><\/span>/g)).toHaveLength(3);
  });

  it("says nothing on screen — the movement carries the meaning, the words are for screen readers", () => {
    const html = renderToString(<PendingReply botId="bot-1" name="Captain" color="#14B8A6" />);

    // The only place the words live is the accessible label; nothing is painted as text.
    expect(html).toContain('aria-label="Working…"');
    expect(html).not.toContain("text-shimmer");
    expect(html).not.toContain(">Working…<");
  });

  it("leaves a group's waiting line anonymous, because no member owns it yet", () => {
    const html = renderToString(<PendingReply />);

    expect(html).toContain('data-testid="pending-reply"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('data-testid="pending-reply-heading"');
    expect(html).not.toContain("livingbot-organic-avatar");
    expect(html).not.toContain("<img");
  });
});
