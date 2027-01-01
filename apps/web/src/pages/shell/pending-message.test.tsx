// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PendingSend } from "../../lib/pending-send";
import { PendingMessage } from "./pending-message";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(URL, "createObjectURL", { value: () => "blob:photo", configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: () => undefined, configurable: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
  vi.unstubAllGlobals();
});

function pending(overrides: Partial<PendingSend> = {}): PendingSend {
  return {
    nonce: "nonce-1",
    threadKey: "bot-1",
    status: "sending",
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: 0,
    text: "look at this",
    attachments: [
      {
        id: "photo",
        name: "photo.png",
        mimeType: "image/png",
        size: 3,
        file: new File(["png"], "photo.png", { type: "image/png" }),
      },
      {
        id: "notes",
        name: "notes.txt",
        mimeType: "text/plain",
        size: 3,
        file: new File(["txt"], "notes.txt", { type: "text/plain" }),
      },
    ],
    request: { target: { botId: "bot-1" }, imageHandling: "confirm" },
    ...overrides,
  };
}

function render(
  send: PendingSend,
  onRetry?: (nonce: string, imageHandling?: "file") => void,
  onJumpToMessage?: (id: string) => void,
) {
  act(() =>
    root.render(
      <PendingMessage
        send={send}
        onRetry={onRetry}
        replyAuthor="Helper"
        onJumpToMessage={onJumpToMessage}
      />,
    ),
  );
}

it.each(["sending", "failed", "accepted"] as const)(
  "keeps a clickable quote above a %s message",
  (status) => {
    const onJump = vi.fn();
    render(
      pending({
        status,
        request: {
          target: { botId: "bot-1" },
          imageHandling: "confirm",
          replyToMessageId: "original",
          replyQuote: "Selected part",
        },
        replyPreview: { role: "bot", botId: "bot-1", text: "The full original message" },
      }),
      undefined,
      onJump,
    );
    const quote = container.querySelector<HTMLButtonElement>(
      "[data-testid='reply-parent-preview']",
    )!;
    expect(quote.textContent).toContain("Helper: Selected part");
    expect(
      quote.compareDocumentPosition(
        container.querySelector("[data-testid='pending-message-bubble']")!,
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    act(() => quote.click());
    expect(onJump).toHaveBeenCalledWith("original");
  },
);

it("shows the picture itself, the text and the file chip", () => {
  render(pending());

  const bubble = container.querySelector("[data-testid='pending-message-bubble']");
  expect(bubble?.textContent).toContain("look at this");
  expect(bubble?.textContent).toContain("notes.txt");
  // The picture is shown, so its file name no longer takes up the bubble.
  expect(bubble?.querySelector("img")?.getAttribute("src")).toBe("blob:photo");
  expect(bubble?.textContent).not.toContain("photo.png");
});

it("opens the local image at full size before it has been uploaded", () => {
  render(pending());
  const trigger = container.querySelector<HTMLButtonElement>(
    "[data-testid='pending-message-bubble'] button",
  );
  expect(trigger?.querySelector("img")).not.toBeNull();
  act(() => trigger?.click());
  const preview = document.body.querySelector("[role='dialog'] img");
  expect(preview?.getAttribute("src")).toBe("blob:photo");
  expect(preview?.getAttribute("alt")).toBe("photo.png");
});

it("lays a picture out at its final size before its bytes have painted", () => {
  render(
    pending({
      text: "",
      attachments: [
        {
          id: "tall",
          name: "tall.png",
          mimeType: "image/png",
          size: 3,
          file: new File(["png"], "tall.png", { type: "image/png" }),
          width: 1170,
          height: 2532,
        },
      ],
    }),
  );

  const trigger = container.querySelector<HTMLButtonElement>(
    "[data-testid='pending-message-bubble'] button",
  )!;
  // A 1170x2532 phone screenshot keeps a readable card width (160x240) instead of
  // collapsing to a 111px strip, so the bubble never grows after the send.
  expect(trigger.style.width).toBe("160px");
  expect(trigger.style.aspectRatio).toBe("160 / 240");
  expect(trigger.querySelector("img")?.className).toContain("object-cover");
});

it("holds the whole placeholder box while a picture of unknown size loads", () => {
  render(
    pending({
      text: "",
      attachments: [
        {
          id: "unknown",
          name: "unknown.png",
          mimeType: "image/png",
          size: 3,
          file: new File(["png"], "unknown.png", { type: "image/png" }),
        },
      ],
    }),
  );

  const trigger = container.querySelector<HTMLButtonElement>(
    "[data-testid='pending-message-bubble'] button",
  )!;
  // The <img> fills a box that already has its final size, so it cannot collapse to its own
  // unloaded height and spring back open.
  expect(trigger.style.width).toBe("240px");
  expect(trigger.style.aspectRatio).toBe("240 / 180");
  expect(trigger.querySelector("img")).not.toBeNull();
});

it("offers file submission for an image confirmation on the original failed message", () => {
  const retry = vi.fn();
  render(pending({ status: "failed", imageConfirmation: true }), retry);
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === "Send as file",
  );
  act(() => button?.click());
  expect(retry).toHaveBeenCalledWith("nonce-1", "file");
});

it("waits without a spinner: the message itself is the sign it was taken", () => {
  render(pending());
  expect(container.querySelector("[data-slot='spinner']")).toBeNull();
  expect(container.querySelector("[data-testid='pending-message-bubble']")).not.toBeNull();

  render(pending({ status: "accepted", messageId: "input:nonce-1" }));
  expect(container.querySelector("[data-slot='spinner']")).toBeNull();
});

it("draws a non-Bot @ reference as a pill before the message lands", () => {
  const send = pending({
    text: "@月度非经常性损益统计 执行一次",
    attachments: [],
    request: {
      target: { botId: "bot-1" },
      imageHandling: "confirm",
      mentions: [{ kind: "routine", id: "r1", name: "月度非经常性损益统计" }],
    },
  });
  act(() => root.render(<PendingMessage send={send} />));
  const pill = container.querySelector("[data-testid='pending-message-bubble'] [data-testid='mention-ref']");
  expect(pill?.getAttribute("data-mention-kind")).toBe("routine");
  expect(pill?.textContent).toBe("@月度非经常性损益统计");
  expect(pill?.querySelector(".lucide-clock")).not.toBeNull();
});

it("shows quoted warehouse sources and an @Bot mention while the message is still sending", () => {
  const onOpenBot = vi.fn();
  const send = pending({
    text: "请 @Planner 看看",
    attachments: [],
    request: {
      target: { botId: "bot-1" },
      imageHandling: "confirm",
      mentions: [{ kind: "bot", id: "bot-2" }],
      contextSources: [{ id: "src_1", title: "项目笔记", kind: "local_dir" }],
    },
  });
  act(() =>
    root.render(
      <PendingMessage
        send={send}
        replyAuthor="Helper"
        peerBot={(id) => (id === "bot-2" ? { name: "Planner", color: "orange" } : undefined)}
        onOpenBot={onOpenBot}
      />,
    ),
  );
  const bubble = container.querySelector("[data-testid='pending-message-bubble']");
  const sources = container.querySelector("[data-testid='message-context-sources']");
  expect(sources?.querySelector("[data-testid='message-context-source']")?.textContent).toContain(
    "项目笔记",
  );
  expect(bubble?.querySelector("[data-testid='message-context-sources']")).toBeNull();
  expect(
    sources!.compareDocumentPosition(bubble!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  const mention = bubble?.querySelector<HTMLElement>("[data-testid='bot-mention']");
  expect(mention?.textContent).toBe("@Planner");
  act(() => mention?.click());
  expect(onOpenBot).toHaveBeenCalledWith("bot-2");
});

it("shows a quoted source without an empty bubble when no text was typed", () => {
  render(
    pending({
      text: "",
      attachments: [],
      request: {
        target: { botId: "bot-1" },
        imageHandling: "confirm",
        contextSources: [{ id: "src_1", title: "项目笔记", kind: "local_dir" }],
      },
    }),
  );
  expect(container.querySelector("[data-testid='pending-message-bubble']")).toBeNull();
  expect(container.querySelector("[data-testid='message-context-source']")).not.toBeNull();
});

it("carries the user's portrait before the message lands", () => {
  // The landed row draws the portrait beside the bubble; the pending row must match it,
  // or the face pops in a beat after the bubble and shifts the row sideways.
  render(pending());
  const bubble = container.querySelector("[data-testid='pending-message-bubble']")!;
  const avatar = container.querySelector("[data-testid='user-avatar']");
  expect(avatar).not.toBeNull();
  expect(
    bubble.compareDocumentPosition(avatar!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(avatar!.parentElement?.className).toContain("gap-2.5");
});

it("reserves the same column below the bubble the landed row has, so nothing moves on confirm", () => {
  // Landed rows are a `flex flex-col gap-2` column with the hover rail (`mt-2` + `min-h-*`)
  // under the bubble. The pending row must add up to the same height, or the transcript
  // visibly jumps when the send lands.
  render(pending());
  const bubble = container.querySelector("[data-testid='pending-message-bubble']")!;
  const column = bubble.parentElement!;
  expect(column.className).toContain("flex-col");
  expect(column.className).toContain("gap-2");
  const rail = [...column.children].find(
    (child) => child.getAttribute("aria-hidden") === "true",
  ) as HTMLElement;
  expect(rail.className).toContain("mt-2");
  expect(rail.className).toContain("min-h-11");
  expect(rail.className).toContain("min-h-7");
});

it("keeps a failed message in place and offers to send it again", () => {
  const onRetry = vi.fn();
  render(pending({ status: "failed", error: "Could not reach the server" }), onRetry);

  // The text, the picture and the other file are still there, so nothing has been lost.
  const bubble = container.querySelector("[data-testid='pending-message-bubble']");
  expect(bubble?.textContent).toContain("look at this");
  expect(bubble?.querySelector("img")?.getAttribute("src")).toBe("blob:photo");
  expect(bubble?.textContent).toContain("notes.txt");
  const failure = container.querySelector("[data-testid='pending-message-failure']");
  expect(failure?.textContent).toContain("Could not reach the server");
  expect(container.querySelector("[data-slot='spinner']")).toBeNull();

  const retry = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  );
  act(() => retry?.click());
  expect(onRetry).toHaveBeenCalledWith("nonce-1");
});
