// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { ThreadMessage } from "@livingbot/contracts";
import type { ReactNode } from "react";
import { act, useCallback, useMemo, useRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PendingSend } from "../../lib/pending-send";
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
  sending,
  activeRunIds = NO_RUNS,
  threadKey,
  spots,
  loading,
  pendingSends,
}: {
  messages: ThreadMessage[];
  running?: boolean;
  sending?: boolean;
  activeRunIds?: ReadonlySet<string>;
  threadKey?: string;
  spots?: Map<string, { scrollTop: number; following: boolean }>;
  loading?: boolean;
  pendingSends?: PendingSend[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const artifactTarget = useMemo(() => ({ botId: "bot" }), []);
  const none = useMemo(() => new Set<string>(), []);
  const reply = useCallback(() => undefined, []);
  const quote = useCallback(() => undefined, []);
  const peer = useCallback(() => undefined, []);
  const refresh = useCallback(async () => undefined, []);
  const answer = useCallback(async () => undefined, []);
  const feedback = useCallback(async () => ({ ok: true }), []);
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
      pendingSends={pendingSends}
      olderCursor={null}
      unreadAfterSeq={null}
      loadingOlder={false}
      answerableAskIds={none}
      dismissableAskIds={none}
      running={running}
      sending={sending}
      activeRunIds={activeRunIds}
      onLoadOlder={reply}
      onOpenBot={reply}
      onAnswer={answer}
      onReply={reply}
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
      loading={loading}
    />
  );
}

it("draws the waiting bot frame in the same pass as the pending bubble", () => {
  const send: PendingSend = {
    nonce: "send-1",
    threadKey: "bot",
    text: "指标完成情况的取数是来自哪里",
    attachments: [],
    status: "sending",
    createdAt: "2026-10-30T12:00:01.000Z",
    startedAt: 0,
    request: { target: { botId: "bot" }, imageHandling: "confirm" },
  };
  render(<Host messages={[]} threadKey="bot" pendingSends={[send]} />);

  const bubble = container.querySelector('[data-testid="pending-message-bubble"]');
  const frame = container.querySelector('[data-testid="pending-reply"]');
  expect(bubble).not.toBeNull();
  expect(frame).not.toBeNull();
  // One movement: nothing but the question's own row may sit between them.
  expect(bubble!.compareDocumentPosition(frame!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(frame!.previousElementSibling?.contains(bubble!) || bubble!.parentElement === frame!.parentElement).toBe(true);
});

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

it("mounts the newest stretch of a long chat, and whatever a jump asks for", () => {
  const turns: ThreadMessage[] = Array.from({ length: 60 }, (_, index) => ({
    ...message(`turn-${index}`, `第 ${index} 轮的问题`),
    role: "user",
    seq: index * 2,
  }));
  const replies: ThreadMessage[] = turns.map((_unused, index) => ({
    ...message(`reply-${index}`, "好"),
    seq: index * 2 + 1,
  }));

  render(<Host messages={[...turns, ...replies]} />);

  // The tail is mounted and the start of the conversation is not.
  expect(container.querySelectorAll("[data-message-id]")).toHaveLength(40);
  expect(container.querySelector('[data-message-id="reply-59"]')).not.toBeNull();
  expect(container.querySelector('[data-message-id="turn-0"]')).toBeNull();

  // A margin click on an early turn pulls the window back to it instead of fetching.
  act(() => container.querySelector<HTMLElement>('[data-turn-id="turn-3"]')?.click());
  expect(container.querySelector('[data-message-id="turn-3"]')).not.toBeNull();
  expect(container.querySelector('[data-message-id="reply-59"]')).not.toBeNull();
});

it("shows the shape of a chat while its history is still opening", () => {
  render(<Host messages={[]} loading />);
  expect(container.querySelector("[data-testid=transcript-loading]")).not.toBeNull();

  // Once the messages are here the placeholders are gone, however the chat was reached.
  render(<Host messages={[message("first", "到了")]} loading />);
  expect(container.querySelector("[data-testid=transcript-loading]")).toBeNull();

  // A chat with nothing in it is empty, not loading.
  render(<Host messages={[]} loading={false} />);
  expect(container.querySelector("[data-testid=transcript-loading]")).toBeNull();
});

function pendingSend(overrides: Partial<PendingSend> = {}): PendingSend {
  return {
    nonce: "nonce-1",
    threadKey: "bot",
    text: "在吗",
    attachments: [],
    status: "sending",
    createdAt: "2026-10-30T12:00:00.000Z",
    startedAt: 0,
    request: { target: { botId: "bot" }, imageHandling: "confirm" },
    ...overrides,
  };
}

it("waits for the answer inside the bot's own frame, from the moment you send", () => {
  const question: ThreadMessage = { ...message("question", "在吗"), role: "user" };

  // The send itself draws the reply's head, before the server has taken it.
  render(<Host messages={[]} pendingSends={[pendingSend()]} />);
  expect(container.querySelector("[data-testid=pending-reply]")).not.toBeNull();
  expect(container.querySelector("[data-testid=pending-reply-heading]")).not.toBeNull();

  // The run is working: still waiting, in that same frame.
  render(<Host messages={[question]} running />);
  expect(container.querySelector("[data-testid=pending-reply]")).not.toBeNull();

  // The answer arrived: nothing is owed any more.
  render(<Host messages={[question, message("answer", "在")]} running />);
  expect(container.querySelector("[data-testid=pending-reply]")).toBeNull();

  // A send that failed is yours to retry, not something the bot is thinking about.
  render(<Host messages={[]} pendingSends={[{ ...pendingSend(), status: "failed" }]} />);
  expect(container.querySelector("[data-testid=pending-reply]")).toBeNull();
});

it("keeps that frame through the beat between your question landing and its run being known", () => {
  // Your question reaches the transcript as an event carrying your own nonce, so its bubble
  // steps aside — a beat before the run it opened comes back from the send.
  const question: ThreadMessage = {
    ...message("question", "在吗"),
    role: "user",
    clientNonce: "nonce-1",
  };

  render(<Host messages={[question]} sending />);
  expect(container.querySelector("[data-testid=pending-reply]")).not.toBeNull();
  expect(container.querySelector("[data-testid=pending-reply-heading]")).not.toBeNull();

  // The run is known: the head stays where it was, drawn by the run from now on.
  render(<Host messages={[question]} running />);
  expect(container.querySelector("[data-testid=pending-reply]")).not.toBeNull();

  // History that nothing is working on owes no frame; it is only ever the newest question.
  render(<Host messages={[question]} />);
  expect(container.querySelector("[data-testid=pending-reply]")).toBeNull();
});

it("draws a send's time separator with its own bubble, not once its message lands", () => {
  const earlier = message("earlier", "Earlier");
  const sentAt = "2026-10-30T12:20:00.000Z";
  const separators = () => [...container.querySelectorAll("[data-testid=time-separator]")];

  // The send is already part of the timeline, so the line it needs is drawn in the same pass.
  render(<Host messages={[earlier]} pendingSends={[pendingSend({ createdAt: sentAt })]} />);
  const bubble = container.querySelector("[data-testid=pending-message-bubble]");
  const sentLine = separators()[1]!;
  expect(sentLine.textContent).toBeTruthy();
  expect((sentLine.nextElementSibling as HTMLElement).contains(bubble!)).toBe(true);

  // The receipt replacing that bubble keeps that same line, in the same place: nothing the
  // reader is already looking at moves the moment the send is confirmed.
  const landed: ThreadMessage = { ...message("landed", "在吗"), role: "user", createdAt: sentAt };
  render(<Host messages={[earlier, landed]} />);
  const after = separators();
  expect(after).toHaveLength(2);
  expect(after[1]!.textContent).toBe(sentLine.textContent);
  expect(container.querySelector('[data-message-id="landed"]')!.previousElementSibling).toBe(
    after[1],
  );
});

it("shows a working run until its own visible output arrives, even without a user row", () => {
  const activeRunIds = new Set(["new"]);
  const old = { ...message("history", "上一轮"), runId: "old" };
  const live = { ...message("reply", "新回复"), runId: "new" };
  const frames = () => container.querySelectorAll("[data-testid=pending-reply]");
  render(<Host messages={[]} running activeRunIds={activeRunIds} />);
  expect(frames()).toHaveLength(1);
  const hidden: ThreadMessage = {
    ...live,
    blocks: [{ kind: "progress", activity: true, text: "tool" }],
  };
  render(<Host messages={[old, hidden]} running activeRunIds={activeRunIds} />);
  expect(frames()).toHaveLength(1);
  render(<Host messages={[old, live]} running activeRunIds={activeRunIds} />);
  expect(frames()).toHaveLength(0);
  render(<Host messages={[]} />);
  expect(frames()).toHaveLength(0);
});
