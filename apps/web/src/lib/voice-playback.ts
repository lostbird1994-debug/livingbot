/** How far ahead of the speaker audio may be scheduled. Anything later stays in a queue stop() can drop. */
const MAX_SCHEDULED_LEAD_S = 0.2;
/** First chunk starts almost immediately; a few dozen milliseconds covers a short underrun. */
const START_LEAD_S = 0.05;
const JOIN_GAP_S = 0.012;

type QueuedChunk = {
  generation: number;
  turnId: string;
  gap?: number;
  bytes?: Uint8Array;
  rate?: number;
  id?: number;
  text?: string;
};

/** Continuous mono PCM16 playback. Stopping drops queued audio and invalidates scheduled audio. */
export class VoicePlayback {
  private context: AudioContext;
  private nextAt = 0;
  private stopped = false;
  private generation = 0;
  private turnId = "";
  private pumping = false;
  private queue: QueuedChunk[] = [];
  private sources = new Set<AudioBufferSourceNode>();
  private segments: Array<{ id: number; text: string; start: number; end: number }> = [];

  constructor(
    private live: () => boolean,
    private onStart: (text: string) => void,
  ) {
    this.context = new AudioContext();
  }

  get heardText(): string {
    const at = this.context.currentTime;
    return this.segments
      .map((segment) => {
        const fraction = Math.max(
          0,
          Math.min(1, (at - segment.start) / (segment.end - segment.start)),
        );
        const chars = Array.from(segment.text);
        return chars.slice(0, Math.floor(chars.length * fraction)).join("");
      })
      .join("");
  }

  /** Chunks tagged with another turn are dropped, including ones already queued. */
  setTurn(turnId: string): void {
    if (this.turnId === turnId) return;
    this.turnId = turnId;
    this.queue = this.queue.filter((item) => !item.turnId || item.turnId === turnId);
  }

  async push(
    bytes: Uint8Array,
    rate: number,
    id: number,
    text: string,
    turnId = "",
  ): Promise<void> {
    if (!Number.isInteger(rate) || rate < 8000 || rate > 96000 || bytes.length % 2)
      throw new Error("Invalid speech audio");
    if (!this.accepts(turnId) || !bytes.length) return;
    this.queue.push({
      generation: this.generation,
      turnId,
      bytes,
      rate,
      id,
      text,
    });
    await this.pump();
  }

  /** A breath between clauses. A cancelled turn never inserts it. */
  gap(seconds: number, turnId = ""): void {
    if (!this.accepts(turnId) || !(seconds > 0)) return;
    this.queue.push({ generation: this.generation, turnId, gap: seconds });
    void this.pump();
  }

  private accepts(turnId: string): boolean {
    if (!this.live() || this.stopped) return false;
    return !turnId || !this.turnId || turnId === this.turnId;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length && !this.stopped && this.live()) {
        const next = this.queue[0];
        if (!next || next.generation !== this.generation) {
          this.queue.shift();
          continue;
        }
        if (next.turnId && this.turnId && next.turnId !== this.turnId) {
          this.queue.shift();
          continue;
        }
        if (!next.gap && this.nextAt - this.context.currentTime > MAX_SCHEDULED_LEAD_S) {
          await new Promise((resolve) => setTimeout(resolve, 40));
          continue;
        }
        this.queue.shift();
        if (next.gap) {
          this.nextAt = Math.max(this.nextAt, this.context.currentTime) + next.gap;
          continue;
        }
        if (next.bytes && next.rate && next.id !== undefined && next.text !== undefined)
          await this.schedule(next.bytes, next.rate, next.id, next.text, next.generation);
      }
    } finally {
      this.pumping = false;
      if (this.queue.length && !this.stopped && this.live()) void this.pump();
    }
  }

  private async schedule(
    bytes: Uint8Array,
    rate: number,
    id: number,
    text: string,
    generation: number,
  ): Promise<void> {
    if (this.context.state === "suspended") await this.context.resume();
    if (generation !== this.generation || this.stopped || !this.live()) return;
    const buffer = this.context.createBuffer(1, bytes.length / 2, rate);
    const channel = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < channel.length; i++) channel[i] = view.getInt16(i * 2, true) / 32768;
    const at = Math.max(
      this.context.currentTime + (this.nextAt ? JOIN_GAP_S : START_LEAD_S),
      this.nextAt,
    );
    this.nextAt = at + buffer.duration;
    const existing = this.segments.find((segment) => segment.id === id);
    if (existing) existing.end = this.nextAt;
    else this.segments.push({ id, text, start: at, end: this.nextAt });
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
    };
    this.sources.add(source);
    if (generation !== this.generation || this.stopped || !this.live()) {
      this.sources.delete(source);
      try {
        source.stop();
      } catch {
        /* Not started. */
      }
      source.disconnect();
      return;
    }
    source.start(at);
    if (!existing)
      setTimeout(
        () => {
          if (this.live() && !this.stopped && generation === this.generation) this.onStart(text);
        },
        Math.max(0, (at - this.context.currentTime) * 1000),
      );
  }

  async drain(): Promise<void> {
    while (this.context.currentTime < this.nextAt && this.live() && !this.stopped)
      await new Promise((resolve) => setTimeout(resolve, 50));
  }

  stop(): void {
    if (this.stopped) return;
    this.generation += 1;
    this.stopped = true;
    this.queue = [];
    this.turnId = "";
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        /* Already ended. */
      }
    }
    this.sources.clear();
    void this.context.close().catch(() => undefined);
  }
}

/** An append-only text source; a wake-up never launches or retries an agent task. */
export function createSpeechFeed() {
  const queue: string[] = [];
  let closed = false;
  let wake: (() => void) | undefined;
  return {
    append(text: string) {
      if (!closed && text) {
        queue.push(text);
        wake?.();
      }
    },
    close() {
      closed = true;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      while (!closed || queue.length) {
        const text = queue.shift();
        if (text !== undefined) yield text;
        else
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
      }
    },
  };
}

function clauseReady(text: string, from: number, to: number): boolean {
  const slice = text.slice(from, to);
  const han = slice.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (han >= 4) return true;
  const words = slice.replace(/\p{Script=Han}/gu, " ").match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return words >= 3;
}

/** Hold open fences, quotes, brackets and unfinished sentences until they are stable. */
export function stableSpeechPrefix(text: string, final = false): string {
  if (final) return text;
  let fence = false;
  const stack: string[] = [];
  const pairs: Record<string, string> = {
    "“": "”",
    "‘": "’",
    "(": ")",
    "（": "）",
    "[": "]",
    "【": "】",
  };
  let end = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith("```", i) || text.startsWith("~~~", i)) {
      fence = !fence;
      i += 2;
      continue;
    }
    if (fence) continue;
    const char = text[i]!;
    if (char === '"' && text[i - 1] !== "\\") {
      if (stack.at(-1) === '"') stack.pop();
      else stack.push('"');
    } else if (pairs[char]) stack.push(pairs[char]!);
    else if (char === stack.at(-1)) stack.pop();
    if (stack.length !== 0) continue;
    const sentence = /[。！？]/u.test(char) || (/[.!?]/.test(char) && /\s/.test(text[i + 1] ?? ""));
    const clause = /[，、；：]/u.test(char) || (/[,;:]/.test(char) && /\s/.test(text[i + 1] ?? ""));
    if (sentence || (clause && clauseReady(text, end, i + 1))) end = i + 1;
  }
  return text.slice(0, end);
}
