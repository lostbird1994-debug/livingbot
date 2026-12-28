/**
 * Device audio preferences: wake / voice-notification / finish-notification / read-aloud.
 *
 * Every switch has a global default, a group default and a per-Bot override. A Bot that was
 * never given its own value follows its group; a group that never set it follows the global
 * default, so changing the global setting reaches every Bot that has not opted out.
 */
import {
  readGroupSetting,
  spaceIdForBot,
  subscribeLayeredSettings,
  writeLayerSetting,
} from "./layered-settings";
export type BotVoicePreferences = {
  wakeEnabled: boolean;
  notifyEnabled: boolean;
  aliases: string[];
};

export type VoiceToggleKey = "wakeEnabled" | "notifyEnabled" | "notifyOnFinish" | "autoSpeak";

export type VoiceDefaults = Record<VoiceToggleKey, boolean>;

export type BotVoiceOverrides = Partial<Record<VoiceToggleKey, boolean>>;

export type EffectiveBotVoicePreferences = VoiceDefaults & {
  aliases: string[];
  /** Which switches this Bot set on its own instead of following its group / the global default. */
  overridden: Record<VoiceToggleKey, boolean>;
  /** Which switches come from the Bot's group instead of the global default. */
  groupOverridden: Record<VoiceToggleKey, boolean>;
};

export const DEFAULT_VOICE_DEFAULTS: VoiceDefaults = {
  wakeEnabled: false,
  notifyEnabled: false,
  notifyOnFinish: true,
  autoSpeak: false,
};

export const VOICE_DEFAULTS_KEY = "livingbot:voice-defaults";

const VOICE_TOGGLE_KEYS: readonly VoiceToggleKey[] = [
  "wakeEnabled",
  "notifyEnabled",
  "notifyOnFinish",
  "autoSpeak",
];

const PREFIX = "livingbot:bot-voice:";
const watchers = new Set<() => void>();
let revision = 0;
let persisted: Record<string, unknown> | undefined;
let persist: ((patch: Record<string, unknown>) => Promise<unknown>) | undefined;

/** Reuse the local workbench's existing settings/preferences record and HTTP writer. */
export function hydrateBotVoicePreferences(
  preferences: Record<string, unknown>,
  save: (patch: Record<string, unknown>) => Promise<unknown>,
): void {
  persisted = { ...preferences };
  persist = save;
  changed();
}

function changed() {
  revision += 1;
  for (const watcher of [...watchers]) watcher();
}

function readRaw(key: string): unknown {
  if (persisted && Object.hasOwn(persisted, key)) return persisted[key];
  try {
    const value = window.localStorage.getItem(key);
    return value === null ? undefined : JSON.parse(value);
  } catch {
    return undefined;
  }
}

function mirrorLocal(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The workbench has acknowledged the durable write; this cache is optional.
  }
}

function persistKey(key: string, value: unknown): void | Promise<void> {
  if (!persist) {
    mirrorLocal(key, value);
    changed();
    return;
  }
  return persist({ [key]: value }).then(() => {
    persisted = { ...persisted, [key]: value };
    mirrorLocal(key, value);
    changed();
  });
}

function storedRecord(botId: string): Record<string, unknown> {
  const raw = readRaw(`${PREFIX}${botId}`);
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function storedAliases(botId: string): string[] {
  const value = storedRecord(botId).aliases;
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** Explicit per-Bot overrides, normalising the pre-global record shape. */
function storedOverrides(botId: string): BotVoiceOverrides {
  const record = storedRecord(botId);
  const overrides: BotVoiceOverrides = {};
  const rawOverrides = record.overrides;
  if (rawOverrides && typeof rawOverrides === "object") {
    for (const key of VOICE_TOGGLE_KEYS) {
      const value = (rawOverrides as Record<string, unknown>)[key];
      if (typeof value === "boolean") overrides[key] = value;
    }
  }
  // Old records stored both switches always; only a real "on" was ever a deliberate choice.
  if (overrides.wakeEnabled === undefined && record.wakeEnabled === true)
    overrides.wakeEnabled = true;
  if (overrides.notifyEnabled === undefined && record.notifyEnabled === true)
    overrides.notifyEnabled = true;
  if (overrides.autoSpeak === undefined && record.autoSpeak === true) overrides.autoSpeak = true;
  if (overrides.notifyOnFinish === undefined && record.notifyOnFinish === false)
    overrides.notifyOnFinish = false;
  return overrides;
}

export function readVoiceDefaults(): VoiceDefaults {
  const raw = readRaw(VOICE_DEFAULTS_KEY);
  const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const value = { ...DEFAULT_VOICE_DEFAULTS };
  for (const key of VOICE_TOGGLE_KEYS) {
    if (typeof stored[key] === "boolean") value[key] = stored[key] as boolean;
  }
  return value;
}

/** Explicit switches a group sets for its Bots; missing keys follow the global default. */
export function readGroupVoiceOverrides(spaceId: string | undefined): BotVoiceOverrides {
  if (!spaceId) return {};
  const raw = readGroupSetting<Record<string, unknown>>(spaceId, "voice");
  const overrides: BotVoiceOverrides = {};
  if (!raw || typeof raw !== "object") return overrides;
  for (const key of VOICE_TOGGLE_KEYS) {
    if (typeof raw[key] === "boolean") overrides[key] = raw[key] as boolean;
  }
  return overrides;
}

/** Set or clear (null) one voice switch for a group; Bots in the group follow it unless they set their own. */
export function writeGroupVoiceOverride(
  spaceId: string,
  key: VoiceToggleKey,
  value: boolean | null,
): void {
  const current = { ...readGroupVoiceOverrides(spaceId) };
  if (value === null) delete current[key];
  else current[key] = value;
  writeLayerSetting(
    { kind: "group", spaceId },
    "voice",
    Object.keys(current).length > 0 ? current : null,
  );
  changed();
}

export function writeVoiceDefaults(patch: Partial<VoiceDefaults>): void | Promise<void> {
  const next = { ...readVoiceDefaults(), ...patch };
  return persistKey(VOICE_DEFAULTS_KEY, next);
}

export function readBotVoicePreferences(botId: string): BotVoicePreferences {
  const resolved = resolveBotVoicePreferences({ id: botId });
  return {
    wakeEnabled: resolved.wakeEnabled,
    notifyEnabled: resolved.notifyEnabled,
    aliases: resolved.aliases,
  };
}

export function resolveBotVoicePreferences(bot: {
  id: string;
  notifyOnFinish?: boolean;
  autoSpeak?: boolean;
}): EffectiveBotVoicePreferences {
  const defaults = readVoiceDefaults();
  const overrides = storedOverrides(bot.id);
  // Legacy Bot-record fields still count as explicit choices until the Bot gets its own switch.
  if (overrides.autoSpeak === undefined && bot.autoSpeak === true) overrides.autoSpeak = true;
  if (overrides.notifyOnFinish === undefined && bot.notifyOnFinish === false)
    overrides.notifyOnFinish = false;
  const overridden = {} as Record<VoiceToggleKey, boolean>;
  const groupOverridden = {} as Record<VoiceToggleKey, boolean>;
  const groupOverrides = readGroupVoiceOverrides(spaceIdForBot(bot.id));
  for (const key of VOICE_TOGGLE_KEYS) {
    overridden[key] = overrides[key] !== undefined;
    groupOverridden[key] = overrides[key] === undefined && groupOverrides[key] !== undefined;
  }
  return {
    wakeEnabled: overrides.wakeEnabled ?? groupOverrides.wakeEnabled ?? defaults.wakeEnabled,
    notifyEnabled:
      overrides.notifyEnabled ?? groupOverrides.notifyEnabled ?? defaults.notifyEnabled,
    notifyOnFinish:
      overrides.notifyOnFinish ?? groupOverrides.notifyOnFinish ?? defaults.notifyOnFinish,
    autoSpeak: overrides.autoSpeak ?? groupOverrides.autoSpeak ?? defaults.autoSpeak,
    aliases: storedAliases(bot.id),
    overridden,
    groupOverridden,
  };
}

/** Write explicit per-Bot choices; keys not given keep following the global default. */
export function writeBotVoiceOverrides(
  botId: string,
  patch: { aliases?: string[]; overrides?: BotVoiceOverrides },
): void | Promise<void> {
  const key = `${PREFIX}${botId}`;
  const overrides = { ...storedOverrides(botId) };
  if (patch.overrides) {
    for (const toggle of VOICE_TOGGLE_KEYS) {
      const value = patch.overrides[toggle];
      if (typeof value === "boolean") overrides[toggle] = value;
    }
  }
  const next = {
    v: 2,
    aliases: patch.aliases ?? storedAliases(botId),
    overrides,
  };
  return persistKey(key, next);
}

/** Drop this Bot's own choice for the given switches so they follow the global default again. */
export function clearBotVoiceOverrides(
  botId: string,
  keys: readonly VoiceToggleKey[],
): void | Promise<void> {
  const key = `${PREFIX}${botId}`;
  const overrides = { ...storedOverrides(botId) };
  for (const toggle of keys) delete overrides[toggle];
  const next = {
    v: 2,
    aliases: storedAliases(botId),
    overrides,
  };
  return persistKey(key, next);
}

/** Explicitly set both switches and aliases at once (keeps the legacy call shape working). */
export function writeBotVoicePreferences(
  botId: string,
  value: BotVoicePreferences,
): void | Promise<void> {
  return writeBotVoiceOverrides(botId, {
    aliases: value.aliases,
    overrides: {
      wakeEnabled: value.wakeEnabled,
      notifyEnabled: value.notifyEnabled,
    },
  });
}

export function voicePreferencesRevision(): number {
  return revision;
}

export function subscribeVoiceAssistantPrefs(watcher: () => void): () => void {
  watchers.add(watcher);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX) || event.key === VOICE_DEFAULTS_KEY)
      changed();
  };
  window.addEventListener("storage", onStorage);
  const unsubscribeLayered = subscribeLayeredSettings(watcher);
  return () => {
    watchers.delete(watcher);
    window.removeEventListener("storage", onStorage);
    unsubscribeLayered();
  };
}
