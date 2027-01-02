const SETTINGS_SECTIONS = [
  "general",
  "motion",
  "chat",
  "notifications",
  "regional",
  "system",
  "rules",
  "prompts",
  "shortcuts",
  "advanced",
  "connections",
  "data",
  "space",
  "models",
  "memory",
  "voice",
  "web-search",
  "skydive",
  "warehouse",
  "maintenance",
  "administrator",
  "confirmations",
  "file-fence",
  "vault",
  "messaging",
  "wallet",
  "computer",
  "billing",
  "updates",
  "space-models",
  "space-rules",
  "space-voice",
  "space-confirmations",
  "space-vault",
  "space-chat",
  "space-maintenance",
  "space-file-fence",
  "space-tools",
  "bot-role",
  "bot-appearance",
  "bot-notifications",
  "bot-model",
  "bot-memory",
  "bot-review",
  "bot-voice",
  "bot-tools",
  "bot-file-fence",
  "bot-channels",
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** The shell overlay a URL opens; the URL is its only source of truth so links and reloads keep it. */
export type ShellOverlay =
  | {
      kind: "settings";
      section: SettingsSection;
      spaceId: string | null;
      /** The bot the Bot panel edits; null follows the open bot. */
      botId?: string | null;
    }
  | { kind: "integrations" }
  | { kind: "skills" }
  | { kind: "mcp"; serverId?: string }
  | null;

const OVERLAY_KEYS = [
  "settings",
  "space",
  "bot",
  "integrations",
  "skills",
  "mcp",
  "messaging",
] as const;

function isSettingsSection(value: string): value is SettingsSection {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

export function readShellOverlay(params: URLSearchParams): ShellOverlay {
  const section = params.get("settings");
  if (section !== null) {
    const botId = params.get("bot");
    return {
      kind: "settings",
      section: isSettingsSection(section) ? section : "general",
      spaceId: params.get("space") || null,
      // Only a link that names a bot carries one, so a round trip keeps the same shape.
      ...(botId ? { botId } : {}),
    };
  }
  if (params.has("integrations")) return { kind: "integrations" };
  if (params.has("skills")) return { kind: "skills" };
  if (params.has("mcp")) {
    const serverId = params.get("mcp");
    return serverId ? { kind: "mcp", serverId } : { kind: "mcp" };
  }
  // Links from before Messaging moved into settings.
  if (params.has("messaging")) return { kind: "settings", section: "messaging", spaceId: null };
  return null;
}

/** `params` with only `overlay` open; every other param is kept. */
export function withShellOverlay(params: URLSearchParams, overlay: ShellOverlay): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of OVERLAY_KEYS) next.delete(key);
  if (overlay?.kind === "settings") {
    next.set("settings", overlay.section);
    if (overlay.spaceId) next.set("space", overlay.spaceId);
    if (overlay.botId) next.set("bot", overlay.botId);
  } else if (overlay?.kind === "mcp") {
    next.set("mcp", overlay.serverId ?? "");
  } else if (overlay) {
    next.set(overlay.kind, "");
  }
  return next;
}

/** A `?search` string that writes flag params bare (`?integrations`, not `?integrations=`). */
export function searchString(params: URLSearchParams): string {
  const query = params.toString().replace(/=(?=&|$)/g, "");
  return query ? `?${query}` : "";
}

/** Only the overlay params, for redirects that change the route but should keep the overlay open. */
export function shellOverlaySearch(params: URLSearchParams): string {
  const next = withShellOverlay(new URLSearchParams(), readShellOverlay(params));
  if (params.has("view")) next.set("view", params.get("view") ?? "");
  // The plan choice opens above the shell from its own link, so it survives the redirect too.
  if (params.has("plans")) next.set("plans", "");
  return searchString(next);
}
