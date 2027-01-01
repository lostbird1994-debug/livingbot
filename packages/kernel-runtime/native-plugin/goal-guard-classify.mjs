/**
 * Goal-mode tool classification (pure). Turns one concrete tool call into the
 * `{ tool, kind, canonicalTargets }` triple the host policy evaluates:
 *  - read: only reads; always allowed
 *  - delete / move / update / install / uninstall / system / network / other
 * Path targets are resolved to their real location so checklist containment is stable.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { resolveReal } from "./shared-group-guard.mjs";

/** Exact allowlist of goal tools (mirrors packages/workbench/src/goals/policy.ts). */
export const GOAL_TOOL_NAMES = [
  "goal_open",
  "goal_propose_plan",
  "goal_propose_brief",
  "goal_create_task",
  "goal_assign",
  "goal_review_plan",
  "goal_request_recruit",
  "goal_record_acceptance",
  "goal_request_escalation",
  "goal_report",
  "goal_write_preferences",
  "goal_get_task",
  "goal_submit_plan",
  "goal_create_todos",
  "goal_request_action",
  "goal_submit_evidence",
];

const GOAL_TOOL_SET = new Set(GOAL_TOOL_NAMES);

export function isGoalToolName(name) {
  return typeof name === "string" && GOAL_TOOL_SET.has(stripPrefix(name));
}

function stripPrefix(name) {
  const value = typeof name === "string" ? name : "";
  return value.includes(":") ? value.slice(value.lastIndexOf(":") + 1) : value;
}

function clip(value, limit = 240) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

const READ_TOOL_NAMES = new Set([
  "read", "read_file", "view_image", "ls", "list", "list_dir", "glob", "grep", "find",
  "search_files", "pdf", "stat",
  "session_status", "livingbot_conversations", "livingbot_background", "sessions_list",
  "sessions_yield", "tool_search", "tool_describe",
  "livingbot_deliver_file", "livingbot_ask_user", "livingbot_feedback_letter",
  "livingbot_feedback_write", "livingbot_feedback_finish", "livingbot_group_files",
  "livingbot_admin", "show_figure", "widget_guidelines", "call_user", "end_call",
  "skills_list", "skills_search", "skills_read", "memory_search", "memory_get",
  "warehouse_list", "warehouse_guide", "warehouse_map", "warehouse_open", "warehouse_read",
  "warehouse_sample",
]);

const WRITE_TOOL_KINDS = new Map([
  ["write", "update"],
  ["write_file", "update"],
  ["edit", "update"],
  ["edit_file", "update"],
  ["create_file", "update"],
  ["str_replace_editor", "update"],
  ["delete_file", "delete"],
  ["remove_file", "delete"],
  ["move_file", "move"],
  ["rename_file", "move"],
]);

const SYSTEM_TOOLS = new Set([
  "browser", "process", "cron", "automations", "gateway", "nodes", "plugins",
  "sessions_spawn", "subagents", "sessions_send", "create_goal", "update_goal",
  "skill_workshop", "livingbot_scratchpad", "warehouse_propose",
]);

const SAFE_READ_COMMANDS = new Set([
  "cat", "head", "tail", "less", "ls", "ll", "pwd", "echo", "printf", "wc", "grep",
  "egrep", "fgrep", "rg", "sort", "uniq", "cut", "tr", "awk", "jq", "file", "stat",
  "du", "df", "date", "which", "basename", "dirname", "realpath", "true", "false",
  "test", "diff", "tree", "md5", "md5sum", "shasum", "sha256sum", "xxd", "od", "nl",
  "pdfinfo", "pdftotext",
]);

const SYSTEM_COMMANDS = new Set([
  "launchctl", "defaults", "osascript", "sudo", "su", "kill", "pkill", "killall",
  "shutdown", "reboot", "halt", "diskutil", "mount", "umount", "crontab", "at",
  "systemctl", "service", "pbcopy", "pbpaste", "screencapture", "chmod", "chown",
  "chflags", "eval", "source", ".", "exec", "open",
]);

const NETWORK_PATTERN =
  /\b(curl|wget|ssh|scp|rsync|nc|netcat|telnet|ftp|http|https)\b|https?:\/\/|\b(npm|pnpm|yarn|pip3?|uv|brew)\s+(install|add|i|uninstall|remove|upgrade|update)\b|\bgit\s+(clone|fetch|pull|push)\b|\bpython3?\s+-m\s+(pip|http\.server)\b/;

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  if (value.startsWith("$HOME/")) return join(homedir(), value.slice(6));
  if (value === "$HOME" || value === "${HOME}") return homedir();
  if (value.startsWith("${HOME}/")) return join(homedir(), value.slice(8));
  return value;
}

function stripQuotes(token) {
  let value = String(token ?? "").trim();
  if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
    value = value.slice(1, -1);
  }
  return value.replace(/[),.;:]+$/, "");
}

function segments(command) {
  return command
    .split(/\n|&&|\|\||[;|]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function words(segment) {
  const result = [];
  const pattern = /"([^"]*)"|'([^']*)'|([^\s]+)/g;
  let match;
  while ((match = pattern.exec(segment))) result.push(match[1] ?? match[2] ?? match[3]);
  return result;
}

function canonical(raw, baseDir, allowBare = false) {
  const token = stripQuotes(raw);
  if (!token || token.includes("://") || token.startsWith("&")) return undefined;
  if (/^\d+$/.test(token) || token === "/dev/null" || token.startsWith("/dev/")) return undefined;
  const expanded = expandHome(token);
  if (!expanded.startsWith("/") && !expanded.startsWith(".") && !expanded.startsWith("~")) {
    // Plain words are not paths. In shell commands a bare word is only a path when it names
    // something that already exists relative to the working directory.
    if (!expanded.includes("/")) {
      if (!allowBare) return undefined;
      const candidate = resolveReal(expanded, baseDir);
      if (!candidate || !existsSync(candidate)) return undefined;
      return candidate;
    }
  }
  return resolveReal(expanded, baseDir) ?? undefined;
}

function pushTarget(list, raw, baseDir, allowBare = false) {
  const resolved = canonical(raw, baseDir, allowBare);
  if (resolved && !list.includes(resolved)) list.push(resolved);
}

function pathArgs(args, index) {
  const out = [];
  for (let cursor = 0; cursor < args.length; cursor += 1) {
    const arg = args[cursor];
    if (typeof arg !== "string") continue;
    if (arg === "-C" || arg === "-d" || arg === "-t" || arg === "-o") {
      cursor += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) continue;
    out.push(arg);
  }
  return out;
}

function classifyExec(params, fallbackBase) {
  const command = typeof params?.command === "string" ? params.command : "";
  const summary = clip(command, 240);
  if (!command.trim()) return { kind: "other", canonicalTargets: [], summary: "命令为空" };
  if (command.includes("`") || command.includes("$(")) {
    return { kind: "other", canonicalTargets: [], summary };
  }
  if (NETWORK_PATTERN.test(command)) return { kind: "network", canonicalTargets: [], summary };

  let baseDir = fallbackBase;
  const workdir = typeof params?.workdir === "string" ? params.workdir.trim() : "";
  if (workdir && workdir !== ".") {
    const resolved = resolveReal(expandHome(workdir), fallbackBase);
    if (resolved) baseDir = resolved;
  }
  const targets = [];
  let kind = "read";
  const escalate = (next) => {
    const order = ["read", "update", "move", "delete", "network", "system", "other"];
    if (order.indexOf(next) > order.indexOf(kind)) kind = next;
  };

  // Output redirections are writes.
  for (const match of command.matchAll(/(?<![<>])>{1,2}(?!&)\s*([^\s;|&<>]+)/g)) {
    const raw = match[1];
    if (!raw || raw === "/dev/null" || raw.startsWith("&")) continue;
    const resolved = canonical(raw, baseDir, true);
    if (!resolved) return { kind: "other", canonicalTargets: [], summary };
    if (!targets.includes(resolved)) targets.push(resolved);
    escalate("update");
  }

  for (const segment of segments(command)) {
    const list = words(segment);
    let index = 0;
    while (index < list.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[index])) index += 1;
    let name = basename(list[index] ?? "");
    if (name === "env") {
      index += 1;
      while (index < list.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[index])) index += 1;
      name = basename(list[index] ?? "");
    }
    if (!name) continue;
    const args = list.slice(index + 1);
    const fileArgs = pathArgs(args, index);

    if (name === "cd") {
      const resolved = canonical(args[0] ?? "", baseDir, true);
      if (resolved) baseDir = resolved;
      continue;
    }
    if (name === "rm" || name === "rmdir") {
      escalate("delete");
      for (const arg of fileArgs) pushTarget(targets, arg, baseDir, true);
      continue;
    }
    if (name === "mv") {
      escalate("move");
      for (const arg of fileArgs) pushTarget(targets, arg, baseDir, true);
      continue;
    }
    if (
      ["cp", "mkdir", "touch", "tee", "dd", "ln", "truncate", "install", "unzip", "tar",
        "gzip", "gunzip", "chmod", "chown", "chflags"].includes(name)
    ) {
      escalate("update");
      for (const arg of fileArgs) pushTarget(targets, arg, baseDir, true);
      continue;
    }
    if (name === "sed") {
      if (args.some((arg) => arg === "-i" || arg.startsWith("-i") || arg.startsWith("--in-place"))) {
        escalate("update");
        for (const arg of fileArgs.slice(1)) pushTarget(targets, arg, baseDir, true);
      }
      continue;
    }
    if (name === "find") {
      if (args.some((arg) => ["-delete", "-exec", "-execdir", "-ok", "-okdir"].includes(arg))) {
        escalate("update");
        for (const arg of args.filter((item) => !item.startsWith("-") && !["-delete", "-exec", "-execdir", "-ok", "-okdir"].includes(item))) {
          pushTarget(targets, arg, baseDir, true);
        }
      }
      continue;
    }
    if (name === "git") {
      const sub = args.find((arg) => !arg.startsWith("-")) ?? "";
      if (["status", "diff", "log", "show", "branch", "remote", "rev-parse"].includes(sub)) continue;
      escalate("update");
      pushTarget(targets, baseDir, baseDir);
      continue;
    }
    if (SYSTEM_COMMANDS.has(name)) {
      escalate("system");
      for (const arg of fileArgs) pushTarget(targets, arg, baseDir, true);
      continue;
    }
    if (SAFE_READ_COMMANDS.has(name)) {
      for (const arg of fileArgs.slice(0, 20)) {
        if (/^[A-Za-z_][-A-Za-z0-9_]*=/.test(arg)) continue;
        pushTarget(targets, arg, baseDir, true);
      }
      continue;
    }
    // Unknown programs and inline interpreters are never classified as reads.
    return { kind: "other", canonicalTargets: [], summary };
  }
  return { kind, canonicalTargets: targets, summary };
}

function classifyPatch(params) {
  const input = typeof params?.input === "string" ? params.input : "";
  const targets = [];
  let kind = "update";
  for (const line of input.split(/\r?\n/)) {
    const match = /^\*\*\*\s+(Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    if (match[1] === "Delete File") kind = "delete";
    else if (match[1] === "Move to" && kind === "update") kind = "update";
    const resolved = canonical(match[2], homedir());
    if (resolved) targets.push(resolved);
  }
  if (Array.isArray(params?.derivedPaths)) {
    for (const entry of params.derivedPaths) {
      if (typeof entry === "string" && entry) {
        const resolved = canonical(entry, homedir());
        if (resolved && !targets.includes(resolved)) targets.push(resolved);
      }
    }
  }
  return { kind, canonicalTargets: targets, summary: clip(input, 200) };
}

function pathTargets(params, keys) {
  const targets = [];
  for (const key of keys) {
    const value = params?.[key];
    if (typeof value === "string" && value.trim()) {
      const resolved = canonical(value.trim(), homedir(), true);
      if (resolved && !targets.includes(resolved)) targets.push(resolved);
    }
  }
  for (const key of ["paths", "files"]) {
    const value = params?.[key];
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === "string" && entry.trim()) {
          const resolved = canonical(entry.trim(), homedir(), true);
          if (resolved && !targets.includes(resolved)) targets.push(resolved);
        }
      }
    }
  }
  return targets;
}

const PATH_KEYS = ["path", "file_path", "filePath", "file", "filename", "target"];

/** One tool call → { tool, kind, canonicalTargets, summary }. Never throws. */
export function classifyGoalCall({ toolName, params, derivedPaths, baseDir = homedir() } = {}) {
  const name = typeof toolName === "string" ? toolName : "";
  const base = stripPrefix(name);
  const args = params && typeof params === "object" && !Array.isArray(params) ? params : {};

  if (base === "dispatch_action") {
    const target = typeof args.id === "string" ? args.id : typeof args.name === "string" ? args.name : "";
    const inner = args.arguments ?? args.args ?? args.input ?? args.params ?? {};
    if (!target) return { tool: base, kind: "other", canonicalTargets: [], summary: "无法识别要调用的工具" };
    return classifyGoalCall({
      toolName: target,
      params: inner && typeof inner === "object" && !Array.isArray(inner) ? inner : {},
      baseDir,
    });
  }

  if (GOAL_TOOL_SET.has(base)) {
    return { tool: base, kind: "read", canonicalTargets: [], summary: base };
  }
  if (base === "tool_search" || base === "tool_describe") {
    return { tool: base, kind: "read", canonicalTargets: [], summary: base };
  }
  if (base === "exec" || base === "terminal" || base === "code_execution") {
    const result = classifyExec(args, baseDir);
    return { tool: base, ...result };
  }
  if (base === "apply_patch" || base === "patch") {
    return { tool: base, ...classifyPatch(args) };
  }
  if (base === "browser" || base.startsWith("browser_") || base === "web_search" ||
      base === "web_fetch" || base === "x_search" || base.startsWith("web_")) {
    return { tool: base, kind: "network", canonicalTargets: [], summary: clip(JSON.stringify(args), 200) };
  }
  const writeKind = WRITE_TOOL_KINDS.get(base);
  if (writeKind) {
    let targets = pathTargets(args, PATH_KEYS);
    if (!targets.length && Array.isArray(derivedPaths)) {
      targets = pathTargets({ paths: derivedPaths }, ["paths"]);
    }
    return { tool: base, kind: targets.length ? writeKind : "other", canonicalTargets: targets, summary: clip(JSON.stringify(args), 200) };
  }
  if (READ_TOOL_NAMES.has(base)) {
    // Reads resolve their paths too, so the host audit shows what was touched.
    const targets = pathTargets(args, PATH_KEYS);
    return { tool: base, kind: "read", canonicalTargets: targets, summary: clip(JSON.stringify(args), 200) };
  }
  if (SYSTEM_TOOLS.has(base)) {
    return { tool: base, kind: "system", canonicalTargets: [], summary: clip(JSON.stringify(args), 200) };
  }
  return { tool: base || name, kind: "other", canonicalTargets: [], summary: clip(JSON.stringify(args), 200) };
}
