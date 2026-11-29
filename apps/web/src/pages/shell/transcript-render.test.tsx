// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { ThreadMessage } from "@livingbot/contracts";
import type { ReactNode } from "react";
import { act, useCallback, useMemo, useRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Transcript } from "./transcript";

const messageRenders = vi.hoisted(() => new Map<string, number>());
const messageActive = vi.hoisted(() => new Map<string, boolean>());
const resizeCallbacks: Array<() => void> = [];

vi.mock("./message-view", async () => {
  const { createElement, memo } = await import("react");
  return {
    MessageView: memo(function MessageView({
      message,
      active,
    }: {
      message: { id: string };
      active?: boolean;
    }) {
      messageRenders.set(message.id, (messageRenders.get(message.id) ?? 0) + 1);
      messageActive.set(message.id, active === true);
      return createElement("div", { "data-testid": `message-${message.id}` });
    }),
  };
});

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return {
    Trans: ({ children }: { children: ReactNode }) => children,
    useLingui: () => ({ t }),
  };
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  messageRenders.clear();
  messageActive.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resizeCallbacks.length = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  HTMLElement.prototype.scrollTo = () => undefined;
  // jsdom has no animation timeline; jumping to a turn flashes the row it lands on.
  Element.prototype.animate ??= (() => ({
    finished: Promise.resolve(),
  })) as unknown as typeof Element.prototype.animate;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
function render(element: ReactNode) {
  act(() => root.render(<I18nProvider i18n={i18n}>{element}</I18nProvider>));
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const NO_RUNS: ReadonlySet<string> = new Set();

function message(id: string, text: string): ThreadMessage {
  return {
    id,
    threadId: "thread",
    seq: 1,
    role: "bot",
    createdAt: "2026-10-30T12:00:00.000Z",
    blocks: [{ kind: "text", text }],
  };
}

function Host({
  messages,
  running = false,
  activeRunIds = NO_RUNS,
  threadKey,
  spots,
}: {
  messages: ThreadMessage[];
  running?: boolean;
  activeRunIds?: ReadonlySet<string>;
  threadKey?: string;
  spots?: Map<string, { scrollTop: number; following: boolean }>;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const artifactTarget = useMemo(() => ({ botId: "bot" }), []);
  const none = useMemo(() => new Set<string>(), []);
  const reply = useCallback(() => undefined, []);
  const quote = useCallback(() => undefined, []);
  const peer = useCallback(() => undefined, []);
  const refresh = useCallback(async () => undefined, []);
  const answer = useCallback(async () => undefined, []);
  const feedback = useCallback(async () => true, []);
  return (
    <Transcript
      scrollRef={scrollRef}
      threadKey={threadKey}
      spots={spots}
      scrollRequest={null}
      onScrollRequestHandled={reply}
      followRequest={0}
      artifactTarget={artifactTarget}
      transcript={{
        messages,
        folded: new Map(),
        markerOf: new Map(),
        mergedInto: new Map(),
      }}
      showToolActivity={false}
      olderCursor={null}
      unreadAfterSeq={null}
      loadingOlder={false}
      answerableAskIds={none}
      dismissableAskIds={none}
      running={running}
      activeRunIds={activeRunIds}
      onLoadOlder={reply}
      onOpenBot={reply}
      onAnswer={answer}
      onReply={reply}
      onMarkUnread={reply}
      onQuote={quote}
      onFeedback={feedback}
      onJumpToMessage={reply}
      onOpenPeerMessages={peer}
      peerBot={peer}
      onRefresh={refresh}
      onBotChanged={refresh}
      onAddRoutine={quote}
      voiceReady={false}
      speakingMessageId={null}
      onSpeak={reply}
      onOpenComputer={reply}
    />
  );
}

it.each([false, true])(
  "leaves an unchanged message unrendered when a later one updates (mentions: %s)",
  (withMentions) => {
    const kept = message("kept", "Earlier");
    const announcement: ThreadMessage = {
      ...message("announcement", ""),
      blocks: [{ kind: "child_bot", botId: "child", name: "Planner", status: "created" }],
    };
    const earlier = withMentions ? [announcement, kept] : [kept];
    const live = message("progress:run", "Draft");
    render(<Host messages={[...earlier, live]} />);
    expect(messageRenders.get("kept")).toBe(1);
    expect(messageRenders.get("progress:run")).toBe(1);

    act(() => render(<Host messages={[...earlier, message("progress:run", "Draft continues")]} />));
    expect(messageRenders.get("kept")).toBe(1);
    expect(messageRenders.get("progress:run")).toBe(2);
    if (withMentions) {
      expect(messageRenders.has("announcement")).toBe(false);
      const renamed: ThreadMessage = {
        ...announcement,
        blocks: [{ kind: "child_bot", botId: "child", name: "Writer", status: "created" }],
      };
      render(<Host messages={[renamed, kept, live]} />);
      expect(messageRenders.get("kept")).toBe(2);
    }
  },
);

it("reopens a chat where it was left once its history is tall enough", () => {
  const spots = new Map([["thread", { scrollTop: 500, following: false }]]);
  const first = message("first", "Earlier");
  render(<Host messages={[first]} threadKey="thread" spots={spots} />);
  // Switching away unmounts this keyed transcript; returning mounts a fresh one.
  act(() => root.render(null));
  render(<Host messages={[first]} threadKey="thread" spots={spots} />);

  const element = container.querySelector<HTMLElement>("[data-testid=transcript]")!;
  let scrollTop = 0;
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, element.scrollHeight - element.clientHeight));
    },
  });
  // The restored history initially cannot reach the old offset, then an async row grows.
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    writable: true,
    value: 900,
  });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: 500 });
  act(() =>
    resizeCallbacks.forEach((callback) => {
      callback();
    }),
  );
  expect(element.scrollTop).toBe(400);

  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    writable: true,
    value: 2_000,
  });
  act(() =>
    resizeCallbacks.forEach((callback) => {
      callback();
    }),
  );
  expect(element.scrollTop).toBe(500);
});

it("opens a previously-following chat at its newest content", () => {
  const spots = new Map([["thread", { scrollTop: 100, following: true }]]);
  const earlier = message("earlier", "Earlier");
  render(<Host messages={[earlier]} threadKey="thread" spots={spots} />);
  const element = container.querySelector<HTMLElement>("[data-testid=transcript]")!;
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: 2_000 });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: 500 });
  element.scrollTo = ((options?: ScrollToOptions | number, y?: number) => {
    const top = typeof options === "number" ? y : options?.top;
    element.scrollTop = top ?? element.scrollTop;
  }) as typeof element.scrollTo;

  render(
    <Host messages={[earlier, message("latest", "Latest")]} threadKey="thread" spots={spots} />,
  );

  expect(element.scrollTop).toBe(2_000);
});

it("keeps the same message visible when content above it changes size", () => {
  const spots = new Map([
    ["thread", { scrollTop: 200, following: false, anchor: { messageId: "anchor", offset: 30 } }],
  ]);
  render(<Host messages={[message("anchor", "Remember me")]} threadKey="thread" spots={spots} />);
  act(() => root.render(null));
  render(<Host messages={[message("anchor", "Remember me")]} threadKey="thread" spots={spots} />);
  const element = container.querySelector<HTMLElement>("[data-testid=transcript]")!;
  const row = container.querySelector<HTMLElement>('[data-message-id="anchor"]')!;
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: 2_000 });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: 500 });
  element.getBoundingClientRect = () => new DOMRect(0, 100, 600, 500);
  let messageTop = 130;
  row.getBoundingClientRect = () => new DOMRect(0, messageTop, 600, 60);
  element.scrollTop = 200;

  act(() =>
    resizeCallbacks.forEach((callback) => {
      callback();
    }),
  );
  expect(element.scrollTop).toBe(200);

  // Earlier content grows and pushes the anchor down by 220px; restoration follows the row.
  messageTop += 220;
  act(() =>
    resizeCallbacks.forEach((callback) => {
      callback();
    }),
  );
  expect(element.scrollTop).toBe(420);
});

it("records the first visible message and its viewport offset", () => {
  const spots = new Map<
    string,
    { scrollTop: number; following: boolean; anchor?: { messageId: string; offset: number } }
  >();
  render(<Host messages={[message("visible", "On screen")]} threadKey="thread" spots={spots} />);
  const element = container.querySelector<HTMLElement>("[data-testid=transcript]")!;
  const row = container.querySelector<HTMLElement>('[data-message-id="visible"]')!;
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: 2_000 });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: 500 });
  element.getBoundingClientRect = () => new DOMRect(0, 100, 600, 500);
  row.getBoundingClientRect = () => new DOMRect(0, 130, 600, 60);
  element.scrollTop = 200;

  act(() => element.dispatchEvent(new Event("scroll")));

  expect(spots.get("thread")).toMatchObject({
    scrollTop: 200,
    following: false,
    anchor: { messageId: "visible", offset: 30 },
  });
});

it("opens only the reply a still-working run produced", () => {
  const earlier: ThreadMessage = { ...message("earlier", "Done"), runId: "run-earlier" };
  const live: ThreadMessage = { ...message("progress:run-next", "Draft"), runId: "run-next" };

  act(() =>
    render(<Host messages={[earlier, live]} running activeRunIds={new Set(["run-next"])} />),
  );
  expect(messageActive.get("earlier")).toBe(false);
  expect(messageActive.get("progress:run-next")).toBe(true);

  act(() => render(<Host messages={[earlier]} running activeRunIds={new Set(["run-earlier"])} />));
  expect(messageActive.get("earlier")).toBe(true);
});

it("keeps every message of a working run active until it completes", () => {
  const earlier: ThreadMessage = { ...message("earlier", "Done"), runId: "run-earlier" };
  const reasoning: ThreadMessage = {
    ...message("reasoning", ""),
    runId: "run-next",
    blocks: [
      { kind: "reasoning", text: "Checking the records." },
      { kind: "text", text: "Checking your records…" },
    ],
  };
  const live: ThreadMessage = {
    ...message("engine:run-next", "Checking the next record."),
    runId: "run-next",
  };
  const messages = [earlier, reasoning, live];
  render(<Host messages={messages} running activeRunIds={new Set(["run-next"])} />);
  expect(messageActive.get("earlier")).toBe(false);
  expect(messageActive.get("reasoning")).toBe(true);
  expect(messageActive.get("engine:run-next")).toBe(true);

  render(<Host messages={messages} />);
  expect(messageActive.get("reasoning")).toBe(false);
  expect(messageActive.get("engine:run-next")).toBe(false);
});

it("lists the turns a person opened and marks the one being read", () => {
  const turns: ThreadMessage[] = Array.from({ length: 18 }, (_, index) => ({
    ...message(`turn-${index}`, `第 ${index} 轮的问题`),
    role: "user",
    seq: index * 2,
    ...(index === 0 ? {} : { turnTitle: `第 ${index} 轮` }),
  }));
  const replies: ThreadMessage[] = turns.map((_unused, index) => ({
    ...message(`reply-${index}`, "好"),
    seq: index * 2 + 1,
  }));

  render(<Host messages={[...turns, ...replies]} />);

  const rail = container.querySelector("[data-testid=turn-rail]");
  const labels = [...container.querySelectorAll("[data-turn-id]")].map(
    (entry) => entry.textContent,
  );
  // A turn the naming call has not reached shows the person's own words instead of a blank row.
  expect(labels[0]).toBe("第 0 轮的问题");
  expect(labels[1]).toBe("第 1 轮");
  expect(labels).toHaveLength(18);
  expect(rail?.querySelector("[aria-current=location]")).not.toBeNull();

  const target = container.querySelector<HTMLElement>('[data-turn-id="turn-3"]');
  act(() => target?.click());
  expect(container.querySelector("[aria-current=location]")?.getAttribute("data-turn-id")).toBe(
    "turn-3",
  );
});
