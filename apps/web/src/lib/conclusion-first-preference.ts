import { useSyncExternalStore } from "react";
import { scopedOverride, subscribeLayeredSettings } from "./layered-settings";
import { persistLocalUiPreference } from "./local-ui-preferences";

const key = "livingbot.conclusionFirst";
const listeners = new Set<() => void>();
let enabled = true;

export function getGlobalConclusionFirstPreference() {
  return enabled;
}

export function getConclusionFirstPreference() {
  return scopedOverride<boolean>("conclusionFirst") ?? enabled;
}

export function setConclusionFirstPreference(value: boolean) {
  enabled = value;
  try {
    localStorage.setItem(key, value ? "on" : "off");
  } catch {
    // The persisted preference endpoint remains authoritative.
  }
  persistLocalUiPreference(key, value ? "on" : "off");
  for (const listener of listeners) listener();
}

export function hydrateConclusionFirstPreference(value: string) {
  const next = value !== "off";
  if (next === enabled) return;
  enabled = next;
  for (const listener of listeners) listener();
}

export function useConclusionFirstPreference() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      const off = subscribeLayeredSettings(listener);
      return () => {
        listeners.delete(listener);
        off();
      };
    },
    getConclusionFirstPreference,
    () => true,
  );
}
