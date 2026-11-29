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

it("shows the text and both files with an image preview trigger", () => {
  render(pending());

  const bubble = container.querySelector("[data-testid='pending-message-bubble']");
  expect(bubble?.textContent).toContain("look at this");
  expect(bubble?.textContent).toContain("photo.png");
  expect(bubble?.textContent).toContain("notes.txt");
  expect(
    [...bubble!.querySelectorAll("button")].some((button) => button.textContent === "photo.png"),
  ).toBe(true);
});

it("opens the local image at full size before it has been uploaded", () => {
  render(pending());
  const trigger = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "photo.png",
  );
  act(() => trigger?.click());
  const preview = document.body.querySelector("[role='dialog'] img");
  expect(preview?.getAttribute("src")).toBe("blob:photo");
  expect(preview?.getAttribute("alt")).toBe("photo.png");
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

it("marks the message as still in flight until the server accepts it", () => {
  render(pending());
  expect(container.querySelector("[data-slot='spinner']")).not.toBeNull();

  render(pending({ status: "accepted", messageId: "input:nonce-1" }));
  expect(container.querySelector("[data-slot='spinner']")).toBeNull();
});

it("keeps a failed message in place and offers to send it again", () => {
  const onRetry = vi.fn();
  render(pending({ status: "failed", error: "Could not reach the server" }), onRetry);

  // The text and both files are still there, so nothing has been lost.
  const bubble = container.querySelector("[data-testid='pending-message-bubble']");
  expect(bubble?.textContent).toContain("look at this");
  expect(bubble?.textContent).toContain("photo.png");
  const failure = container.querySelector("[data-testid='pending-message-failure']");
  expect(failure?.textContent).toContain("Could not reach the server");
  expect(container.querySelector("[data-slot='spinner']")).toBeNull();

  const retry = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  );
  act(() => retry?.click());
  expect(onRetry).toHaveBeenCalledWith("nonce-1");
});
