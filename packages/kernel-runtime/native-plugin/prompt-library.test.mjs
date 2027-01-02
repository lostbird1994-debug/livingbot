import assert from "node:assert/strict";
import test from "node:test";
import { PROMPT_TOOL, registerPromptLibrary } from "./prompt-library.mjs";

const CURRENT = {
  id: "prompt-1",
  name: "周报润色",
  body: "帮我把这段周报润色一下，保留原意。",
  pinned: false,
  uses: 3,
  createdAt: 1,
  updatedAt: 1,
};

function fixture({ prompt = CURRENT, getStatus = 200, getError } = {}) {
  let handler;
  let registeredTool;
  let toolOptions;
  const api = {
    registerTool(tool, options) {
      registeredTool = tool;
      toolOptions = options;
    },
    on(event, fn) {
      if (event === "before_tool_call") handler = fn;
    },
  };
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const payload = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: target, payload, headers: init?.headers });
    if (target.endsWith("/api/kernel/prompts")) {
      if (payload.operation === "get") {
        return new Response(
          JSON.stringify(
            getStatus === 200
              ? { prompt }
              : { error: getError ?? "提示词不存在" },
          ),
          { status: getStatus, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };
  registerPromptLibrary(api, new URL("http://127.0.0.1:1/api/kernel/conversation-context"), "token");
  const sessionKey = "agent:helper:explicit:livingbot-conv-1";
  const call = (toolName, params, context = {}) =>
    handler({ toolName, params }, { agentId: "helper", sessionKey, runId: "run-1", ...context });
  return {
    calls,
    call,
    sessionKey,
    registeredTool,
    toolOptions,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

test("prompt library registers its tool only for a Bot's own private chat", () => {
  const f = fixture();
  try {
    const context = {
      agentId: "helper",
      sessionKey: f.sessionKey,
      runId: "run-1",
      assertInvocationCurrent() {},
    };
    const tool = f.registeredTool.create(context);
    assert.equal(tool.name, PROMPT_TOOL);
    assert.equal(tool.label, "管理提示词库");
    assert.equal(f.toolOptions.name, PROMPT_TOOL);
    assert.equal(f.toolOptions.workspaceAccess, false);
    assert.equal(f.registeredTool.create({ ...context, sessionKey: "agent:helper:livingbot:group:g1" }), null);
    assert.equal(
      f.registeredTool.create({
        ...context,
        sessionKey: "agent:helper:livingbot:shared:g1:b1:e0",
      }),
      null,
    );
    assert.equal(f.registeredTool.create({ ...context, runId: "" }), null);
    assert.equal(f.registeredTool.create({ ...context, agentId: "" }), null);
  } finally {
    f.restore();
  }
});

test("the prompt tool posts the caller identity to the host and surfaces errors", async () => {
  const f = fixture();
  try {
    const tool = f.registeredTool.create({
      agentId: "helper",
      sessionKey: f.sessionKey,
      runId: "run-1",
      assertInvocationCurrent() {},
    });
    const result = await tool.execute("call-1", { operation: "list", query: "周报" });
    assert.deepEqual(result.details, { ok: true });
    assert.deepEqual(JSON.parse(result.content[0].text), { ok: true });
    const sent = f.calls.at(-1);
    assert.equal(sent.url, "http://127.0.0.1:1/api/kernel/prompts");
    assert.equal(sent.headers.authorization, "Bearer token");
    assert.deepEqual(sent.payload, {
      operation: "list",
      query: "周报",
      toolCallId: "call-1",
      agentId: "helper",
      sessionKey: f.sessionKey,
      runId: "run-1",
    });
  } finally {
    f.restore();
  }
});

test("the prompt tool throws the host error message when the request is rejected", async () => {
  const f = fixture();
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "提示词库只能在 Bot 的私聊里管理" }), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
  try {
    const tool = f.registeredTool.create({
      agentId: "helper",
      sessionKey: f.sessionKey,
      runId: "run-1",
      assertInvocationCurrent() {},
    });
    await assert.rejects(
      () => tool.execute("call-1", { operation: "list" }),
      /提示词库只能在 Bot 的私聊里管理/,
    );
  } finally {
    f.restore();
  }
});

test("listing, reading and creating prompts pass without a confirmation card", async () => {
  const f = fixture();
  try {
    assert.equal(await f.call(PROMPT_TOOL, { operation: "list" }), undefined);
    assert.equal(await f.call(PROMPT_TOOL, { operation: "get", promptId: "prompt-1" }), undefined);
    assert.equal(await f.call(PROMPT_TOOL, { operation: "create", body: "新提示词" }), undefined);
    assert.equal(await f.call("dispatch_action", { id: PROMPT_TOOL, arguments: { operation: "list" } }), undefined);
    assert.equal(
      await f.call("other_tool", { operation: "delete", promptId: "prompt-1" }),
      undefined,
    );
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("deleting a prompt asks the user first, once only, with a bounded description", async () => {
  const f = fixture();
  try {
    const result = await f.call(PROMPT_TOOL, { operation: "delete", promptId: "prompt-1" });
    assert.equal(result.block, undefined);
    const approval = result.requireApproval;
    assert.ok(approval);
    assert.equal(approval.severity, "warning");
    assert.equal(approval.timeoutMs, 120_000);
    assert.deepEqual(approval.allowedDecisions, ["allow-once", "deny"]);
    assert.ok(approval.title.length <= 80);
    assert.ok(approval.description.length <= 512);
    assert.match(approval.title, /周报润色/);
    assert.match(approval.description, /删除后无法恢复/);
    assert.match(approval.timeoutReason, /取消/);
    assert.equal(result.params, undefined);
    // 确认之前先向宿主读了一次当前条目，确认卡里写的才是真名字。
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].payload.operation, "get");
    assert.equal(f.calls[0].payload.promptId, "prompt-1");
    assert.equal(f.calls[0].payload.sessionKey, f.sessionKey);
  } finally {
    f.restore();
  }
});

test("updating a prompt spells out each change before anyone allows it", async () => {
  const f = fixture();
  try {
    const result = await f.call(PROMPT_TOOL, {
      operation: "update",
      promptId: "prompt-1",
      name: "周报精修",
      body: "新的正文",
      pinned: true,
    });
    const approval = result.requireApproval;
    assert.ok(approval);
    assert.deepEqual(approval.allowedDecisions, ["allow-once", "deny"]);
    assert.match(approval.title, /修改提示词《周报润色》/);
    assert.match(approval.description, /标题：「周报润色」→「周报精修」/);
    assert.match(approval.description, /置顶：是/);
    assert.match(approval.description, /新的正文/);
    assert.match(approval.timeoutReason, /修改已取消/);
  } finally {
    f.restore();
  }
});

test("an update with nothing to change or a missing prompt is refused without a prompt", async () => {
  const f = fixture();
  try {
    const noop = await f.call(PROMPT_TOOL, {
      operation: "update",
      promptId: "prompt-1",
      name: "周报润色",
      pinned: false,
      body: CURRENT.body,
    });
    assert.equal(noop.block, true);
    assert.match(noop.blockReason, /没有给出任何要改的字段/);
    const noId = await f.call(PROMPT_TOOL, { operation: "delete" });
    assert.equal(noId.block, true);
    assert.match(noId.blockReason, /promptId/);
  } finally {
    f.restore();
  }
  const missing = fixture({ getStatus: 404, getError: "提示词不存在" });
  try {
    const result = await missing.call(PROMPT_TOOL, { operation: "delete", promptId: "gone" });
    assert.equal(result.block, true);
    assert.equal(result.blockReason, "提示词不存在");
  } finally {
    missing.restore();
  }
});

test("a non-user turn cannot edit prompts because no confirmation card can be shown", async () => {
  const f = fixture();
  try {
    const blocked = await f.call(
      PROMPT_TOOL,
      { operation: "update", promptId: "prompt-1", name: "自动改的" },
      { trigger: "cron" },
    );
    assert.equal(blocked.block, true);
    assert.match(blocked.blockReason, /请亲自发消息/);
    assert.equal(f.calls.length, 0);
    assert.equal(
      await f.call(PROMPT_TOOL, { operation: "list" }, { trigger: "cron" }),
      undefined,
    );
  } finally {
    f.restore();
  }
});

test("only the inner prompt tool call asks, so a dispatch_action hop never asks twice", async () => {
  const f = fixture();
  try {
    // 内核把原生工具包在 dispatch_action 里转发；外层不确认，等真正的 livingbot_prompts 调用再问一次。
    const wrapped = await f.call("dispatch_action", {
      id: PROMPT_TOOL,
      arguments: { operation: "delete", promptId: "prompt-1" },
    });
    assert.equal(wrapped, undefined);
    assert.equal(f.calls.length, 0);
    const prefixed = await f.call(`livingbot:${PROMPT_TOOL}`, {
      operation: "update",
      promptId: "prompt-1",
      pinned: true,
    });
    assert.ok(prefixed.requireApproval);
  } finally {
    f.restore();
  }
});

test("a failed lookup while checking the prompt blocks instead of asking blindly", async () => {
  const f = fixture();
  globalThis.fetch = async () => {
    throw new Error("connect ECONNREFUSED");
  };
  try {
    const result = await f.call(PROMPT_TOOL, { operation: "delete", promptId: "prompt-1" });
    assert.equal(result.block, true);
    assert.match(result.blockReason, /无法读取提示词库/);
    assert.equal(result.requireApproval, undefined);
  } finally {
    f.restore();
  }
});
