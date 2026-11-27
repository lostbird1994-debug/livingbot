import { beforeEach, describe, expect, it, vi } from "vitest";
import { markAfterPaint, markOnce, measureSend, measureSendStage } from "./performance";

describe("performance marks", () => {
  beforeEach(() => {
    performance.clearMarks();
  });

  it("records a named mark only once", () => {
    markOnce("rk:test:once");
    markOnce("rk:test:once");

    expect(performance.getEntriesByName("rk:test:once")).toHaveLength(1);
  });

  it("records an after-paint mark after two animation frames", () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callbacks.push(callback);
      return callbacks.length;
    });

    markAfterPaint("rk:test:painted");
    expect(performance.getEntriesByName("rk:test:painted")).toHaveLength(0);
    callbacks.shift()?.(1);
    expect(performance.getEntriesByName("rk:test:painted")).toHaveLength(0);
    callbacks.shift()?.(2);
    expect(performance.getEntriesByName("rk:test:painted")).toHaveLength(1);

    vi.unstubAllGlobals();
  });

  it("records failed send work without changing the error or storing request data", async () => {
    performance.clearMeasures();
    const error = new Error("offline");
    await expect(
      measureSendStage("upload", async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    const entries = performance.getEntriesByName("livingbot:send:upload");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.duration).toBeGreaterThanOrEqual(0);
    expect((entries[0] as PerformanceMeasure).detail).toBeNull();
  });

  it("bounds the send timing history", () => {
    performance.clearMeasures();
    for (let index = 0; index < 75; index++) measureSend("total", performance.now());
    expect(performance.getEntriesByName("livingbot:send:total").length).toBeLessThanOrEqual(30);
  });
});
