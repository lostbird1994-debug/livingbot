"use strict";

/** Validate the local service address and token the backend reports over IPC. */
function parseLocalService(message) {
  const origin = new URL(message.origin);
  if (
    origin.protocol !== "http:" ||
    origin.hostname !== "127.0.0.1" ||
    typeof message.token !== "string" ||
    message.token.length < 32
  )
    throw new Error("Invalid local service");
  return { origin: origin.origin, token: message.token };
}

/**
 * Two-stage backend readiness.
 * - `ui-ready`: the local service is listening and authenticated, so the window can open
 *   while kernel startup, recovery and sync continue.
 * - `ready`: full startup completed; smoke acceptance waits for this stage.
 * An older backend that sends only `ready` satisfies both stages with it.
 */
function createBackendReady({ parse = parseLocalService } = {}) {
  let resolveUiReady;
  let rejectUiReady;
  let resolveFullReady;
  let rejectFullReady;
  const uiReady = new Promise((resolve, reject) => {
    resolveUiReady = resolve;
    rejectUiReady = reject;
  });
  const fullReady = new Promise((resolve, reject) => {
    resolveFullReady = resolve;
    rejectFullReady = reject;
  });
  // An ordinary launch never awaits fullReady; keep its rejection observed.
  void fullReady.catch(() => {});
  let uiAnnounced = false;
  let failed = false;
  const fail = (error) => {
    if (failed) return;
    failed = true;
    rejectUiReady(error);
    rejectFullReady(error);
  };
  const receive = (message) => {
    if (message?.type === "failed") {
      fail(new Error("Backend startup failed"));
      return true;
    }
    if (message?.type !== "ui-ready" && message?.type !== "ready") return false;
    let service;
    try {
      service = parse(message);
    } catch (error) {
      fail(error);
      return true;
    }
    if (!uiAnnounced) {
      uiAnnounced = true;
      resolveUiReady(service);
    }
    if (message.type === "ready") resolveFullReady(service);
    return true;
  };
  return { uiReady, fullReady, receive, fail };
}

module.exports = { parseLocalService, createBackendReady };
