import type { ApprovalPreference, GoalDecision } from "../contracts.ts";

/** How many user decisions must accumulate before a preference summary may be written. */
export const PREFERENCE_MIN_DECISIONS = 5;
/** Every preference line must cite at least this many decisions as its evidence. */
export const PREFERENCE_MIN_EVIDENCE = 2;
export const PREFERENCE_MAX_ITEMS = 10;
export const PREFERENCE_MAX_TEXT = 120;

export const PREFERENCE_SCOPES = ["delete", "move", "update", "budget", "plan", "general"] as const;

export type PreferenceDraft = {
  text: string;
  scope: ApprovalPreference["scope"];
  evidenceDecisionIds: string[];
};

export type PreferenceIssue = { code: string; message: string };
export type PreferenceCheck = { ok: boolean; issues: PreferenceIssue[] };

/** Wording that grants standing permission is never accepted as a preference. */
const AUTHORIZATION_PHRASE = /(不必|不用|无需|不需要)再?(问|询问|确认|批准)|自动(批准|执行|代批)|直接(做|执行|改|删)/;

export function looksLikeAuthorization(text: string): boolean {
  return AUTHORIZATION_PHRASE.test(text);
}

/** A preference summary is only allowed once enough decisions exist to ground it. */
export function canSummarizePreferences(decisions: readonly GoalDecision[]): boolean {
  return decisions.length >= PREFERENCE_MIN_DECISIONS;
}

export function validatePreferenceDraft(
  draft: PreferenceDraft,
  knownDecisionIds: ReadonlySet<string>,
): PreferenceCheck {
  const issues: PreferenceIssue[] = [];
  const text = typeof draft.text === "string" ? draft.text.trim() : "";
  if (!text) issues.push({ code: "text_empty", message: "偏好条目不能为空。" });
  if (text.length > PREFERENCE_MAX_TEXT) {
    issues.push({ code: "text_too_long", message: `偏好条目不超过 ${PREFERENCE_MAX_TEXT} 个字。` });
  }
  if (text && looksLikeAuthorization(text)) {
    issues.push({ code: "authorization_phrase", message: "偏好只描述倾向，不能写成免询问的授权语句。" });
  }
  if (!(PREFERENCE_SCOPES as readonly string[]).includes(draft.scope)) {
    issues.push({ code: "scope_invalid", message: "偏好的适用范围不合法。" });
  }
  const refs = Array.isArray(draft.evidenceDecisionIds) ? draft.evidenceDecisionIds : [];
  if (new Set(refs).size < PREFERENCE_MIN_EVIDENCE) {
    issues.push({ code: "evidence_too_few", message: `每条偏好至少要引用 ${PREFERENCE_MIN_EVIDENCE} 条决定作为依据。` });
  }
  if (refs.some((id) => !knownDecisionIds.has(id))) {
    issues.push({ code: "evidence_unknown", message: "偏好引用了不存在的决定。" });
  }
  return { ok: issues.length === 0, issues };
}

export type PreferenceDraftReview = {
  ok: boolean;
  accepted: PreferenceDraft[];
  rejected: { index: number; issues: PreferenceIssue[] }[];
};

/**
 * Validate a whole summary in one pass: over-the-limit items are dropped first, then each
 * remaining draft is checked; a rejected draft never blocks the others.
 */
export function validatePreferenceDrafts(
  drafts: readonly PreferenceDraft[],
  knownDecisionIds: ReadonlySet<string>,
): PreferenceDraftReview {
  const accepted: PreferenceDraft[] = [];
  const rejected: { index: number; issues: PreferenceIssue[] }[] = [];
  drafts.forEach((draft, index) => {
    if (accepted.length >= PREFERENCE_MAX_ITEMS) {
      rejected.push({ index, issues: [{ code: "too_many", message: `偏好最多保留 ${PREFERENCE_MAX_ITEMS} 条。` }] });
      return;
    }
    const check = validatePreferenceDraft(draft, knownDecisionIds);
    if (check.ok) accepted.push({ text: draft.text.trim(), scope: draft.scope, evidenceDecisionIds: [...new Set(draft.evidenceDecisionIds)] });
    else rejected.push({ index, issues: check.issues });
  });
  return { ok: rejected.length === 0, accepted, rejected };
}

/**
 * Hint text shown to the supervisor only. It is a note, never a rule: the guard and the
 * policy never read preferences, so routing cannot change because of anything written here.
 */
export function preferenceHintText(
  preferences: readonly ApprovalPreference[],
  options: { enabled?: boolean; limit?: number } = {},
): string {
  if (options.enabled === false) return "";
  const active = preferences.filter((item) => item.status === "active").slice(0, options.limit ?? PREFERENCE_MAX_ITEMS);
  if (!active.length) return "";
  return active.map((item) => `- ${item.text}`).join("\n");
}

/** Remove duplicates that normalize to the same wording (keeps the first, freshest entry). */
export function dedupePreferences<T extends Pick<ApprovalPreference, "text">>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = item.text.trim().replace(/\s+/g, " ").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
