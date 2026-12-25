import assert from "node:assert/strict";
import test from "node:test";
import { normalizeToolCall, registerToolUsage, summarizeParams } from "./tool-usage.mjs";

function setup({ fail = false, response = null } = {}) {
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
    if (fail) throw new Error("network down");
    return response ?? new Response(JSON.stringify({ recorded: true }), { status: 200 });
  };
  registerToolUsage(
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
    hooks: handlers,
    restore() {
      globalThis.fetch = original;
    },
  };
}

test("after_tool_call reports normalized usage fire-and-forget", async () => {
  const f = setup();
  try {
    const hook = f.hooks.get("after_tool_call");
    const context = { agentId: "bot-1", sessionKey: "agent:bot-1:explicit:livingbot-chat-1" };
    const returned = hook(
      {
        toolName: "dispatch_action",
        params: { id: "skills_read", args: { name: "local-office-tables" } },
        toolCallId: "call-1",
        runId: "run-1",
        durationMs: 120,
      },
      context,
    );
    assert.equal(returned, undefined);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, "http://127.0.0.1:1234/api/kernel/tool-usage");
    assert.equal(
      f.calls[0].headers.authorization,
      "Bearer synthetic-native-token-at-least-32-characters",
    );
    assert.ok(f.calls[0].signal instanceof AbortSignal);
    assert.deepEqual(
      { ...f.calls[0].body, at: typeof f.calls[0].body.at },
      {
        toolCallId: "call-1",
        toolName: "skills_read",
        target: "local-office-tables",
        category: "skill",
        agentId: "bot-1",
        sessionKey: context.sessionKey,
        runId: "run-1",
        durationMs: 120,
        input: 'id=skills_read args={"name":"local-office-tables"}',
        at: "number",
      },
    );
    assert.ok(Math.abs(f.calls[0].body.at - Date.now()) < 5000);
  } finally {
    f.restore();
  }
});

test("parameter summaries keep diagnostic keys, mask secrets and clip long values", () => {
  assert.equal(summarizeParams(undefined), undefined);
  assert.equal(summarizeParams({}), undefined);
  const summary = summarizeParams({
    file: "C:/notes/月报.xlsx",
    path: "p".repeat(200),
    apiKey: "sk-secret",
    token: "abc",
    password: "hunter2",
    content: "x".repeat(200),
  });
  assert.match(summary, /file=C:\/notes\/月报.xlsx/);
  assert.match(summary, /apiKey=\[已隐藏\]/);
  assert.match(summary, /token=\[已隐藏\]/);
  assert.match(summary, /password=\[已隐藏\]/);
  assert.doesNotMatch(summary, /sk-secret|hunter2|abc/);
  assert.ok(!summary.includes("x".repeat(200)));
  assert.ok(summary.length <= 401);
  assert.equal(summarizeParams({ file: "a\nb" }), 'file="a b"');
});

test("tool normalization matches the board's kernel tool buckets", () => {
  assert.deepEqual(
    normalizeToolCall("dispatch_action", { id: "skills_read", args: { name: "每周回顾" } }),
    { tool: "skills_read", target: "每周回顾", category: "skill" },
  );
  assert.deepEqual(normalizeToolCall("skills_read", { name: "投资" }), {
    tool: "skills_read",
    target: "投资",
    category: "skill",
  });
  assert.deepEqual(normalizeToolCall("skills_read", {}), {
    tool: "skills_read",
    target: "未命名技能",
    category: "skill",
  });
  assert.deepEqual(normalizeToolCall("dispatch_action", { id: "show_widget", args: {} }), {
    tool: "show_widget",
    target: "",
    category: "action",
  });
  assert.deepEqual(normalizeToolCall("livingbot_deliver_file", {}), {
    tool: "livingbot_deliver_file",
    target: "",
    category: "action",
  });
  assert.deepEqual(normalizeToolCall("mcp---IMA__search", {}), {
    tool: "mcp---IMA__search",
    target: "腾讯IMA",
    category: "connector",
  });
  assert.deepEqual(normalizeToolCall("mcp:local_office:read", {}), {
    tool: "read",
    target: "local_office",
    category: "connector",
  });
  assert.deepEqual(normalizeToolCall("QQ---__list", {}), {
    tool: "QQ---__list",
    target: "QQ 邮箱",
    category: "connector",
  });
  assert.deepEqual(normalizeToolCall("openclaw:core:exec", {}), {
    tool: "exec",
    target: "",
    category: "builtin",
  });
  assert.deepEqual(normalizeToolCall("exec", undefined), {
    tool: "exec",
    target: "",
    category: "builtin",
  });
});

test("reporting failures and malformed events never throw into the tool call", async () => {
  const f = setup({ fail: true });
  try {
    const hook = f.hooks.get("after_tool_call");
    assert.doesNotThrow(() =>
      hook(
        {
          toolName: "exec",
          toolCallId: "call-1",
          durationMs: 20,
          error: "command failed",
        },
        { agentId: "bot-1" },
      ),
    );
    // Malformed events are ignored without fetching or throwing.
    assert.doesNotThrow(() => hook({ toolName: "exec" }, { agentId: "bot-1" }));
    assert.doesNotThrow(() =>
      hook({ toolName: "exec", toolCallId: "c2", durationMs: -1 }, { agentId: "bot-1" }),
    );
    assert.doesNotThrow(() => hook({ toolName: "exec", toolCallId: "c3", durationMs: 5 }, {}));
    assert.doesNotThrow(() => hook(undefined, undefined));
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.error, "command failed");
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    f.restore();
  }
});
