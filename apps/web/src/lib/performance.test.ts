import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginThreadSwitch,
  markAfterPaint,
  markOnce,
  markThreadSwitch,
  measureSend,
  measureSendStage,
  noteThreadSwitchPaint,
  threadSwitchReport,
} from "./performance";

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

describe("thread switch timing", () => {
  it("closes a switch only after the refreshed transcript has painted", () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    vi.spyOn(console, "info").mockImplementation(() => {});
    const before = threadSwitchReport().count;

    beginThreadSwitch("thread");
    markThreadSwitch("request");
    markThreadSwitch("response");
    markThreadSwitch("merge");
    noteThreadSwitchPaint();
    // The cached snapshot paints before the refresh lands and must not close the switch.
    expect(threadSwitchReport().count).toBe(before);

    callbacks.shift()?.(1);
    callbacks.shift()?.(2);
    const report = threadSwitchReport();

    expect(report.count).toBe(before + 1);
    expect(report.stages.paint?.max).toBeGreaterThanOrEqual(0);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ignores a paint before the refresh merged and after the window closed", () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const before = threadSwitchReport().count;

    beginThreadSwitch("thread");
    noteThreadSwitchPaint();
    markThreadSwitch("merge");
    markThreadSwitch("response");

    expect(threadSwitchReport().count).toBe(before);
    vi.restoreAllMocks();
  });
});
