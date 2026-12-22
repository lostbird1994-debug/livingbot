import assert from "node:assert/strict";
import test from "node:test";
import { registerModelUsage } from "./model-usage.mjs";

function setup(responses = []) {
  const calls = [];
  const handlers = new Map();
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({
      url: String(url),
      headers: init.headers,
      body: JSON.parse(init.body),
      signal: init.signal,
    });
    const next = responses.shift();
    if (typeof next === "function") return next();
    if (next instanceof Response) return next;
    return new Response(JSON.stringify({ recorded: true }), { status: 200 });
  };
  registerModelUsage(
    {
      on(name, handler) {
        handlers.set(name, handler);
      },
    },
    new URL("http://127.0.0.1:1234/api/kernel/conversation-context"),
    "synthetic-native-token-at-least-32-characters",
  );
  return {
    calls,
    handlers,
    restore() {
      globalThis.fetch = original;
    },
  };
}

const context = { agentId: "bot-1", sessionKey: "agent:bot-1:explicit:livingbot-chat-1" };

test("llm_output tokens are attached to the matching ended call, and absent when unpaired", async () => {
  const f = setup();
  try {
    const output = f.handlers.get("llm_output");
    const ended = f.handlers.get("model_call_ended");
    output({ runId: "run-1", provider: "local", model: "deepseek-v4", usage: { output: 88 } });
    await ended(
      { runId: "run-1", callId: "call-1", durationMs: 1000, outcome: "completed" },
      context,
    );
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, "http://127.0.0.1:1234/api/kernel/model-usage");
    assert.equal(
      f.calls[0].headers.authorization,
      "Bearer synthetic-native-token-at-least-32-characters",
    );
    assert.deepEqual(f.calls[0].body, {
      agentId: "bot-1",
      sessionKey: context.sessionKey,
      runId: "run-1",
      callId: "call-1",
      durationMs: 1000,
      outcome: "completed",
      outputTokens: 88,
      model: "deepseek-v4",
      provider: "local",
    });
    // No llm_output pair: still reported, never guessed.
    await ended(
      { runId: "run-1", callId: "call-2", durationMs: 200, outcome: "completed" },
      context,
    );
    assert.equal(f.calls[1].body.outputTokens, undefined);
    assert.equal(f.calls[1].body.model, undefined);
    assert.equal(f.calls[1].body.provider, undefined);
  } finally {
    f.restore();
  }
});

test("output tokens pair in FIFO order per run and ignore unusable reports", async () => {
  const f = setup();
  try {
    const output = f.handlers.get("llm_output");
    const ended = f.handlers.get("model_call_ended");
    output({ runId: "run-1", model: "m", usage: { output: 10 } });
    output({ runId: "run-1", model: "m", usage: { output: 20 } });
    output({ runId: "run-2", model: "m", usage: { output: 30 } });
    output({ runId: "run-1", usage: { output: 0 } });
    output({ runId: "run-1", usage: { output: 1.5 } });
    output({ runId: "run-1", usage: { output: "9" } });
    output({ model: "m", usage: { output: 99 } });
    await ended({ runId: "run-1", callId: "c1", durationMs: 100, outcome: "completed" }, context);
    await ended({ runId: "run-2", callId: "c2", durationMs: 100, outcome: "completed" }, context);
    await ended({ runId: "run-1", callId: "c3", durationMs: 100, outcome: "completed" }, context);
    await ended({ runId: "run-1", callId: "c4", durationMs: 100, outcome: "completed" }, context);
    assert.deepEqual(
      f.calls.map((call) => call.body.outputTokens),
      [10, 30, 20, undefined],
    );
  } finally {
    f.restore();
  }
});

test("per-run pairing capacity drops the oldest output and never leaks across runs", async () => {
  const f = setup();
  try {
    const output = f.handlers.get("llm_output");
    const ended = f.handlers.get("model_call_ended");
    for (let index = 1; index <= 40; index += 1)
      output({ runId: "run-1", usage: { output: index } });
    await ended({ runId: "run-1", callId: "c1", durationMs: 100, outcome: "completed" }, context);
    // The first 8 entries were dropped to keep the newest 32 (9..40).
    assert.equal(f.calls[0].body.outputTokens, 9);
  } finally {
    f.restore();
  }
});

test("unknown model owners stay silent while other host refusals surface their reason", async () => {
  const f = setup([
    () =>
      new Response(JSON.stringify({ error: "Unknown native model request owner" }), {
        status: 400,
      }),
    () =>
      new Response(JSON.stringify({ error: "Invalid native model request usage" }), {
        status: 400,
      }),
  ]);
  try {
    const ended = f.handlers.get("model_call_ended");
    await ended(
      { runId: "skill-review", callId: "inner-1", durationMs: 50, outcome: "completed" },
      context,
    );
    await assert.rejects(
      ended({ runId: "run-1", callId: "c1", durationMs: 100, outcome: "completed" }, context),
      /Model request usage recording failed: Invalid native model request usage/,
    );
  } finally {
    f.restore();
  }
});
