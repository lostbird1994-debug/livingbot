/**
 * Helpers for running Bot shell commands inside the macOS Seatbelt sandbox and for the
 * two-step escalation flow: when a sandboxed command is denied, the Bot asks
 * `livingbot_fence_escalate` (an owner approval on the desktop) and then retries the
 * same command, which the hook lets through once without the sandbox.
 */
import { createHash } from "node:crypto";

export const ESCALATE_TOOL = "livingbot_fence_escalate";

const ESCALATE_SUFFIX = ":livingbot_fence_escalate";

const EXEC_TOOLS = new Set(["exec", "terminal", "code_execution"]);

const TICKET_TTL_MS = 5 * 60_000;
const MAX_TICKETS = 500;

const INTERPRETERS = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "csh", "fish",
  "env", "eval", "exec", "source", ".", "xargs", "sudo", "su",
]);

// Programs whose two-word prefix is still too broad to skip the sandbox for the whole session.
const NEVER_REMEMBER = new Set([
  "rm", "dd", "diskutil", "kill", "killall", "pkill", "shutdown", "reboot", "launchctl",
  "csrutil", "chmod", "chown", "mv",
]);

function clip(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function baseToolName(toolName) {
  const name = typeof toolName === "string" ? toolName : "";
  return name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name;
}

export function isExecTool(toolName) {
  return EXEC_TOOLS.has(baseToolName(toolName));
}

export function isEscalateTool(toolName) {
  return (
    toolName === ESCALATE_TOOL ||
    (typeof toolName === "string" && toolName.endsWith(ESCALATE_SUFFIX))
  );
}

/** POSIX single-quote a value for `/bin/sh`. */
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

/** Wrap a command so it runs under `/usr/bin/sandbox-exec` with the host-built profile. */
export function wrapWithSandbox(profilePath, command) {
  return `/usr/bin/sandbox-exec -f ${shellQuote(profilePath)} /bin/sh -c ${shellQuote(command)}`;
}

export function commandKey(command) {
  return createHash("sha256").update(String(command ?? "")).digest("hex");
}

const DENIAL_PATTERNS = [
  /operation not permitted/i,
  /permission denied/i,
  /read-only file system/i,
  /sandbox/i,
  /seccomp/i,
  /landlock/i,
  /could not resolve host/i,
  /network is unreachable/i,
  /certificate verify failed/i,
  /connect: network/i,
  /failed to write file/i,
];

/**
 * Heuristic mirror of Codex's `is_likely_sandbox_denied`: only used to tell the Bot
 * (and the audit trail) that the sandbox likely blocked it, never for a security decision.
 */
export function isLikelySandboxDenied(text) {
  const value = String(text ?? "");
  if (!value) return false;
  return DENIAL_PATTERNS.some((pattern) => pattern.test(value));
}

/** Split a command into rough words, respecting quotes, stopping at shell operators. */
export function commandWords(command) {
  const words = [];
  let current = "";
  let quote = "";
  let escaped = false;
  const push = () => {
    if (current) words.push(current);
    current = "";
  };
  for (const ch of String(command ?? "")) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    if (/[;|&<>`$()\n]/.test(ch)) {
      push();
      // Shell metacharacters end the candidate prefix.
      words.push(ch);
      continue;
    }
    current += ch;
  }
  push();
  return words;
}

/**
 * A command prefix concrete enough to offer "本次会话总是允许": a plain command (no shell
 * operators, redirections or substitutions) of at least two words with a specific program
 * (not a bare shell/interpreter). Returns undefined when only one-time approval is safe.
 */
export function specificPrefix(command) {
  const text = String(command ?? "").trim();
  if (!text) return undefined;
  if (/[;|&<>`$()\n]/.test(text)) return undefined;
  const words = commandWords(text).filter((token) => !/^[;|&<>`$()\n]+$/.test(token));
  if (words.length < 2) return undefined;
  const program = words[0].split("/").pop();
  if (!program || INTERPRETERS.has(program) || NEVER_REMEMBER.has(program)) return undefined;
  if (words.some((word) => /[;|&<>`$()]/.test(word))) return undefined;
  // Avoid treating an interpreter invocation as specific when the second word is a flag.
  if (["python", "python3", "node", "nodejs", "deno", "bun", "perl", "ruby"].includes(program) && words[1].startsWith("-")) {
    return undefined;
  }
  return `${words[0]} ${words[1]}`;
}

export function matchesPrefix(command, prefix) {
  if (!prefix) return false;
  const expected = commandWords(prefix);
  if (!expected.length) return false;
  const actual = commandWords(command);
  if (actual.length < expected.length) return false;
  return expected.every((word, index) => actual[index] === word);
}

/** Per-process escalation state: one-time tickets and "always allow" command prefixes. */
export function createSandboxState() {
  // key -> expiresAt
  const tickets = new Map();
  // sessionKey -> Set<prefix>
  const prefixes = new Map();

  function prune() {
    const now = Date.now();
    for (const [key, expires] of tickets) {
      if (expires <= now) tickets.delete(key);
    }
  }

  return {
    issueTicket(command) {
      prune();
      tickets.set(commandKey(command), Date.now() + TICKET_TTL_MS);
      if (tickets.size > MAX_TICKETS) {
        const oldest = tickets.keys().next().value;
        if (oldest !== undefined) tickets.delete(oldest);
      }
    },
    consumeTicket(command) {
      prune();
      const key = commandKey(command);
      if (!tickets.has(key)) return false;
      tickets.delete(key);
      return true;
    },
    hasTicket(command) {
      prune();
      return tickets.has(commandKey(command));
    },
    addPrefix(sessionKey, prefix) {
      if (!sessionKey || !prefix) return;
      let set = prefixes.get(sessionKey);
      if (!set) {
        set = new Set();
        prefixes.set(sessionKey, set);
        if (prefixes.size > 200) {
          const oldest = prefixes.keys().next().value;
          if (oldest !== undefined) prefixes.delete(oldest);
        }
      }
      set.add(prefix);
    },
    matches(sessionKey, command) {
      const set = prefixes.get(sessionKey);
      if (!set) return false;
      for (const prefix of set) {
        if (matchesPrefix(command, prefix)) return true;
      }
      return false;
    },
  };
}

export const ESCALATION_HINT =
  "这条命令被系统沙箱拦住了（越界访问或联网）。如果确实需要，请调用 livingbot_fence_escalate 工具，command 参数填刚才的命令原文，向主人申请在沙箱外执行；主人批准后用相同的命令原样重试一次。不需要的话就直接向用户说明被限制的原因，不要改用其它方式绕过。";

export function escalationRequest({ command, sourceLabel, prefix }) {
  const origin = sourceLabel ? `${sourceLabel} · ` : "";
  const canAlways = Boolean(prefix);
  return {
    title: clip(`申请在沙箱外执行命令${sourceLabel ? `（${sourceLabel}）` : ""}`, 80),
    description: clip(
      `${origin}命令：${clip(command, 260)}\n批准后这条命令将在系统沙箱之外执行；拒绝或超时则保持拦截。`,
      512,
    ),
    severity: "warning",
    timeoutMs: 120_000,
    timeoutReason:
      "主人在 2 分钟内没有处理这个审批，命令仍被沙箱限制。请直接告诉用户这次操作需要审批但尚未处理，等用户回复后再继续，不要重试或改用其它工具。",
    allowedDecisions: canAlways ? ["allow-once", "allow-always", "deny"] : ["allow-once", "deny"],
    pluginId: "livingbot",
  };
}

export function escalateApproval({ command, sourceLabel, prefix, sessionKey, state }) {
  const request = escalationRequest({ command, sourceLabel, prefix });
  return {
    requireApproval: {
      title: request.title,
      description: request.description,
      severity: request.severity,
      timeoutMs: request.timeoutMs,
      timeoutReason: request.timeoutReason,
      allowedDecisions: request.allowedDecisions,
      pluginId: request.pluginId,
      onResolution(resolved) {
        if (resolved !== "allow-once" && resolved !== "allow-always") return;
        state.issueTicket(command);
        if (resolved === "allow-always" && prefix) state.addPrefix(sessionKey, prefix);
      },
    },
  };
}

/** Shared per-process state for both the private-session and shared-group fences. */
export const sandboxState = createSandboxState();

/**
 * Best-effort audit line: the host appends it to `<data>/file-fence-audit.jsonl`.
 * Never awaited and never throws: a missing host or audit error must not affect the tool call.
 */
export function reportAudit(target, token, record) {
  try {
    void fetch(new URL("/api/kernel/file-fence-audit", target), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(record ?? {}),
    }).catch(() => undefined);
  } catch {
    // Audit is best effort.
  }
}

/** Wrap an escalation approval so both the ticket grant and its outcome are audited. */
export function auditEscalation(approval, report) {
  const original = approval.requireApproval.onResolution;
  approval.requireApproval.onResolution = (resolved) => {
    original(resolved);
    const verdict =
      resolved === "allow-always"
        ? "escalation-always"
        : resolved === "allow-once"
          ? "escalation-once"
          : "escalation-denied";
    try {
      report(verdict, String(resolved ?? ""));
    } catch {
      // Audit is best effort.
    }
  };
  return approval;
}
