import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ESCALATE_TOOL,
  ESCALATION_HINT,
  wrapWithSandbox,
} from "./fence-sandbox.mjs";
import { registerFileFence } from "./file-fence.mjs";
import { registerSharedGroupFiles } from "./shared-group-files.mjs";

let seq = 0;

function privateFixture(options = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "fence-sandbox-flow-")));
  const workspace = join(base, "workspace");
  const scratch = join(base, "scratch");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(workspace, "notes.md"), "notes\n");
  const tier = options.tier ?? "owner";
  const external = tier === "external";
  const profilePath = join(base, "sandbox-profile.sbpl");
  const policy = {
    enabled: options.enabled ?? true,
    unrestricted: false,
    agentId: "helper",
    botId: "bot-1",
    botName: "小助手",
    workspace,
    allowedPaths: [],
    readOnlyPaths: [],
    tier,
    sourceLabel: external ? (options.sourceLabel ?? "飞书用户 ou_guest") : "",
    scratch: external ? scratch : null,
    sandbox: {
      tier,
      profilePath,
      readableRoots: [workspace],
      network: !external,
    },
  };
  let beforeHook;
  let persistHook;
  const tools = [];
  const api = {
    registerTool(tool) {
      tools.push(tool);
    },
    on(event, fn) {
      if (event === "before_tool_call") beforeHook = fn;
      if (event === "tool_result_persist") persistHook = fn;
    },
  };
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ target, body });
    if (target.endsWith("/api/kernel/file-fence-policy")) {
      return new Response(JSON.stringify(policy), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (target.endsWith("/api/kernel/file-fence-intent") || target.endsWith("/api/kernel/file-fence-audit")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  registerFileFence(api, "http://127.0.0.1:1", "token");
  const sessionKey = `agent:helper:explicit:livingbot-sbx-${++seq}`;
  const call = (toolName, params = {}, context = {}) =>
    beforeHook(
      { toolName, params },
      { agentId: "helper", sessionKey, runId: "run-1", trigger: "user", ...context },
    );
  const persist = (toolName, content, context = {}) =>
    persistHook(
      { toolName, toolCallId: "call-1", message: { role: "tool", content } },
      { agentId: "helper", sessionKey, ...context },
    );
  const escalateTool = () => {
    const entry = tools.find(
      (tool) => tool.create({ agentId: "helper", sessionKey, runId: "run-1" })?.name === ESCALATE_TOOL,
    );
    assert.ok(entry, "escalation tool registered");
    return entry.create({
      agentId: "helper",
      sessionKey,
      runId: "run-1",
      assertInvocationCurrent() {},
    });
  };
  const audits = () => calls.filter((entry) => entry.target.endsWith("/api/kernel/file-fence-audit"));
  return {
    base,
    workspace,
    scratch,
    profilePath,
    policy,
    sessionKey,
    call,
    persist,
    escalateTool,
    audits,
    calls,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

test("owner shell commands run directly without the Seatbelt sandbox and are audited", async () => {
  const f = privateFixture();
  try {
    const result = await f.call("exec", { command: "ls -la" });
    assert.equal(result, undefined);
    assert.ok(
      f.audits().some(
        (entry) =>
          entry.body.verdict === "unsandboxed" &&
          entry.body.command === "ls -la" &&
          entry.body.tier === "owner" &&
          entry.body.sessionKey === f.sessionKey,
      ),
    );
    assert.ok(!f.audits().some((entry) => entry.body.verdict === "sandboxed"));

    // Non-exec file tools keep passing without prompts.
    assert.equal(await f.call("read", { path: join(f.workspace, "notes.md") }), undefined);
    // An owner command has no sandbox to escape, so the escalation tool is refused.
    const escalate = await f.call(ESCALATE_TOOL, { command: "ls -la" });
    assert.equal(escalate.block, true);
    assert.match(escalate.blockReason, /不需要沙箱审批/);
  } finally {
    f.restore();
  }
});

test("a sandbox denial appends the escalation hint only for sandboxed guest exec results", async () => {
  const owner = privateFixture();
  try {
    await owner.call("exec", { command: "ls -la" });
    // The owner's shell is not sandboxed: an ordinary OS permission error gets no hint.
    assert.equal(owner.persist("exec", "ls: /private/var/db: Operation not permitted"), undefined);
  } finally {
    owner.restore();
  }
  const f = privateFixture({ tier: "external", sourceLabel: "飞书用户 ou_guest" });
  try {
    await f.call("exec", { command: "ls -la" });
    const denied = f.persist("exec", "mkdir: /Users/me/Desktop/x: Operation not permitted");
    assert.equal(typeof denied.message.content, "string");
    assert.ok(denied.message.content.includes(ESCALATION_HINT));
    assert.ok(denied.message.content.startsWith("mkdir: /Users/me/Desktop/x"));

    const parts = f.persist("exec", [{ type: "text", text: "Read-only file system" }]);
    assert.equal(Array.isArray(parts.message.content), true);
    assert.equal(parts.message.content.at(-1).text, ESCALATION_HINT);

    // Ordinary output, other tools, and results that already mention the tool pass through.
    assert.equal(f.persist("exec", "total 8\ndrwxr-xr-x notes.md"), undefined);
    assert.equal(f.persist("read", "Operation not permitted"), undefined);
    assert.equal(
      f.persist("exec", `${ESCALATION_HINT}\nOperation not permitted`),
      undefined,
    );

    // The denial is audited.
    assert.ok(f.audits().some((entry) => entry.body.verdict === "sandbox-denied"));
  } finally {
    f.restore();
  }
});

test("escalation denied keeps the sandbox; allow-once escapes for exactly one retry", async () => {
  const f = privateFixture({ tier: "external", sourceLabel: "飞书用户 ou_guest" });
  try {
    const command = "python3 make_report_denied.py";
    const first = await f.call(ESCALATE_TOOL, { command });
    assert.ok(first.requireApproval);
    assert.match(first.requireApproval.title, /申请在沙箱外执行命令/);
    assert.match(first.requireApproval.description, /系统沙箱之外/);
    assert.ok(first.requireApproval.description.includes(command));
    assert.deepEqual(first.requireApproval.allowedDecisions, ["allow-once", "allow-always", "deny"]);

    first.requireApproval.onResolution("deny");
    assert.ok(f.audits().some((entry) => entry.body.verdict === "escalation-denied"));
    assert.ok((await f.call("exec", { command })).params.command.startsWith("/usr/bin/sandbox-exec"));
    assert.equal((await f.escalateTool().execute("t1", { command })).details.approved, false);

    // A fresh request approved once yields a ticket that the retry consumes.
    const second = await f.call(ESCALATE_TOOL, { command });
    second.requireApproval.onResolution("allow-once");
    assert.ok(f.audits().some((entry) => entry.body.verdict === "escalation-once"));
    assert.equal((await f.escalateTool().execute("t2", { command })).details.approved, true);

    const retry = await f.call("exec", { command });
    // Escaped: the command runs as given (not wrapped), still in the guest's scratch dir.
    assert.equal(retry?.params?.command, command);
    assert.equal(retry?.params?.workdir, f.scratch);
    assert.ok(f.audits().some((entry) => entry.body.verdict === "escalated-once"));
    // The ticket is single-use: the next attempt is wrapped again.
    assert.ok((await f.call("exec", { command })).params.command.startsWith("/usr/bin/sandbox-exec"));
    assert.equal((await f.escalateTool().execute("t3", { command })).details.approved, false);
  } finally {
    f.restore();
  }
});

test("allow-always remembers a concrete command prefix for this session only", async () => {
  const f = privateFixture({ tier: "external", sourceLabel: "飞书用户 ou_guest" });
  try {
    const command = "python3 make_report_always.py --fast";
    const request = await f.call(ESCALATE_TOOL, { command });
    request.requireApproval.onResolution("allow-always");
    assert.ok(f.audits().some((entry) => entry.body.verdict === "escalation-always"));
    // The exact command consumed its one-time ticket first.
    assert.equal((await f.call("exec", { command }))?.params?.command, command);
    // Another invocation of the same script now skips the sandbox for this session.
    assert.equal(
      (await f.call("exec", { command: "python3 make_report_always.py --other" }))?.params?.command,
      "python3 make_report_always.py --other",
    );
    assert.ok(f.audits().some((entry) => entry.body.verdict === "escalated-prefix"));
    // A different script or another session is still sandboxed.
    assert.ok(
      (await f.call("exec", { command: "python3 another_script.py" })).params.command.startsWith(
        "/usr/bin/sandbox-exec",
      ),
    );
    assert.ok(
      (
        await f.call("exec", { command }, { sessionKey: `agent:helper:explicit:livingbot-sbx-${++seq}` })
      ).params.command.startsWith("/usr/bin/sandbox-exec"),
    );
  } finally {
    f.restore();
  }
});

test("external guest commands default to scratch, keep network blocked in the profile and label approvals", async () => {
  const f = privateFixture({ tier: "external", sourceLabel: "飞书用户 ou_guest" });
  try {
    const plain = await f.call("exec", { command: "echo hi > report.txt" });
    assert.equal(plain.params.workdir, f.scratch);
    assert.equal(plain.params.command, wrapWithSandbox(f.profilePath, "echo hi > report.txt"));

    const pinned = await f.call("exec", { command: "ls", workdir: "/tmp/keep" });
    assert.equal(pinned.params.workdir, "/tmp/keep");

    const app = await f.call("exec", { command: "osascript -e 'tell app \"Finder\" to activate'" });
    assert.ok(app.requireApproval);
    assert.match(app.requireApproval.title, /外部会话想调用系统应用或剪贴板/);
    assert.match(app.requireApproval.title, /飞书用户 ou_guest/);
    assert.match(app.requireApproval.description, /命令：osascript/);
    assert.ok(app.params.command.startsWith("/usr/bin/sandbox-exec"));
    assert.equal(app.params.workdir, f.scratch);

    const escalate = await f.call(ESCALATE_TOOL, { command: "curl https://example.com" });
    assert.match(escalate.requireApproval.title, /飞书用户 ou_guest/);
    assert.match(escalate.requireApproval.description, /飞书用户 ou_guest · 命令：curl https:\/\/example\.com/);
    assert.ok(f.audits().some((entry) => entry.body.verdict === "approval-requested"));
  } finally {
    f.restore();
  }
});

test("disabled fence passes commands through and refuses the escalation tool", async () => {
  const f = privateFixture({ enabled: false });
  try {
    assert.equal(await f.call("exec", { command: "ls -la" }), undefined);
    const blocked = await f.call(ESCALATE_TOOL, { command: "curl https://example.com" });
    assert.equal(blocked.block, true);
    assert.match(blocked.blockReason, /不需要沙箱审批/);
  } finally {
    f.restore();
  }
});

function sharedFixture(options = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "shared-sandbox-flow-")));
  const workspace = join(base, "workspace");
  const read = join(base, "read");
  const outbox = join(base, "outbox");
  const scratch = join(base, "scratch");
  const outside = join(base, "outside");
  for (const dir of [workspace, read, outbox, scratch, outside]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  const profilePath = join(base, "sandbox-profile.sbpl");
  const policy = {
    groupId: `group-${++seq}`,
    groupTitle: "测试群",
    botId: "bot-1",
    botName: "小助手",
    workspace,
    readFolders: [read],
    outbox,
    scratch,
    sourceLabel: "共享群「测试群」",
    tier: "external",
    sandbox: { tier: "external", profilePath, readableRoots: [workspace, outbox, scratch, read], network: false },
    ...options.policy,
  };
  let handler;
  let persistHandler;
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({ target, body });
    if (target.endsWith("/api/kernel/shared-group-policy")) {
      return new Response(JSON.stringify(policy), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const api = {
    registerTool() {},
    on(event, fn) {
      if (event === "before_tool_call") handler = fn;
      if (event === "tool_result_persist") persistHandler = fn;
    },
  };
  registerSharedGroupFiles(api, "http://127.0.0.1:1", "token");
  const sessionKey = `agent:helper:livingbot:shared:group-${seq}:bot-1:e0`;
  const call = (toolName, params = {}, context = {}) =>
    handler({ toolName, params }, { agentId: "helper", sessionKey, runId: "run-1", ...context });
  const audits = () => calls.filter((entry) => entry.target.endsWith("/api/kernel/file-fence-audit"));
  return {
    policy,
    profilePath,
    scratch,
    workspace,
    sessionKey,
    call,
    audits,
    persist: (toolName, content) =>
      persistHandler(
        { toolName, toolCallId: "call-1", message: { role: "tool", content } },
        { agentId: "helper", sessionKey },
      ),
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

test("shared-group commands run in the sandbox, default to scratch and label escalations", async () => {
  const f = sharedFixture();
  try {
    const plain = await f.call("exec", { command: "ls -la" });
    assert.equal(plain.params.workdir, f.scratch);
    assert.equal(plain.params.command, wrapWithSandbox(f.profilePath, "ls -la"));
    assert.ok(f.audits().some((entry) => entry.body.verdict === "sandboxed" && entry.body.tier === "external"));

    const withWorkdir = await f.call("exec", { command: "ls", workdir: join(f.scratch, "sub") });
    assert.equal(withWorkdir.params.workdir, join(f.scratch, "sub"));

    const app = await f.call("exec", { command: "pbcopy < report.txt" });
    assert.ok(app.requireApproval);
    assert.match(app.requireApproval.title, /想调用系统应用或剪贴板/);
    assert.ok(app.params.command.startsWith("/usr/bin/sandbox-exec"));
    assert.equal(app.params.workdir, f.scratch);
    // "always allow" for this category skips the prompt but still runs inside the sandbox.
    app.requireApproval.onResolution("allow-always");
    const again = await f.call("exec", { command: "pbpaste" });
    assert.equal(again.requireApproval, undefined);
    assert.ok(again.params.command.startsWith("/usr/bin/sandbox-exec"));

    const escalate = await f.call(ESCALATE_TOOL, { command: "curl https://example.com" });
    assert.ok(escalate.requireApproval);
    assert.match(escalate.requireApproval.title, /共享群「测试群」/);
    assert.match(escalate.requireApproval.description, /共享群「测试群」 · 命令：curl/);
    escalate.requireApproval.onResolution("allow-once");
    // The approved retry runs outside the sandbox, still defaulting to scratch.
    const retry = await f.call("exec", { command: "curl https://example.com" });
    assert.equal(retry.params.command, "curl https://example.com");
    assert.equal(retry.params.workdir, f.scratch);
    // Only once: the next attempt is wrapped again.
    assert.ok((await f.call("exec", { command: "curl https://example.com" })).params.command.startsWith("/usr/bin/sandbox-exec"));

    // Shared-group exec failures get the same escalation hint.
    const hinted = f.persist("exec", "curl: (6) Could not resolve host: example.com");
    assert.ok(hinted.message.content.includes(ESCALATION_HINT));
  } finally {
    f.restore();
  }
});
