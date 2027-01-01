// @vitest-environment jsdom
import type { Bot } from "@livingbot/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeBotVoicePreferences } from "../../lib/voice-assistant-pref";
import { VoiceAssistant } from "./VoiceAssistant";

const fake = vi.hoisted(() => ({
  configure: vi.fn(),
  subscribe: vi.fn(),
  emitWake: null as ((event: { type: "wake"; word: string }) => void) | null,
  startCall: vi.fn(),
  call: null as any,
  announce: vi.fn(() => true),
  get: vi.fn(),
  prepare: vi.fn(),
}));
vi.mock("../../lib/call-session", () => ({
  startCall: fake.startCall,
  useCallSession: () => fake.call,
  getSnapshot: () => fake.call,
}));
vi.mock("../../lib/voice-wake", () => ({
  configureVoiceWake: fake.configure,
  subscribeVoiceWake: (
    handler: (event: { type: "wake"; word: string }) => void,
    signal: AbortSignal,
  ) => fake.subscribe(handler, signal),
}));
vi.mock("../../lib/space-rpc", () => ({ useSpaceRpc: () => client }));
vi.mock("../../lib/tts", () => ({
  speaker: { subscribe: () => () => undefined, isSpeaking: () => false },
}));
vi.mock("../../lib/dictation", () => ({ dictation: { subscribe: () => () => undefined } }));
vi.mock("../../lib/announcer", async (original) => ({
  ...(await original<typeof import("../../lib/announcer")>()),
  announcer: { announce: fake.announce, clear: vi.fn(), setBlockedCheck: vi.fn() },
}));
vi.mock("@livingbot/ui-web", () => ({
  Button: ({ children, variant: _variant, size: _size, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
}));
const client = { threads: { get: fake.get }, voice: { prepare: fake.prepare } };
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const bot = (id = "a", patch: Partial<Bot> = {}) =>
  ({
    id,
    name: id === "a" ? "阿蓝 | 财务助手" : "小雨",
    spaceId: "space",
    archivedAt: null,
    color: "",
    status: "idle",
    preview: "",
    updatedAt: "1",
    ...patch,
  }) as Bot;
const prefs = (id: string, wakeEnabled = true, notifyEnabled = false) =>
  writeBotVoicePreferences(id, { wakeEnabled, notifyEnabled, aliases: [] });
const settle = (ms = 180) => new Promise((resolve) => setTimeout(resolve, ms));
async function render(bots: Bot[], activeBotId?: string) {
  await act(async () => root.render(<VoiceAssistant bots={bots} activeBotId={activeBotId} />));
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.call = null;
  fake.emitWake = null;
  localStorage.clear();
  fake.configure.mockResolvedValue({ state: "listening", words: [] });
  fake.subscribe.mockImplementation(
    async (handler: (event: { type: "wake"; word: string }) => void, signal: AbortSignal) => {
      fake.emitWake = handler;
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  );
  fake.announce.mockReturnValue(true);
  fake.get.mockResolvedValue({ run: null, messages: [] });
  fake.prepare.mockResolvedValue({ ready: true, utterances: ["检查完成，请查看结果"] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("publishes enabled bots to the local listener and wakes them straight into a realtime call", async () => {
  prefs("a");
  await render([bot(), bot("b")]);
  await act(async () => settle());
  expect(fake.configure).toHaveBeenLastCalledWith({
    bots: [{ id: "a", name: "阿蓝 | 财务助手", aliases: [] }],
    paused: false,
  });
  expect(host.textContent).toBe("");

  // A local wake hit alone starts that Bot's full-duplex realtime call and shows no standby panel.
  await act(async () => fake.emitWake?.({ type: "wake", word: "阿蓝" }));
  expect(fake.startCall).toHaveBeenLastCalledWith(
    expect.objectContaining({ botId: "a", realtime: true, firstUtterance: "" }),
  );
  expect(host.textContent).toBe("");
});

it("pauses the listener and ignores wake hits while a call owns the microphone", async () => {
  prefs("a");
  fake.call = { botId: "a", botName: "阿蓝 | 财务助手", phase: "listening", engine: "realtime" };
  await render([bot()]);
  await act(async () => settle());
  expect(fake.configure).toHaveBeenLastCalledWith(expect.objectContaining({ paused: true }));
  await act(async () => fake.emitWake?.({ type: "wake", word: "阿蓝" }));
  expect(fake.startCall).not.toHaveBeenCalled();
});

it("shows a listener error and supports retry without changing bot preferences", async () => {
  prefs("a");
  fake.configure.mockResolvedValue({ state: "error", words: [], error: "模型不可用" });
  await render([bot()]);
  await act(async () => settle());
  expect(host.textContent).toContain("模型不可用");
  const retry = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "重试",
  );
  fake.configure.mockClear();
  await act(async () => retry!.click());
  await act(async () => settle());
  expect(fake.configure).toHaveBeenCalledTimes(1);
});

it("notifies a completed reply once using the AI summary instead of the original text", async () => {
  prefs("a", false, true);
  const initial = bot();
  await render([initial]);
  fake.get.mockResolvedValue({
    run: null,
    messages: [
      {
        id: "reply",
        role: "bot",
        blocks: [{ kind: "text", text: "检查完成。无需修改。\n\n详细内容不播报。" }],
      },
    ],
  });
  const final = bot("a", { preview: "错误的预览", updatedAt: "2" });
  await render([final]);
  expect(fake.announce).toHaveBeenCalledWith(
    "收到阿蓝 | 财务助手发来的消息：检查完成，请查看结果",
    "a",
    expect.any(Function),
  );
  expect(fake.prepare).toHaveBeenCalledWith({
    botId: "a",
    text: "检查完成。无需修改。\n\n详细内容不播报。",
    purpose: "notification",
  });
  await render([bot("a", { ...final, updatedAt: "3" })]);
  expect(fake.announce).toHaveBeenCalledOnce();
});

it("suppresses notifications for the visible conversation and for bots that did not opt in", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  prefs("a", false, true);
  await render([bot(), bot("b")], "a");
  await render(
    [bot("a", { updatedAt: "2", preview: "完成" }), bot("b", { updatedAt: "2", preview: "完成" })],
    "a",
  );
  expect(fake.announce).not.toHaveBeenCalled();
});

it("drops notifications while a voice call is running", async () => {
  prefs("a", true, true);
  await render([bot()]);
  fake.call = { botId: "a", botName: "阿蓝 | 财务助手", phase: "listening", engine: "realtime" };
  await render([bot("a", { updatedAt: "2", preview: "完成" })]);
  expect(fake.prepare).not.toHaveBeenCalled();
  expect(fake.announce).not.toHaveBeenCalled();
});

it("establishes a baseline when notifications are enabled during a running task", async () => {
  prefs("a", false, true);
  fake.get.mockResolvedValue({
    run: { status: "running" },
    messages: [{ id: "old", role: "bot", blocks: [{ kind: "text", text: "旧回复。" }] }],
  });
  await render([bot("a", { status: "running" })]);
  expect(fake.announce).not.toHaveBeenCalled();
  fake.get.mockResolvedValue({
    run: null,
    messages: [{ id: "new", role: "bot", blocks: [{ kind: "text", text: "新任务已完成。" }] }],
  });
  fake.prepare.mockResolvedValue({ ready: true, utterances: ["新任务已完成"] });
  await render([bot("a", { updatedAt: "2" })]);
  expect(fake.announce).toHaveBeenCalledWith(
    expect.stringContaining("新任务已完成"),
    "a",
    expect.any(Function),
  );
});
