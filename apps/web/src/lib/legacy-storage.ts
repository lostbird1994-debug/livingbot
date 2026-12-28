/**
 * Earlier builds stored browser preferences under the upstream prefix. Copy them once into the
 * LivingBot namespace so an existing installation keeps its choices after the rename.
 */
const LEGACY_PREFIX = "rakazo";
const CURRENT_PREFIX = "livingbot";

export function migrateLegacyStorageKeys(): void {
  if (typeof window === "undefined") return;
  try {
    const storage = window.localStorage;
    const legacyKeys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(`${LEGACY_PREFIX}.`) || key?.startsWith(`${LEGACY_PREFIX}:`)) {
        legacyKeys.push(key);
      }
    }
    for (const key of legacyKeys) {
      const next = `${CURRENT_PREFIX}${key.slice(LEGACY_PREFIX.length)}`;
      const value = storage.getItem(key);
      if (value !== null && storage.getItem(next) === null) storage.setItem(next, value);
      storage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable (private mode); the app still runs with defaults.
  }
}
