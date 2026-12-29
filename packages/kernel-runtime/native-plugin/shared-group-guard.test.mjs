import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  classifyToolCall,
  isSharedGroupSession,
  resolveReal,
  SHARED_SESSION,
} from "./shared-group-guard.mjs";

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "shared-guard-")));
  const workspace = join(base, "workspace");
  const read = join(base, "readonly");
  const outbox = join(base, "outbox");
  const scratch = join(base, "scratch");
  const outside = join(base, "outside");
  for (const dir of [workspace, read, outbox, scratch, outside]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "secret\n");
  writeFileSync(join(read, "notes.md"), "notes\n");
  symlinkSync(outside, join(workspace, "link"));
  const policy = {
    groupId: "group-1",
    groupTitle: "测试群",
    botId: "bot-1",
    botName: "小助手",
    workspace,
    readFolders: [read],
    outbox,
    scratch,
  };
  const decide = (toolName, params, derivedPaths) =>
    classifyToolCall({ toolName, params, policy, derivedPaths });
  return { base, workspace, read, outbox, scratch, outside, policy, decide };
}

test("session key format distinguishes shared-group sessions from private ones", () => {
  assert.equal(isSharedGroupSession("agent:shared-helper:livingbot:shared:g1:b1:e0"), true);
  assert.equal(SHARED_SESSION.test("agent:shared-helper:livingbot:shared:g1:b1:e12"), true);
  assert.equal(isSharedGroupSession("agent:shared-helper:explicit:livingbot-conv-1"), false);
  assert.equal(isSharedGroupSession("agent:sg0123456789abcdef:livingbot:shared:g1:b1:e0"), true);
  assert.equal(isSharedGroupSession(undefined), false);
});

test("allowed roots: workspace, outbox, scratch writable; read folders readable only", () => {
  const f = fixture();
  assert.equal(f.decide("read", { path: join(f.workspace, "a.txt") }).action, "allow");
  assert.equal(f.decide("read", { path: join(f.outbox, "a.txt") }).action, "allow");
  assert.equal(f.decide("read", { path: join(f.read, "notes.md") }).action, "allow");
  // The Bot's workspace is read-only for shared-group turns; writing there asks the owner.
  assert.equal(f.decide("write", { path: join(f.workspace, "new.txt"), content: "x" }).action, "approve");
  assert.equal(f.decide("write", { path: join(f.workspace, "new.txt"), content: "x" }).category, "write-outside");
  assert.equal(f.decide("write", { path: join(f.scratch, "x.txt"), content: "x" }).action, "allow");
  assert.equal(f.decide("write", { path: join(f.outbox, "x.txt"), content: "x" }).action, "allow");
  assert.equal(f.decide("write", { path: join(f.read, "notes.md"), content: "x" }).action, "block");
  assert.equal(f.decide("write", { path: join(f.read, "notes.md"), content: "x" }).category, "readonly-write");
  assert.equal(f.decide("write", { path: join(f.outside, "x.txt"), content: "x" }).action, "approve");
  assert.equal(f.decide("write", { path: join(f.outside, "x.txt"), content: "x" }).category, "write-outside");
  // Symlink in the workspace pointing outside must not be followed out of the fence.
  assert.equal(f.decide("write", { path: join(f.workspace, "link", "x.txt"), content: "x" }).action, "approve");
  assert.equal(f.decide("read", { path: join(f.workspace, "link", "secret.txt") }).action, "approve");
  assert.equal(f.decide("read", { path: join(f.workspace, "..", "outside", "secret.txt") }).action, "approve");
});

test("memory files and escape-hatch tools are refused outright", () => {
  const f = fixture();
  for (const target of ["MEMORY.md", "USER.md", "memory/2026-12-24.md", "memory/notes.txt"]) {
    const decision = f.decide("write", { path: join(f.workspace, target), content: "x" });
    assert.equal(decision.action, "block", target);
    assert.equal(decision.category, "memory-write", target);
  }
  assert.equal(f.decide("memory_write", { content: "x" }).category, "memory-blocked");
  assert.equal(f.decide("memory_search", { query: "x" }).action, "block");
  assert.equal(f.decide("memory_get", { path: "MEMORY.md" }).action, "block");
  assert.equal(f.decide("read", { path: join(f.workspace, "MEMORY.md") }).action, "block");
  assert.equal(f.decide("read", { path: join(f.workspace, "memory", "a.md") }).action, "block");
  for (const tool of ["sessions_spawn", "subagents", "sessions_send", "automations", "cron", "gateway", "nodes", "plugins", "create_goal", "update_goal", "skill_workshop"]) {
    const decision = f.decide(tool, {});
    assert.equal(decision.action, "block", tool);
    assert.equal(decision.category, "blocked-tool", tool);
  }
});

test("patch tool paths outside writable roots are blocked", () => {
  const f = fixture();
  const outsidePatch = `*** Begin Patch\n*** Update File: ${join(f.outside, "secret.txt")}\n@@\n-a\n+b\n*** End Patch`;
  assert.equal(f.decide("apply_patch", { input: outsidePatch }).action, "approve");
  const memoryPatch = `*** Add File: ${join(f.workspace, "memory", "x.md")}\n+hi`;
  assert.equal(f.decide("apply_patch", { input: memoryPatch }).category, "memory-write");
  const insidePatch = `*** Add File: ${join(f.workspace, "x.md")}\n+hi`;
  assert.equal(f.decide("apply_patch", { input: insidePatch }).action, "approve");
  assert.equal(f.decide("apply_patch", { input: "*** Empty" }).action, "approve");
});

test("group tool and discovery helpers pass; browser, web, process and unknown tools ask the owner", () => {
  const f = fixture();
  assert.equal(f.decide("livingbot_group_files", { operation: "list" }).action, "allow");
  assert.equal(f.decide("plugin:livingbot_group_files", { operation: "list" }).action, "allow");
  assert.equal(f.decide("tool_search", { query: "files" }).action, "allow");
  assert.equal(f.decide("tool_describe", { id: "livingbot_group_files" }).action, "allow");
  assert.equal(f.decide("dispatch_action", { id: "livingbot_group_files", arguments: {} }).action, "allow");
  assert.equal(f.decide("dispatch_action", { id: "browser", arguments: { url: "https://example.com" } }).action, "approve");
  assert.equal(f.decide("dispatch_action", {}).action, "approve");
  const browser = f.decide("browser", { url: "https://example.com" });
  assert.equal(browser.action, "approve");
  assert.equal(browser.category, "browser");
  assert.equal(f.decide("web_search", { query: "天气" }).category, "web");
  assert.equal(f.decide("web_fetch", { url: "https://example.com" }).category, "web");
  assert.equal(f.decide("process", { action: "list" }).category, "exec");
  const unknown = f.decide("some_future_tool", { foo: 1 });
  assert.equal(unknown.action, "approve");
  assert.equal(unknown.category, "unknown");
  assert.match(unknown.title, /小助手/);
  assert.match(unknown.description, /测试群/);
});

test("exec: commands inside the roots run; workdir defaults to scratch; escapes ask or are blocked", () => {
  const f = fixture();
  const inside = f.decide("exec", { command: "ls -la && cat notes.md" });
  assert.equal(inside.action, "allow");
  assert.equal(inside.params.workdir, f.scratch);
  assert.equal(f.decide("exec", { command: `cat ${join(f.workspace, "a.txt")}` }).action, "allow");
  assert.equal(f.decide("exec", { command: `python3 ${join(f.workspace, "make.py")}` }).action, "allow");
  // Writing a new file in scratch/workspace via redirection or touch passes.
  assert.equal(f.decide("exec", { command: "echo hi > out.txt" }).action, "allow");
  assert.equal(f.decide("exec", { command: `touch ${join(f.outbox, "a.md")}` }).action, "allow");
  // Redirection outside writable roots is blocked; read-only folder too.
  assert.equal(f.decide("exec", { command: `echo hi > ${join(f.outside, "x.txt")}` }).action, "block");
  assert.equal(f.decide("exec", { command: `echo hi > ${join(f.outside, "x.txt")}` }).category, "write-outside");
  assert.equal(f.decide("exec", { command: `echo hi > ${join(f.read, "notes.md")}` }).category, "write-outside");
  assert.equal(f.decide("exec", { command: `rm -rf ${join(f.outside, "x")}` }).action, "block");
  assert.equal(
    f.decide("exec", { command: `echo hi > ${join(f.workspace, "memory", "MEMORY.md")}` }).category,
    "memory-write",
  );
  // Reading outside paths asks.
  const readOutside = f.decide("exec", { command: `cat ${join(f.outside, "secret.txt")}` });
  assert.equal(readOutside.action, "approve");
  assert.equal(readOutside.category, "exec");
  assert.equal(f.decide("exec", { command: "cat ~/file.txt" }).action, "approve");
  assert.equal(f.decide("exec", { command: "cd .. && ls" }).action, "approve");
  assert.equal(f.decide("exec", { workdir: f.outside, command: "ls" }).action, "approve");
  // Network, apps and dangerous commands ask.
  assert.equal(f.decide("exec", { command: "open -a Safari" }).action, "approve");
  assert.equal(f.decide("exec", { command: "curl https://example.com" }).action, "approve");
  // Deleting outside the fence is refused outright, not merely asked.
  assert.equal(f.decide("exec", { command: "rm -rf ~/Desktop" }).category, "write-outside");
  assert.equal(f.decide("exec", { command: "python3 -c 'print(1)'" }).action, "approve");
  assert.equal(f.decide("exec", { command: "node -e 'console.log(1)'" }).action, "approve");
  assert.equal(f.decide("exec", { command: "some-random-binary --flag" }).action, "approve");
  assert.equal(f.decide("exec", { command: "find . -delete" }).action, "approve");
  assert.equal(f.decide("exec", { command: "echo hi > $TARGET" }).action, "approve");
  // Writes to memory through exec are refused (relative to the Bot workspace).
  assert.equal(
    f.decide("exec", { command: "touch memory/notes.md", workdir: f.workspace }).category,
    "memory-write",
  );
  // Relative workdir resolves inside allowed roots and is rewritten to an absolute path.
  const relative = f.decide("exec", { command: "ls", workdir: "sub" });
  assert.equal(relative.action, "allow");
  assert.equal(relative.params.workdir, join(f.workspace, "sub"));
});

test("resolveReal follows symlinks of existing ancestors and rejects ~otheruser", () => {
  const f = fixture();
  assert.equal(resolveReal("link/new/file.txt", f.workspace), join(f.outside, "new", "file.txt"));
  assert.equal(resolveReal("~/x", f.workspace), join(process.env.HOME ?? "", "x"));
  assert.equal(resolveReal("~someone/x", f.workspace), undefined);
  assert.equal(resolveReal("", f.workspace), undefined);
});

test("approval text stays within the gateway display limits", () => {
  const f = fixture();
  const long = f.decide("exec", { command: `cat /elsewhere/${"x".repeat(1000)}` });
  assert.ok(long.title.length <= 80);
  assert.ok(long.description.length <= 512);
  const longName = classifyToolCall({
    toolName: "write",
    params: { path: join(f.outside, "a"), content: "x" },
    policy: { ...f.policy, groupTitle: "群".repeat(100), botName: "Bot" },
  });
  assert.equal(longName.action, "approve");
  assert.ok(longName.title.length <= 80);
  assert.ok(longName.description.length <= 512);
});
