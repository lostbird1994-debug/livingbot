import { SPACE_RULES_PREFERENCE, withSpaceRules } from "@livingbot/contracts";
import { useSyncExternalStore } from "react";
import { persistLocalUiPreference } from "./local-ui-preferences";

/**
 * Each workspace's own rules, edited in the workspace panel and read by the turn that runs in it.
 * Everything lives in one stored string so the existing preference pipeline carries it unchanged;
 * the editor owns the draft, this keeps the applied copy.
 */
const listeners = new Set<() => void>();
const EMPTY: Record<string, string> = {};
let rules: Record<string, string> = EMPTY;

export function getSpaceRules() {
  return rules;
}

/** Writes one workspace's text; blank text removes its entry so it follows the shared rules. */
export function setSpaceRulesText(spaceId: string, text: string) {
  const next = withSpaceRules(rules, spaceId, text);
  if (JSON.stringify(next) === JSON.stringify(rules)) return;
  const serialized = JSON.stringify(next);
  rules = next;
  try {
    localStorage.setItem(SPACE_RULES_PREFERENCE, serialized);
  } catch {
    // The persisted preference endpoint remains authoritative.
  }
  persistLocalUiPreference(SPACE_RULES_PREFERENCE, serialized);
  for (const listener of listeners) listener();
}

export function hydrateSpaceRules(value: Record<string, string>) {
  const next = Object.keys(value).length ? value : EMPTY;
  // The roster refresh re-hydrates preferences; keep the previous reference when nothing
  // changed so subscribers do not re-render for an identical copy.
  if (JSON.stringify(next) === JSON.stringify(rules)) return;
  rules = next;
  for (const listener of listeners) listener();
}

/** One workspace's text, re-rendering whenever any workspace's rules change. */
export function useSpaceRulesText(spaceId: string): string {
  const all = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSpaceRules,
    () => EMPTY,
  );
  return spaceId ? (all[spaceId] ?? "") : "";
}
