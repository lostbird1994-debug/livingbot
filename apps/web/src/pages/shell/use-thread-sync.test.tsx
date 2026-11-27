// @vitest-environment jsdom

import type { ProductEvent, ThreadSnapshot } from "@livingbot/contracts";
import { runThreadSubscription } from "@livingbot/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useThreadSync } from "./use-thread-sync";
import { localConnected, openLocalThreadEvents } from "../../lib/local-workbench";

vi.mock("@livingbot/core", async (original) => ({
  ...(await original<typeof import("@livingbot/core")>()),
  runThreadSubscription: vi.fn(async () => {}),
}));
vi.mock("../../lib/query", () => ({
  queryClient: {
    getQueryData: () => undefined,
    setQueryData: vi.fn(),
    invalidateQueries: vi.fn(async () => {}),
  },
}));
vi.mock("@livingbot/core/query", () => ({ fetchFresh: vi.fn(async () => []) }));
vi.mock("../../lib/local-workbench", async (original) => ({
  ...(await original<typeof import("../../lib/local-workbench")>()),
  localConnected: vi.fn(() => false),
  openLocalThreadEvents: vi.fn(async function* () {
    yield { cursor: 0, type: "heartbeat", data: {} };
  }),
}));

const ref = <T,>(current: T) => ({ current });
const flush = () => act(async () => {});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([[false, false], [true, false], [false, true], [true, true]])(
  "coalesces callbacks and drops queued work on leave (group=%s, local=%s)",
  async (inGroup, local) => {
    vi.mocked(localConnected).mockReturnValue(local);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const snapshot = {
      threadId: "thread-1",
      cursor: 1,
      messages: [],
      run: null,
    } as unknown as ThreadSnapshot;
    const resetRead = deferred<ThreadSnapshot>();
    const reads = [deferred<ThreadSnapshot>(), deferred<ThreadSnapshot>()];
    let resetting = false;
    const get = vi.fn(() => resetting ? resetRead.promise : reads[get.mock.calls.length - 1]!.promise);
    let roster = deferred<void>();
    const refreshBots = vi.fn(() => roster.promise);
    const commitSnapshot = vi.fn();
    const input = {
      rpc: { threads: { get } },
      queries: {
        threads: { get: { queryKey: vi.fn(() => ["thread"]) } },
        routines: { list: { queryOptions: vi.fn() }, history: { key: vi.fn(() => ["history"]) } },
        skills: { list: { queryOptions: vi.fn() } },
      },
      thread: {
        snapshot: null,
        snapshotRef: ref(null),
        commitSnapshot,
        updateSnapshot: vi.fn(),
        setRoutines: vi.fn(),
        setRoutinesBotId: vi.fn(),
        setTaughtSkills: vi.fn(),
        setTaughtSkillsBotId: vi.fn(),
        bootstrappedThread: ref(null),
        expandedHistoryThread: ref(null),
        historyEpoch: ref(0),
        messageScroll: ref(null),
        pinnedAroundRef: ref(null),
        resetHistory: vi.fn(),
      },
      computerState: {
        computerRef: ref(null),
        commitComputer: vi.fn(),
        cacheComputerFor: vi.fn(),
        showCachedComputer: vi.fn(),
        computerOpenRef: ref(false),
        computerBotIdRef: ref(null),
        refreshComputerScreen: vi.fn(async () => {}),
      },
      active: inGroup ? undefined : { id: "bot-1", name: "Bot" },
      activeGroup: inGroup ? { id: "group-1", threadId: "thread-1", name: "Group", members: [{ botId: "bot-1" }] } : undefined,
      inGroup,
      groupId: inGroup ? "group-1" : undefined,
      activeBotId: ref(inGroup ? undefined : "bot-1"),
      activeGroupId: ref(inGroup ? "group-1" : undefined),
      botsRef: ref([]),
      searchParamsRef: ref(new URLSearchParams()),
      refreshBots,
      notifyBrowserForEvent: vi.fn(),
      markBotReadIfVisible: vi.fn(),
      markGroupReadOnReply: vi.fn(),
    } as unknown as Parameters<typeof useThreadSync>[0];
    function Probe() {
      useThreadSync(input);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    const subscription = vi.mocked(runThreadSubscription).mock.calls[0]![0];
    if (local) {
      vi.mocked(openLocalThreadEvents).mockImplementation(async function* () {
        yield { cursor: 0, type: "heartbeat", data: {} };
        yield { cursor: 50, type: "journal.reset", data: { floor: 40 } };
        yield { cursor: 51, type: "messages.changed", data: { conversationId: "other-thread" } };
        yield { cursor: 52, type: "messages.changed", data: { conversationId: "thread-1" } };
        yield { cursor: 53, type: "messages.changed", data: { conversationId: "thread-1" } };
      });
      const stream = await subscription.subscribe(12, subscription.signal);
      const iterator = stream[Symbol.asyncIterator]();
      expect((await iterator.next()).value).toMatchObject({ type: "heartbeat" });
      expect(openLocalThreadEvents).toHaveBeenCalledWith(subscription.signal, 12);
      resetting = true;
      const reset = iterator.next();
      resetRead.resolve({ ...snapshot, cursor: 100 });
      await act(async () => { expect((await reset).value).toMatchObject({ type: "thread.meta", seq: 50 }); });
      expect(input.thread.resetHistory).toHaveBeenCalledTimes(1);
      expect(commitSnapshot).toHaveBeenCalledWith({ ...snapshot, cursor: 100 });
      for (const seq of [51, 52, 53]) {
        expect((await iterator.next()).value).toMatchObject({ type: "thread.meta", seq });
      }
      expect(get).toHaveBeenCalledTimes(1);
      roster.resolve();
      await flush();
      roster = deferred<void>();
      get.mockClear();
      refreshBots.mockClear();
      resetting = false;
      await iterator.return?.();
    }
    const event = { type: "run.completed", payload: {}, runId: "run-1" } as ProductEvent;
    const deliver = () => subscription.onEvent(event, snapshot);
    deliver();
    await flush();
    for (let i = 0; i < 100; i++) deliver();
    await flush();
    expect(get).toHaveBeenCalledTimes(1);
    expect(refreshBots).toHaveBeenCalledTimes(1);
    reads[0]!.resolve(snapshot);
    await flush();
    expect(get).toHaveBeenCalledTimes(2);
    expect(commitSnapshot).toHaveBeenCalledWith(snapshot);
    // A pending trailing read from the burst must not run after teardown.
    act(() => root.unmount());
    reads[1]!.resolve(snapshot);
    roster.resolve();
    await flush();
    expect(refreshBots).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(2);
    expect(subscription.signal.aborted).toBe(true);
  },
);
