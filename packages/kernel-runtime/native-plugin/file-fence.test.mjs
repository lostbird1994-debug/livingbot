import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { classifyFenceCall } from "./file-fence-guard.mjs";
import { registerFileFence } from "./file-fence.mjs";

function fixture(options = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "file-fence-")));
  const workspace = join(base, "workspace");
  const granted = join(base, "granted");
  const outside = join(base, "outside");
  for (const dir of [workspace, granted, outside]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(granted, "allowed.txt"), "ok\n");
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  writeFileSync(join(workspace, "notes.md"), "notes\n");
  const policy = {
    enabled: options.enabled ?? true,
    ...(options.unrestricted ? { unrestricted: true } : {}),
    agentId: "helper",
    botId: "bot-1",
    botName: "小助手",
    workspace,
    allowedPaths: options.allowedPaths ?? [
      { path: granted, kind: "dir" },
      { path: join(granted, "allowed.txt"), kind: "file" },
    ],
    sandbox: options.sandbox ?? {
      tier: options.tier ?? "owner",
      profilePath: null,
      readableRoots: [],
      network: true,
    },
  };
  let handler;
  const api = {
    registerTool() {},
    on(event, fn) {
      if (event === "before_tool_call") handler = fn;
    },
  };
  const calls = [];
  let failPolicy = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const body = JSON.parse(init?.body ?? "{}");
    calls.push({ target, body });
    if (target.endsWith("/api/kernel/file-fence-policy")) {
      if (failPolicy) return new Response("unavailable", { status: 503 });
      const tier =
        typeof body.trigger === "string" && body.trigger && body.trigger !== "user"
          ? "automation"
          : (options.tier ?? "owner");
      return new Response(JSON.stringify({ ...policy, tier }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (target.endsWith("/api/kernel/file-fence-intent")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const sessionKey = "agent:helper:explicit:livingbot-conv-1";
  registerFileFence(api, "http://127.0.0.1:1", "token");
  const call = (toolName, params = {}, context = {}) =>
    handler(
      { toolName, params },
      { agentId: "helper", sessionKey, runId: "run-1", trigger: "user", ...context },
    );
  return {
    base,
    workspace,
    granted,
    outside,
    policy,
    sessionKey,
    calls,
    call,
    setPolicyFail(value) {
      failPolicy = value;
    },
    intents: () => calls.filter((entry) => entry.target.endsWith("/api/kernel/file-fence-intent")),
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

test("workspace reads and writes pass without prompting", async () => {
  const f = fixture();
  try {
    assert.equal(await f.call("read", { path: join(f.workspace, "notes.md") }), undefined);
    assert.equal(await f.call("write", { path: join(f.workspace, "new.md"), content: "x" }), undefined);
    assert.equal(await f.call("exec", { command: "ls -la" }), undefined);
    assert.equal(f.intents().length, 0);
  } finally {
    f.restore();
  }
});

test("资料仓库 granted folders pass, a granted file passes exactly", async () => {
  const f = fixture();
  try {
    assert.equal(await f.call("read", { path: join(f.granted, "allowed.txt") }), undefined);
    assert.equal(await f.call("write", { path: join(f.granted, "new.txt"), content: "x" }), undefined);
    assert.equal(await f.call("exec", { command: `cat ${join(f.granted, "allowed.txt")}` }), undefined);
  } finally {
    f.restore();
  }
});

test("owner turns never prompt or sandbox: reads, writes and shell commands run directly", async () => {
  const f = fixture();
  try {
    const secret = join(f.outside, "secret.txt");
    assert.equal(await f.call("read", { path: secret }), undefined);
    assert.equal(await f.call("write", { path: secret, content: "x" }), undefined);
    assert.equal(await f.call("ls", { path: f.outside }), undefined);
    assert.equal(await f.call("exec", { command: `rm ${secret}` }), undefined);
    assert.equal(f.intents().length, 0);

    // Even a policy that somehow carries a profile never wraps an owner command.
    const profile = join(f.base, "owner.sbpl");
    writeFileSync(profile, "(version 1)\n");
    const g = fixture({
      sandbox: { tier: "owner", profilePath: profile, readableRoots: [], network: true },
    });
    try {
      assert.equal(await g.call("exec", { command: "ls -la" }), undefined);
      const audits = g.calls.filter((entry) => entry.target.endsWith("/api/kernel/file-fence-audit"));
      assert.ok(audits.some((entry) => entry.body.verdict === "unsandboxed"));
      assert.ok(!audits.some((entry) => entry.body.verdict === "sandboxed"));
      assert.equal(g.intents().length, 0);
      // The escalation tool is refused: an owner command has no sandbox to escape.
      const escalate = await g.call("livingbot_fence_escalate", { command: "ls -la" });
      assert.equal(escalate.block, true);
      assert.match(escalate.blockReason, /不需要沙箱审批/);
    } finally {
      g.restore();
    }
  } finally {
    f.restore();
  }
});

test("external guests are prompted outside the workspace; allow-always grants only the concrete paths", async () => {
  const f = fixture({ tier: "external" });
  try {
    const secret = join(f.outside, "secret.txt");
    const read = await f.call("read", { path: secret });
    assert.ok(read?.requireApproval);
    assert.equal(read.requireApproval.allowedDecisions.includes("allow-always"), true);
    const intent = f.intents().at(-1);
    assert.equal(intent.body.targets[0].path, secret);
    assert.equal(intent.body.targets[0].kind, "file");

    read.requireApproval.onResolution("allow-always");
    assert.equal(await f.call("read", { path: secret }), undefined);
    // The sibling file in the same folder is not covered by the single-file grant.
    const sibling = join(f.outside, "other.txt");
    const siblingResult = await f.call("read", { path: sibling });
    assert.ok(siblingResult?.requireApproval);

    // A different session starts with no grant.
    const other = await f.call("exec", { command: `cat ${secret}` }, {
      sessionKey: "agent:helper:explicit:livingbot-conv-2",
    });
    assert.ok(other?.requireApproval);
  } finally {
    f.restore();
  }
});

test("an external guest's allow-once does not remember the path", async () => {
  const f = fixture({ tier: "external" });
  try {
    const secret = join(f.outside, "secret.txt");
    const first = await f.call("write", { path: secret, content: "x" });
    assert.ok(first?.requireApproval);
    first.requireApproval.onResolution("allow-once");
    const second = await f.call("write", { path: secret, content: "y" });
    assert.ok(second?.requireApproval);
  } finally {
    f.restore();
  }
});

test("an internal policy failure never becomes an approval prompt", async () => {
  const owner = fixture();
  try {
    owner.setPolicyFail(true);
    const secret = join(owner.outside, "secret.txt");
    assert.equal(await owner.call("read", { path: secret }), undefined);
    assert.equal(await owner.call("exec", { command: "ls -la" }), undefined);
    assert.equal(owner.intents().length, 0);
  } finally {
    owner.restore();
  }
  const external = fixture({ tier: "external" });
  try {
    external.setPolicyFail(true);
    const blocked = await external.call(
      "read",
      { path: join(external.outside, "secret.txt") },
      { requester: { channel: "feishu", senderId: "ou_guest", senderIsOwner: false } },
    );
    assert.equal(blocked?.block, true);
    assert.equal(blocked?.requireApproval, undefined);
    assert.equal(external.intents().length, 0);
  } finally {
    external.restore();
  }
});

test("the last good policy is reused when the host is busy", async () => {
  const profile = join(realpathSync(mkdtempSync(join(tmpdir(), "file-fence-profile-"))), "p.sbpl");
  writeFileSync(profile, "(version 1)\n");
  const f = fixture({
    tier: "external",
    sandbox: { tier: "external", profilePath: profile, readableRoots: [], network: false },
  });
  try {
    const guest = { requester: { channel: "feishu", senderId: "ou_guest", senderIsOwner: false } };
    const first = await f.call("exec", { command: "ls -la" }, guest);
    assert.ok(first?.params?.command.includes("/usr/bin/sandbox-exec -f"));
    f.setPolicyFail(true);
    const second = await f.call("exec", { command: "ls -la" }, guest);
    assert.ok(second?.params?.command.includes("/usr/bin/sandbox-exec -f"));
    assert.equal(second?.requireApproval, undefined);
  } finally {
    f.restore();
  }
});

test("disabled fence allows everything without asking the host for policy", async () => {
  const f = fixture({ enabled: false });
  try {
    assert.equal(await f.call("exec", { command: `rm ${join(f.outside, "secret.txt")}` }), undefined);
  } finally {
    f.restore();
  }
});

test("shared-group sessions are left to the shared-group fence", async () => {
  const f = fixture();
  try {
    const result = await f.call(
      "exec",
      { command: "rm -rf ~/Desktop" },
      { sessionKey: "agent:helper:livingbot:shared:group-1:bot-1:e0" },
    );
    assert.equal(result, undefined);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("automatic runs are trusted like the owner: file tools pass without prompts", async () => {
  const f = fixture();
  try {
    const read = await f.call("read", { path: join(f.outside, "secret.txt") }, { trigger: "cron" });
    assert.equal(read, undefined);
    const write = await f.call(
      "write",
      { path: join(f.outside, "secret.txt"), content: "x" },
      { trigger: "cron" },
    );
    assert.equal(write, undefined);
    assert.equal(f.intents().length, 0);
  } finally {
    f.restore();
  }
});

test("external shell commands that leave the sandbox prompt with concrete path targets", async () => {
  const f = fixture({ tier: "external" });
  try {
    const result = await f.call("exec", { command: `rm ${join(f.outside, "secret.txt")}` });
    assert.ok(result?.requireApproval);
    assert.equal(f.intents().at(-1).body.targets[0].path, join(f.outside, "secret.txt"));
  } finally {
    f.restore();
  }
});

test("approval text stays within the gateway display limits", async () => {
  const f = fixture({ tier: "external" });
  try {
    const longPath = `/${"很长的目录/".repeat(60)}file.txt`;
    const result = await f.call("read", { path: longPath });
    assert.ok(result.requireApproval.title.length <= 80);
    assert.ok(result.requireApproval.description.length <= 512);
  } finally {
    f.restore();
  }
});

test("the super admin is never interrupted by the fence", async () => {
  const f = fixture({ unrestricted: true });
  try {
    const secret = join(f.outside, "secret.txt");
    assert.equal(await f.call("read", { path: secret }), undefined);
    assert.equal(await f.call("write", { path: secret, content: "x" }), undefined);
    assert.equal(await f.call("exec", { command: `rm -rf ${f.outside}` }), undefined);
    assert.equal(f.intents().length, 0);
  } finally {
    f.restore();
  }
});

test("ordinary commands and process management pass without prompting", async () => {
  const f = fixture();
  try {
    assert.equal(await f.call("exec", { command: "curl https://example.com/data.json -o out.json" }), undefined);
    assert.equal(
      await f.call("exec", {
        command: "ego-browser nodejs <<'EOF'\nconst task = await createTaskSpace('x');\nawait task.page('p1').goto('https://example.com');\nEOF",
      }),
      undefined,
    );
    assert.equal(await f.call("exec", { command: "git pull" }), undefined);
    assert.equal(await f.call("exec", { command: "some-custom-cli --status" }), undefined);
    assert.equal(await f.call("process", { action: "poll", sessionId: "s-1", timeout: 30000 }), undefined);
    assert.equal(f.intents().length, 0);
  } finally {
    f.restore();
  }
});

test("quoted paths with spaces are classified as whole paths", () => {
  const f = fixture();
  try {
    const spaced = join(f.base, "my workspace");
    mkdirSync(spaced, { recursive: true });
    writeFileSync(join(spaced, "notes.md"), "ok\n");
    const policy = { ...f.policy, workspace: spaced };
    const inside = classifyFenceCall({
      toolName: "exec",
      params: {
        command: `cd "${spaced}" && python3 tools/devlog.py > logs/run.log 2>&1; echo done`,
      },
      policy,
    });
    assert.equal(inside.action, "allow");

    const spacedOutside = join(f.outside, "private folder");
    mkdirSync(spacedOutside, { recursive: true });
    writeFileSync(join(spacedOutside, "secret.txt"), "secret\n");
    const outside = classifyFenceCall({
      toolName: "exec",
      params: { command: `cat "${spacedOutside}/secret.txt"` },
      policy,
    });
    assert.equal(outside.action, "approve");
    assert.equal(outside.targets[0].path, join(spacedOutside, "secret.txt"));
  } finally {
    f.restore();
  }
});

test("scheduled runs execute shell commands directly without an approval prompt", async () => {
  const f = fixture();
  try {
    const command = `cd "${f.workspace}" && python3 tools/devlog.py > logs/out.log 2>&1; git -C ${f.outside} log --oneline; echo done`;
    const result = await f.call("exec", { command }, { trigger: "cron" });
    assert.equal(result, undefined);
    assert.equal(f.intents().length, 0);
    const audit = f.calls.filter((entry) => entry.target.endsWith("/api/kernel/file-fence-audit"));
    assert.equal(audit.at(-1)?.body?.verdict, "unsandboxed");
  } finally {
    f.restore();
  }
});

test("external command approvals offer allow-always and remember the command for this session", async () => {
  const f = fixture({ tier: "external" });
  try {
    const command = 'rm -rf "$TARGET_DIR"';
    const first = await f.call("exec", { command });
    assert.ok(first?.requireApproval);
    assert.ok(first.requireApproval.allowedDecisions.includes("allow-always"));
    assert.match(first.requireApproval.title, /删除/);
    first.requireApproval.onResolution("allow-always");
    assert.equal(await f.call("exec", { command }), undefined);
    // Grants belong to the session only.
    const other = await f.call("exec", { command }, {
      sessionKey: "agent:helper:explicit:livingbot-conv-2",
    });
    assert.ok(other?.requireApproval);
  } finally {
    f.restore();
  }
});

test("heredoc script bodies are not scanned as shell path arguments", async () => {
  const f = fixture();
  try {
    const command = `python3 - <<'EOF'\nfrom decimal import Decimal as D\nprint(D(1)/D(360))\nEOF`;
    assert.equal(await f.call("exec", { command }), undefined);
  } finally {
    f.restore();
  }
});

test("a symlinked tool inside a granted folder resolves to a system binary and passes", async () => {
  const f = fixture();
  try {
    const bin = join(f.granted, "venv", "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync("/bin/echo", join(bin, "python"));
    const command = `${join(bin, "python")} - <<'EOF'\nfrom decimal import Decimal as D\nprint(D(1)/D(2))\nEOF`;
    assert.equal(await f.call("exec", { command }), undefined);
  } finally {
    f.restore();
  }
});

test("read-only skill roots pass reads but still prompt for writes", () => {
  const f = fixture();
  try {
    const skillDir = join(f.base, "skills");
    mkdirSync(skillDir, { recursive: true });
    const skillFile = join(skillDir, "SKILL.md");
    writeFileSync(skillFile, "# skill\n");
    const policy = { ...f.policy, readOnlyPaths: [{ path: skillDir, kind: "dir" }] };
    const read = classifyFenceCall({
      toolName: "exec",
      params: { command: `sed -n 1,60p "${skillFile}"` },
      policy,
    });
    assert.equal(read.action, "allow");
    const readTool = classifyFenceCall({ toolName: "read", params: { path: skillFile }, policy });
    assert.equal(readTool.action, "allow");
    const write = classifyFenceCall({
      toolName: "exec",
      params: { command: `rm ${skillFile}` },
      policy,
    });
    assert.equal(write.action, "approve");
  } finally {
    f.restore();
  }
});
