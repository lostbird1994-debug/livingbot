import { persistLocalUiPreference } from "./local-ui-preferences";

/** Manual order of the sidebar's top-level groups (spaces and the group-chats list). */
export const SIDEBAR_GROUP_ORDER_STORAGE_KEY = "livingbot.sidebarGroupOrder";

type OrderStorage = Pick<Storage, "getItem" | "setItem">;

const listeners = new Set<() => void>();
let memory: readonly string[] | null = null;

function getLocalStorage(): OrderStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function parseSidebarGroupOrder(raw: string | null | undefined): readonly string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const order: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string" || !item || seen.has(item)) continue;
      seen.add(item);
      order.push(item);
    }
    return order;
  } catch {
    return [];
  }
}

export function readSidebarGroupOrder(storage: OrderStorage | null = getLocalStorage()): readonly string[] {
  if (!storage) return [];
  try {
    return parseSidebarGroupOrder(storage.getItem(SIDEBAR_GROUP_ORDER_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function persistSidebarGroupOrder(
  order: readonly string[],
  storage: OrderStorage | null = getLocalStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(SIDEBAR_GROUP_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch {
    // Keep the in-memory order when local storage is unavailable or blocked.
  }
}

export function getSidebarGroupOrder(): readonly string[] {
  if (memory === null) memory = readSidebarGroupOrder();
  return memory;
}

/** Applies a value chosen in another window or restored from saved preferences. */
export function applySidebarGroupOrder(raw: string): void {
  const parsed = parseSidebarGroupOrder(raw);
  memory = parsed;
  persistSidebarGroupOrder(parsed);
  for (const listener of listeners) listener();
}

export function setSidebarGroupOrder(order: readonly string[]): void {
  const next = parseSidebarGroupOrder(JSON.stringify(order));
  memory = next;
  persistSidebarGroupOrder(next);
  persistLocalUiPreference(SIDEBAR_GROUP_ORDER_STORAGE_KEY, JSON.stringify(next));
  for (const listener of listeners) listener();
}

export function subscribeSidebarGroupOrder(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
