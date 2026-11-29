import { describe, expect, it } from "vitest";
import {
  isSevereBacklog,
  revealIntervalMs,
  STREAM_PACING,
  StreamPacingPolicy,
  shouldEnterCatchUp,
  shouldExitCatchUp,
} from "./stream-pacing";

const now = 1_000;

function policy(): StreamPacingPolicy {
  return new StreamPacingPolicy();
}

describe("pacing thresholds", () => {
  it("needs either a deep or an old backlog to leave the smooth cadence", () => {
    expect(shouldEnterCatchUp({ queued: 95, oldestAgeMs: 10 })).toBe(false);
    expect(shouldEnterCatchUp({ queued: 96, oldestAgeMs: 10 })).toBe(true);
    expect(shouldEnterCatchUp({ queued: 4, oldestAgeMs: 250 })).toBe(true);
  });

  it("requires both signals to settle before the hold can start", () => {
    expect(shouldExitCatchUp({ queued: 24, oldestAgeMs: 40 })).toBe(true);
    expect(shouldExitCatchUp({ queued: 25, oldestAgeMs: 40 })).toBe(false);
    expect(shouldExitCatchUp({ queued: 24, oldestAgeMs: 41 })).toBe(false);
  });

  it("treats a very deep or very old backlog as severe", () => {
    expect(isSevereBacklog({ queued: 480, oldestAgeMs: 0 })).toBe(true);
    expect(isSevereBacklog({ queued: 0, oldestAgeMs: 300 })).toBe(true);
    expect(isSevereBacklog({ queued: 479, oldestAgeMs: 299 })).toBe(false);
  });
});

describe("StreamPacingPolicy", () => {
  it("starts smooth and reveals at the baseline rate", () => {
    const decision = policy().decide({ queued: 12, oldestAgeMs: 10 }, now);
    expect(decision.mode).toBe("smooth");
    expect(decision.rate).toBe(STREAM_PACING.smoothRate);
  });

  it("rises to the catch-up rate on a deep backlog", () => {
    const decision = policy().decide({ queued: 96, oldestAgeMs: 10 }, now);
    expect(decision.mode).toBe("catchup");
    expect(decision.rate).toBe(STREAM_PACING.catchUpRate);
  });

  it("rises to catch-up on an old backlog alone", () => {
    const decision = policy().decide({ queued: 3, oldestAgeMs: 250 }, now);
    expect(decision.mode).toBe("catchup");
  });

  it("holds catch-up until the backlog stays settled for the hold window", () => {
    const subject = policy();
    subject.decide({ queued: 200, oldestAgeMs: 10 }, now);

    expect(subject.decide({ queued: 24, oldestAgeMs: 40 }, now + 100).mode).toBe("catchup");
    expect(subject.decide({ queued: 24, oldestAgeMs: 40 }, now + 349).mode).toBe("catchup");
    expect(subject.decide({ queued: 24, oldestAgeMs: 40 }, now + 350).mode).toBe("smooth");
  });

  it("restarts the hold when pressure returns mid-window", () => {
    const subject = policy();
    subject.decide({ queued: 200, oldestAgeMs: 10 }, now);
    subject.decide({ queued: 24, oldestAgeMs: 40 }, now + 100);
    subject.decide({ queued: 200, oldestAgeMs: 10 }, now + 200);

    expect(subject.decide({ queued: 24, oldestAgeMs: 40 }, now + 300).mode).toBe("catchup");
    expect(subject.decide({ queued: 24, oldestAgeMs: 40 }, now + 549).mode).toBe("catchup");
    expect(subject.decide({ queued: 24, oldestAgeMs: 40 }, now + 550).mode).toBe("smooth");
  });

  it("refuses to re-enter catch-up during the cooldown after an exit", () => {
    const subject = policy();
    subject.decide({ queued: 200, oldestAgeMs: 10 }, now);
    subject.decide({ queued: 0, oldestAgeMs: 0 }, now + 10);
    expect(subject.currentMode).toBe("smooth");

    expect(subject.decide({ queued: 200, oldestAgeMs: 10 }, now + 100).mode).toBe("smooth");
    expect(subject.decide({ queued: 200, oldestAgeMs: 10 }, now + 260).mode).toBe("catchup");
  });

  it("lets a severe backlog through the cooldown", () => {
    const subject = policy();
    subject.decide({ queued: 200, oldestAgeMs: 10 }, now);
    subject.decide({ queued: 0, oldestAgeMs: 0 }, now + 10);

    expect(subject.decide({ queued: 480, oldestAgeMs: 10 }, now + 100).mode).toBe("catchup");
  });

  it("returns to smooth with no work to reveal", () => {
    const subject = policy();
    subject.decide({ queued: 200, oldestAgeMs: 10 }, now);

    const idle = subject.decide({ queued: 0, oldestAgeMs: 0 }, now + 20);
    expect(idle.mode).toBe("smooth");
    expect(idle.rate).toBe(0);
  });

  it("forgets its gear on reset so the next reply starts smooth", () => {
    const subject = policy();
    subject.decide({ queued: 200, oldestAgeMs: 10 }, now);
    subject.reset();

    expect(subject.currentMode).toBe("smooth");
    expect(subject.decide({ queued: 200, oldestAgeMs: 10 }, now + 10).mode).toBe("catchup");
  });
});

describe("revealIntervalMs", () => {
  it("keeps the full cadence only while a commit still fits a frame", () => {
    expect(revealIntervalMs(0)).toBeCloseTo(1000 / 30);
    expect(revealIntervalMs(STREAM_PACING.fullCadenceBelowChars)).toBeCloseTo(1000 / 30);
    expect(revealIntervalMs(STREAM_PACING.fullCadenceBelowChars + 1)).toBeCloseTo(1000 / 20);
  });

  it("gives a longer reply fewer commits, never more", () => {
    const intervals = [0, 3_000, 10_000, 20_000, 60_000].map((length) =>
      revealIntervalMs(length),
    );
    for (let i = 1; i < intervals.length; i++) {
      expect(intervals[i]!).toBeGreaterThanOrEqual(intervals[i - 1]!);
    }
    // A 12 KB reply parses in about 24 ms: more than 20 commits a second cannot fit.
    expect(revealIntervalMs(12_000)).toBeGreaterThanOrEqual(24);
  });
});
