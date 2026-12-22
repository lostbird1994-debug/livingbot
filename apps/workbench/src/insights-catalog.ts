import type {
  Ability,
  InsightsToolCategory,
  InsightsToolInstalled,
} from "../../../packages/workbench/src/contracts.ts";
import { normalizeKernelToolCall } from "./insights-kernel.ts";

export type CatalogConnector = {
  id: string;
  name: string;
  enabled: boolean;
  connected: boolean;
  state: "connected" | "configured" | "disabled" | "unknown";
  reason?: string;
};

export type CatalogSkill = { name: string; source: string };

/** Installed shared capabilities read from the abilities inventory and kernel MCP config. */
export type InsightsCatalog = {
  tools: InsightsToolInstalled[];
  skills: CatalogSkill[];
  connectors: CatalogConnector[];
  toolByKey: Map<string, InsightsToolInstalled>;
  connectorById: Map<string, CatalogConnector>;
};

type ServiceState = {
  names: Set<string>;
  enabled: boolean;
  ready: boolean;
  reason?: string;
};

type NativeConfig = { nativeName?: unknown; nativeKind?: unknown };

function nativeOf(ability: Ability): NativeConfig | undefined {
  const native = ability.configuration?.native;
  if (!native || typeof native !== "object") return undefined;
  const record = native as Record<string, unknown>;
  return {
    nativeName: record.nativeName,
    nativeKind: record.nativeKind,
  };
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function serverState(spec: unknown): boolean {
  if (spec && typeof spec === "object") {
    const enabled = (spec as Record<string, unknown>).enabled;
    if (enabled === false) return false;
  }
  return true;
}

function sharedState(ability: Ability): { enabled: boolean; ready: boolean; reason?: string } {
  const shared = ability.configuration?.sharedAccess as Record<string, unknown> | undefined;
  if (!shared || typeof shared !== "object") return { enabled: false, ready: false };
  return {
    enabled: shared.enabled === true,
    ready: shared.ready === true,
    ...(typeof shared.reason === "string" && shared.reason ? { reason: shared.reason } : {}),
  };
}

/**
 * Builds the installed-capability catalog: deduplicated tools with their display
 * alias, deduplicated skills, and the MCP connectors configured in the kernel.
 */
export function buildInsightsCatalog(
  abilities: Ability[],
  mcpServers: Record<string, unknown>,
): InsightsCatalog {
  const tools = new Map<string, InsightsToolInstalled>();
  const skills = new Map<string, CatalogSkill>();
  const services = new Map<string, ServiceState>();

  for (const ability of abilities) {
    const native = nativeOf(ability);
    const nativeName = text(native?.nativeName);
    const nativeKind = text(native?.nativeKind);
    if (!nativeName || !nativeKind) continue;
    if (nativeKind === "service") {
      const state = services.get(nativeName) ?? { names: new Set(), enabled: false, ready: false };
      state.names.add(text(ability.name));
      // Per-Bot access entries and the global shared entry both describe the same
      // MCP connection; either one can report it enabled or ready.
      const shared = sharedState(ability);
      if (shared.enabled) state.enabled = true;
      if (shared.ready) state.ready = true;
      if (!state.reason && shared.reason) state.reason = shared.reason;
      for (const access of Object.values(ability.access ?? {})) {
        if (access.enabled) state.enabled = true;
        if (access.ready) state.ready = true;
        if (!state.reason && access.reason) state.reason = access.reason;
      }
      services.set(nativeName, state);
      continue;
    }
    if (nativeKind === "skill") {
      if (skills.has(nativeName)) continue;
      skills.set(nativeName, {
        name: nativeName,
        source: text(ability.source) || "unknown",
      });
      continue;
    }
    if (nativeKind === "tool") {
      if (tools.has(nativeName)) continue;
      const normalized = normalizeKernelToolCall(nativeName);
      const category: InsightsToolCategory = normalized.category;
      const entry: InsightsToolInstalled = {
        tool: normalized.tool,
        alias: text(ability.name) || nativeName,
        category,
        connector: category === "connector" ? normalized.target : null,
        source: text(ability.source) || "unknown",
      };
      tools.set(nativeName, entry);
    }
  }

  const connectors: CatalogConnector[] = [];
  for (const [key, spec] of Object.entries(mcpServers)) {
    const id = text(key);
    if (!id) continue;
    const matched: ServiceState[] = [];
    let alias = id;
    for (const [nativeName, state] of services) {
      const exact = nativeName === id;
      const loose = nativeName.toLowerCase().includes(id.toLowerCase());
      if (!exact && !loose) continue;
      matched.push(state);
      if (!exact) alias = nativeName;
    }
    const enabledByConfig = serverState(spec);
    // The kernel MCP config owns the global switch; cached ability rows only add
    // detail. A service entry that reports enabled false means it was turned off.
    const enabled =
      enabledByConfig && (matched.length === 0 || matched.some((state) => state.enabled));
    const ready = matched.some((state) => state.ready);
    const stateValue: CatalogConnector["state"] = !enabled
      ? "disabled"
      : ready
        ? "connected"
        : matched.length > 0
          ? "configured"
          : "unknown";
    const reason =
      stateValue === "configured" ? matched.find((state) => state.reason)?.reason : undefined;
    connectors.push({
      id,
      name: alias,
      enabled,
      connected: ready && enabled,
      state: stateValue,
      ...(reason ? { reason } : {}),
    });
  }
  connectors.sort((a, b) => a.id.localeCompare(b.id));

  const toolList = [...tools.values()].sort((a, b) => a.tool.localeCompare(b.tool));
  const skillList = [...skills.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    tools: toolList,
    skills: skillList,
    connectors,
    toolByKey: new Map(toolList.map((tool) => [tool.tool, tool])),
    connectorById: new Map(connectors.map((connector) => [connector.id, connector])),
  };
}

/** Reads the MCP server map from an already-parsed kernel config object. */
export function mcpServersOf(config: unknown): Record<string, unknown> {
  if (!config || typeof config !== "object") return {};
  const mcp = (config as Record<string, unknown>).mcp;
  if (!mcp || typeof mcp !== "object") return {};
  const servers = (mcp as Record<string, unknown>).servers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return {};
  return servers as Record<string, unknown>;
}
