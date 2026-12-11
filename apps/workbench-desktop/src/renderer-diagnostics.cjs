const { appendFileSync } = require("node:fs");
const { join } = require("node:path");

const MAX_TARGETS = 6;
const MAX_CLASS_NAMES = 5;
const MAX_CLASS_LENGTH = 48;
const POINTER_LOG_INTERVAL_MS = 750;

function safeName(value, limit = MAX_CLASS_LENGTH) {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, limit);
  return cleaned || undefined;
}

function createRendererDiagnostics({
  dataRoot,
  metadata = {},
  append = appendFileSync,
  now = Date.now,
}) {
  const path = join(dataRoot, "logs", "frontend-diagnostics.jsonl");
  let lastPointerAt = 0;
  let lastHeartbeatAt;
  let lastPointer;

  function record(event, details = {}) {
    try {
      append(
        path,
        `${JSON.stringify({ at: new Date(now()).toISOString(), ...metadata, ...event, ...details })}\n`,
        {
          encoding: "utf8",
          mode: 0o600,
        },
      );
    } catch {
      // Diagnostics must never affect app behavior; startup already creates the logs directory.
    }
  }

  return {
    receive(event) {
      if (!event || typeof event !== "object") return;
      if (event.kind === "heartbeat") {
        lastHeartbeatAt = now();
        return;
      }
      if (event.kind !== "pointerdown" || !Array.isArray(event.targets)) return;
      const current = now();
      if (current - lastPointerAt < POINTER_LOG_INTERVAL_MS) return;
      lastPointerAt = current;
      // Rebuild the shape instead of trusting renderer-provided fields or copying page content.
      lastPointer = {
        pointerType: safeName(event.pointerType, 12),
        button: Number.isInteger(event.button) ? event.button : undefined,
        x: Number.isFinite(event.x) ? Math.round(event.x) : undefined,
        y: Number.isFinite(event.y) ? Math.round(event.y) : undefined,
        targets: event.targets.slice(0, MAX_TARGETS).map((node) => ({
          tag: safeName(node?.tag, 16),
          role: safeName(node?.role, 24),
          classes: Array.isArray(node?.classes)
            ? node.classes
                .slice(0, MAX_CLASS_NAMES)
                .map((name) => safeName(name))
                .filter(Boolean)
            : [],
          pointerEvents: safeName(node?.pointerEvents, 16),
          position: safeName(node?.position, 16),
          zIndex: safeName(node?.zIndex, 16),
        })),
        hitTest: event.hitTest
          ? {
              tag: safeName(event.hitTest.tag, 16),
              role: safeName(event.hitTest.role, 24),
              classes: Array.isArray(event.hitTest.classes)
                ? event.hitTest.classes
                    .slice(0, MAX_CLASS_NAMES)
                    .map((name) => safeName(name))
                    .filter(Boolean)
                : [],
              pointerEvents: safeName(event.hitTest.pointerEvents, 16),
              position: safeName(event.hitTest.position, 16),
              zIndex: safeName(event.hitTest.zIndex, 16),
            }
          : undefined,
      };
      record({ kind: "pointerdown" }, lastPointer);
    },
    lifecycle(kind, details = {}) {
      const current = now();
      record(
        { kind },
        {
          heartbeatAgeMs:
            lastHeartbeatAt === undefined ? null : Math.max(0, current - lastHeartbeatAt),
          lastPointer,
          ...details,
        },
      );
    },
  };
}

module.exports = { createRendererDiagnostics };
