const { appendFileSync } = require("node:fs");

/**
 * Startup milestones for isolated timing acceptance. Only when LIVINGBOT_TIMING_FILE is
 * set; records stage names and timings, never page text, tokens or file paths.
 */
function createStartupTiming(source) {
  const file = process.env.LIVINGBOT_TIMING_FILE;
  if (!file) return { enabled: false, mark() {} };
  const startedAt = Date.now();
  return {
    enabled: true,
    mark(event, data) {
      try {
        const now = Date.now();
        appendFileSync(
          file,
          `${JSON.stringify({
            source,
            event,
            at: now,
            elapsedMs: now - startedAt,
            pid: process.pid,
            ...(data ?? {}),
          })}\n`,
          { mode: 0o600 },
        );
      } catch {
        // Timing must never affect the launch it measures.
      }
    },
  };
}

module.exports = { createStartupTiming };
