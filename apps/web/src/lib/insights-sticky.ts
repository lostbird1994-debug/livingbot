import { useCallback, useState } from "react";

/**
 * Component state that survives tab switches and remounts within a browser
 * session. The board unmounts a tab when another one is selected, so card-level
 * choices (chart dimension, hidden series, open sections) live in sessionStorage
 * instead of component state.
 */
export function useStickyState<T>(
  key: string,
  initial: T | (() => T),
): [T, (value: T | ((previous: T) => T)) => void] {
  const storageKey = `livingbot:insights:${key}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw !== null) return JSON.parse(raw) as T;
    } catch {
      // Storage unavailable (private mode); fall back to the initial value.
    }
    return typeof initial === "function" ? (initial as () => T)() : initial;
  });
  const update = useCallback(
    (next: T | ((previous: T) => T)) => {
      setValue((previous) => {
        const resolved =
          typeof next === "function" ? (next as (current: T) => T)(previous) : next;
        try {
          window.sessionStorage.setItem(storageKey, JSON.stringify(resolved));
        } catch {
          // Ignore quota/private-mode failures: the state still updates in memory.
        }
        return resolved;
      });
    },
    [storageKey],
  );
  return [value, update];
}
