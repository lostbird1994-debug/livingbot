// @vitest-environment jsdom
// A task session's chat follows the same local journal as the main chat.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { runThreadSubscription } from "@livingbot/core";
import type { ProductEvent } from "@livingbot/contracts";
import { adoptConnection, forgetConnection, localBotEventMatches, localRpc, localThreadEventMatches, localThreadSubscription, useLocalInventoryUpdates } from "./local-workbench";

vi.mock("@livingbot/core", async (original) => ({
  ...(await original<typeof import("@livingbot/core")>()),
  runThreadSubscription: vi.fn(async () => {}),
}));

const message = {
  id: "message-1", conversationId: "session-a", botId: "bot-1", role: "assistant",
  blocks: [{ id: "text-1", kind: "text", text: "合成交付" }],
  createdAt: 2, updatedAt: 2, final: true,
};

beforeEach(() => {
  forgetConnection();
  adoptConnection({ origin: "http://127.0.0.1:1234", token: "synthetic" });
});
afterEach(() => {
  forgetConnection();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("reads scoped metadata and message deltas while retaining unchanged product messages", async () => {
  const paths: URL[] = [];
  let reads = 0;
  const snapshot = {
    bots: [{ id: "bot-1", name: "Bot" }],
    conversations: [{ id: "session-a", kind: "private", botIds: ["bot-1"] }],
    tasks: [], interactions: [], cursor: 10,
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    paths.push(url);
    if (url.pathname === "/api/snapshot") return Response.json(
      url.searchParams.has("head") ? { cursor: 30 } : snapshot,
    );
    if (url.pathname.endsWith("/messages")) {
      reads++;
      if (reads === 1) return Response.json({ messages: [message], artifacts: [], cursor: 10, reset: true });
      if (reads === 2) {
        expect(url.searchParams.get("after")).toBe("10");
        return Response.json({ messages: [{ ...message, id: "message-2", createdAt: 3 }], artifacts: [], cursor: 20, reset: false, removedMessageIds: [] });
      }
      expect(url.searchParams.get("after")).toBe("20");
      return Response.json({ messages: [], artifacts: [], cursor: 30, reset: true });
    }
    throw new Error(`Unexpected ${url.pathname}`);
  }));
  const target = { botId: "bot-1", taskSessionId: "session-a" };
  const first = await localRpc("threads.get", target) as { messages: unknown[] };
  const second = await localRpc("threads.get", target) as { messages: unknown[] };
  expect(second.messages).toHaveLength(2);
  expect(second.messages[0]).toBe(first.messages[0]);
  expect(await localRpc("threads.head", target)).toEqual({ threadId: "session-a", cursor: 30 });
  expect(reads).toBe(2);
  const cleared = await localRpc("threads.get", target) as { messages: unknown[] };
  expect(cleared.messages).toEqual([]);
  for (const url of paths.filter((url) => url.pathname === "/api/snapshot")) {
    expect(url.search).not.toBe("");
  }
});

it.each([
  [{ type: "runs.changed", data: { botId: "other" } }, false],
  [{ type: "tasks.changed", data: { botId: "bot-1" } }, true],
  [{ type: "conversations.changed", data: { botIds: ["other", "bot-1"] } }, true],
  [{ type: "conversations.changed", data: { botIds: ["other"] } }, false],
  [{ type: "journal.reset", data: {} }, true],
])("filters Bot inventory work before refreshing (%j)", (event, expected) => {
  expect(localBotEventMatches(event, "bot-1")).toBe(expected);
});

it("reads again after an in-flight history request so a late final event is not lost", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const began = new Promise<void>((resolve) => { started = resolve; });
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/snapshot") return Response.json({
      bots: [{ id: "bot-1", name: "Bot" }],
      conversations: [{ id: "session-a", kind: "private", botIds: ["bot-1"] }],
      tasks: [], interactions: [],
    });
    reads++;
    if (reads === 1) {
      started();
      await gate;
      return Response.json({ messages: [], cursor: 10, reset: true });
    }
    expect(url.searchParams.get("after")).toBe("10");
    return Response.json({ messages: [message], cursor: 11, reset: false, removedMessageIds: [] });
  }));
  const target = { botId: "bot-1", taskSessionId: "session-a" };
  const first = localRpc("threads.get", target);
  await began;
  const second = localRpc("threads.get", target);
  await Promise.resolve();
  release();
  await first;
  const last = await second as { messages: { id: string }[]; cursor: number };
  expect(last.messages.map((item) => item.id)).toEqual([message.id]);
  expect(last.cursor).toBe(11);
  expect(reads).toBe(2);
});

it.each(["messages.changed", "journal.reset"])("streams a session's current message after %s", async (eventType) => {
  const encoder = new TextEncoder();
  let sent = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/snapshot") {
      return Response.json({
        bots: [{ id: "bot-1", agentId: "synthetic", name: "合成 Bot", createdAt: 1 }],
        conversations: [
          { id: "main", kind: "private", botIds: ["bot-1"], title: "主会话", createdAt: 1 },
          { id: "session-a", kind: "private", botIds: ["bot-1"], title: "会话 A", createdAt: 2 },
        ],
        tasks: [], runs: [], interactions: [], artifacts: [], readState: [], lastMessageSeq: {},
      });
    }
    if (url.pathname === "/api/bots/bot-1/private-conversation") return Response.json({ id: "main" });
    if (url.pathname.endsWith("/messages")) {
      // The first read is empty; after the journal event the reply is there.
      return Response.json({ messages: sent ? [message] : [], cursor: 3 });
    }
    if (url.pathname === "/api/events") {
      const body = new ReadableStream({
        start(controller) {
          sent = true;
          controller.enqueue(encoder.encode(
            `id: 7\nevent: change\ndata: ${JSON.stringify({ cursor: 7, type: eventType, data: {} })}\n\n`,
          ));
        },
        cancel() {},
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    return Response.json({});
  }));

  const controller = new AbortController();
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  for await (const event of localThreadSubscription(
    { botId: "bot-1", taskSessionId: "session-a", cursor: 0 },
    controller.signal,
  )) {
    events.push(event as unknown as { type: string; payload: Record<string, unknown> });
    if (events.some((entry) => entry.type === "thread.message.created")) break;
  }
  controller.abort();
  const created = events.find((event) => event.type === "thread.message.created");
  expect(created?.payload).toMatchObject({ messageId: "message-1", role: "bot" });
  expect((created?.payload.blocks as { kind: string }[])[0]?.kind).toBe("text");
});

it("refreshes filtered inventory on journal reset even when its requested event types differ", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const refresh = vi.fn(async () => {});
  function Probe() {
    useLocalInventoryUpdates(refresh, ["tasks.changed"]);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    const subscription = vi.mocked(runThreadSubscription).mock.calls[0]![0];
    const head = { threadId: "local-inventory", cursor: 0 };
    const event: ProductEvent = {
      id: "inventory:1", spaceId: "local", threadId: head.threadId, botId: "local-inventory",
      seq: 1, type: "thread.meta", createdAt: new Date(0).toISOString(),
      payload: { localJournalType: "messages.changed" },
    };
    subscription.onEvent(event, head);
    await act(async () => {});
    expect(refresh).not.toHaveBeenCalled();
    subscription.onEvent({ ...event, seq: 2, payload: { localJournalType: "journal.reset" } }, head);
    await act(async () => {});
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(new Set(["journal.reset"]));
  } finally { await act(async () => root.unmount()); }
});

it("retains inventory change types arriving while a refresh is in flight", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const refresh = vi.fn(async (_types: ReadonlySet<string>) => {
    if (refresh.mock.calls.length === 1) await pending;
  });
  function Probe() {
    useLocalInventoryUpdates(refresh);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    const subscription = vi.mocked(runThreadSubscription).mock.calls[0]![0];
    const head = { threadId: "local-inventory", cursor: 0 };
    const send = (type: string, seq: number) => subscription.onEvent({
      id: `inventory:${seq}`, spaceId: "local", threadId: head.threadId, botId: "local-inventory",
      seq, type: "thread.meta", createdAt: new Date(0).toISOString(),
      payload: { localJournalType: type },
    }, head);
    await act(async () => {
      send("tasks.changed", 1);
      send("routines.changed", 2);
    });
    expect(refresh.mock.calls[0]?.[0]).toEqual(new Set(["tasks.changed", "routines.changed"]));
    await act(async () => {
      send("artifacts.changed", 3);
      release();
    });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(refresh.mock.calls[1]?.[0]).toEqual(new Set(["artifacts.changed"]));
  } finally { release(); await act(async () => root.unmount()); }
});

it.each([
  ["messages.changed", { conversationId: "other" }, false],
  ["tasks.changed", { conversationId: "other", reportConversationId: "session-a" }, true],
  ["conversations.changed", { id: "other" }, false],
  ["conversations.cleared", { id: "session-a" }, true],
  ["conversations.main", { id: "other" }, false],
  ["runs.changed", { sessionKey: "agent:example:explicit:livingbot-other" }, false],
  ["runs.changed", { sessionKey: "agent:example:explicit:livingbot-session-a" }, true],
  ["runs.changed", { sessionKey: "agent:example:livingbot:group:session-a" }, true],
  ["runs.changed", { sessionKey: "agent:example:cron:job" }, true],
  ["usage.recorded", {}, false],
  ["readState.changed", { conversationId: "session-a" }, false],
  ["artifacts.changed", { conversationId: "session-a" }, true],
  ["history.reconciled", { conversationId: "session-a" }, true],
  ["kernel.disconnected", {}, true],
  ["journal.reset", {}, true],
  ["queuedMessages.changed", { conversationId: "session-a" }, true],
  ["queuedMessages.changed", { conversationId: "other" }, false],
  ["queuedMessages.removed", { conversationId: "session-a" }, true],
  ["queuedMessages.removed", { conversationId: "other" }, false],
] as const)("scopes %s before reading history (%j)", (type, data, expected) => {
  expect(localThreadEventMatches({ type, data }, "session-a", "bot-1")).toBe(expected);
});

it("does not reload history for other conversations or a burst already covered by a read", async () => {
  const reads = vi.fn();
  let initial = true;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/snapshot") return Response.json({
      bots: [{ id: "bot-1", name: "Bot" }],
      conversations: [{ id: "session-a", kind: "private", botIds: ["bot-1"] }],
      tasks: [],
    });
    if (url.pathname.endsWith("/messages")) {
      reads();
      const cursor = initial ? 10 : 100;
      initial = false;
      return Response.json({ messages: [], cursor });
    }
    if (url.pathname === "/api/events") {
      const events = [
        { cursor: 11, type: "messages.changed", data: { conversationId: "other" } },
        ...Array.from({ length: 89 }, (_, index) => ({
          cursor: index + 12, type: "messages.changed", data: { conversationId: "session-a" },
        })),
        { cursor: 101, type: "heartbeat", data: {} },
      ];
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(events.map((event) =>
            `data: ${JSON.stringify(event)}\n\n`).join("")));
        },
      }));
    }
    return Response.json({});
  }));
  await localRpc("threads.get", { botId: "bot-1", taskSessionId: "session-a" });
  const abort = new AbortController();
  try {
    for await (const event of localThreadSubscription(
      { botId: "bot-1", taskSessionId: "session-a", cursor: 10 }, abort.signal,
    )) {
      if (event.type === "heartbeat") break;
    }
    expect(reads).toHaveBeenCalledTimes(2); // initial + one read covering the entire burst
  } finally { abort.abort(); }
});

it("delivers the only reply even when it lands between snapshot and subscription", async () => {
  const target = { botId: "bot-1", taskSessionId: "session-a" };
  let replied = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/snapshot") return Response.json({
      bots: [{ id: "bot-1" }], conversations: [{ id: "session-a", kind: "private", botIds: ["bot-1"] }],
      tasks: [], cursor: 10,
    });
    if (url.pathname.endsWith("/messages")) return Response.json({
      messages: replied ? [message] : [], cursor: replied ? 11 : 10, reset: !replied,
    });
    return new Response('data: {"cursor":11,"type":"messages.changed","data":{"conversationId":"session-a"}}\n\n: heartbeat\n\n');
  }));
  const initial = await localRpc("threads.get", target) as { cursor: number; messages: unknown[] };
  expect(initial.messages).toEqual([]);
  replied = true;
  const events = localThreadSubscription({ ...target, cursor: initial.cursor }, new AbortController().signal);
  try {
    expect((await events.next()).value).toMatchObject({
      type: "thread.message.created", payload: { messageId: message.id },
    });
  } finally { await events.return(undefined); }
});

it("resumes from the earlier run snapshot without replaying the saved history as new", async () => {
  const target = { botId: "bot-1", taskSessionId: "session-a" };
  const run = { id: "run-1", state: "running", createdAt: 1 };
  const paths: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    paths.push(url.pathname + url.search);
    if (url.pathname === "/api/snapshot") return Response.json({
      bots: [{ id: target.botId }],
      conversations: [{ id: target.taskSessionId, kind: "private", botIds: [target.botId] }],
      tasks: [{ id: "task-1", botId: target.botId, conversationId: target.taskSessionId, status: "running", run }],
      cursor: 10,
    });
    if (url.pathname.endsWith("/messages")) {
      const first = !url.searchParams.has("after");
      return Response.json({ messages: first ? [message] : [], cursor: 11, reset: first });
    }
    if (url.pathname === "/api/events") {
      return new Response('data: {"cursor":11,"type":"tasks.changed","data":{"conversationId":"session-a"}}\n\n');
    }
    throw new Error(url.pathname);
  }));
  const snapshot = await localRpc("threads.get", target) as { cursor: number };
  expect(snapshot).toMatchObject({ cursor: 10, activeRuns: [{ id: run.id }], messages: [{ id: message.id }] });
  const events = localThreadSubscription({ ...target, cursor: snapshot.cursor }, new AbortController().signal);
  try {
    expect((await events.next()).value).toMatchObject({ type: "thread.meta" });
    expect(paths).toContain("/api/events?after=10");
    expect(paths).toContain("/api/conversations/session-a/messages?after=11");
    expect(paths).not.toContain("/api/tasks/task-1");
  } finally { await events.return(undefined); }
});
