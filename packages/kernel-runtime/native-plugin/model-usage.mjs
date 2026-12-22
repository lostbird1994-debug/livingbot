/**
 * Forward the host's measured request duration; never measure it in the plugin.
 * Output tokens come from the host's llm_output event. The two hooks are paired by
 * runId in a small in-memory FIFO; when they cannot be paired the call is still
 * reported, just without outputTokens (never estimated).
 */
const OUTPUT_TTL_MS = 5 * 60 * 1000;
const OUTPUT_PER_RUN_LIMIT = 32;
const OUTPUT_RUN_LIMIT = 512;

function boundedText(value, max = 200) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : undefined;
}

export function registerModelUsage(api, target, token) {
  /** runId -> [{ model, provider, outputTokens, at }] oldest first. */
  const outputs = new Map();

  const purgeExpired = (now) => {
    for (const [runId, entries] of outputs) {
      while (entries.length && now - entries[0].at > OUTPUT_TTL_MS) entries.shift();
      if (!entries.length) outputs.delete(runId);
    }
  };

  const rememberOutput = (event) => {
    const runId = boundedText(event?.runId, 512);
    const outputTokens = event?.usage?.output;
    if (!runId) return;
    if (typeof outputTokens !== "number" || !Number.isInteger(outputTokens) || outputTokens <= 0)
      return;
    const now = Date.now();
    purgeExpired(now);
    const entry = {
      outputTokens,
      ...(boundedText(event?.model) ? { model: event.model.trim() } : {}),
      ...(boundedText(event?.provider) ? { provider: event.provider.trim() } : {}),
      at: now,
    };
    let entries = outputs.get(runId);
    if (!entries) {
      if (outputs.size >= OUTPUT_RUN_LIMIT) {
        const oldest = outputs.keys().next().value;
        if (oldest !== undefined) outputs.delete(oldest);
      }
      entries = [];
      outputs.set(runId, entries);
    }
    entries.push(entry);
    while (entries.length > OUTPUT_PER_RUN_LIMIT) entries.shift();
  };

  const takeOutput = (runId) => {
    if (typeof runId !== "string") return undefined;
    const entries = outputs.get(runId);
    if (!entries?.length) return undefined;
    const now = Date.now();
    while (entries.length && now - entries[0].at > OUTPUT_TTL_MS) entries.shift();
    const entry = entries.shift();
    if (!entries.length) outputs.delete(runId);
    return entry;
  };

  api.on("llm_output", (event) => {
    try {
      rememberOutput(event);
    } catch {
      // A broken pairing must never affect the model call.
    }
  });

  api.on("model_call_ended", async (event, context) => {
    const sessionKey = event.sessionKey ?? context.sessionKey;
    if (!context.agentId || !sessionKey || !event.runId || !event.callId) return;
    context.hookInvocation?.assertActive();
    const output = takeOutput(event.runId);
    const response = await fetch(new URL("/api/kernel/model-usage", target), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        agentId: context.agentId,
        sessionKey,
        runId: event.runId,
        callId: event.callId,
        durationMs: event.durationMs,
        outcome: event.outcome,
        ...(event.timeToFirstByteMs !== undefined
          ? { timeToFirstByteMs: event.timeToFirstByteMs }
          : {}),
        ...(output?.outputTokens !== undefined ? { outputTokens: output.outputTokens } : {}),
        ...(output?.model ? { model: output.model } : {}),
        ...(output?.provider ? { provider: output.provider } : {}),
      }),
    });
    // The ended hook also fires for model calls the workbench does not own: internal
    // sub-runs (skill review, isolated completions) have no product run to attribute them
    // to, so the host answers "unknown owner" by design. That is not a failure.
    if (!response.ok) {
      const reason = await response
        .json()
        .then((body) => (typeof body?.error === "string" ? body.error : undefined))
        .catch(() => undefined);
      if (response.status === 400 && reason === "Unknown native model request owner") return;
      throw new Error(
        `Model request usage recording failed: ${reason ?? `HTTP ${response.status}`}`,
      );
    }
  });
}
