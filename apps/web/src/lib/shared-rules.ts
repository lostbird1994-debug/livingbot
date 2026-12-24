import { SHARED_RULES_PREFERENCE } from "@livingbot/contracts";
import { useSyncExternalStore } from "react";
import { persistLocalUiPreference } from "./local-ui-preferences";

const listeners = new Set<() => void>();
let text = "";

export function getSharedRules() {
  return text;
}

/** The editor owns the draft; this writes it through to the stored preference. */
export function setSharedRules(value: string) {
  if (value === text) return;
  text = value;
  try {
    localStorage.setItem(SHARED_RULES_PREFERENCE, value);
  } catch {
    // The persisted preference endpoint remains authoritative.
  }
  persistLocalUiPreference(SHARED_RULES_PREFERENCE, value);
  for (const listener of listeners) listener();
}

export function hydrateSharedRules(value: string) {
  if (value === text) return;
  text = value;
  for (const listener of listeners) listener();
}

export function useSharedRules() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSharedRules,
    () => "",
  );
}
