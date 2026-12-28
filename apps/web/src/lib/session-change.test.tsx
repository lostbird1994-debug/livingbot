// @vitest-environment jsdom
import type { Bot } from "@livingbot/contracts";
import type * as CoreModule from "@livingbot/core";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  answerCall: vi.fn(),
  endCall: vi.fn(),
  send: vi.fn(),
  listen: vi.fn(),
  stop: vi.fn(),
  speak: vi.fn(),
  reload: vi.fn(),
  assign: vi.fn(),
}));

vi.mock("@lingui/core/macro", () => ({ t: (parts: TemplateStringsArray) => parts.join("") }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray | { message: string }, ...values: unknown[]) =>
      "message" in parts ? parts.message : String.raw(parts, ...values),
  }),
}));
vi.mock("@livingbot/ui-web", () => ({
  BotAvatar: () => null,
  defaultBotAvatarValue: () => "",
  Button: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
}));
vi.mock("@livingbot/core", async (importOriginal) => ({
  ...(await importOriginal<typeof CoreModule>()),
  runThreadSubscription: vi.fn(async () => undefined),
}));
vi.mock("./call-pickup.js", () => ({ pickUp: vi.fn(async () => undefined) }));
vi.mock("./dictation.js", () => ({
  dictation: { listen: mocks.listen, stop: mocks.stop, subscribe: () => () => undefined },
}));
vi.mock("./tts.js", () => ({
  speaker: {
    speak: mocks.speak,
    stop: vi.fn(),
    isSpeaking: () => false,
    subscribe: () => () => undefined,
  },
}));
vi.mock("./rpc", () => ({
  clearSpaceSelection: vi.fn(),
  recheckSessionOnUnauthorized: vi.fn(),
  rpc: {
    threads: { answerCall: mocks.answerCall, endCall: mocks.endCall, send: mocks.send },
  },
  selectedSpaceId: () => "space-1",
}));

/** Listeners a previous test's module copy left on the shared window. */
let listeners: Array<[string, EventListenerOrEventListenerObject]> = [];

// Leaving the page is final, so every test loads fresh modules, as a new page would.
async function load() {
  vi.resetModules();
  return {
    calls: await import("./call-session"),
    IncomingCall: (await import("../components/call/IncomingCall")).IncomingCall,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
    if (listener) listeners.push([type, listener]);
    add(type, listener, options);
  });
  vi.stubGlobal("location", { reload: mocks.reload, assign: mocks.assign });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  mocks.endCall.mockResolvedValue({ ok: true });
  mocks.listen.mockResolvedValue(undefined);
  mocks.speak.mockResolvedValue(undefined);
});

afterEach(() => {
  for (const [type, listener] of listeners) window.removeEventListener(type, listener);
  listeners = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

async function inCall(calls: Awaited<ReturnType<typeof load>>["calls"]) {
  calls.syncCallIdentity("user-a");
  calls.startCall({ botId: "bot-a", botName: "Ada" });
  await vi.waitFor(() => expect(mocks.listen).toHaveBeenCalledOnce());
  mocks.stop.mockClear();
}

/** Starts a call with a spoken message still being sent. */
async function inCallWithPendingSend(calls: Awaited<ReturnType<typeof load>>["calls"]) {
  let finishSend!: () => void;
  mocks.send.mockReturnValue(
    new Promise((resolve) => {
      finishSend = () => resolve({ runId: "run-1", taskId: "task-1" });
    }),
  );
  await inCall(calls);
  void mocks.listen.mock.calls[0]?.[0].onFinal?.("book the flight");
  expect(mocks.send).toHaveBeenCalledOnce();
  return () => finishSend();
}

function storageEvent(key: string, newValue: string | null) {
  window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
}

function expectEndedHereOnly(calls: Awaited<ReturnType<typeof load>>["calls"]) {
  expect(calls.getSnapshot()).toBeNull();
  expect(mocks.stop).toHaveBeenCalledWith("cancel");
  expect(mocks.endCall).not.toHaveBeenCalled();
}

it("reloads when another tab confirms another user, not the same one", async () => {
  const { calls } = await load();
  calls.syncCallIdentity("user-a");
  expect(localStorage.getItem(calls.SIGNED_IN_USER_KEY)).toBe("user-a");
  storageEvent(calls.SIGNED_IN_USER_KEY, "user-a");
  expect(mocks.reload).not.toHaveBeenCalled();

  storageEvent(calls.SIGNED_IN_USER_KEY, "user-b");
  expect(mocks.reload).toHaveBeenCalledOnce();
});

it.each([null, "user-b"])(
  "ends the call here and reloads when this tab's user becomes %s",
  async (next) => {
    const { calls } = await load();
    await inCall(calls);
    calls.syncCallIdentity("user-a");
    expect(mocks.reload).not.toHaveBeenCalled();

    calls.syncCallIdentity(next);
    expectEndedHereOnly(calls);
    expect(mocks.reload).toHaveBeenCalledOnce();
  },
);

