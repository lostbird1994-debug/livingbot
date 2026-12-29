import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerSharedGroupFiles } from "./shared-group-files.mjs";

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "shared-files-")));
  const workspace = join(base, "workspace");
  const read = join(base, "read");
  const outbox = join(base, "outbox");
  const scratch = join(base, "scratch");
  const outside = join(base, "outside");
  for (const dir of [workspace, read, outbox, scratch, outside]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  const policy = {
    groupId: "group-1", groupTitle: "测试群", botId: "bot-1", botName: "小助手",
    workspace, readFolders: [read], outbox, scratch,
  };
  let handler;
  let registeredTool;
  const api = {
    registerTool(tool) { registeredTool = tool; },
    on(event, fn) { if (event === "before_tool_call") handler = fn; },
  };
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith("/api/kernel/shared-group-policy")) {
      return new Response(JSON.stringify(policy), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.endsWith("/api/kernel/shared-group-denied")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (target.endsWith("/api/kernel/shared-group-files")) {
      return new Response(JSON.stringify({ entries: [] }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  registerSharedGroupFiles(api, "http://127.0.0.1:1", "token");
  const sessionKey = "agent:helper:livingbot:shared:group-1:bot-1:e0";
  const call = (toolName, extra = {}) =>
    handler(
      { toolName, params: extra.params, derivedPaths: extra.derivedPaths },
      { agentId: "helper", sessionKey, runId: "run-1", ...extra.context },
    );
  return {
    policy, calls, sessionKey, call, registeredTool,
    restore() { globalThis.fetch = originalFetch; },
  };
}

test("shared-group plugin registers the group tool only for shared sessions", () => {
  const f = fixture();
  try {
    const tool = f.registeredTool.create({ agentId: "helper", sessionKey: f.sessionKey, runId: "run-1" });
    assert.equal(tool.name, "livingbot_group_files");
    assert.equal(f.registeredTool.create({ agentId: "helper", sessionKey: "agent:helper:explicit:livingbot-1", runId: "run-1" }), null);
    assert.equal(f.registeredTool.create({ agentId: "helper", sessionKey: f.sessionKey, runId: "" }), null);
  } finally {
    f.restore();
  }
});

test("private sessions bypass the fence entirely", async () => {
  const f = fixture();
  try {
    const result = await f.call("exec", {
      params: { command: "rm -rf ~/Desktop" },
      context: { sessionKey: "agent:helper:explicit:livingbot-1" },
    });
    assert.equal(result, undefined);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("allowed reads, writes and the group tool pass without prompting", async () => {
  const f = fixture();
  try {
    assert.equal(await f.call("read", { params: { path: join(f.policy.workspace, "a.txt") } }), undefined);
    assert.equal(await f.call("write", { params: { path: join(f.policy.outbox, "out.md"), content: "x" } }), undefined);
    assert.equal(await f.call("read", { params: { path: join(f.policy.readFolders[0], "notes.md") } }), undefined);
    assert.equal(await f.call("livingbot_group_files", { params: { operation: "list" } }), undefined);
    assert.equal(await f.call("tool_search", { params: { query: "x" } }), undefined);
    assert.equal(await f.call("dispatch_action", { params: { id: "livingbot_group_files" } }), undefined);
    assert.equal(await f.call("exec", { params: { command: "ls -la" } }).then((r) => r?.params?.workdir), f.policy.scratch);
    assert.equal(f.calls.some((url) => url.endsWith("/shared-group-denied")), false);
  } finally {
    f.restore();
  }
});

test("writes outside the fence ask the owner, memory writes and escape tools are blocked and audited", async () => {
  const f = fixture();
  try {
    const outsideWrite = await f.call("write", { params: { path: join(f.policy.workspace, "..", "outside", "x.txt") } });
    assert.ok(outsideWrite.requireApproval);
    assert.equal(outsideWrite.block, undefined);
    const workspaceWrite = await f.call("write", { params: { path: join(f.policy.workspace, "SOUL.md") } });
    assert.ok(workspaceWrite.requireApproval);
    const readonly = await f.call("edit", { params: { path: join(f.policy.readFolders[0], "notes.md") } });
    assert.equal(readonly.block, true);
    const memory = await f.call("write", { params: { path: join(f.policy.workspace, "MEMORY.md") } });
    assert.equal(memory.block, true);
    const spawn = await f.call("sessions_spawn", { params: {} });
    assert.equal(spawn.block, true);
    const denied = f.calls.filter((url) => url.endsWith("/api/kernel/shared-group-denied"));
    assert.equal(denied.length, 3);
  } finally {
    f.restore();
  }
});

test("outside reads, browsers and unknown tools require approval with bounded display text", async () => {
  const f = fixture();
  try {
    const read = await f.call("read", { params: { path: join(f.policy.workspace, "..", "outside", "secret.txt") } });
    assert.ok(read.requireApproval);
    assert.equal(read.block, undefined);
    const approval = read.requireApproval;
    assert.equal(approval.severity, "warning");
    assert.equal(approval.timeoutMs, 120_000);
    assert.equal(approval.pluginId, "livingbot");
    assert.deepEqual(approval.allowedDecisions, ["allow-once", "allow-always", "deny"]);
    assert.ok(approval.title.length <= 80);
    assert.ok(approval.description.length <= 512);
    assert.match(approval.title, /小助手/);
    assert.match(approval.description, /测试群/);
    assert.equal(typeof approval.onResolution, "function");

    const browser = await f.call("browser", { params: { url: "https://example.com" } });
    assert.ok(browser.requireApproval);
    const unknown = await f.call("mystery_tool", { params: {} });
    assert.ok(unknown.requireApproval);
    const execOutside = await f.call("exec", { params: { command: "cat ~/Desktop/a.txt" } });
    assert.ok(execOutside.requireApproval);
  } finally {
    f.restore();
  }
});

test("allow-always remembers the category for this session only", async () => {
  const f = fixture();
  try {
    const first = await f.call("browser", { params: { url: "https://example.com" } });
    assert.ok(first.requireApproval);
    first.requireApproval.onResolution("allow-always");
    assert.equal(await f.call("browser", { params: { url: "https://other.example" } }), undefined);
    // A different category still asks.
    const read = await f.call("read", { params: { path: join(f.policy.workspace, "..", "outside", "secret.txt") } });
    assert.ok(read.requireApproval);
    // Another session does not inherit the grant.
    const otherSession = await f.call("browser", {
      params: { url: "https://example.com" },
      context: { sessionKey: "agent:helper:livingbot:shared:group-1:bot-1:e1" },
    });
    assert.ok(otherSession.requireApproval);
    // allow-once does not create a grant.
    read.requireApproval.onResolution("allow-once");
    const again = await f.call("read", { params: { path: join(f.policy.workspace, "..", "outside", "secret.txt") } });
    assert.ok(again.requireApproval);
  } finally {
    f.restore();
  }
});

test("a failed policy lookup fails closed into an owner approval", async () => {
  const originalFetch = globalThis.fetch;
  const f = fixture();
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/shared-group-policy")) return new Response("{}", { status: 500 });
    return new Response("{}", { status: 200 });
  };
  try {
    const result = await f.call("read", {
      params: { path: join(f.policy.workspace, "a.txt") },
      context: { sessionKey: "agent:helper:livingbot:shared:group-1:bot-1:e9" },
    });
    assert.ok(result.requireApproval);
    assert.match(result.requireApproval.description, /无法读取共享群允许范围/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("restart-resume runs get a clear block instead of an approval that cannot be shown", async () => {
  const f = fixture();
  try {
    const read = await f.call("read", {
      params: { path: join(f.policy.workspace, "..", "outside", "secret.txt") },
      context: { trigger: "event" },
    });
    assert.equal(read.requireApproval, undefined);
    assert.equal(read.block, true);
    assert.match(read.blockReason, /重新发一条消息/);
    const exec = await f.call("exec", {
      params: { command: "cat ~/Desktop/a.txt" },
      context: { trigger: "event" },
    });
    assert.equal(exec.block, true);
    assert.equal(f.calls.some((url) => url.endsWith("/shared-group-denied")), false);

    // A user-triggered turn still asks the owner, with a readable timeout reason.
    const user = await f.call("read", {
      params: { path: join(f.policy.workspace, "..", "outside", "secret.txt") },
      context: { trigger: "user" },
    });
    assert.ok(user.requireApproval);
    assert.match(user.requireApproval.timeoutReason, /2 分钟/);

    // An existing session grant still applies to a resume run without prompting.
    const granted = await f.call("browser", {
      params: { url: "https://example.com" },
      context: { trigger: "user" },
    });
    granted.requireApproval.onResolution("allow-always");
    assert.equal(await f.call("browser", {
      params: { url: "https://example.com" },
      context: { trigger: "event" },
    }), undefined);
  } finally {
    f.restore();
  }
});

test("a failed policy lookup on a non-interactive run blocks instead of requesting approval", async () => {
  const originalFetch = globalThis.fetch;
  const f = fixture();
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/shared-group-policy")) return new Response("{}", { status: 500 });
    return new Response("{}", { status: 200 });
  };
  try {
    const result = await f.call("read", {
      params: { path: join(f.policy.workspace, "a.txt") },
      context: { trigger: "event", sessionKey: "agent:helper:livingbot:shared:group-1:bot-1:e10" },
    });
    assert.equal(result.requireApproval, undefined);
    assert.equal(result.block, true);
    assert.match(result.blockReason, /自动续跑回合/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
