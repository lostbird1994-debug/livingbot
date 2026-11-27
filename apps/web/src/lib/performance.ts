export function markOnce(name: string) {
  if (performance.getEntriesByName(name).length === 0) performance.mark(name);
}

export function markAfterPaint(name: string) {
  if (performance.getEntriesByName(name).length > 0) return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => markOnce(name));
  });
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
