/**
 * Full-duplex voice session over the qwen-audio-agent Gateway.
 *
 * The Gateway speaks a small JSON protocol over one WebSocket at
 * `<origin>/qwen-audio/api/realtime` (subprotocol `qwaudio.gcp.v6`). The browser
 * captures the microphone as 16 kHz mono PCM, ships base64 chunks as
 * `audio.append` client events, and plays the `audio.delta` chunks (24 kHz mono
 * PCM) the model streams back. Server VAD does the turn taking, so the model
 * can be interrupted by simply cancelling playback; `interrupt` tells the
 * Gateway to drop the rest of the current response.
 *
 * This module only deals with the sound: connection, capture, playback and the
 * events the call card needs (mic level, speaking, transcript). It does not
 * know about React or the chat thread.
 */

/** How the Gateway names the events we care about. */
import { localVoiceFetch } from "./local-workbench.js";

const PROTOCOL_VERSION = "7.0.0";
const SUBPROTOCOL = "qwaudio.gcp.v6";
const CLIENT_LABEL = "LivingBot";

export type RealtimeVoiceStatus = "connecting" | "ready" | "reconnecting" | "failed";

export type RealtimeVoiceState = {
  status: RealtimeVoiceStatus;
  /** RMS of the microphone signal (0–1), updated about 10x a second. */
  micLevel: number;
  /** True while the model's audio is being played. */
  speaking: boolean;
  /** Text the user said (interim then final). */
  heard: string;
  /** Text the model said (interim then final). */
  reply: string;
};

export type RealtimeVoiceOptions = {
  /** Same-origin base, e.g. `/qwen-audio`, turned into ws(s)://host/qwen-audio/api/realtime. */
  path: string;
  /** One voice session per Bot: its chat-side memory is paired with this id. */
  sessionId: string;
  onState: (state: RealtimeVoiceState) => void;
  /** A finished user or assistant utterance. */
  onTranscript?: (role: "user" | "assistant", text: string) => void;
  /** Progress of background work the call handed to the Bot, for the call card. */
  onTask?: (task: { id: string; title: string; status: string; latest?: string }) => void;
  onError?: (message: string) => void;
  /** Text the caller said together with the wake word; sent as the first turn once ready. */
  initialText?: string;
  callStartedAt?: number;
  gatewayReadyMs?: number;
};

export type RealtimeVoiceDiagnostics = {
  format: "livingbot-realtime-voice-diagnostics-v1";
  durationMs: number;
  first: Record<string, number | undefined>;
  audio: {
    uplinkPackets: number;
    uplinkSamples: number;
    downlinkChunks: number;
    downlinkSamples: number;
  };
  interruptionsMs: number[];
  reconnectsMs: number[];
  errors: number;
  events: { atMs: number; event: string }[];
};

const MIC_RATE = 16000;
const PLAY_RATE = 24000;
// Keep packets small enough for natural barge-in while avoiding one WebSocket
// message for every 128-frame AudioWorklet callback (~2.7 ms at 48 kHz).
const CHUNK_SAMPLES = 320; // 20 ms at 16 kHz

/**
 * AudioWorklet that hands the raw capture frames to the main thread.
 * This is the official qwen-audio capture worklet verbatim: it just forwards
 * each 128-frame block; all resampling happens on the main thread so the
 * resampler state can be shared with the rest of the audio code.
 */
const WORKLET_SOURCE = `
class Capture extends AudioWorkletProcessor {
  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0];
    if (input && input.length) {
      const samples = new Float32Array(input);
      this.port.postMessage({ type: "samples", samples: samples.buffer }, [samples.buffer]);
    }
    for (const channel of outputs[0] || []) channel.fill(0);
    return true;
  }
}
registerProcessor("livingbot-capture", Capture);
`;

/** Official-style linear resampler (copied from the qwen-audio WebUI). */
function createResampler() {
  let inputRate = 0;
  let outputRate = 0;
  let tail = new Float32Array(0);
  let cursor = 0;
  let emitted = 0;
  let consumed = 0;
  const reset = () => {
    inputRate = 0;
    outputRate = 0;
    tail = new Float32Array(0);
    cursor = 0;
    emitted = 0;
    consumed = 0;
  };
  const rates = (input: number, output: number): [number, number] => {
    const i = Number(input);
    const o = Number(output);
    if (!Number.isFinite(i) || i <= 0)
      throw new RangeError("input sample rate must be a positive number");
    if (!Number.isFinite(o) || o <= 0)
      throw new RangeError("output sample rate must be a positive number");
    if (i !== inputRate || o !== outputRate) {
      reset();
      inputRate = i;
      outputRate = o;
    }
    return [i, o];
  };
  const pull = (flush: boolean): Float32Array => {
    const step = inputRate / outputRate;
    const limit = Math.max(1, Math.round(consumed / step));
    const out: number[] = [];
    while (cursor + 1 < tail.length && emitted < limit) {
      const index = Math.floor(cursor);
      const fraction = cursor - index;
      const next = Math.min(tail.length - 1, index + 1);
      out.push(tail[index]! * (1 - fraction) + tail[next]! * fraction);
      cursor += step;
      emitted += 1;
    }
    if (flush) {
      while (cursor < tail.length && emitted < limit) {
        const index = Math.floor(cursor);
        const fraction = cursor - index;
        const next = Math.min(tail.length - 1, index + 1);
        out.push(tail[index]! * (1 - fraction) + tail[next]! * fraction);
        cursor += step;
        emitted += 1;
      }
    }
    const drop = Math.min(tail.length, Math.floor(cursor));
    if (drop > 0) {
      tail = tail.slice(drop);
      cursor -= drop;
    }
    return Float32Array.from(out);
  };
  return {
    process(chunk: Float32Array, input: number, output: number): Float32Array {
      if (!chunk?.length) return new Float32Array(0);
      const [i, o] = rates(input, output);
      if (i === o) return chunk;
      const merged = new Float32Array(tail.length + chunk.length);
      merged.set(tail);
      merged.set(chunk, tail.length);
      tail = merged;
      consumed += chunk.length;
      return pull(false);
    },
    flush(): Float32Array {
      if (!inputRate || !outputRate || inputRate === outputRate) {
        reset();
        return new Float32Array(0);
      }
      const out = pull(true);
      reset();
      return out;
    },
    reset,
  };
}

/** PCM16 little-endian mono → base64 (official wire encoding). */
function encodePcm16(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index]!));
    view.setInt16(index * 2, value * 32767, true);
  }
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** base64 PCM16 little-endian mono → Float32 at the given sample rate. */
function decodePcm16(text: string): Float32Array {
  const binary = atob(text);
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(Math.floor(bytes.length / 2));
  for (let index = 0; index < out.length; index += 1) {
    out[index] = view.getInt16(index * 2, true) / 32768;
  }
  return out;
}

function eventId(): string {
  return `evt_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

export class RealtimeVoice {
  private readonly options: RealtimeVoiceOptions;
  private readonly startedAt: number;
  private readonly first: Record<string, number | undefined> = {};
  private readonly events: RealtimeVoiceDiagnostics["events"] = [];
  private readonly interruptionsMs: number[] = [];
  private readonly reconnectsMs: number[] = [];
  private uplinkPackets = 0;
  private uplinkSamples = 0;
  private downlinkChunks = 0;
  private downlinkSamples = 0;
  private hasConnected = false;
  private errors = 0;
  private socket: WebSocket | undefined;
  private captureContext: AudioContext | undefined;
  private playbackContext: AudioContext | undefined;
  private worklet: AudioWorkletNode | undefined;
  private source: MediaStreamAudioSourceNode | undefined;
  private stream: MediaStream | undefined;
  private playbackSources = new Set<AudioBufferSourceNode>();
  /** Invalidates source-ended callbacks when playback is interrupted or cleared. */
  private playbackGeneration = 0;
  /** When the next queued buffer should start on the playback clock. */
  private nextPlayAt = 0;
  private stopped = false;
  private reconnectTimer: number | undefined;
  private handshakeTimer: number | undefined;
  private reconnectAttempt = 0;
  private state: RealtimeVoiceState = {
    status: "connecting",
    micLevel: 0,
    speaking: false,
    heard: "",
    reply: "",
  };
  private levelTimer: number | undefined;
  private lastLevelAt = 0;
  private muted = false;
  /** The wake-word remainder is submitted once, as soon as the session is ready. */
  private initialTextSent = false;
  /** Response whose audio is playing; playback.ended reports it back. */
  private responseId: string | undefined;
  /** Official linear resampler from context rate to 16 kHz. */
  private resampler: ReturnType<typeof createResampler> | undefined;
  /** Resampled microphone frames waiting for the next 20 ms wire packet. */
  private micBuffer: number[] = [];

  constructor(options: RealtimeVoiceOptions) {
    this.options = options;
    this.startedAt = options.callStartedAt ?? performance.now();
    if (options.gatewayReadyMs !== undefined) this.first.gatewayReadyMs = options.gatewayReadyMs;
  }

  diagnostics(): RealtimeVoiceDiagnostics {
    return {
      format: "livingbot-realtime-voice-diagnostics-v1",
      durationMs: Math.round(performance.now() - this.startedAt),
      first: { ...this.first },
      audio: {
        uplinkPackets: this.uplinkPackets,
        uplinkSamples: this.uplinkSamples,
        downlinkChunks: this.downlinkChunks,
        downlinkSamples: this.downlinkSamples,
      },
      interruptionsMs: [...this.interruptionsMs],
      reconnectsMs: [...this.reconnectsMs],
      errors: this.errors,
      events: [...this.events],
    };
  }

  private mark(event: string): number {
    const atMs = Math.max(0, Math.round(performance.now() - this.startedAt));
    this.events.push({ atMs, event });
    return atMs;
  }

  get current(): RealtimeVoiceState {
    return this.state;
  }

  private publish(patch: Partial<RealtimeVoiceState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onState(this.state);
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.openMicrophone();
    this.connect();
  }

  private async openMicrophone(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.first.microphoneReadyMs = this.mark("microphone_ready");
    this.captureContext = new AudioContext();
    // Browsers may start an AudioContext suspended until a user gesture resumes it;
    // a suspended context never runs the worklet, so no audio would ever be sent.
    if (this.captureContext.state === "suspended") {
      await this.captureContext.resume().catch(() => undefined);
    }
    const blob = new Blob([WORKLET_SOURCE], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    try {
      await this.captureContext.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    this.source = this.captureContext.createMediaStreamSource(this.stream);
    this.worklet = new AudioWorkletNode(this.captureContext, "livingbot-capture");
    this.source.connect(this.worklet);
    // The worklet still needs a sink to be pulled; a muted gain keeps it silent.
    const sink = this.captureContext.createGain();
    sink.gain.value = 0;
    this.worklet.connect(sink);
    sink.connect(this.captureContext.destination);
    const resampler = createResampler();
    this.resampler = resampler;
    this.worklet.port.onmessage = (event) => {
      const data = event.data as { type?: string; samples?: ArrayBuffer } | undefined;
      if (!data || data.type !== "samples" || !data.samples) return;
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN || this.muted) return;
      const raw = new Float32Array(data.samples);
      this.trackLevel(raw);
      // Official pipeline: resample the context-rate frames to 16 kHz, then
      // encode PCM16 base64. `audio.append` is the v6 alias of
      // `input_audio_buffer.append`; the Gateway buffers until ready.
      const rate = this.captureContext?.sampleRate ?? 48000;
      const resampled = resampler.process(raw, rate, MIC_RATE);
      if (!resampled.length) return;
      for (const sample of resampled) this.micBuffer.push(sample);
      while (this.micBuffer.length >= CHUNK_SAMPLES) {
        const packet = Float32Array.from(this.micBuffer.splice(0, CHUNK_SAMPLES));
        this.uplinkPackets += 1;
        this.uplinkSamples += packet.length;
        this.send({
          type: "audio.append",
          event_id: eventId(),
          audio: encodePcm16(packet),
        });
      }
    };
  }

  private trackLevel(samples: Float32Array): void {
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) {
      const value = samples[index] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / Math.max(1, samples.length));
    const now = performance.now();
    if (now - this.lastLevelAt > 80) {
      this.lastLevelAt = now;
      this.publish({ micLevel: Math.min(1, rms * 6) });
    }
  }

  private wsUrl(): string {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const base = new URL(this.options.path, location.origin);
    base.pathname = `${base.pathname.replace(/\/+$/, "")}/api/realtime`;
    base.searchParams.set("sessionId", this.options.sessionId);
    return `${protocol}//${location.host}${base.pathname}${base.search}`;
  }

  private connect(): void {
    if (this.stopped) return;
    this.publish({ status: this.state.status === "reconnecting" ? "reconnecting" : "connecting" });
    const socket = new WebSocket(this.wsUrl(), SUBPROTOCOL);
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.first.socketOpenMs ??= this.mark("socket_open");
      this.handshakeTimer = window.setTimeout(() => {
        if (this.socket === socket && this.state.status !== "ready") socket.close();
      }, 10_000);
      socket.send(
        JSON.stringify({
          type: "session.hello",
          event_id: eventId(),
          protocol: { min: PROTOCOL_VERSION, max: PROTOCOL_VERSION },
          client: {
            type: "web",
            version: "2.0.0",
            instance_id: this.options.sessionId,
            label: CLIENT_LABEL,
          },
          capabilities: ["input.audio", "playback.receipts", "session.heartbeat"],
          connection: {
            voice_enabled: true,
            input_enabled: true,
            output_enabled: true,
            text_only: false,
          },
        }),
      );
    };
    socket.onmessage = (event) => this.receive(event.data);
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      if (this.handshakeTimer !== undefined) window.clearTimeout(this.handshakeTimer);
      this.handshakeTimer = undefined;
      if (this.stopped) return;
      if (this.hasConnected) this.reconnectsMs.push(this.mark("reconnect"));
      this.publish({ status: "reconnecting", speaking: false });
      const delay = Math.min(1500 * 2 ** this.reconnectAttempt, 15_000);
      this.reconnectAttempt += 1;
      this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
    };
    socket.onerror = () => {
      // Closing here guarantees the reconnect path even if a browser doesn't
      // emit close after an error on the opening handshake.
      if (this.socket === socket) {
        this.errors += 1;
        this.mark("connection_error");
        socket.close();
      }
    };
  }

  private markReady(): void {
    if (this.handshakeTimer !== undefined) window.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = undefined;
    this.reconnectAttempt = 0;
    this.hasConnected = true;
    this.first.sessionReadyMs ??= this.mark("session_ready");
    this.publish({ status: "ready" });
    const initialText = this.options.initialText?.trim();
    if (initialText && !this.initialTextSent) {
      this.initialTextSent = true;
      this.send({
        type: "input.message",
        event_id: eventId(),
        parts: [{ type: "text", text: initialText }],
      });
    }
  }

  private send(message: Record<string, unknown>): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  private receive(raw: string): void {
    let message: Record<string, any>;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    switch (message.type) {
      case "session.ready":
        this.markReady();
        break;
      case "voice.connection":
        if (message.state === "connected") this.markReady();
        break;
      case "voice.ready":
        this.markReady();
        break;
      case "audio.delta": {
        if (typeof message.audio !== "string" || !message.audio) return;
        const responseId =
          typeof message.responseId === "string" ? message.responseId : this.responseId;
        const sampleRate = typeof message.sampleRate === "number" ? message.sampleRate : undefined;
        const samples = decodePcm16(message.audio);
        this.downlinkChunks += 1;
        this.downlinkSamples += samples.length;
        this.first.audioReceivedMs ??= this.mark("audio_received");
        this.play(samples, responseId ?? "", sampleRate);
        break;
      }
      case "response.started":
        this.mark("response_started");
        if (typeof message.responseId === "string") this.responseId = message.responseId;
        break;
      case "response.interrupted":
      case "playback.clear":
        this.clearPlayback();
        this.publish({ speaking: false });
        break;
      case "transcript.delta":
      case "transcript.final": {
        const role = message.role === "user" ? "user" : "assistant";
        const content = String(message.content ?? "");
        if (role === "user") {
          this.publish({ heard: content });
        } else {
          this.publish({ reply: content });
        }
        if (message.type === "transcript.final" && content) {
          const key = role === "user" ? "firstUserTranscriptMs" : "firstAssistantTranscriptMs";
          this.first[key] ??= this.mark(
            role === "user" ? "user_transcript" : "assistant_transcript",
          );
          this.options.onTranscript?.(role, content);
        }
        break;
      }
      case "task.updated":
      case "task.progress":
      case "task.started":
      case "task.completed": {
        const id = String(message.taskId ?? message.task_id ?? "");
        const title = String(message.objective ?? message.title ?? message.message ?? "").trim();
        const status =
          message.status ?? (message.type === "task.completed" ? "completed" : "running");
        if (id) this.options.onTask?.({ id, title, status: String(status), latest: title });
        break;
      }
      case "playback.ended":
      case "playback.cancelled":
        break;
      case "error":
        this.errors += 1;
        this.mark("provider_error");
        this.options.onError?.(String(message.message ?? message.error?.message ?? "实时语音出错"));
        break;
      default:
        break;
    }
  }

  /**
   * Schedules one delta on the playback clock. This is deliberately synchronous:
   * the resume() promise of a freshly created context must not let several
   * deltas race each other onto the same slot of `nextPlayAt` — that would put
   * them back on top of one another and turn the voice into noise.
   */
  private play(samples: Float32Array, responseId: string, sampleRate?: number): void {
    if (this.stopped) return;
    this.playbackContext ??= new AudioContext();
    const context = this.playbackContext;
    if (context.state === "suspended") void context.resume().catch(() => undefined);
    const buffer = context.createBuffer(1, samples.length, sampleRate ?? PLAY_RATE);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    this.playbackSources.add(source);
    const generation = this.playbackGeneration;
    source.onended = () => {
      // stop() dispatches `ended` asynchronously in browsers. A callback from
      // a response the user already interrupted must not acknowledge playback
      // as complete to the Gateway.
      if (generation !== this.playbackGeneration) return;
      this.playbackSources.delete(source);
      if (this.playbackSources.size === 0) this.finishPlayback(responseId);
    };
    // Audio arrives in many small deltas. Starting each one at `currentTime`
    // would pile them on top of each other and turn speech into noise; queue
    // them one after the other on the playback clock instead.
    const now = context.currentTime;
    const startAt = Math.max(now + 0.02, this.nextPlayAt);
    this.nextPlayAt = startAt + buffer.duration;
    if (!this.state.speaking) this.publish({ speaking: true });
    this.first.playbackStartedMs ??= this.mark("playback_started");
    try {
      source.start(startAt);
    } catch {
      this.playbackSources.delete(source);
      if (this.playbackSources.size === 0) this.publish({ speaking: false });
    }
  }

  private finishPlayback(responseId: string | undefined): void {
    this.publish({ speaking: false });
    if (responseId) {
      this.send({ type: "playback.ended", event_id: eventId(), responseId });
    }
  }

  /** Stops the model's speech immediately (barge-in or hang-up). */
  interrupt(): void {
    if (this.state.speaking) {
      this.interruptionsMs.push(this.mark("interrupt"));
      this.clearPlayback();
      this.send({ type: "interrupt", event_id: eventId() });
      this.publish({ speaking: false });
    }
  }

  private clearPlayback(): void {
    // Advance before stop(): some implementations dispatch `ended` inline.
    this.playbackGeneration += 1;
    for (const source of this.playbackSources) {
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
    }
    this.playbackSources.clear();
    this.nextPlayAt = 0;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.worklet?.port.postMessage(muted ? "pause" : "resume");
    if (muted) this.publish({ micLevel: 0 });
  }

  /** Tell the Gateway we are done with playback and cancel any live response. */
  end(): void {
    this.stopped = true;
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    if (this.handshakeTimer !== undefined) window.clearTimeout(this.handshakeTimer);
    this.handshakeTimer = undefined;
    try {
      this.send({ type: "interrupt", event_id: eventId() });
    } catch {
      /* socket already closed */
    }
    this.clearPlayback();
    try {
      this.socket?.close();
    } catch {
      /* already closed */
    }
    this.socket = undefined;
    this.resampler?.reset();
    this.resampler = undefined;
    this.micBuffer = [];
    this.worklet?.disconnect();
    this.source?.disconnect();
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    void this.captureContext?.close().catch(() => undefined);
    void this.playbackContext?.close().catch(() => undefined);
    this.captureContext = undefined;
    this.playbackContext = undefined;
    this.worklet = undefined;
    this.source = undefined;
    this.stream = undefined;
  }
}

/** One call at a time, shared by the call card the way the thread store is. */
let active: RealtimeVoice | undefined;
let lastDiagnostics: RealtimeVoiceDiagnostics | undefined;
let activeState: RealtimeVoiceState = {
  status: "connecting",
  micLevel: 0,
  speaking: false,
  heard: "",
  reply: "",
};
const listeners = new Set<() => void>();

export function getRealtimeVoiceState(): RealtimeVoiceState {
  return activeState;
}

export function subscribeRealtimeVoice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publishActive(next: RealtimeVoiceState): void {
  activeState = next;
  for (const listener of listeners) listener();
}

export type RealtimeCallOptions = {
  /** The Bot being called: the workbench boots its Gateway before we connect. */
  botId: string;
  path: string;
  /** Fixed per Bot so the voice history stays with the Bot, not one global session. */
  sessionId?: string;
  /** The caller's words after the wake name, sent as the first turn when the session is ready. */
  initialText?: string;
  onTranscript?: (role: "user" | "assistant", text: string) => void;
  onTask?: (task: { id: string; title: string; status: string; latest?: string }) => void;
  onError?: (message: string) => void;
  onEnded?: () => void;
};

export async function startRealtimeCall(options: RealtimeCallOptions): Promise<void> {
  endRealtimeCall();
  const callStartedAt = performance.now();
  // Boot (or reuse) the qwen-audio Gateway for this Bot first: its origin is the
  // server we then connect to. The workbench proxy forwards /qwen-audio/* to it.
  const boot = await localVoiceFetch("/api/voice/qwen-audio/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ botId: options.botId }),
  });
  if (!boot.ok) {
    const body = (await boot.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || "实时语音服务不可用");
  }
  const bootBody = (await boot.json().catch(() => ({}))) as { path?: string };
  const voice = new RealtimeVoice({
    // The server returns a short-lived ticket. A WebSocket cannot attach the
    // app's bearer header, so carry that ticket into the upgrade URL.
    path: bootBody.path || options.path,
    sessionId: options.sessionId ?? `livingbot-${options.botId}`,
    initialText: options.initialText,
    callStartedAt,
    gatewayReadyMs: Math.round(performance.now() - callStartedAt),
    onState: publishActive,
    onTranscript: options.onTranscript,
    onTask: options.onTask,
    onError: options.onError,
  });
  active = voice;
  try {
    await voice.start();
  } catch (error) {
    lastDiagnostics = voice.diagnostics();
    if (active === voice) {
      active = undefined;
      publishActive({ ...activeState, status: "failed" });
    }
    voice.end();
    throw error;
  }
}

export function endRealtimeCall(): void {
  if (active) lastDiagnostics = active.diagnostics();
  active?.end();
  active = undefined;
}

/** Save a transcript-free timing report for a manual call test. */
export function saveRealtimeVoiceDiagnostics(): void {
  const report = getRealtimeVoiceDiagnostics();
  if (!report) return;
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `livingbot-voice-diagnostics-${new Date().toISOString().replaceAll(":", "-")}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function getRealtimeVoiceDiagnostics(): RealtimeVoiceDiagnostics | undefined {
  return active?.diagnostics() ?? lastDiagnostics;
}

export function setRealtimeMuted(muted: boolean): void {
  active?.setMuted(muted);
}

export function interruptRealtime(): void {
  active?.interrupt();
}
