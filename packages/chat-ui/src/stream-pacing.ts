/**
 * Pacing for revealing streamed reply text.
 *
 * Adapted from Codex's TUI stream chunking policy
 * (`codex-rs/tui/src/streaming/chunking.rs`). Codex queues committed terminal
 * lines and drains one per 120fps commit tick, switching to a batch drain when
 * the queue backs up behind hysteresis thresholds.
 *
 * A web transcript has no line unit, and repainting a burst of characters in a
 * single frame is exactly the jump this policy exists to avoid, so the same
 * two-gear, hysteresis-gated structure drives a reveal *rate* instead of a
 * per-tick line count. Smooth keeps a steady typing cadence; CatchUp raises the
 * rate only while a backlog is measured, then returns to Smooth.
 */

export type PacingMode = "smooth" | "catchup";

export type PacingDecision = {
  mode: PacingMode;
  /** Characters per second the reveal cursor may advance. */
  rate: number;
};

/**
 * Thresholds are characters and milliseconds rather than Codex's lines because
 * the reveal cursor moves through text, not through terminal rows.
 *
 * `smoothRate` is set just above normal model output rather than as fast as the
 * screen can paint: a reply that arrives evenly then queues nothing and still
 * reads as typing, with individual characters visible. Anything faster would
 * only make the same burst look smaller. `enter*` marks a backlog a reader would
 * notice as lag; `exit*` is deliberately tighter and held, so the rate does not
 * oscillate around a single threshold.
 */
export const STREAM_PACING = {
  smoothRate: 150,
  /**
   * Catch-up is a faster typing cadence, not an instant flush: at 30 updates a
   * second this is about ten characters per frame, still readable as text
   * arriving rather than a block appearing. Codex drains its whole backlog in
   * one tick because a terminal adds whole rows; a paragraph snapped in at once
   * is the jump this whole mechanism exists to remove.
   */
  catchUpRate: 600,
  enterQueuedChars: 96,
  enterOldestMs: 250,
  exitQueuedChars: 24,
  exitOldestMs: 40,
  exitHoldMs: 250,
  reenterHoldMs: 250,
  severeQueuedChars: 480,
  severeOldestMs: 300,
  /** Below this, one commit per frame still fits the time a reply takes to parse. */
  fullCadenceBelowChars: 3_000,
} as const;

export type PacingPressure = {
  /** Characters committed but not yet revealed. */
  queued: number;
  /** How long the oldest unrevealed character has waited. */
  oldestAgeMs: number;
};

/** Whether this backlog is deep or old enough to leave the smooth cadence. */
export function shouldEnterCatchUp({ queued, oldestAgeMs }: PacingPressure): boolean {
  return queued >= STREAM_PACING.enterQueuedChars || oldestAgeMs >= STREAM_PACING.enterOldestMs;
}

/**
 * How often the reveal may commit, given how much text it has to show.
 *
 * Every commit re-parses the revealed markdown from the top, and that parse grows with the
 * reply: measured on this machine, a realistic reply of prose, lists, tables and code costs
 * about 3 ms at 1 KB, 8 ms at 3 KB and 24 ms at 12 KB. A fixed 30 commits a second therefore
 * spends a whole core on a long reply and overruns the 16 ms frame it lands in, dropping the
 * very frames the pacing exists to smooth. Short replies keep the 30 a second they can afford.
 */
export function revealIntervalMs(length: number): number {
  if (length <= STREAM_PACING.fullCadenceBelowChars) return 1000 / 30;
  if (length <= 10_000) return 1000 / 20;
  if (length <= 20_000) return 1000 / 12;
  return 1000 / 8;
}

/** Both signals must settle before the hold timer starts, matching Codex. */
export function shouldExitCatchUp({ queued, oldestAgeMs }: PacingPressure): boolean {
  return queued <= STREAM_PACING.exitQueuedChars && oldestAgeMs <= STREAM_PACING.exitOldestMs;
}

/** A backlog this large ignores the re-entry hold rather than growing unbounded. */
export function isSevereBacklog({ queued, oldestAgeMs }: PacingPressure): boolean {
  return queued >= STREAM_PACING.severeQueuedChars || oldestAgeMs >= STREAM_PACING.severeOldestMs;
}

/**
 * Remembers the current gear and its hysteresis timers across frames.
 *
 * Decisions are deterministic for a given `(mode, pressure, now)` triple, so the
 * caller can test the policy without a browser clock.
 */
export class StreamPacingPolicy {
  private mode: PacingMode = "smooth";
  private belowExitSince: number | null = null;
  private lastCatchUpExitAt: number | null = null;

  get currentMode(): PacingMode {
    return this.mode;
  }

  reset(): void {
    this.mode = "smooth";
    this.belowExitSince = null;
    this.lastCatchUpExitAt = null;
  }

  decide(pressure: PacingPressure, now: number): PacingDecision {
    // An idle queue always returns to the baseline cadence, so the next burst
    // starts from a predictable rate instead of a stale catch-up.
    if (pressure.queued <= 0) {
      if (this.mode === "catchup") this.lastCatchUpExitAt = now;
      this.mode = "smooth";
      this.belowExitSince = null;
      return { mode: this.mode, rate: 0 };
    }

    if (this.mode === "smooth") {
      const held = this.reentryHoldActive(now);
      if (shouldEnterCatchUp(pressure) && (!held || isSevereBacklog(pressure))) {
        this.mode = "catchup";
        this.belowExitSince = null;
        this.lastCatchUpExitAt = null;
      }
    } else if (shouldExitCatchUp(pressure)) {
      if (this.belowExitSince === null) {
        this.belowExitSince = now;
      } else if (now - this.belowExitSince >= STREAM_PACING.exitHoldMs) {
        this.mode = "smooth";
        this.belowExitSince = null;
        this.lastCatchUpExitAt = now;
      }
    } else {
      // Pressure came back: the hold window restarts from the next calm frame.
      this.belowExitSince = null;
    }

    return {
      mode: this.mode,
      rate: this.mode === "catchup" ? STREAM_PACING.catchUpRate : STREAM_PACING.smoothRate,
    };
  }

  private reentryHoldActive(now: number): boolean {
    return (
      this.lastCatchUpExitAt !== null && now - this.lastCatchUpExitAt < STREAM_PACING.reenterHoldMs
    );
  }
}
