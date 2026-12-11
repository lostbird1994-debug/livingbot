export function markOnce(name: string) {
  if (performance.getEntriesByName(name).length === 0) performance.mark(name);
}

export function markAfterPaint(name: string) {
  if (performance.getEntriesByName(name).length > 0) return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => markOnce(name));
  });
}

/** Stages between opening a chat and its refreshed history being on screen. */
type ThreadSwitchStage = "cached" | "request" | "response" | "merge" | "paint";

interface ThreadSwitchSample {
  threadId: string | undefined;
  stages: Partial<Record<ThreadSwitchStage, number>>;
}

const SWITCH_WINDOW_MS = 5_000;
const SWITCH_SAMPLES = 60;
let switchStart: number | null = null;
let switchThreadId: string | undefined;
let switchStages: Partial<Record<ThreadSwitchStage, number>> = {};
const switchSamples: ThreadSwitchSample[] = [];

export function beginThreadSwitch(threadId?: string) {
  switchStart = performance.now();
  switchThreadId = threadId;
  switchStages = {};
}

/** Milliseconds since the switch began, for the stage that just finished. */
export function markThreadSwitch(stage: ThreadSwitchStage) {
  if (switchStart === null) return;
  if (performance.now() - switchStart > SWITCH_WINDOW_MS) {
    switchStart = null;
    return;
  }
  switchStages[stage] = Math.round(performance.now() - switchStart);
}

/** The refreshed transcript committed; close the switch once that frame is on screen. */
export function noteThreadSwitchPaint() {
  const start = switchStart;
  // The cached snapshot paints first; only the refreshed one closes the switch.
  if (start === null || switchStages.merge === undefined) return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (switchStart !== start) return;
      switchStages.paint = Math.round(performance.now() - start);
      recordThreadSwitch();
    });
  });
}

function recordThreadSwitch() {
  if (switchStart === null) return;
  const sample = { threadId: switchThreadId, stages: switchStages };
  switchStart = null;
  switchSamples.push(sample);
  if (switchSamples.length > SWITCH_SAMPLES) switchSamples.shift();
  console.info("[thread-switch]", switchThreadId, { ...sample.stages });
  persistTrace();
}

/** p50/p95 per stage over the recent switches; run `livingbotThreadSwitch()` in DevTools. */
export function threadSwitchReport() {
  const stages: Record<string, number[]> = {};
  for (const sample of switchSamples) {
    for (const [stage, value] of Object.entries(sample.stages)) {
      if (value === undefined) continue;
      (stages[stage] ??= []).push(value);
    }
  }
  const summary: Record<string, { p50: number; p95: number; max: number }> = {};
  for (const [stage, values] of Object.entries(stages)) {
    const sorted = [...values].sort((a, b) => a - b);
    summary[stage] = {
      p50: quantile(sorted, 0.5),
      p95: quantile(sorted, 0.95),
      max: sorted[sorted.length - 1] ?? 0,
    };
  }
  return { count: switchSamples.length, stages: summary };
}

function quantile(sorted: readonly number[], q: number) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
}

/** Where a reopened chat decided to put its scroll position, and how far that moved it. */
type RestorePhase = "anchor" | "offset" | "end" | "snap" | "follow" | "edge";

interface RestoreSample {
  phase: RestorePhase;
  found: boolean;
  from: number;
  wanted: number;
  to: number;
  height: number;
  viewport: number;
  /** How many rows the transcript holds, and how many the message list produced. */
  rows?: number;
  messages?: number;
  at: number;
}

const restoreSamples: RestoreSample[] = [];

export function recordTranscriptRestore(sample: Omit<RestoreSample, "at">) {
  const entry = { ...sample, at: Date.now() };
  restoreSamples.push(entry);
  if (restoreSamples.length > 200) restoreSamples.shift();
  console.info("[transcript-restore]", sample);
  persistTrace();
}

/**
 * The trace is also kept on disk so a switch can be inspected without the console: the last
 * restores and switches stay readable after the window closes.
 */
export const TRACE_STORAGE_KEY = "livingbot:trace";

function persistTrace() {
  localStorage.setItem(
    TRACE_STORAGE_KEY,
    JSON.stringify({ restores: restoreSamples.slice(-40), switches: switchSamples.slice(-20) }),
  );
}

/** The last restores, oldest first; run `livingbotRestoreTrace()` in DevTools. */
export function transcriptRestoreReport() {
  return restoreSamples.slice(-40);
}

if (typeof window !== "undefined") {
  const debug = window as Window & {
    livingbotThreadSwitch?: typeof threadSwitchReport;
    livingbotRestoreTrace?: typeof transcriptRestoreReport;
  };
  debug.livingbotThreadSwitch = threadSwitchReport;
  debug.livingbotRestoreTrace = transcriptRestoreReport;
}

type SendStage = "prepare" | "upload" | "receipt" | "total" | "bubble";

/** Inspect in DevTools > Performance > Timings; no message or attachment data is recorded. */
export function measureSend(stage: SendStage, start: number) {
  if (typeof performance.measure !== "function") return;
  const name = `livingbot:send:${stage}`;
  if (performance.getEntriesByName(name).length >= 30) performance.clearMeasures(name);
  performance.measure(name, { start, end: performance.now() });
}

export async function measureSendStage<T>(stage: SendStage, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    measureSend(stage, start);
  }
}
