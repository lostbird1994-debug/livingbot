/**
 * Tool call duration statistics. The host reports every finished tool call; the board
 * shows measured durations (and "—" for calls made before this hook existed). Reporting
 * is fire-and-forget: a slow or failed report must never affect the tool or the turn.
 */
const UNNAMED_SKILL_TARGET = "未命名技能";
const CONNECTOR_PREFIXES = [
  ["mcp---IMA__", "腾讯IMA"],
  ["QQ---__", "QQ 邮箱"],
  ["local_office__", "local_office"],
  ["miniskydive__", "miniskydive"],
];
const CONNECTOR_SERVERS = {
  "mcp---IMA": "腾讯IMA",
  "QQ---": "QQ 邮箱",
  local_office: "local_office",
  miniskydive: "miniskydive",
};
const ACTION_TOOLS = new Set([
  "ask_user",
  "show_figure",
  "show_widget",
  "widget_guidelines",
  "end_call",
  "record_result",
  "github_publish",
  "github_identity_status",
  "conversations_list",
  "agents_list",
  "sessions_send",
  "sessions_spawn",
  "sessions_list",
  "sessions_search",
  "sessions_history",
  "dispatch_action",
]);

function record(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function nonEmpty(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function text(value, max) {
  const trimmed = nonEmpty(value);
  return trimmed && trimmed.length <= max ? trimmed : undefined;
}

/**
 * Mirrors the board's kernel tool normalization so recorded calls join the same
 * (tool, target, category) buckets as transcript-derived calls.
 */
export function normalizeToolCall(rawName, rawParams) {
  let name = (typeof rawName === "string" ? rawName.trim() : "") || "unknown";
  let params = record(rawParams);
  if (name === "dispatch_action") {
    const inner = record(params?.args);
    const id = nonEmpty(params?.id);
    if (id) {
      name = id;
      params = inner;
    }
  }
  if (name.startsWith("openclaw:")) {
    const parts = name.split(":");
    if (parts.length >= 3) name = parts.slice(2).join(":");
  }
  if (name.startsWith("mcp:")) {
    const parts = name.split(":");
    const server = parts[1] ?? "";
    const rest = parts.slice(2).join(":");
    if (rest) {
      const connector = CONNECTOR_SERVERS[server] ?? (server || "mcp");
      return { tool: rest, target: connector, category: "connector" };
    }
  }
  for (const [prefix, connector] of CONNECTOR_PREFIXES) {
    if (name.startsWith(prefix)) return { tool: name, target: connector, category: "connector" };
  }
  if (name.startsWith("ima_")) return { tool: name, target: "腾讯IMA", category: "connector" };
  if (name === "skills_read" || name === "skill_read") {
    const skill = nonEmpty(params?.name) ?? nonEmpty(params?.skill);
    return { tool: "skills_read", target: skill ?? UNNAMED_SKILL_TARGET, category: "skill" };
  }
  if (name.startsWith("livingbot_") || ACTION_TOOLS.has(name)) {
    return { tool: name, target: "", category: "action" };
  }
  return { tool: name, target: "", category: "builtin" };
}

const SENSITIVE_PARAM = /(key|token|secret|password|passwd|authorization|cookie|credential)/i;
const MAX_PARAMS = 400;
const MAX_VALUE = 120;

function paramValue(value) {
  if (typeof value === "string") {
    const compact = value.replace(/\s+/g, " ").trim();
    return /[\s"=]/.test(compact) ? JSON.stringify(compact) : compact;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "[复杂值]";
  }
}

/**
 * A redacted, bounded summary of the call's arguments so a later review can tell
 * wrong-parameter errors from tool bugs. Sensitive-looking keys are masked and
 * long values are clipped; this is diagnostic text, never the full input.
 */
export function summarizeParams(raw) {
  const params = record(raw);
  if (!params) return undefined;
  const parts = [];
  for (const [name, value] of Object.entries(params).slice(0, 12)) {
    if (SENSITIVE_PARAM.test(name)) {
      parts.push(`${name}=[已隐藏]`);
      continue;
    }
    const shown = paramValue(value);
    const clipped = shown.length > MAX_VALUE ? `${shown.slice(0, MAX_VALUE)}…` : shown;
    parts.push(`${name}=${clipped}`);
  }
  const summary = parts.join(" ").trim();
  if (!summary) return undefined;
  return summary.length > MAX_PARAMS ? `${summary.slice(0, MAX_PARAMS)}…` : summary;
}

function describeError(value) {
  if (value === undefined || value === null || value === false || value === "") return undefined;
  const text = value instanceof Error ? value.message : String(value);
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, 500) : undefined;
}

function report(event, context, target, token) {
  const toolCallId = text(event?.toolCallId, 512);
  const rawName = text(event?.toolName, 300);
  const agentId = text(context?.agentId, 200);
  const durationMs = event?.durationMs;
  if (!toolCallId || !rawName || !agentId) return;
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return;
  const normalized = normalizeToolCall(rawName, event?.params ?? event?.args);
  const sessionKey = text(context?.sessionKey, 512);
  const runId = text(event?.runId ?? context?.runId, 512);
  const error = describeError(event?.error);
  const callInput = summarizeParams(event?.params ?? event?.args);
  const payload = {
    toolCallId,
    toolName: normalized.tool,
    ...(normalized.target ? { target: normalized.target } : {}),
    category: normalized.category,
    agentId,
    ...(sessionKey ? { sessionKey } : {}),
    ...(runId ? { runId } : {}),
    durationMs,
    ...(error ? { error } : {}),
    ...(callInput ? { input: callInput } : {}),
    at: Date.now(),
  };
  void fetch(new URL("/api/kernel/tool-usage", target), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(1500),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
    .then((response) => response.body?.cancel().catch(() => undefined))
    .catch(() => undefined);
}

export function registerToolUsage(api, target, token) {
  api.on("after_tool_call", (event, context) => {
    try {
      report(event, context, target, token);
    } catch {
      // Statistics only: never fail the tool call.
    }
  });
}
