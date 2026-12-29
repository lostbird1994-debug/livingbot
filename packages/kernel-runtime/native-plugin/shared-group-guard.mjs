/**
 * Shared-group path fence (tier B): pure decision logic for the native plugin's
 * `before_tool_call` hook. No OpenClaw imports so it can be unit-tested with node:test.
 *
 * - allow:   reads/writes inside the allowed roots, group tool, discovery helpers
 * - block:   writes/deletes/renames/patches outside the writable roots, read-only folders,
 *            memory files, or tools that would escape the fence (sub-agents, scheduling)
 * - approve: reads outside the allowed roots, exec, browser/web/external apps, unknown tools
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const SHARED_SESSION =
  /^agent:([^:\s]+):livingbot:shared:([a-zA-Z0-9-]+):([a-zA-Z0-9-]+):e(\d+)$/;

export function isSharedGroupSession(sessionKey) {
  return typeof sessionKey === "string" && SHARED_SESSION.test(sessionKey);
}

export const GROUP_TOOL = "livingbot_group_files";

export function namesGroupTool(params) {
  const candidate =
    typeof params?.id === "string"
      ? params.id
      : typeof params?.name === "string"
        ? params.name
        : "";
  return candidate === GROUP_TOOL || candidate.endsWith(`:${GROUP_TOOL}`) || candidate.includes(GROUP_TOOL);
}

function clip(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function inside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function insideAny(roots, target) {
  return roots.some((root) => inside(root, target));
}

/**
 * Resolve a possibly relative or non-existent path to its real location: `~` expands to the
 * user's home, relative paths resolve against `baseDir`, and the deepest existing ancestor
 * is realpath'd so symlinked parents cannot escape a root.
 */
export function resolveReal(input, baseDir) {
  if (typeof input !== "string" || !input) return undefined;
  let value = input;
  if (value === "~") value = homedir();
  else if (value.startsWith("~/")) value = join(homedir(), value.slice(2));
  else if (value.startsWith("~")) return undefined; // ~otheruser cannot be resolved reliably
  const abs = isAbsolute(value) ? resolve(value) : resolve(baseDir, value);
  const rest = [];
  let current = abs;
  while (true) {
    try {
      const real = realpathSync(current);
      return rest.length ? resolve(real, ...rest.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) return abs;
      rest.push(basename(current));
      current = parent;
    }
  }
}

export function rootsOf(policy) {
  const workspace = resolve(policy.workspace);
  const outbox = resolve(policy.outbox);
  const scratch = resolve(policy.scratch);
  const readFolders = (Array.isArray(policy.readFolders) ? policy.readFolders : [])
    .filter((folder) => typeof folder === "string" && folder)
    .map((folder) => resolve(folder));
  return {
    workspace,
    outbox,
    scratch,
    readFolders,
    writable: [outbox, scratch],
    readable: [workspace, outbox, scratch, ...readFolders],
  };
}

/** Memory and private state a shared-group turn must never read or write. */
function isMemoryPath(workspace, target) {
  if (!inside(workspace, target)) return false;
  const rel = relative(workspace, target).split(sep);
  if (rel.length === 0) return false;
  const top = rel[0].toLowerCase();
  if (top === "memory" || top === ".openclaw") return true;
  if (rel.length === 1 && ["memory.md", "user.md"].includes(top)) return true;
  return false;
}

function inspectPath(raw, baseDir, policy, roots) {
  const resolved = resolveReal(raw, baseDir);
  if (!resolved) return { raw, resolved: undefined, readable: false, writable: false, memory: false };
  const readable = insideAny(roots.readable, resolved);
  const writable = insideAny(roots.writable, resolved);
  const memory = isMemoryPath(roots.workspace, resolved);
  return { raw, resolved, readable, writable, memory };
}

function approval(policy, category, title, detail, extra = {}) {
  const prefix = `共享群「${clip(policy.groupTitle ?? "", 40)}」的 ${clip(policy.botName ?? "Bot", 20)}：`;
  return {
    action: "approve",
    category,
    title: clip(title, 80),
    description: clip(`${prefix}${detail}`, 512),
    severity: extra.severity ?? "warning",
    ...(extra.target ? { target: clip(extra.target, 200) } : {}),
    ...(extra.params ? { params: extra.params } : {}),
  };
}

function block(reason, category) {
  return { action: "block", reason: clip(reason, 200), ...(category ? { category } : {}) };
}

function allow(params) {
  return params ? { action: "allow", params } : { action: "allow" };
}

// ---- exec ----------------------------------------------------------------

const SAFE_COMMANDS = new Set([
  "python", "python3", "node", "cat", "head", "tail", "less", "ls", "ll", "pwd", "echo",
  "printf", "wc", "grep", "egrep", "fgrep", "rg", "sort", "uniq", "cut", "tr", "sed", "awk",
  "jq", "file", "stat", "du", "date", "which", "basename", "dirname", "realpath", "true",
  "false", "test", "mkdir", "cp", "mv", "rm", "touch", "tee", "ln", "diff", "tree", "zip",
  "unzip", "tar", "gzip", "gunzip", "pdftotext", "pdfinfo", "qpdf", "gs", "libreoffice",
  "soffice", "pandoc", "textutil", "sips", "convert", "magick", "ffmpeg", "ffprobe", "md5",
  "md5sum", "shasum", "sha256sum", "find", "cd", "basename", "dirname", "nl", "od", "xxd",
]);

const APPROVE_COMMANDS = new Set([
  "open", "osascript", "curl", "wget", "ssh", "scp", "rsync", "git", "npm", "pnpm", "yarn",
  "pip", "pip3", "brew", "npx", "bash", "sh", "zsh", "eval", "source", ".", "sudo", "su",
  "launchctl", "defaults", "pbcopy", "pbpaste", "screencapture", "kill", "pkill", "chmod",
  "chown", "chflags", "xargs", "env", "http", "https", "nc", "netcat", "telnet", "ftp",
  "diskutil", "mount", "crontab", "at", "systemctl", "service",
]);

const WRITE_COMMANDS = new Set([
  "rm", "mv", "cp", "mkdir", "touch", "tee", "dd", "ln", "truncate", "install", "unzip",
  "tar", "gunzip", "gzip",
]);

const SYSTEM_READ_PREFIXES = [
  "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/libexec", "/usr/share", "/usr/local/bin",
  "/usr/local/lib", "/bin", "/sbin", "/System/", "/opt/homebrew/bin", "/opt/homebrew/lib",
  "/opt/homebrew/Cellar", "/opt/homebrew/opt", "/Library/Developer/CommandLineTools",
];

function isSystemPath(value) {
  if (value === "/dev/null" || value.startsWith("/dev/")) return true;
  return SYSTEM_READ_PREFIXES.some((prefix) =>
    value === prefix || value.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`),
  );
}

function stripQuotes(token) {
  let value = String(token ?? "").trim();
  if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
    value = value.slice(1, -1);
  }
  return value.replace(/[),.;:]+$/, "");
}

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  if (value.startsWith("$HOME/")) return join(homedir(), value.slice(6));
  if (value === "$HOME" || value === "${HOME}") return homedir();
  if (value.startsWith("${HOME}/")) return join(homedir(), value.slice(8));
  return value;
}

/** Split a shell command into rough segments on && || ; | and newlines. */
function segments(command) {
  return command
    .split(/\n|&&|\|\||[;|]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Tokenize a segment respecting simple quotes. */
function words(segment) {
  const result = [];
  const pattern = /"([^"]*)"|'([^']*)'|([^\s]+)/g;
  let match;
  while ((match = pattern.exec(segment))) {
    result.push(match[1] ?? match[2] ?? match[3]);
  }
  return result;
}

function containsDynamic(token) {
  return /[$`]/.test(token) || token.includes("*") || token.includes("?");
}

function classifyExec(params, policy, roots) {
  const command = typeof params?.command === "string" ? params.command : "";
  if (!command.trim()) return approval(policy, "exec", `${policy.botName} 想执行命令`, "命令内容为空或无法解析。");
  const summary = clip(command.replace(/\s+/g, " "), 280);

  // Network and app launches are never auto-allowed; the owner decides.
  if (/\b(curl|wget|ssh|scp|rsync|nc|netcat)\b|https?:\/\//.test(command) ||
    /\b(npm|pnpm|yarn|pip3?|uv|brew)\s+(install|add|i)\b/.test(command) ||
    /\bgit\s+(clone|fetch|pull|push)\b/.test(command) ||
    /\bpython3?\s+-m\s+(pip|http\.server)\b/.test(command) ||
    /\bopen\b|\bosascript\b/.test(command)) {
    return approval(policy, "exec", `${policy.botName} 想联网或打开应用`, `命令：${summary}`, { target: summary });
  }

  // Working directory: only allowed roots are acceptable; relative default goes to scratch.
  let paramsOut;
  let baseDir;
  let workdir = typeof params?.workdir === "string" ? params.workdir.trim() : "";
  if (!workdir || workdir === ".") {
    baseDir = workdir === "." ? roots.workspace : roots.scratch;
    paramsOut = params.workdir === undefined || params.workdir === ""
      ? { ...params, workdir: roots.scratch }
      : undefined;
  } else {
    const resolved = resolveReal(workdir, roots.workspace);
    if (!resolved || !insideAny(roots.readable, resolved)) {
      return approval(policy, "exec", `${policy.botName} 想在允许范围外执行命令`, `工作目录：${workdir}；命令：${summary}`, { target: workdir });
    }
    baseDir = resolved;
    paramsOut = workdir.startsWith("/") ? undefined : { ...params, workdir: resolved };
  }

  // 1) Output redirections must stay inside writable roots.
  const redirects = [...command.matchAll(/(?<![<>])>{1,2}(?!&)\s*([^\s;|&<>]+)/g)];
  for (const match of redirects) {
    const token = stripQuotes(match[1]);
    if (!token || token.startsWith("&") || /^\d+$/.test(token) || token === "/dev/null") continue;
    if (containsDynamic(token)) {
      return approval(policy, "exec", `${policy.botName} 想执行命令`, `无法确认重定向目标：${summary}`, { target: summary, params: paramsOut });
    }
    const resolved = resolveReal(expandHome(token), baseDir);
    if (!resolved) {
      return block(`命令会写入允许范围之外的位置：${token}`, "write-outside");
    }
    if (isMemoryPath(roots.workspace, resolved)) {
      return block("共享群会话不能修改记忆文件", "memory-write");
    }
    if (!insideAny(roots.writable, resolved)) {
      return block(`命令会写入允许范围之外的位置：${token}`, "write-outside");
    }
  }

  // 2) Walk commands: write-like operations cannot target outside writable roots.
  let sawCd = false;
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
    if (name === "cd") {
      sawCd = true;
      const target = args[0] ?? "";
      if (!target) {
        return approval(policy, "exec", `${policy.botName} 想切换工作目录`, `命令：${summary}`, { target: summary, params: paramsOut });
      }
      const resolved = resolveReal(expandHome(stripQuotes(target)), baseDir);
      if (!resolved || !insideAny(roots.writable, resolved)) {
        return approval(policy, "exec", `${policy.botName} 想切换工作目录`, `目标目录：${target}；命令：${summary}`, { target, params: paramsOut });
      }
      baseDir = resolved;
      continue;
    }
    if (APPROVE_COMMANDS.has(name)) {
      return approval(policy, "exec", `${policy.botName} 想执行命令`, `命令：${summary}`, { target: summary, params: paramsOut });
    }
    if (name === "find") {
      if (args.some((arg) => ["-delete", "-exec", "-execdir", "-ok", "-okdir"].includes(arg))) {
        return approval(policy, "exec", `${policy.botName} 想执行命令`, `命令：${summary}`, { target: summary, params: paramsOut });
      }
    }
    if (name === "sed" && args.some((arg) => arg === "-i" || arg.startsWith("-i") || arg.startsWith("--in-place"))) {
      for (const arg of args) {
        if (arg.startsWith("-")) continue;
        if (containsDynamic(arg)) {
          return approval(policy, "exec", `${policy.botName} 想执行命令`, `命令：${summary}`, { target: summary, params: paramsOut });
        }
        const resolved = resolveReal(expandHome(stripQuotes(arg)), baseDir);
        if (!resolved || isMemoryPath(roots.workspace, resolved)) {
          return block("命令会修改记忆文件", "memory-write");
        }
        if (!insideAny(roots.writable, resolved)) {
          return block("命令会修改允许范围之外的文件", "write-outside");
        }
      }
    }
    const writes = WRITE_COMMANDS.has(name);
    const isTarExtract = (name === "tar" || name === "unzip") && args.some((arg) => !arg.startsWith("-"));
    if (writes || isTarExtract) {
      for (let cursor = 0; cursor < args.length; cursor += 1) {
        const arg = args[cursor];
        if (arg.startsWith("-")) {
          // `-C dir` / `-d dir` choose the target directory for tar/unzip.
          if ((name === "tar" && arg === "-C") || (name === "unzip" && arg === "-d")) {
            const dirArg = args[cursor + 1] ?? "";
            if (dirArg) {
              if (containsDynamic(dirArg)) {
                return approval(policy, "exec", `${policy.botName} 想执行命令`, `命令：${summary}`, { target: summary, params: paramsOut });
              }
              const resolved = resolveReal(expandHome(stripQuotes(dirArg)), baseDir);
              if (!resolved || !insideAny(roots.writable, resolved)) {
                return block(`命令会写入允许范围之外的位置：${dirArg}`, "write-outside");
              }
            }
            cursor += 1;
          }
          continue;
        }
        // Skip the pattern argument of sed and assignments.
        if (name === "sed" && cursor === index + 1) continue;
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg) || arg.includes("://")) continue;
        if (containsDynamic(arg)) {
          return approval(policy, "exec", `${policy.botName} 想执行命令`, `无法确认写入目标：${summary}`, { target: summary, params: paramsOut });
        }
        const resolved = resolveReal(expandHome(stripQuotes(arg)), baseDir);
        if (!resolved) continue;
        if (isMemoryPath(roots.workspace, resolved)) {
          return block("共享群会话不能修改记忆文件", "memory-write");
        }
        if (!insideAny(roots.writable, resolved)) {
          return block(`命令会修改允许范围之外的文件：${stripQuotes(arg)}`, "write-outside");
        }
      }
    }
  }
  void sawCd;

  // 3) Path-like tokens in the command text: any path outside allowed roots → owner approval.
  const outside = findOutsidePaths(command, baseDir, roots);
  if (outside) {
    return approval(policy, "exec", `${policy.botName} 想在允许范围外执行命令`, `涉及路径：${outside}；命令：${summary}`, { target: outside, params: paramsOut });
  }

  // 4) Unknown programs (not in the generation/view whitelist) need approval.
  for (const segment of segments(command)) {
    const list = words(segment);
    let index = 0;
    while (index < list.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[index])) index += 1;
    if (list[index] === "env") {
      index += 1;
      while (index < list.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[index])) index += 1;
    }
    const name = basename(list[index] ?? "");
    if (!name || name === "cd" || WRITE_COMMANDS.has(name) || name === "find" || name === "sed" || name === "tar" || name === "unzip" || name === "gzip" || name === "gunzip" || name === "ln" || name === "mkdir" || name === "touch") continue;
    if (!SAFE_COMMANDS.has(name)) {
      return approval(policy, "exec", `${policy.botName} 想执行命令`, `命令：${summary}`, { target: summary, params: paramsOut });
    }
    // Inline interpreter code is unpredictable; require the owner.
    if (["python", "python3", "node"].includes(name) && list.slice(index + 1).some((arg) => arg === "-c" || arg === "-e" || arg === "--eval")) {
      return approval(policy, "exec", `${policy.botName} 想执行命令`, `命令：${summary}`, { target: summary, params: paramsOut });
    }
  }

  return allow(paramsOut);
}

function findOutsidePaths(command, baseDir, roots) {
  const candidates = [];
  for (const match of command.matchAll(/(?:~(?:\/[^\s"'`;|&<>()]*)?|\$\{?HOME\}?(?:\/[^\s"'`;|&<>()]*)?)/g)) {
    candidates.push(match[0]);
  }
  for (const match of command.matchAll(/(?:^|[\s"'=(,:])(\/[^\s"'`;|&<>()]*)/g)) {
    candidates.push(match[1]);
  }
  for (const match of command.matchAll(/(?:^|[\s"'=(,:])(\.\.(?:\/[^\s"'`;|&<>()]*)?)/g)) {
    candidates.push(match[1]);
  }
  for (const raw of candidates) {
    let token = stripQuotes(raw);
    if (!token || token === "/" || token === "~") continue;
    if (token.includes("://")) continue;
    if (token.startsWith("-")) token = token.replace(/^[-]+/, "");
    if (!token) continue;
    const expanded = expandHome(token);
    if (expanded.startsWith("/") && isSystemPath(expanded)) continue;
    const resolved = resolveReal(expanded, baseDir);
    if (!resolved) return raw;
    if (!insideAny(roots.readable, resolved)) return raw;
  }
  return undefined;
}

// ---- files ---------------------------------------------------------------

function writeDecision(raw, policy, roots) {
  const info = inspectPath(raw, roots.workspace, policy, roots);
  if (info.memory) return block("共享群会话不能修改记忆或私密文件", "memory-write");
  if (info.writable) return undefined;
  if (info.resolved && insideAny(roots.readFolders, info.resolved)) {
    return block(`只读资料区不能修改：${raw}`, "readonly-write");
  }
  // Writes outside the scratch/outbox area (e.g. the Bot's workspace files) wait for the
  // owner's approval on the desktop, with the shared-group origin shown on the card.
  return approval(
    policy,
    "write-outside",
    `${policy.botName} 想写入允许范围外的文件`,
    `路径：${raw}`,
    { target: raw },
  );
}

function pathParam(params, keys) {
  for (const key of keys) {
    const value = params?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function pathList(params) {
  const result = [];
  for (const key of ["path", "file_path", "filePath", "file", "filename", "target"]) {
    const value = params?.[key];
    if (typeof value === "string" && value.trim()) result.push(value.trim());
  }
  for (const key of ["paths", "files"]) {
    const value = params?.[key];
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === "string" && entry.trim()) result.push(entry.trim());
      }
    }
  }
  return result;
}

function classifyPatch(params, policy, roots) {
  const input = typeof params?.input === "string" ? params.input : "";
  const paths = [];
  for (const line of input.split(/\r?\n/)) {
    const match = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/.exec(line);
    if (match) paths.push(match[1].trim());
  }
  if (!paths.length && Array.isArray(params?.derivedPaths)) {
    for (const entry of params.derivedPaths) if (typeof entry === "string" && entry) paths.push(entry);
  }
  if (!paths.length) {
    return approval(policy, "unknown", `${policy.botName} 想应用文件补丁`, "无法识别补丁涉及的路径。");
  }
  for (const raw of paths) {
    const decision = writeDecision(raw, policy, roots);
    if (decision) return decision;
  }
  return allow();
}

const READ_TOOLS = new Set([
  "read", "read_file", "view_image", "ls", "list", "list_dir", "glob", "grep", "find",
  "search_files", "pdf", "stat",
]);

const WRITE_TOOLS = new Set([
  "write", "write_file", "edit", "edit_file", "create_file", "delete_file", "remove_file",
  "move_file", "rename_file", "str_replace_editor",
]);

const ALLOW_READ_TOOLS = new Set([
  "session_status", "livingbot_conversations",
  "livingbot_background", "sessions_yield", "sessions_list",
]);

const BLOCKED_TOOLS = new Set([
  "sessions_spawn", "subagents", "sessions_send", "automations", "cron", "gateway", "nodes",
  "plugins", "create_goal", "update_goal", "skill_workshop",
]);

function classifyBrowser(label, policy, params) {
  const target = typeof params?.url === "string" ? params.url : typeof params?.action === "string" ? params.action : "";
  return approval(policy, "browser", `${policy.botName} 想使用浏览器`, target ? `操作：${clip(target, 160)}` : "想操作浏览器。", { target });
}

function classifyWeb(name, policy, params) {
  const query = typeof params?.query === "string" ? params.query : typeof params?.url === "string" ? params.url : "";
  return approval(policy, "web", `${policy.botName} 想联网${name.includes("search") ? "搜索" : "获取网页"}`, query ? `内容：${clip(query, 160)}` : `工具：${name}`, { target: query, severity: "info" });
}

export function classifyToolCall({ toolName, params, policy, derivedPaths }) {
  const roots = rootsOf(policy);
  const name = typeof toolName === "string" ? toolName : "";
  const base = name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name;
  const args = params && typeof params === "object" && !Array.isArray(params) ? { ...params } : {};
  if (Array.isArray(derivedPaths) && derivedPaths.length && !args.derivedPaths) args.derivedPaths = derivedPaths;

  if (base === GROUP_TOOL || name.endsWith(`:${GROUP_TOOL}`)) return allow();
  if (name === "tool_search" || name === "tool_describe") return allow();
  if (name === "dispatch_action") {
    if (namesGroupTool(args)) return allow();
    const target = typeof args.id === "string" ? args.id : typeof args.name === "string" ? args.name : "";
    if (!target) return approval(policy, "unknown", `${policy.botName} 想调用工具`, "无法识别要调用的工具。");
    const inner = args.arguments ?? args.args ?? args.input ?? args.params ?? {};
    return classifyToolCall({
      toolName: target,
      params: inner && typeof inner === "object" && !Array.isArray(inner) ? inner : {},
      policy,
    });
  }
  if (ALLOW_READ_TOOLS.has(base)) return allow();
  if (BLOCKED_TOOLS.has(base) || base.startsWith("sessions_spawn") || base.startsWith("automations")) {
    return block(`共享群会话不允许使用工具 ${base}`, "blocked-tool");
  }
  if (/^memory[_.]/i.test(base) || /memory.*(write|save|store|delete|forget|update)/i.test(base)) {
    return block("共享群会话不能读取或修改记忆", "memory-blocked");
  }
  if (base === "browser" || base.startsWith("browser_")) return classifyBrowser(base, policy, args);
  if (base === "web_search" || base === "web_fetch" || base === "x_search" || base.startsWith("web_")) {
    return classifyWeb(base, policy, args);
  }
  if (base === "exec" || base === "terminal" || base === "code_execution") return classifyExec(args, policy, roots);
  if (base === "process") {
    const summary = clip(JSON.stringify(args), 200);
    return approval(policy, "exec", `${policy.botName} 想管理后台进程`, `操作：${summary}`, { target: summary });
  }
  if (base === "apply_patch" || base === "patch") return classifyPatch(args, policy, roots);
  if (WRITE_TOOLS.has(base)) {
    const target = pathParam(args, ["path", "file_path", "filePath", "file", "filename", "target"]);
    if (!target) return approval(policy, "unknown", `${policy.botName} 想修改文件`, "无法识别要修改的文件路径。");
    const decision = writeDecision(target, policy, roots);
    if (decision) return decision;
    return allow();
  }
  if (READ_TOOLS.has(base)) {
    const paths = pathList(args);
    if (!paths.length) {
      // Directory listings without a path default to the workspace.
      if (["ls", "list", "list_dir", "find", "glob"].includes(base)) return allow();
      return approval(policy, "unknown", `${policy.botName} 想读取文件`, "无法识别要读取的文件路径。");
    }
    for (const raw of paths) {
      if (/^https?:\/\//i.test(raw)) return approval(policy, "web", `${policy.botName} 想获取网页`, `地址：${clip(raw, 160)}`, { target: raw, severity: "info" });
      const info = inspectPath(raw, roots.workspace, policy, roots);
      if (info.memory) {
        return block("共享群会话不能读取记忆或私密文件", "memory-blocked");
      }
      if (!info.readable) {
        return approval(policy, "read-outside", `${policy.botName} 想读取工作区外的文件`, `路径：${raw}`, { target: raw });
      }
    }
    return allow();
  }
  const summary = clip(JSON.stringify(args), 240);
  return approval(policy, "unknown", `${policy.botName} 想使用工具 ${base || name}`, summary ? `参数：${summary}` : "未知工具。", { target: summary });
}
