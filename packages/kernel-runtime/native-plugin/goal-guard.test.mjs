import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { classifyGoalCall, GOAL_TOOL_NAMES, isGoalToolName } from "./goal-guard-classify.mjs";
import { registerGoalGuard } from "./goal-guard.mjs";

const base = realpathSync(mkdtempSync(join(tmpdir(), "goal-classify-")));
mkdirSync(join(base, "docs"), { recursive: true });
writeFileSync(join(base, "notes.md"), "hello\n");
writeFileSync(join(base, "docs", "a.md"), "inside\n");

test("goal tool names are matched exactly, never by prefix", () => {
  assert.equal(GOAL_TOOL_NAMES.length, 15);
  for (const name of GOAL_TOOL_NAMES) assert.equal(isGoalToolName(name), true);
  assert.equal(isGoalToolName("livingbot:goal_submit_plan"), true);
  assert.equal(isGoalToolName("goal_submit_plan_extra"), false);
  assert.equal(isGoalToolName("goal_unknown"), false);
  assert.equal(isGoalToolName(""), false);
  assert.equal(isGoalToolName(undefined), false);
});

test("read-only tools and goal tools classify as read with resolved targets", () => {
  const goal = classifyGoalCall({ toolName: "goal_get_task", params: {} });
  assert.equal(goal.kind, "read");
  assert.equal(goal.tool, "goal_get_task");

  const read = classifyGoalCall({ toolName: "read", params: { path: join(base, "notes.md") } });
  assert.equal(read.kind, "read");
  assert.deepEqual(read.canonicalTargets, [join(base, "notes.md")]);

  const search = classifyGoalCall({ toolName: "tool_search", params: { query: "x" } });
  assert.equal(search.kind, "read");
});

test("write tools map to update/delete/move and require a resolvable path", () => {
  assert.equal(classifyGoalCall({ toolName: "write", params: { path: join(base, "docs", "a.md") } }).kind, "update");
  assert.equal(classifyGoalCall({ toolName: "edit", params: { path: join(base, "notes.md") } }).kind, "update");
  const del = classifyGoalCall({ toolName: "delete_file", params: { path: join(base, "docs", "a.md") } });
  assert.equal(del.kind, "delete");
  assert.deepEqual(del.canonicalTargets, [join(base, "docs", "a.md")]);
  const move = classifyGoalCall({ toolName: "move_file", params: { path: join(base, "a"), target: join(base, "b") } });
  assert.equal(move.kind, "move");
  assert.equal(move.canonicalTargets.length, 2);
  // A write without any path cannot be judged: never treat as read.
  assert.equal(classifyGoalCall({ toolName: "write", params: {} }).kind, "other");
});

test("apply_patch reads its envelope and treats deletes as delete", () => {
  const patch = classifyGoalCall({
    toolName: "apply_patch",
    params: { input: `*** Begin Patch\n*** Update File: ${join(base, "notes.md")}\n@@\n-a\n+b\n*** End Patch\n` },
  });
  assert.equal(patch.kind, "update");
  assert.deepEqual(patch.canonicalTargets, [join(base, "notes.md")]);
  const removal = classifyGoalCall({
    toolName: "apply_patch",
    params: { input: `*** Begin Patch\n*** Delete File: ${join(base, "notes.md")}\n*** End Patch\n` },
  });
  assert.equal(removal.kind, "delete");
});

test("exec classifies whitelisted measurements as read and resolves their paths", () => {
  const measured = classifyGoalCall({
    toolName: "exec",
    params: { command: `cat ${join(base, "notes.md")} | wc -l`, workdir: base },
  });
  assert.equal(measured.kind, "read");
  assert.deepEqual(measured.canonicalTargets, [join(base, "notes.md")]);

  const redirected = classifyGoalCall({ toolName: "exec", params: { command: `echo hi > ${join(base, "out.txt")}` } });
  assert.equal(redirected.kind, "update");
  assert.deepEqual(redirected.canonicalTargets, [join(base, "out.txt")]);

  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "rm -rf docs" }, baseDir: base }).kind, "delete");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "mv a b" }, baseDir: base }).kind, "move");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "cp a b" }, baseDir: base }).kind, "update");
  const cd = classifyGoalCall({ toolName: "exec", params: { command: `cd docs && cat a.md` }, baseDir: base });
  assert.equal(cd.kind, "read");
  assert.deepEqual(cd.canonicalTargets, [join(base, "docs", "a.md")]);
});

test("exec escalates network, system, dynamic and unknown commands fail-closed", () => {
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "curl https://example.com" } }).kind, "network");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "npm install left-pad" } }).kind, "network");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "git pull" } }).kind, "network");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "sudo rm -rf /tmp/x" } }).kind, "system");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "defaults write a b c" } }).kind, "system");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "echo hi > /etc/hosts" } }).kind, "update");
  // Unresolvable redirect target is never a read.
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "echo hi > relative-file" }, baseDir: base }).kind, "other");
  const dynamic = classifyGoalCall({ toolName: "exec", params: { command: "cat $(ls)" } });
  assert.equal(dynamic.kind, "other");
  assert.deepEqual(dynamic.canonicalTargets, []);
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "node script.js" } }).kind, "other");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "python3 -c 'print(1)'" } }).kind, "other");
  assert.equal(classifyGoalCall({ toolName: "exec", params: { command: "" } }).kind, "other");
});

test("browser, system and unknown tools classify as network/system/other", () => {
  assert.equal(classifyGoalCall({ toolName: "browser", params: { url: "https://example.com" } }).kind, "network");
  assert.equal(classifyGoalCall({ toolName: "web_fetch", params: { url: "https://example.com" } }).kind, "network");
  assert.equal(classifyGoalCall({ toolName: "cron", params: {} }).kind, "system");
  assert.equal(classifyGoalCall({ toolName: "sessions_spawn", params: {} }).kind, "system");
  assert.equal(classifyGoalCall({ toolName: "mystery_tool", params: {} }).kind, "other");
});

test("dispatch_action unwraps the inner tool call", () => {
  const inner = classifyGoalCall({
    toolName: "dispatch_action",
    params: { id: "exec", arguments: { command: `rm -f ${join(base, "notes.md")}` } },
  });
  assert.equal(inner.tool, "exec");
  assert.equal(inner.kind, "delete");
  assert.deepEqual(inner.canonicalTargets, [join(base, "notes.md")]);
  assert.equal(classifyGoalCall({ toolName: "dispatch_action", params: {} }).kind, "other");
});

/* ------------------------------- guard plugin ------------------------------- */

function guardFixture(responder) {
  const handlers = {};
  const tools = new Map();
  const api = {
    registerTool(def, meta) {
      tools.set(meta.name, def);
    },
    on(event, fn) {
      if (event === "before_tool_call") handlers.before_tool_call = fn;
    },
  };
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url: target, body });
    return responder(target, body, init);
  };
  registerGoalGuard(api, "http://127.0.0.1:1", "token");
  const sessionKey = "agent:helper:livingbot:group:conv-1";
  const call = (toolName, params = {}, context = {}) =>
    handlers.before_tool_call(
      { toolName, params },
      { agentId: "helper", sessionKey, runId: "run-1", ...context },
    );
  const json = (value, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  return {
    api,
    tools,
    calls,
    call,
    json,
    sessionKey,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

test("guard skips non-group sessions, goal tools and tool discovery", async () => {
  const f = guardFixture((_url, _body, _init) => {
    throw new Error("should not be called");
  });
  try {
    assert.equal(await f.call("exec", { command: "rm -rf x" }, { sessionKey: "agent:helper:explicit:livingbot-1" }), undefined);
    assert.equal(await f.call("goal_submit_plan", {}), undefined);
    assert.equal(await f.call("livingbot:goal_get_task", {}), undefined);
    assert.equal(await f.call("tool_search", { query: "x" }), undefined);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("non-goal group sessions pass through when the host says goal:false", async () => {
  const f = guardFixture(() => f.json({ goal: false }));
  try {
    assert.equal(await f.call("write", { path: join(base, "a.md") }), undefined);
    assert.equal(f.calls.length, 1);
    assert.ok(f.calls[0].url.endsWith("/api/kernel/goal-policy"));
    assert.equal(f.calls[0].body.sessionKey, f.sessionKey);
    assert.equal(f.calls[0].body.agentId, "helper");
    assert.equal(f.calls[0].body.runId, "run-1");
    assert.equal(f.calls[0].body.call.tool, "write");
    assert.equal(f.calls[0].body.call.kind, "update");
    assert.deepEqual(f.calls[0].body.call.canonicalTargets, [join(base, "a.md")]);
  } finally {
    f.restore();
  }
});

test("allow decision passes without recording an action", async () => {
  const f = guardFixture(() => f.json({ goal: true, decision: { route: "allow", reason: "read_only" } }));
  try {
    assert.equal(await f.call("read", { path: join(base, "notes.md") }), undefined);
    assert.equal(f.calls.filter((c) => c.url.endsWith("/api/kernel/goal-action")).length, 0);
  } finally {
    f.restore();
  }
});

test("allow_proxy records the action and lets the call through", async () => {
  const f = guardFixture((url) => {
    if (url.endsWith("/goal-policy")) {
      return f.json({
        goal: true,
        callDigest: "digest-1",
        decision: { route: "allow_proxy", reason: "in_plan_reversible", planId: "p1", checklistItemId: "a1" },
      });
    }
    return f.json({ ok: true });
  });
  try {
    const result = await f.call("write", { path: join(base, "notes.md"), content: "x" });
    assert.equal(result, undefined);
    const action = f.calls.find((c) => c.url.endsWith("/api/kernel/goal-action"));
    assert.ok(action);
    assert.equal(action.body.callDigest, "digest-1");
    assert.equal(action.body.decision.route, "allow_proxy");
  } finally {
    f.restore();
  }
});

test("allow_ticket passes normally but blocks when the ticket is gone", async () => {
  let cancel = false;
  const f = guardFixture((url) => {
    if (url.endsWith("/goal-policy")) {
      return f.json({
        goal: true,
        callDigest: "digest-2",
        decision: { route: "allow_ticket", reason: "ticket", ticketId: "t1" },
      });
    }
    return f.json(cancel ? { ok: true, cancel: true } : { ok: true });
  });
  try {
    assert.equal(await f.call("exec", { command: "cp a b" }), undefined);
    cancel = true;
    const blocked = await f.call("exec", { command: "cp a b" });
    assert.equal(blocked.block, true);
    assert.match(blocked.blockReason, /授权票据/);
    assert.equal(blocked.requireApproval, undefined);
  } finally {
    f.restore();
  }
});

test("require_user reports the card request and blocks with a user-facing reason", async () => {
  const f = guardFixture((url) => {
    if (url.endsWith("/goal-policy")) {
      return f.json({
        goal: true,
        callDigest: "digest-3",
        decision: { route: "require_user", reason: "not_in_plan", stopRun: true },
      });
    }
    return f.json({ ok: true, actionId: "a-1", cancel: true });
  });
  try {
    const blocked = await f.call("exec", { command: "rm -rf docs" });
    assert.equal(blocked.block, true);
    assert.match(blocked.blockReason, /确认卡/);
    assert.equal(blocked.requireApproval, undefined);
    const action = f.calls.find((c) => c.url.endsWith("/api/kernel/goal-action"));
    assert.ok(action);
    assert.equal(action.body.decision.route, "require_user");
  } finally {
    f.restore();
  }
});

test("block decision reports the refusal and returns the mapped reason", async () => {
  const f = guardFixture((url) => {
    if (url.endsWith("/goal-policy")) {
      return f.json({
        goal: true,
        callDigest: "digest-4",
        decision: { route: "block", reason: "budget_exhausted", stopRun: true },
      });
    }
    return f.json({ ok: true, cancel: true });
  });
  try {
    const blocked = await f.call("write", { path: join(base, "notes.md") });
    assert.equal(blocked.block, true);
    assert.match(blocked.blockReason, /预算/);
    assert.equal(f.calls.filter((c) => c.url.endsWith("/goal-action")).length, 1);
  } finally {
    f.restore();
  }
});

test("policy or action failures fail closed", async () => {
  const down = guardFixture(() => new Response("boom", { status: 500 }));
  try {
    const blocked = await down.call("write", { path: join(base, "notes.md") });
    assert.equal(blocked.block, true);
    assert.match(blocked.blockReason, /无法向工作台确认权限/);
  } finally {
    down.restore();
  }
  const actionDown = guardFixture((url) => {
    if (url.endsWith("/goal-policy")) {
      return actionDown.json({
        goal: true,
        callDigest: "d",
        decision: { route: "allow_proxy", reason: "in_plan_reversible", planId: "p1", checklistItemId: "a1" },
      });
    }
    return new Response("boom", { status: 500 });
  });
  try {
    const blocked = await actionDown.call("write", { path: join(base, "notes.md") });
    assert.equal(blocked.block, true);
    assert.match(blocked.blockReason, /无法向工作台记录/);
  } finally {
    actionDown.restore();
  }
});

test("missing agent identity blocks inside a group session", async () => {
  const f = guardFixture(() => f.json({ goal: false }));
  try {
    const blocked = await f.call("read", { path: join(base, "notes.md") }, { agentId: "" });
    assert.equal(blocked.block, true);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("registers all 15 goal tools, only visible in group sessions, forwarding to the host", async () => {
  const f = guardFixture((url, body) => {
    if (url.endsWith("/goal-tool")) return f.json({ ok: true, echo: body.tool });
    return f.json({ ok: true });
  });
  try {
    assert.deepEqual([...f.tools.keys()].sort(), [...GOAL_TOOL_NAMES].sort());
    for (const def of f.tools.values()) {
      assert.equal(def.contextVersion, 2);
      assert.equal(def.create({ agentId: "helper", sessionKey: "agent:helper:explicit:livingbot-1", runId: "r" }), null);
      assert.equal(def.create({ agentId: "helper", sessionKey: f.sessionKey, runId: "" }), null);
    }
    const def = f.tools.get("goal_submit_plan");
    const tool = def.create({
      agentId: "helper",
      sessionKey: f.sessionKey,
      runId: "run-1",
      assertInvocationCurrent() {},
    });
    assert.equal(tool.name, "goal_submit_plan");
    const result = await tool.execute("call-1", { what: { steps: ["s"], touches: [] } }, undefined);
    assert.equal(result.details.ok, true);
    assert.match(result.content[0].text, /goal_submit_plan/);
    const sent = f.calls.find((c) => c.url.endsWith("/goal-tool")).body;
    assert.deepEqual(
      { tool: sent.tool, toolCallId: sent.toolCallId, agentId: sent.agentId, sessionKey: sent.sessionKey, runId: sent.runId },
      { tool: "goal_submit_plan", toolCallId: "call-1", agentId: "helper", sessionKey: f.sessionKey, runId: "run-1" },
    );
    assert.deepEqual(sent.args, { what: { steps: ["s"], touches: [] } });
  } finally {
    f.restore();
  }
});

test("goal tool execute rejects non-2xx from the host", async () => {
  const f = guardFixture(() => new Response(JSON.stringify({ error: "denied" }), { status: 400 }));
  try {
    const tool = f.tools.get("goal_get_task").create({
      agentId: "helper",
      sessionKey: f.sessionKey,
      runId: "run-1",
      assertInvocationCurrent() {},
    });
    await assert.rejects(() => tool.execute("call-1", {}, undefined), /denied/);
  } finally {
    f.restore();
  }
});
