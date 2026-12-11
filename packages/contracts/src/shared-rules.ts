/**
 * Rules the user writes once in global settings and expects every bot to follow on every turn.
 * The app reads the text out of the stored preferences and re-reads it each turn, so the key, the
 * length limit and the rendered section have to agree between the screen that edits them, the turn
 * that carries them, and the preview that shows what a turn contains.
 */
export const SHARED_RULES_PREFERENCE = "livingbot.sharedRules";

/** Long enough for a real rule set, short enough that a pasted document cannot crowd out a turn. */
export const SHARED_RULES_MAX_LENGTH = 8000;

/**
 * The section to put in a turn's context, or "" when the user has written nothing. The heading is
 * kept because a bare paragraph next to the work methods reads as one more work method.
 */
export function sharedRulesSection(preferences: Record<string, unknown> | undefined): string {
  const value = preferences?.[SHARED_RULES_PREFERENCE];
  if (typeof value !== "string") return "";
  const rules = value.trim().slice(0, SHARED_RULES_MAX_LENGTH);
  if (!rules) return "";
  return `## 共享规则（用户在全局设置里填写，对所有 Bot、每一轮都有效）\n${rules}`;
}

/**
 * A workspace's own rules, keyed by workspace id and stored as one JSON string so the same
 * preference pipeline carries them. They are added after the shared rules rather than replacing
 * them: the account's rules are the floor, a workspace narrows them for its own bots.
 */
export const SPACE_RULES_PREFERENCE = "livingbot.spaceRules";

/** Shorter than the shared rules: it narrows a rule set, it does not replace one. */
export const SPACE_RULES_MAX_LENGTH = 4000;

/** Every workspace that has written rules, trimmed and capped; unreadable storage reads as none. */
export function readSpaceRules(
  preferences: Record<string, unknown> | undefined,
): Record<string, string> {
  const value = preferences?.[SPACE_RULES_PREFERENCE];
  if (typeof value !== "string") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const entries: [string, string][] = [];
  for (const [spaceId, text] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof text !== "string") continue;
    const rules = text.trim().slice(0, SPACE_RULES_MAX_LENGTH);
    if (spaceId && rules) entries.push([spaceId, rules]);
  }
  return Object.fromEntries(entries);
}

/** The next stored map after editing one workspace; blank text drops its entry. */
export function withSpaceRules(
  current: Record<string, string>,
  spaceId: string,
  text: string,
): Record<string, string> {
  const rules = text.trim().slice(0, SPACE_RULES_MAX_LENGTH);
  const next = { ...current };
  if (rules) next[spaceId] = rules;
  else delete next[spaceId];
  return next;
}

/** The section a workspace's own rules add to a turn, or "" when it has written none. */
export function spaceRulesSection(spaceName: string, rules: string | undefined): string {
  const value = rules?.trim().slice(0, SPACE_RULES_MAX_LENGTH);
  if (!value) return "";
  const name = spaceName.trim() || "当前工作区";
  return `## 本工作区规则（${name}，只对这个工作区的 Bot 生效，与共享规则同时有效）\n${value}`;
}
