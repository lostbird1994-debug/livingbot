// A configured MCP connection has no presence in the prompt until a turn has connected it:
// its tools never reach the skill or tool list, so the model reads "no such ability" and
// invents a workaround. Discovery then fails on names alone — "QQ 邮箱" reaches the
// protocol as the safe name "QQ---", and every tool name behind it is English, so neither
// a Chinese search nor a Chinese label finds anything. This block is built from
// configuration, so it is in the prompt before anything connects, and it states each
// connection's exact id prefix rather than leaving the model to guess one.

const UNSAFE_NAME = /[^A-Za-z0-9_-]/g;
const NAME_MAX_PREFIX = 30;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function nameFragment(value: string): string {
  const replaced = value.trim().replace(UNSAFE_NAME, "-");
  return (/^[A-Za-z]/.test(replaced) ? replaced : `mcp-${replaced}`).slice(0, NAME_MAX_PREFIX);
}

/**
 * The kernel's safe name for every declared server, assigned in declaration order so a
 * collision suffix lands on the same server it does natively. Exposed ids depend on it.
 */
export function safeServerNames(names: string[]): Map<string, string> {
  const taken = new Set<string>();
  const assigned = new Map<string, string>();
  for (const name of names) {
    const base = nameFragment(name);
    let safe = base;
    for (let attempt = 2; taken.has(safe.toLowerCase()); attempt += 1) {
      const suffix = `-${attempt}`;
      safe = `${base.slice(0, Math.max(1, NAME_MAX_PREFIX - suffix.length))}${suffix}`;
    }
    taken.add(safe.toLowerCase());
    assigned.set(name, safe);
  }
  return assigned;
}

/** Enabled connections, named as the user named them, with the id prefix each one uses. */
export function externalConnectionDirectory(config: Record<string, unknown>): string {
  const servers = object(object(config.mcp).servers);
  const declared = Object.keys(servers);
  const enabled = declared.filter((name) => object(servers[name]).enabled !== false);
  if (!enabled.length) return "";
  const safe = safeServerNames(declared);
  const first = safe.get(enabled[0]!) ?? "";
  return [
    "外部连接（MCP）：以下连接已配置好，工具不在上面的技能与工具清单里，需要时按工具 id 调用。",
    ...enabled.map((name) => `- ${name}：mcp:${safe.get(name)}:`),
    `用法：工具名和说明都是英文，用 tool_search 搜英文关键词，或用 tool_describe 点名 id（形如 mcp:${first}:${first}__工具名），再用 dispatch_action 执行。服务器名里的中文和空格在 id 中逐个变成 -，所以按中文搜不到。`,
  ].join("\n");
}
