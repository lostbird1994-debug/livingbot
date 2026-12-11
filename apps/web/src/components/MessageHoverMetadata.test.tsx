import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageHoverMetadata } from "./MessageHoverMetadata";

function render(align: "start" | "end", pinned = false) {
  return renderToStaticMarkup(
    <MessageHoverMetadata align={align} pinned={pinned}>
      <div data-testid="message-actions" />
    </MessageHoverMetadata>,
  );
}

describe("MessageHoverMetadata", () => {
  it("keeps both rails in flow below the bubble instead of beside it", () => {
    for (const html of [render("start"), render("end")]) {
      expect(html).toContain('data-testid="message-hover-rail"');
      expect(html).toContain("mt-2");
      expect(html).toContain("w-full");
      // Nothing may hang off the bubble's side again.
      expect(html).not.toContain("start-full");
      expect(html).not.toContain("end-full");
      expect(html).not.toContain("top-1/2");
      expect(html).not.toContain("absolute");
    }
  });

  it("aligns the bot rail to the bubble's start and the user rail to its end", () => {
    expect(render("start")).toContain("justify-start");
    expect(render("start")).not.toContain("justify-end");
    expect(render("end")).toContain("justify-end");
    expect(render("end")).not.toContain("justify-start");
  });

  it("reveals the rail on hover and on focus, and hides it while the reply streams", () => {
    const html = render("start");

    expect(html).toContain("opacity-0");
    expect(html).toContain("@media(hover:hover)_and_(pointer:fine)");
    expect(html).toContain("group-hover/message:opacity-100");
    expect(html).toContain("focus-within:opacity-100");
    expect(html).toContain("group-has-[.rk-chat-markdown-streaming]/message:hidden");
  });

  it("pins the rail open while a nested menu is active", () => {
    const html = render("end", true);

    expect(html).toContain("pointer-events-auto opacity-100");
    expect(html).not.toContain("group-hover/message:opacity-100");
  });
});
