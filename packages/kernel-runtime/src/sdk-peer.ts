import type { PeerFactory } from "./contracts.ts";

/** Vendor code is loaded only by the configured OpenClaw composition root. */
export const createOpenClawPeer: PeerFactory = async (options) => {
  const { GatewayClient } = await import("openclaw/plugin-sdk/gateway-runtime");
  return new GatewayClient({
    ...options,
    onEvent: (frame) => options.onEvent({
      event: frame.event,
      seq: frame.seq,
      payload: frame.payload && typeof frame.payload === "object" && !Array.isArray(frame.payload)
        ? frame.payload as Record<string, unknown> : undefined,
    }),
    clientName: "gateway-client",
    clientDisplayName: "LivingBot",
    clientVersion: "2.0.0",
    mode: "backend",
    role: "operator",
    scopes: [
      "operator.read", "operator.write", "operator.admin",
      "operator.approvals", "operator.questions",
    ],
    caps: ["tool-events", "approvals", "inline-widgets"],
  });
};

/** Gateway's own startup signal includes the startup sidecars required by sessions.create. */
async function startupProbe(port: number, listening: boolean): Promise<boolean> {
  const response = await fetch(`http://127.0.0.1:${port}/startupz`, {
    signal: AbortSignal.timeout(2_000), redirect: "error",
  }).catch(() => undefined);
  if (!response) return false;
  const body = await response.json().catch(() => null);
  if (listening && response.status === 503 && body?.status === "starting") return true;
  return response.ok && body?.ok === true && body.status === "started";
}

export const openClawListening = (port: number) => startupProbe(port, true);
export const openClawStartupReady = (port: number) => startupProbe(port, false);
