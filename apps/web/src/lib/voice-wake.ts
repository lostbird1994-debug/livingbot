/**
 * Client for the backend's always-on local wake word listener.
 *
 * The page owns the roster (which Bots want wake words) and playback/call state; the backend
 * owns the microphone and the tiny keyword-spotting model. Config is pushed whenever the roster
 * or the paused state changes, and wake hits arrive on one long-lived SSE stream.
 */
import { localVoiceFetch } from "./local-workbench";

export type VoiceWakeBot = { id: string; name: string; aliases?: readonly string[] };

export type VoiceWakeState = "idle" | "starting" | "listening" | "unavailable" | "error";

export type VoiceWakeStatus = { state: VoiceWakeState; words: string[]; error?: string };

export type VoiceWakeEvent = { type: "wake"; word: string };

export async function configureVoiceWake(input: {
  bots: readonly VoiceWakeBot[];
  paused?: boolean;
}): Promise<VoiceWakeStatus | null> {
  try {
    const response = await localVoiceFetch("/api/voice/wake/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return null;
    return (await response.json()) as VoiceWakeStatus;
  } catch {
    return null;
  }
}

export async function readVoiceWakeStatus(): Promise<VoiceWakeStatus | null> {
  try {
    const response = await localVoiceFetch("/api/voice/wake/status", { method: "GET" });
    if (!response.ok) return null;
    return (await response.json()) as VoiceWakeStatus;
  } catch {
    return null;
  }
}

/** Streams wake hits until the signal aborts or the server closes the stream. */
export async function subscribeVoiceWake(
  onEvent: (event: VoiceWakeEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await localVoiceFetch("/api/voice/wake/events", {
    method: "GET",
    headers: { accept: "text/event-stream" },
    signal,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("voice wake stream unavailable");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) return;
      if (done) break;
      pending += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
      let end = pending.indexOf("\n\n");
      while (end >= 0) {
        const frame = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const data = frame
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) {
          try {
            const event = JSON.parse(data) as { type?: unknown; word?: unknown };
            if (event.type === "wake" && typeof event.word === "string") {
              onEvent({ type: "wake", word: event.word });
            }
          } catch {
            // Ignore malformed frames and keep the stream alive.
          }
        }
        end = pending.indexOf("\n\n");
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream was already released by cancellation.
    }
  }
}
