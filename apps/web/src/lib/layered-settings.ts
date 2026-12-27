import { useSyncExternalStore } from "react";

/**
 * Layered settings: a setting may be overridden by a Bot, then by the group (space) the Bot
 * belongs to, and falls back to the account-wide value. Only overrides are stored here; the
 * global value keeps living in its own preference.
 *
 * Group and Bot overrides live in the workbench preferences record so they survive reloads and
 * are visible to the backend (rules, reply style). Values are plain JSON.
 */

export type SettingsLayer =
  | { kind: "global" }
  | { kind: "group"; spaceId: string }
  | { kind: "bot"; botId: string };

export const GROUP_SETTINGS_KEY = "livingbot.groupSettings";
export const BOT_SETTINGS_KEY = "livingbot.botSettings";

type OverrideMap = Record<string, Record<string, unknown>>;

let groups: OverrideMap = {};
let bots: OverrideMap = {};
let botSpaces: Record<string, string> = {};
let save: ((patch: Record<string, unknown>) => Promise<unknown>) | undefined;
let scope: { botId?: string; spaceId?: string } = {};
let revision = 0;
const listeners = new Set<() => void>();

function notify() {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

function asOverrideMap(value: unknown): OverrideMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: OverrideMap = {};
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(entry as Record<string, unknown>)) {
      if (item !== undefined && item !== null) record[key] = item;
    }
    if (Object.keys(record).length > 0) result[id] = record;
  }
  return result;
}

function prune(map: OverrideMap): OverrideMap {
  const result: OverrideMap = {};
  for (const [id, record] of Object.entries(map)) {
    if (Object.keys(record).length > 0) result[id] = record;
  }
  return result;
}

function mirror(key: string, value: unknown) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // The durable preferences record remains the source of truth.
  }
}

/** Load the stored overrides once the workbench preferences arrive. */
export function hydrateLayeredSettings(
  preferences: Record<string, unknown>,
  writer: (patch: Record<string, unknown>) => Promise<unknown>,
): void {
  save = writer;
  groups = asOverrideMap(preferences[GROUP_SETTINGS_KEY]);
  bots = asOverrideMap(preferences[BOT_SETTINGS_KEY]);
  scope = {};
  notify();
}

/** Remember which group each Bot belongs to so lookups by Bot id can find the group layer. */
export function hydrateBotSpaces(map: Record<string, string>): void {
  botSpaces = { ...map };
  notify();
}

export function spaceIdForBot(botId: string | undefined): string | undefined {
  if (!botId) return undefined;
  return botSpaces[botId] ?? (scope.botId === botId ? scope.spaceId : undefined);
}

/** The Bot whose chat is on screen; its overrides and its group's overrides apply while it is. */
export function setSettingsScope(next: { botId?: string; spaceId?: string }): void {
  if (scope.botId === next.botId && scope.spaceId === next.spaceId) return;
  scope = { ...next };
  notify();
}

export function getSettingsScope(): { botId?: string; spaceId?: string } {
  return scope;
}

export function subscribeLayeredSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function layeredSettingsRevision(): number {
  return revision;
}

export function useLayeredSettingsRevision(): number {
  return useSyncExternalStore(subscribeLayeredSettings, layeredSettingsRevision, () => 0);
}

export function readGroupSetting<T>(spaceId: string, key: string): T | undefined {
  const value = groups[spaceId]?.[key];
  return value === undefined ? undefined : (value as T);
}

export function readBotSetting<T>(botId: string, key: string): T | undefined {
  const value = bots[botId]?.[key];
  return value === undefined ? undefined : (value as T);
}

export function readLayerSetting<T>(layer: SettingsLayer, key: string): T | undefined {
  if (layer.kind === "group") return readGroupSetting<T>(layer.spaceId, key);
  if (layer.kind === "bot") return readBotSetting<T>(layer.botId, key);
  return undefined;
}

/** True when this layer holds its own value for the key (and is not following the layer above). */
export function hasLayerSetting(layer: SettingsLayer, key: string): boolean {
  return readLayerSetting(layer, key) !== undefined;
}

function setRecord(layer: SettingsLayer, key: string, value: unknown): void {
  if (layer.kind === "global") return;
  const map = layer.kind === "group" ? groups : bots;
  const id = layer.kind === "group" ? layer.spaceId : layer.botId;
  const current = { ...(map[id] ?? {}) };
  if (value === undefined || value === null) delete current[key];
  else current[key] = value;
  const next = prune({ ...map, [id]: current });
  if (layer.kind === "group") groups = next;
  else bots = next;
  notify();
  const prefKey = layer.kind === "group" ? GROUP_SETTINGS_KEY : BOT_SETTINGS_KEY;
  mirror(prefKey, next);
  if (save) {
    void save({ [prefKey]: next }).catch(() => {
      // The local copy still applies this session; the next hydration reconciles.
    });
  }
}

/** Write a layer's own value. Passing null/undefined restores following the layer above. */
export function writeLayerSetting(layer: SettingsLayer, key: string, value: unknown): void {
  if (layer.kind === "global") return;
  setRecord(layer, key, value);
}

export function clearLayerSetting(layer: SettingsLayer, key: string): void {
  setRecord(layer, key, null);
}

/**
 * The value that applies to the chat on screen: the Bot's own override, then its group's,
 * then undefined (the caller falls back to the global setting).
 */
export function scopedOverride<T>(key: string): T | undefined {
  if (scope.botId) {
    const own = readBotSetting<T>(scope.botId, key);
    if (own !== undefined) return own;
  }
  if (scope.spaceId) {
    const group = readGroupSetting<T>(scope.spaceId, key);
    if (group !== undefined) return group;
  }
  return undefined;
}

/** Chat background target id for a group, so the picture stays on this device like a Bot's. */
export function groupBackgroundTarget(spaceId: string): string {
  return `group:${spaceId}`;
}
