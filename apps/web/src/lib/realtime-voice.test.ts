import { afterEach, expect, it, vi } from "vitest";
import {
  endRealtimeCall,
  getRealtimeVoiceDiagnostics,
  interruptRealtime,
  startRealtimeCall,
} from "./realtime-voice";

vi.mock("./local-workbench.js", () => ({
  localVoiceFetch: vi.fn(async () => new Response("{}", { status: 200 })),
}));

class FakeAudioBufferSource {
  buffer: { duration: number } | null = null;
  onended: (() => void) | null = null;
  start() {}
  stop() {}
  connect() {}
  finish() {
    this.onended?.();
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  readonly state = "running";
  readonly sampleRate = 48_000;
  readonly currentTime = 0;
  readonly destination = {};
  readonly audioWorklet = { addModule: async () => undefined };
  readonly sources: FakeAudioBufferSource[] = [];
  closed = false;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }

  createGain() {
    return { gain: { value: 1 }, connect() {} };
  }

  createBuffer(_channels: number, samples: number, sampleRate: number) {
    return {
      duration: samples / sampleRate,
      copyToChannel() {},
    };
  }

  createBufferSource() {
    const source = new FakeAudioBufferSource();
    this.sources.push(source);
    return source;
  }

  async close() {
    this.closed = true;
  }
}

class FakeAudioWorkletNode {
  static latest: FakeAudioWorkletNode | undefined;
  readonly port = { onmessage: null as ((event: MessageEvent) => void) | null, postMessage() {} };
  constructor() {
    FakeAudioWorkletNode.latest = this;
  }
  connect() {}
  disconnect() {}
}

class FakeWebSocket {
  static readonly OPEN = 1;
  static latest: FakeWebSocket | undefined;
  readonly readyState = FakeWebSocket.OPEN;
  readonly sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(_url: string, _protocol: string) {
    FakeWebSocket.latest = this;
    queueMicrotask(() => this.onopen?.());
  }

  send(raw: string) {
    this.sent.push(JSON.parse(raw) as Record<string, unknown>);
  }

  close() {
    this.onclose?.();
  }

  receive(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<string>);
  }
}

function installBrowserAudioMocks() {
  FakeAudioContext.instances = [];
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("location", { protocol: "http:", host: "localhost", origin: "http://localhost" });
  vi.stubGlobal("window", {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
    },
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice-test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
}

afterEach(() => {
  endRealtimeCall();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("does not acknowledge playback after the user interrupts it", async () => {
  installBrowserAudioMocks();
  await startRealtimeCall({ botId: "bot-test", path: "/qwen-audio" });
  await Promise.resolve();

  const socket = FakeWebSocket.latest;
  expect(socket).toBeDefined();
  socket?.receive({ type: "session.ready" });
  socket?.receive({
    type: "transcript.final",
    role: "user",
    content: "private transcript must not ship",
  });
  socket?.receive({ type: "transcript.final", role: "assistant", content: "private reply" });
  socket?.receive({ type: "response.started", responseId: "response-1" });
  socket?.receive({ type: "audio.delta", responseId: "response-1", audio: "AAAAAA==" });
  const source = FakeAudioContext.instances.at(-1)?.sources[0];
  expect(source).toBeDefined();

  interruptRealtime();
  // Browsers may deliver `ended` after stop() returns.
  source?.finish();

  expect(socket?.sent.some((event) => event.type === "playback.ended")).toBe(false);
  expect(socket?.sent.some((event) => event.type === "interrupt")).toBe(true);
  const diagnostics = getRealtimeVoiceDiagnostics();
  expect(diagnostics?.first.sessionReadyMs).toBeDefined();
  expect(diagnostics?.first.firstUserTranscriptMs).toBeDefined();
  expect(diagnostics?.first.firstAssistantTranscriptMs).toBeDefined();
  expect(diagnostics?.first.audioReceivedMs).toBeDefined();
  expect(diagnostics?.audio.downlinkChunks).toBe(1);
  expect(JSON.stringify(diagnostics)).not.toContain("private transcript");
  expect(JSON.stringify(diagnostics)).not.toContain("private reply");
});

it("submits the wake remainder as the first text turn once the session is ready", async () => {
  installBrowserAudioMocks();
  await startRealtimeCall({
    botId: "bot-test",
    path: "/qwen-audio",
    initialText: "帮我看下日程",
  });
  await Promise.resolve();
  const socket = FakeWebSocket.latest;
  expect(socket?.sent.some((event) => event.type === "input.message")).toBe(false);
  socket?.receive({ type: "session.ready" });
  const message = socket?.sent.find((event) => event.type === "input.message");
  expect(message?.parts).toEqual([{ type: "text", text: "帮我看下日程" }]);
  socket?.receive({ type: "session.ready" });
  expect(socket?.sent.filter((event) => event.type === "input.message")).toHaveLength(1);
});

it("aggregates microphone frames into 20 ms diagnostic packets", async () => {
  installBrowserAudioMocks();
  await startRealtimeCall({ botId: "bot-test", path: "/qwen-audio" });
  await Promise.resolve();
  const socket = FakeWebSocket.latest;
  socket?.receive({ type: "session.ready" });
  const worklet = FakeAudioWorkletNode.latest;
  for (let index = 0; index < 8; index += 1) {
    worklet?.port.onmessage?.({
      data: { type: "samples", samples: new Float32Array(128).buffer },
    } as MessageEvent);
  }

  const report = getRealtimeVoiceDiagnostics();
  expect(report?.audio.uplinkPackets).toBe(1);
  expect(report?.audio.uplinkSamples).toBe(320);
  expect(socket?.sent.filter((event) => event.type === "audio.append")).toHaveLength(1);
});
