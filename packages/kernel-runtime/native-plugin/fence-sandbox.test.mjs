import assert from "node:assert/strict";
import test from "node:test";
import {
  auditEscalation,
  commandKey,
  commandWords,
  createSandboxState,
  escalateApproval,
  escalationRequest,
  ESCALATE_TOOL,
  isEscalateTool,
  isExecTool,
  isLikelySandboxDenied,
  matchesPrefix,
  shellQuote,
  specificPrefix,
  wrapWithSandbox,
} from "./fence-sandbox.mjs";

test("exec tools are recognised across namespaced tool names", () => {
  assert.equal(isExecTool("exec"), true);
  assert.equal(isExecTool("plugin:exec"), true);
  assert.equal(isExecTool("terminal"), true);
  assert.equal(isExecTool("code_execution"), true);
  assert.equal(isExecTool("read"), false);
  assert.equal(isExecTool(undefined), false);
  assert.equal(isEscalateTool(ESCALATE_TOOL), true);
  assert.equal(isEscalateTool(`livingbot:${ESCALATE_TOOL}`), true);
  assert.equal(isEscalateTool("exec"), false);
});

test("shell quoting and sandbox wrapping keep the original command intact", () => {
  assert.equal(shellQuote("simple"), "'simple'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  const wrapped = wrapWithSandbox("/tmp/profile.sbpl", "echo 'hello' && ls");
  assert.equal(
    wrapped,
    `/usr/bin/sandbox-exec -f '/tmp/profile.sbpl' /bin/sh -c 'echo '\\''hello'\\'' && ls'`,
  );
  assert.equal(commandKey("ls").length, 64);
  assert.equal(commandKey("ls"), commandKey("ls"));
  assert.notEqual(commandKey("ls"), commandKey("ls "));
});

test("sandbox denial hints only match known permission and network errors", () => {
  assert.equal(isLikelySandboxDenied("/bin/sh: operation not permitted"), true);
  assert.equal(isLikelySandboxDenied("mkdir: Permission denied"), true);
  assert.equal(isLikelySandboxDenied("Read-only file system"), true);
  assert.equal(isLikelySandboxDenied("curl: (6) Could not resolve host: example.com"), true);
  assert.equal(isLikelySandboxDenied("sandbox: deny file-write"), true);
  assert.equal(isLikelySandboxDenied("total 12\ndrwxr-xr-x  notes.md"), false);
  assert.equal(isLikelySandboxDenied(""), false);
});

test("command words split on quotes and stop at shell operators", () => {
  assert.deepEqual(commandWords(`python3 "my script.py" --flag`), [
    "python3",
    "my script.py",
    "--flag",
  ]);
  assert.deepEqual(commandWords("git status && rm -rf /"), ["git", "status", "&", "&", "rm", "-rf", "/"]);
});

test("specificPrefix only remembers concrete plain command prefixes", () => {
  assert.equal(specificPrefix("python3 make_report.py"), "python3 make_report.py");
  assert.equal(specificPrefix("python3 make_report.py --date today"), "python3 make_report.py");
  assert.equal(specificPrefix("/usr/bin/node build.mjs --watch"), "/usr/bin/node build.mjs");
  // Too broad: a bare interpreter or an interpreter with inline code.
  assert.equal(specificPrefix("python3"), undefined);
  assert.equal(specificPrefix("python3 -c 'print(1)'"), undefined);
  assert.equal(specificPrefix("node -e '1'"), undefined);
  assert.equal(specificPrefix("sh script.sh"), undefined);
  assert.equal(specificPrefix("bash -lc 'ls'"), undefined);
  // Shell operators, redirections and substitutions are never remembered.
  assert.equal(specificPrefix("echo hi > out.txt"), undefined);
  assert.equal(specificPrefix("git status && rm -rf /"), undefined);
  assert.equal(specificPrefix("cat $HOME/.zshrc"), undefined);
  assert.equal(specificPrefix("cat `pwd`"), undefined);
  // Destructive programs are only ever approved once.
  assert.equal(specificPrefix("rm -rf build"), undefined);
  assert.equal(specificPrefix("kill -9 123"), undefined);
});

test("matchesPrefix compares whole leading words", () => {
  assert.equal(matchesPrefix("python3 make_report.py --fast", "python3 make_report.py"), true);
  assert.equal(matchesPrefix("python3 make_report.py2", "python3 make_report.py"), false);
  assert.equal(matchesPrefix("python3", "python3 make_report.py"), false);
  assert.equal(matchesPrefix("ls", ""), false);
});

test("one-time tickets are consumed once and expire after five minutes", () => {
  const state = createSandboxState();
  state.issueTicket("echo hi");
  assert.equal(state.hasTicket("echo hi"), true);
  assert.equal(state.consumeTicket("echo hi"), true);
  assert.equal(state.consumeTicket("echo hi"), false);
  assert.equal(state.hasTicket("echo hi"), false);

  const originalNow = Date.now;
  try {
    let now = 1_000_000;
    Date.now = () => now;
    state.issueTicket("python3 report.py");
    now += 5 * 60_000 + 1;
    assert.equal(state.hasTicket("python3 report.py"), false);
    assert.equal(state.consumeTicket("python3 report.py"), false);
  } finally {
    Date.now = originalNow;
  }
});

test("always-allow prefixes are remembered per session only", () => {
  const state = createSandboxState();
  state.addPrefix("session-a", "python3 make_report.py");
  assert.equal(state.matches("session-a", "python3 make_report.py --fast"), true);
  assert.equal(state.matches("session-a", "python3 other.py"), false);
  assert.equal(state.matches("session-b", "python3 make_report.py --fast"), false);
  state.addPrefix("", "python3 make_report.py");
  assert.equal(state.matches("", "python3 make_report.py"), false);
});

test("escalation request shows origin and command within display limits", () => {
  const longCommand = `python3 make_report.py ${"x".repeat(400)}`;
  const request = escalationRequest({
    command: longCommand,
    sourceLabel: "飞书用户 ou_123",
    prefix: "python3 make_report.py",
  });
  assert.ok(request.title.length <= 80);
  assert.ok(request.description.length <= 512);
  assert.match(request.title, /飞书用户 ou_123/);
  assert.match(request.description, /飞书用户 ou_123/);
  assert.match(request.description, /系统沙箱之外/);
  assert.deepEqual(request.allowedDecisions, ["allow-once", "allow-always", "deny"]);

  const onceOnly = escalationRequest({ command: "rm -rf build", sourceLabel: "", prefix: undefined });
  assert.deepEqual(onceOnly.allowedDecisions, ["allow-once", "deny"]);
  assert.ok(onceOnly.title.length <= 80);
});

test("escalation decisions issue a one-time ticket and optionally remember the prefix", () => {
  const state = createSandboxState();
  const once = escalateApproval({
    command: "python3 make_report.py",
    sourceLabel: "飞书用户 ou_123",
    prefix: "python3 make_report.py",
    sessionKey: "session-a",
    state,
  });
  once.requireApproval.onResolution("deny");
  assert.equal(state.hasTicket("python3 make_report.py"), false);
  once.requireApproval.onResolution("allow-once");
  assert.equal(state.hasTicket("python3 make_report.py"), true);
  assert.equal(state.matches("session-a", "python3 make_report.py"), false);

  const always = escalateApproval({
    command: "python3 make_report.py --fast",
    sourceLabel: "",
    prefix: "python3 make_report.py",
    sessionKey: "session-a",
    state,
  });
  const audit = [];
  auditEscalation(always, (verdict, decision) => audit.push({ verdict, decision }));
  always.requireApproval.onResolution("allow-always");
  assert.equal(state.hasTicket("python3 make_report.py --fast"), true);
  assert.equal(state.matches("session-a", "python3 make_report.py --other"), true);
  assert.equal(state.matches("session-b", "python3 make_report.py --other"), false);
  assert.deepEqual(audit, [{ verdict: "escalation-always", decision: "allow-always" }]);
});
