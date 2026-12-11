/** Forward the host's measured request duration; never measure it in the plugin. */
export function registerModelUsage(api, target, token) {
  api.on("model_call_ended", async (event, context) => {
    const sessionKey = event.sessionKey ?? context.sessionKey;
    if (!context.agentId || !sessionKey || !event.runId || !event.callId) return;
    context.hookInvocation?.assertActive();
    const response = await fetch(new URL("/api/kernel/model-usage", target), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        agentId: context.agentId, sessionKey, runId: event.runId, callId: event.callId,
        durationMs: event.durationMs, outcome: event.outcome,
        ...(event.timeToFirstByteMs !== undefined ? { timeToFirstByteMs: event.timeToFirstByteMs } : {}),
      }),
    });
    // The ended hook also fires for model calls the workbench does not own: internal
    // sub-runs (skill review, isolated completions) have no product run to attribute them
    // to, so the host answers "unknown owner" by design. That is not a failure.
    if (!response.ok) {
      const reason = await response.json()
        .then((body) => (typeof body?.error === "string" ? body.error : undefined))
        .catch(() => undefined);
      if (response.status === 400 && reason === "Unknown native model request owner") return;
      throw new Error(`Model request usage recording failed: ${reason ?? `HTTP ${response.status}`}`);
    }
  });
}
