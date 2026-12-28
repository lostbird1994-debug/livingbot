/**
 * Global defaults for the three daily maintenance routines, plus per-group and per-Bot overrides.
 *
 * The actual schedules live on each Bot's built-in routines; these records say what a Bot
 * should follow when the user changes a group or global default, and which parts a Bot has
 * opted to keep for itself. Resolution: Bot -> group -> global.
 */
import {
  readGroupSetting,
  spaceIdForBot,
  subscribeLayeredSettings,
  writeLayerSetting,
} from "./layered-settings";

export const MAINTENANCE_KINDS = [
  "daily-review",
  "memory-organization",
  "workspace-organization",
] as const;

export type MaintenanceKind = (typeof MAINTENANCE_KINDS)[number];

/** Each item keeps its own built-in routine; the shared time only spaces them apart. */
export const MAINTENANCE_OFFSETS: Record<MaintenanceKind, number> = {
  "daily-review": 0,
  "memory-organization": 10,
  "workspace-organization": 20,
};

export const DEFAULT_MAINTENANCE_MINUTES = 18 * 60;

export type DailyMaintenanceDefaults = {
  minutes: number;
  items: Record<MaintenanceKind, boolean>;
};

export type DailyMaintenanceOverrides = {
  minutes?: number;
  items?: Partial<Record<MaintenanceKind, boolean>>;
};

export const DEFAULT_DAILY_MAINTENANCE: DailyMaintenanceDefaults = {
  minutes: DEFAULT_MAINTENANCE_MINUTES,
  items: {
    "daily-review": true,
    "memory-organization": true,
    "workspace-organization": true,
  },
};

const DEFAULTS_KEY = "livingbot:daily-maintenance-defaults";
const BOT_PREFIX = "livingbot:daily-maintenance-bot:";
const listeners = new Set<() => void>();
let revision = 0;

function changed() {
  revision += 1;
  for (const listener of listeners) listener();
}

export function subscribeDailyMaintenance(listener: () => void): () => void {
  listeners.add(listener);
  const unsubscribeLayered = subscribeLayeredSettings(listener);
  return () => {
    listeners.delete(listener);
    unsubscribeLayered();
  };
}

export function dailyMaintenanceRevision(): number {
  return revision;
}

function readJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable: the current session still reads the value it just wrote where possible.
  }
  changed();
}

export function readDailyMaintenanceDefaults(): DailyMaintenanceDefaults {
  const raw = readJson(DEFAULTS_KEY);
  const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const storedItems =
    stored.items && typeof stored.items === "object"
      ? (stored.items as Record<string, unknown>)
      : {};
  const items = { ...DEFAULT_DAILY_MAINTENANCE.items };
  for (const kind of MAINTENANCE_KINDS) {
    if (typeof storedItems[kind] === "boolean") items[kind] = storedItems[kind] as boolean;
  }
  return {
    minutes:
      typeof stored.minutes === "number" && Number.isFinite(stored.minutes)
        ? stored.minutes
        : DEFAULT_DAILY_MAINTENANCE.minutes,
    items,
  };
}

export type DailyMaintenanceDefaultsPatch = {
  minutes?: number;
  items?: Partial<Record<MaintenanceKind, boolean>>;
};

export function writeDailyMaintenanceDefaults(patch: DailyMaintenanceDefaultsPatch) {
  const current = readDailyMaintenanceDefaults();
  writeJson(DEFAULTS_KEY, {
    ...current,
    ...patch,
    items: { ...current.items, ...(patch.items ?? {}) },
  });
}

export function readBotMaintenanceOverrides(botId: string): DailyMaintenanceOverrides {
  const raw = readJson(`${BOT_PREFIX}${botId}`);
  const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const overrides: DailyMaintenanceOverrides = {};
  if (typeof stored.minutes === "number" && Number.isFinite(stored.minutes))
    overrides.minutes = stored.minutes;
  if (stored.items && typeof stored.items === "object") {
    const items: Partial<Record<MaintenanceKind, boolean>> = {};
    for (const kind of MAINTENANCE_KINDS) {
      const value = (stored.items as Record<string, unknown>)[kind];
      if (typeof value === "boolean") items[kind] = value;
    }
    if (Object.keys(items).length > 0) overrides.items = items;
  }
  return overrides;
}

function writeBotOverrides(botId: string, overrides: DailyMaintenanceOverrides) {
  const next: DailyMaintenanceOverrides = {};
  if (overrides.minutes !== undefined) next.minutes = overrides.minutes;
  const items: Partial<Record<MaintenanceKind, boolean>> = {};
  for (const kind of MAINTENANCE_KINDS) {
    const value = overrides.items?.[kind];
    if (typeof value === "boolean") items[kind] = value;
  }
  if (Object.keys(items).length > 0) next.items = items;
  if (Object.keys(next).length === 0) {
    try {
      window.localStorage.removeItem(`${BOT_PREFIX}${botId}`);
    } catch {
      // ignore
    }
    changed();
    return;
  }
  writeJson(`${BOT_PREFIX}${botId}`, next);
}

export function setBotMaintenanceOverride(botId: string, patch: DailyMaintenanceOverrides) {
  const current = readBotMaintenanceOverrides(botId);
  writeBotOverrides(botId, {
    ...current,
    ...patch,
    items: { ...current.items, ...(patch.items ?? {}) },
  });
}

/** Drop one overridden field so the Bot follows the global default again. */
export function clearBotMaintenanceOverride(
  botId: string,
  field: "minutes" | MaintenanceKind,
) {
  const current = readBotMaintenanceOverrides(botId);
  if (field === "minutes") delete current.minutes;
  else if (current.items) {
    const items = { ...current.items };
    delete items[field];
    current.items = items;
  }
  writeBotOverrides(botId, current);
}

/** `0 18 * * *` → 1080 (minutes since midnight), or null for another schedule shape. */
export function maintenanceMinutes(cron: string | undefined): number | null {
  const match = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/.exec(cron?.trim() ?? "");
  if (!match) return null;
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

export function wrapMaintenanceMinutes(minutes: number): number {
  return ((minutes % 1440) + 1440) % 1440;
}

export function maintenanceCron(minutes: number): string {
  const time = wrapMaintenanceMinutes(minutes);
  return `${time % 60} ${Math.floor(time / 60)} * * *`;
}

export const MAINTENANCE_TIME_SLOTS = Array.from({ length: 48 }, (_, index) => index * 30);

// ---- group layer (stored with the workbench preferences so every view agrees) ----

function normalizeOverrides(raw: unknown): DailyMaintenanceOverrides {
  const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const overrides: DailyMaintenanceOverrides = {};
  if (typeof stored.minutes === "number" && Number.isFinite(stored.minutes))
    overrides.minutes = stored.minutes;
  if (stored.items && typeof stored.items === "object") {
    const items: Partial<Record<MaintenanceKind, boolean>> = {};
    for (const kind of MAINTENANCE_KINDS) {
      const value = (stored.items as Record<string, unknown>)[kind];
      if (typeof value === "boolean") items[kind] = value;
    }
    if (Object.keys(items).length > 0) overrides.items = items;
  }
  return overrides;
}

export function readGroupMaintenanceOverrides(
  spaceId: string | undefined,
): DailyMaintenanceOverrides {
  if (!spaceId) return {};
  return normalizeOverrides(readGroupSetting<unknown>(spaceId, "maintenance"));
}

/** Group values layered on top of the global defaults (items fall back one by one). */
export function resolveGroupMaintenance(spaceId: string | undefined): DailyMaintenanceDefaults {
  const global = readDailyMaintenanceDefaults();
  const group = readGroupMaintenanceOverrides(spaceId);
  return {
    minutes: group.minutes ?? global.minutes,
    items: {
      "daily-review": group.items?.["daily-review"] ?? global.items["daily-review"],
      "memory-organization":
        group.items?.["memory-organization"] ?? global.items["memory-organization"],
      "workspace-organization":
        group.items?.["workspace-organization"] ?? global.items["workspace-organization"],
    },
  };
}

/** What a Bot actually runs: its own override, then its group's, then the global default. */
export function resolveBotMaintenance(botId: string): {
  value: DailyMaintenanceDefaults;
  groupId: string | undefined;
  botOverrides: DailyMaintenanceOverrides;
  groupOverrides: DailyMaintenanceOverrides;
} {
  const groupId = spaceIdForBot(botId);
  const groupValue = resolveGroupMaintenance(groupId);
  const botOverrides = readBotMaintenanceOverrides(botId);
  const groupOverrides = readGroupMaintenanceOverrides(groupId);
  return {
    value: {
      minutes: botOverrides.minutes ?? groupValue.minutes,
      items: {
        "daily-review": botOverrides.items?.["daily-review"] ?? groupValue.items["daily-review"],
        "memory-organization":
          botOverrides.items?.["memory-organization"] ?? groupValue.items["memory-organization"],
        "workspace-organization":
          botOverrides.items?.["workspace-organization"] ??
          groupValue.items["workspace-organization"],
      },
    },
    groupId,
    botOverrides,
    groupOverrides,
  };
}

export function writeGroupMaintenanceOverride(
  spaceId: string,
  patch: DailyMaintenanceDefaultsPatch,
): void {
  const current = readGroupMaintenanceOverrides(spaceId);
  const next: DailyMaintenanceOverrides = {
    ...current,
    ...(patch.minutes !== undefined ? { minutes: patch.minutes } : {}),
    ...(patch.items ? { items: { ...current.items, ...patch.items } } : {}),
  };
  writeLayerSetting({ kind: "group", spaceId }, "maintenance", next);
  changed();
}

export function clearGroupMaintenanceOverride(
  spaceId: string,
  field: "minutes" | MaintenanceKind,
): void {
  const current = readGroupMaintenanceOverrides(spaceId);
  if (field === "minutes") delete current.minutes;
  else if (current.items) {
    const items = { ...current.items };
    delete items[field];
    current.items = Object.keys(items).length > 0 ? items : undefined;
  }
  const hasItems = current.items && Object.keys(current.items).length > 0;
  writeLayerSetting(
    { kind: "group", spaceId },
    "maintenance",
    current.minutes !== undefined || hasItems ? current : null,
  );
  changed();
}
