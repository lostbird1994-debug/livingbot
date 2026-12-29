/**
 * File access fence (私聊 / 普通群聊): pure decision logic for the native plugin's
 * `before_tool_call` hook. No OpenClaw imports so it can be unit-tested with node:test.
 *
 * - allow:   anything inside the Bot's own workspace, plus local folders/files already
 *            granted to this Bot through 资料仓库 (or granted for this session by path)
 * - approve: every read, write, patch and shell command that reaches outside those roots
 *
 * Shared-group sessions never reach this guard: they keep the stricter shared-group fence.
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveReal } from "./shared-group-guard.mjs";

function clip(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function inside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Whether a canonical path is covered by a set of `{path, kind}` grants. */
export function isCovered(entries, target) {
  return entries.some((entry) =>
    entry.kind === "dir" ? inside(entry.path, target) : entry.path === target,
  );
}

/**
 * Directory or file? Existing paths answer by stat; new paths fall back to a hint
 * (e.g. `mkdir`) and then to a trailing slash.
 */
export function kindOfPath(resolved, raw, hint) {
  try {
    return statSync(resolved).isDirectory() ? "dir" : "file";
  } catch {
    // not created yet
  }
  if (hint === "dir") return "dir";
  const text = String(raw ?? "").trim();
  return text.endsWith("/") || text.endsWith("/.") ? "dir" : "file";
}

function rootsOf(policy, grants) {
  const workspace = resolve(policy.workspace);
  const external = policy.tier === "external";
  const allowed = [];
  if (!external) allowed.push({ path: workspace, kind: "dir" });
  if (external && typeof policy.scratch === "string" && policy.scratch) {
    allowed.push({ path: resolve(policy.scratch), kind: "dir" });
  }
  for (const entry of Array.isArray(policy.allowedPaths) ? policy.allowedPaths : []) {
    if (!entry || typeof entry.path !== "string" || !entry.path) continue;
    if (!isAbsolute(entry.path)) continue;
    if (external) continue; // warehouse folders are read-only for external sessions
    allowed.push({ path: resolve(entry.path), kind: entry.kind === "file" ? "file" : "dir" });
  }
  for (const entry of Array.isArray(grants) ? grants : []) {
    if (!entry || typeof entry.path !== "string" || !entry.path) continue;
    allowed.push({ path: resolve(entry.path), kind: entry.kind === "file" ? "file" : "dir" });
  }
  // Built-in skill packs (e.g. the local-office skills) are app-owned and read-only for Bots.
  const readable = [...allowed];
  if (external) readable.push({ path: workspace, kind: "dir" });
  for (const entry of Array.isArray(policy.allowedPaths) ? policy.allowedPaths : []) {
    if (!entry || typeof entry.path !== "string" || !entry.path) continue;
    if (!isAbsolute(entry.path)) continue;
    if (external) readable.push({ path: resolve(entry.path), kind: entry.kind === "file" ? "file" : "dir" });
  }
  for (const entry of Array.isArray(policy.readOnlyPaths) ? policy.readOnlyPaths : []) {
    if (!entry || typeof entry.path !== "string" || !entry.path) continue;
    if (!isAbsolute(entry.path)) continue;
    readable.push({ path: resolve(entry.path), kind: entry.kind === "file" ? "file" : "dir" });
  }
  return { workspace, allowed, readable };
}

/** Bot memory and private state that external sessions must never read or write. */
export function isPrivateBotPath(workspace, target) {
  if (!inside(workspace, target)) return false;
  const rel = relative(workspace, target).split(sep);
  const top = (rel[0] ?? "").toLowerCase();
  if (top === "memory" || top === ".openclaw") return true;
  return rel.length === 1 && (top === "memory.md" || top === "user.md");
}

function blocked(reason, category) {
  return { action: "block", reason: clip(reason, 200), ...(category ? { category } : {}) };
}

const BLOCKED_EXTERNAL_TOOLS = new Set([
  "sessions_spawn", "subagents", "sessions_send", "automations", "cron", "gateway", "nodes",
  "plugins", "create_goal", "update_goal", "skill_workshop",
]);

/** Whether a path (logical or symlink-resolved) lands inside any of the given roots. */
function insideAny(entries, raw, baseDir) {
  const logical = resolve(baseDir, expandHome(stripQuotes(raw)));
  if (isCovered(entries, logical)) return true;
  const resolved = resolveReal(stripQuotes(raw), baseDir);
  return Boolean(resolved && isCovered(entries, resolved));
}

/** System paths are allowed by their literal path or their symlink target. */
function isSystemLocation(raw, baseDir) {
  const token = expandHome(stripQuotes(raw));
  if (isSystemPath(token)) return true;
  const logical = resolve(baseDir, token);
  if (isSystemPath(logical)) return true;
  const resolved = resolveReal(token, baseDir);
  return Boolean(resolved && isSystemPath(resolved));
}

function allow(params) {
  return params ? { action: "allow", params } : { action: "allow" };
}

function approve(options) {
  return {
    action: "approve",
    category: options.category,
    title: clip(options.title, 80),
    description: clip(options.description, 512),
    severity: options.severity ?? "warning",
    targets: options.targets ?? [],
    ...(Array.isArray(options.grantKeys) && options.grantKeys.length
      ? { grantKeys: options.grantKeys }
      : {}),
    ...(options.params ? { params: options.params } : {}),
  };
}

function targetOf(raw, resolved, access, hint) {
  return {
    raw: clip(raw, 300),
    path: resolved,
    kind: kindOfPath(resolved, raw, hint),
    access,
  };
}

// ---- exec ----------------------------------------------------------------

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
  return SYSTEM_READ_PREFIXES.some(
    (prefix) => value === prefix || value.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`),
  );
}

function stripQuotes(token) {
  let value = String(token ?? "").trim();
  if (
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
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

/** First real command of a segment, skipping `FOO=bar` assignments and `env`. */
function programOf(segment) {
  const list = words(segment);
  let index = 0;
  while (index < list.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[index])) index += 1;
  if (list[index] === "env") {
    index += 1;
    while (index < list.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[index])) index += 1;
  }
  return { name: basename(list[index] ?? ""), args: list.slice(index + 1), index, list };
}

function firstProgram(command) {
  for (const segment of segments(command)) {
    const program = programOf(segment);
    if (program.name) return program;
  }
  return { name: "", args: [], index: 0, list: [] };
}

function containsDynamic(token) {
  return /[$`]/.test(token) || token.includes("*") || token.includes("?");
}

/**
 * Split a shell command into whole words, keeping quoted strings (including paths with
 * spaces) together. Inner words of a quoted snippet such as `sh -c "cat /etc/passwd"`
 * are returned as well so paths inside scripts are still seen.
 */
function shellTokens(command, depth = 0) {
  const tokens = [];
  let current = "";
  let quote = "";
  let escaped = false;
  const flush = () => {
    if (!current) return;
    const token = current;
    current = "";
    if (depth < 2 && /\s/.test(token) && !/^[/~]/.test(token)) {
      tokens.push(...shellTokens(token, depth + 1));
    } else {
      tokens.push(token);
    }
  };
  for (const ch of command) {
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
    if (/[\s;|&<>()]/.test(ch)) {
      flush();
      continue;
    }
    current += ch;
  }
  flush();
  return tokens;
}

function looksLikePath(value) {
  return (
    value.startsWith("/") ||
    value === "~" ||
    value.startsWith("~/") ||
    value === ".." ||
    value.startsWith("../") ||
    value === "$HOME" ||
    value.startsWith("$HOME/") ||
    value === "${HOME}" ||
    value.startsWith("${HOME}/")
  );
}

/** Path-like tokens of a command, with quoted paths (spaces included) kept whole. */
function pathCandidates(command) {
  const candidates = [];
  for (const token of shellTokens(command)) {
    let value = token;
    if (value.startsWith("-")) {
      const eq = value.indexOf("=");
      if (eq === -1) continue;
      value = value.slice(eq + 1);
    } else {
      const assign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(value);
      if (assign) {
        // PATH=/usr/bin:/bin is a path list for nested programs, not a file access.
        if (assign[1].endsWith("PATH")) continue;
        value = assign[2];
      }
    }
    if (value && looksLikePath(value)) candidates.push(value);
  }
  return candidates;
}

function findOutsideTokens(command, baseDir, roots) {
  const outside = [];
  for (const raw of pathCandidates(command)) {
    let token = stripQuotes(raw);
    if (!token || token === "/") continue;
    // URLs are not file paths: skip "https://…" and any token that starts with "//".
    if (token.includes("://") || token.startsWith("//")) continue;
    if (isSystemLocation(token, baseDir)) continue;
    if (insideAny(roots.readable, token, baseDir)) continue;
    const expanded = expandHome(token);
    const resolved = resolveReal(expanded, baseDir);
    outside.push({ raw, resolved: resolved ?? resolve(baseDir, expanded) });
  }
  return outside;
}

/**
 * Heredoc bodies (`python - <<'EOF' … EOF`) are script text, not shell arguments.
 * Scanning them as shell syntax turns expressions like `D(days)/D(360)` into a
 * bogus `/D` path and produces false approvals.
 */
function heredocDelimiters(line) {
  const found = [];
  let quote = "";
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch !== "<" || line[i + 1] !== "<" || line[i + 2] === "<") continue;
    let j = i + 2;
    let tabs = false;
    if (line[j] === "-") {
      tabs = true;
      j += 1;
    }
    while (line[j] === " " || line[j] === "\t") j += 1;
    if (line[j] === "'" || line[j] === '"') j += 1;
    let k = j;
    while (k < line.length && /[A-Za-z0-9_]/.test(line[k])) k += 1;
    const id = line.slice(j, k);
    if (!id) continue;
    found.push({ id, tabs });
    i = k - 1;
  }
  return found;
}

export function stripHeredocBodies(command) {
  const lines = command.split("\n");
  const kept = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    kept.push(line);
    const delimiters = heredocDelimiters(line);
    if (!delimiters.length) continue;
    i += 1;
    for (const delimiter of delimiters) {
      while (i < lines.length) {
        const bodyLine = lines[i];
        i += 1;
        const candidate = delimiter.tabs ? bodyLine.replace(/^\t+/, "") : bodyLine;
        if (candidate === delimiter.id) break;
      }
    }
    i -= 1;
  }
  return kept.join("\n");
}

function targetOfToken(raw, resolved, access, hint) {
  return resolved
    ? targetOf(raw, resolved, access, hint)
    : { raw: clip(raw, 300), path: resolve(expandHome(stripQuotes(raw))), kind: "file", access };
}

function classifyExec(params, policy, roots) {
  const bot = clip(policy.botName ?? "Bot", 20);
  const command = typeof params?.command === "string" ? params.command : "";
  if (!command.trim()) return allow();
  const summary = clip(command.replace(/\s+/g, " "), 280);
  const shortRef = summary.length <= 120 ? `\n命令：${summary}` : "";
  const scanned = stripHeredocBodies(command);
  const program = firstProgram(scanned);
  const programName = program.name || "命令";

  // Ordinary commands run freely: the fence only guards files outside the Bot's
  // workspace and the local folders already granted through 资料仓库.
  let baseDir = roots.workspace;
  const workdir = typeof params?.workdir === "string" ? params.workdir.trim() : "";
  if (workdir && workdir !== ".") {
    const resolved = resolveReal(workdir, roots.workspace);
    if (!insideAny(roots.readable, workdir, roots.workspace)) {
      return approve({
        category: "exec",
        title: `${bot} 想进入工作区外的文件夹执行命令`,
        description: `工作目录：${clip(workdir, 200)}\n这个文件夹不在 Bot 的工作区或资料仓库已授权的位置里。${shortRef}`,
        ...(resolved
          ? { targets: [targetOf(workdir, resolved, "exec", "dir")] }
          : { grantKeys: [`exec:${programName}`] }),
      });
    }
    baseDir = resolved ?? roots.workspace;
  }

  // 1) Output redirections must stay inside the allowed roots.
  const redirects = [...scanned.matchAll(/(?<![<>])>{1,2}(?!&)\s*([^\s;|&<>]+)/g)];
  for (const match of redirects) {
    const token = stripQuotes(match[1]);
    if (!token || token.startsWith("&") || /^\d+$/.test(token) || token === "/dev/null") continue;
    if (containsDynamic(token)) {
      return approve({
        category: "exec",
        title: `${bot} 想把内容写入文件`,
        description: `无法确定要写入哪个文件，命令里带有变量或通配符。${shortRef}`,
        grantKeys: [`exec:${programName}`],
      });
    }
    const resolved = resolveReal(expandHome(token), baseDir);
    if (!resolved || !isCovered(roots.allowed, resolved)) {
      return approve({
        category: "exec",
        title: `${bot} 想写入工作区外的文件`,
        description: `要写入的文件：${clip(stripQuotes(token), 200)}\n这个位置不在 Bot 的工作区或资料仓库里。`,
        targets: [targetOfToken(token, resolved, "write")],
      });
    }
  }

  // 2) Walk commands: write-like operations reaching outside need approval.
  for (const segment of segments(scanned)) {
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
      const target = args[0] ?? "";
      if (!target) continue;
      const resolved = resolveReal(expandHome(stripQuotes(target)), baseDir);
      if (!insideAny(roots.readable, target, baseDir)) {
        return approve({
          category: "exec",
          title: `${bot} 想进入工作区外的文件夹`,
          description: `要进入的文件夹：${clip(stripQuotes(target), 200)}\n后面的命令会在那里执行。`,
          ...(resolved
            ? { targets: [targetOf(target, resolved, "exec", "dir")] }
            : { grantKeys: ["exec:cd"] }),
        });
      }
      baseDir = resolved ?? baseDir;
      continue;
    }
    if (
      name === "sed" &&
      args.some((arg) => arg === "-i" || arg.startsWith("-i") || arg.startsWith("--in-place"))
    ) {
      for (const arg of args) {
        if (arg.startsWith("-")) continue;
        if (containsDynamic(arg)) {
          return approve({
            category: "exec",
            title: `${bot} 想修改文件`,
            description: `无法确定要修改哪个文件，命令里带有变量或通配符。${shortRef}`,
            grantKeys: [`exec:sed`],
          });
        }
        const resolved = resolveReal(expandHome(stripQuotes(arg)), baseDir);
        if (!resolved || !isCovered(roots.allowed, resolved)) {
          return approve({
            category: "exec",
            title: `${bot} 想修改工作区外的文件`,
            description: `要修改的文件：${clip(stripQuotes(arg), 200)}\n这个位置不在 Bot 的工作区或资料仓库里。`,
            targets: [targetOfToken(arg, resolved, "write")],
          });
        }
      }
    }
    const writes = WRITE_COMMANDS.has(name);
    const isTarExtract = (name === "tar" || name === "unzip") && args.some((arg) => !arg.startsWith("-"));
    if (writes || isTarExtract) {
      const verb =
        {
          rm: "删除",
          mv: "移动/重命名",
          cp: "复制",
          mkdir: "新建文件夹",
          touch: "新建文件",
          tee: "写入文件",
          dd: "写入数据",
          ln: "创建链接",
          truncate: "清空文件",
          install: "复制文件",
          unzip: "解压文件",
          tar: "打包或解压文件",
          gzip: "压缩文件",
          gunzip: "解压文件",
        }[name] ?? "修改";
      for (let cursor = 0; cursor < args.length; cursor += 1) {
        const arg = args[cursor];
        if (arg.startsWith("-")) {
          if ((name === "tar" && arg === "-C") || (name === "unzip" && arg === "-d")) {
            const dirArg = args[cursor + 1] ?? "";
            if (dirArg) {
              if (containsDynamic(dirArg)) {
                return approve({
                  category: "exec",
                  title: `${bot} 想在其它文件夹里${verb}`,
                  description: `无法确定目标文件夹，命令里带有变量或通配符。${shortRef}`,
                  grantKeys: [`exec:${name}`],
                });
              }
              const resolved = resolveReal(expandHome(stripQuotes(dirArg)), baseDir);
              if (!resolved || !isCovered(roots.allowed, resolved)) {
                return approve({
                  category: "exec",
                  title: `${bot} 想在其它文件夹里${verb}`,
                  description: `目标文件夹：${clip(stripQuotes(dirArg), 200)}\n这个位置不在 Bot 的工作区或资料仓库里。`,
                  targets: [targetOfToken(dirArg, resolved, "write", "dir")],
                });
              }
            }
            cursor += 1;
          }
          continue;
        }
        if (name === "sed" && cursor === index + 1) continue;
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg) || arg.includes("://")) continue;
        if (containsDynamic(arg)) {
          return approve({
            category: "exec",
            title: `${bot} 想在工作区外${verb}文件`,
            description: `无法确定要处理哪个文件，命令里带有变量或通配符。${shortRef}`,
            grantKeys: [`exec:${name}`],
          });
        }
        const resolved = resolveReal(expandHome(stripQuotes(arg)), baseDir);
        if (!resolved) continue;
        if (!isCovered(roots.allowed, resolved)) {
          const hint = name === "mkdir" ? "dir" : undefined;
          return approve({
            category: "exec",
            title: `${bot} 想在工作区外${verb}文件`,
            description: `要${verb}的位置：${clip(stripQuotes(arg), 200)}\n这个位置不在 Bot 的工作区或资料仓库里。${shortRef}`,
            targets: [targetOfToken(arg, resolved, "write", hint)],
          });
        }
      }
    }
  }

  // 3) Any path-like token outside the allowed roots needs approval.
  const outside = findOutsideTokens(scanned, baseDir, roots);
  if (outside.length) {
    const first = outside[0];
    return approve({
      category: "exec",
      title: `${bot} 想访问工作区外的位置`,
      description: `涉及的位置：${clip(first.raw, 200)}\n它不在 Bot 的工作区或资料仓库已授权的位置里。${shortRef}`,
      targets: outside.slice(0, 5).map((entry) => targetOfToken(entry.raw, entry.resolved, "read")),
    });
  }

  return allow();
}

// ---- files ---------------------------------------------------------------

const READ_TOOLS = new Set([
  "read", "read_file", "view_image", "ls", "list", "list_dir", "glob", "grep", "find",
  "search_files", "pdf", "stat",
]);

const WRITE_TOOLS = new Set([
  "write", "write_file", "edit", "edit_file", "create_file", "delete_file", "remove_file",
  "move_file", "rename_file", "str_replace_editor",
]);

const READ_KEYS = ["path", "file_path", "filePath", "file", "filename", "target"];
const WRITE_KEYS = [
  "path", "file_path", "filePath", "file", "filename", "target", "from", "source",
  "destination", "dest", "to", "new_path", "newPath",
];

function pathList(params, keys) {
  const result = [];
  for (const key of keys) {
    const value = params?.[key];
    if (typeof value === "string" && value.trim()) result.push(value.trim());
  }
  for (const key of ["paths", "files"]) {
    const value = params?.[key];
    if (Array.isArray(value)) {
      for (const entry of value) if (typeof entry === "string" && entry.trim()) result.push(entry.trim());
    }
  }
  return result;
}

function outsideDecision(raw, baseDir, access, policy, roots, options = {}) {
  const bot = clip(policy.botName ?? "Bot", 20);
  const resolved = resolveReal(raw, baseDir);
  if (policy.tier === "external" && resolved && isPrivateBotPath(roots.workspace, resolved)) {
    return blocked("外部会话不能读取或修改 Bot 的记忆和私密文件", "memory-blocked");
  }
  if (access === "write") {
    if (resolved && isCovered(roots.allowed, resolved)) return undefined;
    if (!resolved && isCovered(roots.allowed, resolve(baseDir, expandHome(raw)))) return undefined;
  } else if (insideAny(roots.readable, raw, baseDir)) {
    return undefined;
  }
  const verb = access === "write" ? "修改" : "读取";
  return approve({
    category: access === "write" ? "write-outside" : "read-outside",
    title: `${bot} 想${verb}允许范围外的${options.label ?? "文件"}`,
    description: `路径：${raw}`,
    targets: resolved ? [targetOf(raw, resolved, access, options.hint)] : [],
  });
}

function classifyPatch(params, policy, roots) {
  const bot = clip(policy.botName ?? "Bot", 20);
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
    return approve({
      category: "unknown",
      title: `${bot} 想应用文件补丁`,
      description: "无法识别补丁涉及的路径。",
    });
  }
  for (const raw of paths) {
    const decision = outsideDecision(raw, roots.workspace, "write", policy, roots);
    if (decision) return decision;
  }
  return allow();
}

function classifyFenceCallInner({ toolName, params, policy, derivedPaths, grants }) {
  const roots = rootsOf(policy, grants);
  if (policy.unrestricted === true) return allow();
  const tier = policy.tier === "external" ? "external" : policy.tier === "automation" ? "automation" : "owner";
  const name = typeof toolName === "string" ? toolName : "";
  const base = name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name;
  const args = params && typeof params === "object" && !Array.isArray(params) ? { ...params } : {};
  if (Array.isArray(derivedPaths) && derivedPaths.length && !args.derivedPaths) {
    args.derivedPaths = derivedPaths;
  }

  if (base === "dispatch_action") {
    const target = typeof args.id === "string" ? args.id : typeof args.name === "string" ? args.name : "";
    if (!target) {
      return approve({
        category: "unknown",
        title: `${clip(policy.botName ?? "Bot", 20)} 想调用工具`,
        description: "无法识别要调用的工具。",
      });
    }
    const inner = args.arguments ?? args.args ?? args.input ?? args.params ?? {};
    return classifyFenceCall({
      toolName: target,
      params: inner && typeof inner === "object" && !Array.isArray(inner) ? inner : {},
      policy,
      grants,
    });
  }

  // External sessions (channel guests): no escape hatches, no memory tools, no memory files.
  if (tier === "external") {
    if (base === "tool_search" || base === "tool_describe") return allow();
    if (BLOCKED_EXTERNAL_TOOLS.has(base) || base.startsWith("sessions_spawn") || base.startsWith("automations")) {
      return blocked("外部会话不允许使用这个工具", "blocked-tool");
    }
    if (/^memory[_.]/i.test(base) || /memory.*(write|save|store|delete|forget|update)/i.test(base)) {
      return blocked("外部会话不能读取或修改 Bot 的记忆", "memory-blocked");
    }
  }

  // Non-file capabilities keep working as in a normal private chat.
  if (
    base.startsWith("memory_") ||
    base.startsWith("memory.") ||
    base.startsWith("livingbot_") ||
    base.startsWith("browser") ||
    base.startsWith("web_") ||
    base === "x_search" ||
    base === "tool_search" ||
    base === "tool_describe" ||
    base === "session_status" ||
    base === "sessions_list" ||
    base === "sessions_yield" ||
    base === "show_figure" ||
    base === "widget_guidelines"
  ) {
    return allow();
  }

  if (base === "exec" || base === "terminal" || base === "code_execution") {
    return classifyExec(args, policy, roots);
  }
  if (base === "process") {
    // Managing background sessions is not file access; the fence does not ask.
    return allow();
  }
  if (base === "apply_patch" || base === "patch") return classifyPatch(args, policy, roots);

  if (WRITE_TOOLS.has(base)) {
    const paths = pathList(args, WRITE_KEYS);
    if (!paths.length) {
      return approve({
        category: "unknown",
        title: `${clip(policy.botName ?? "Bot", 20)} 想修改文件`,
        description: "无法识别要修改的文件路径。",
      });
    }
    for (const raw of paths) {
      const hint = /create|mkdir/.test(base) ? "dir" : undefined;
      const decision = outsideDecision(raw, roots.workspace, "write", policy, roots, {
        ...(hint ? { hint } : {}),
      });
      if (decision) return decision;
    }
    return allow();
  }

  if (READ_TOOLS.has(base)) {
    const paths = pathList(args, READ_KEYS);
    if (!paths.length) {
      // Directory listings without a path default to the workspace.
      if (["ls", "list", "list_dir", "find", "glob"].includes(base)) return allow();
      return approve({
        category: "unknown",
        title: `${clip(policy.botName ?? "Bot", 20)} 想读取文件`,
        description: "无法识别要读取的文件路径。",
      });
    }
    for (const raw of paths) {
      if (/^https?:\/\//i.test(raw)) return allow();
      const decision = outsideDecision(raw, roots.workspace, "read", policy, roots);
      if (decision) return decision;
    }
    return allow();
  }

  // Unknown tools are not file tools of this product; leave them to their own owners.
  return allow();
}

/** Prefix approvals from external sessions with their origin so the owner knows who asks. */
export function classifyFenceCall(input) {
  const decision = classifyFenceCallInner(input);
  if (decision?.action === "approve" && input?.policy?.tier === "external") {
    const label =
      typeof input.policy.sourceLabel === "string" && input.policy.sourceLabel
        ? input.policy.sourceLabel
        : "外部会话";
    return {
      ...decision,
      title: clip(`【${clip(label, 24)}】${decision.title}`, 80),
      description: clip(`来源：${label}\n${decision.description}`, 512),
    };
  }
  return decision;
}
