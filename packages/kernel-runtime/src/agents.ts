import { isAbsolute } from "node:path";
import { validateAgentId } from "./config.ts";
import type { GatewayRequests } from "./contracts.ts";

/** Display identity channel plugins read for card headers and message prefixes. */
export type AgentIdentity = { name?: string; emoji?: string; theme?: string };

export interface AgentRegistration {
  ensure(input: {
    agentId: string;
    workspace: string;
    /** Kernel-facing display identity (a Bot's name), separate from its persona instructions. */
    identity?: AgentIdentity;
    /** Native tool policy override (for isolated guest agents). */
    tools?: Record<string, unknown>;
    /** Native skill allowlist; an empty list disables every skill for this agent. */
    skills?: string[];
    rememberAcrossConversations?: boolean;
  }): Promise<void>;
  /**
   * Mirrors Bot display names into kernel agent entries so channels show the Bot's name
   * instead of its raw agent id. Only existing agents are touched; unchanged names are skipped.
   */
  syncIdentities?(entries: Array<{ agentId: string; identity: AgentIdentity }>): Promise<void>;
}

type AgentEntry = {
  workspace?: string;
  identity?: AgentIdentity;
  tools?: Record<string, unknown>;
  skills?: string[];
  memory?: { search?: { rememberAcrossConversations?: boolean } };
};

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

/** Additive native configuration; it never replaces an existing agent. */
export class OpenClawAgents implements AgentRegistration {
  private readonly gateway: GatewayRequests;
  constructor(gateway: GatewayRequests) {
    this.gateway = gateway;
  }

  async ensure(input: {
    agentId: string;
    workspace: string;
    identity?: AgentIdentity;
    tools?: Record<string, unknown>;
    skills?: string[];
    rememberAcrossConversations?: boolean;
  }): Promise<void> {
    validateAgentId(input.agentId);
    if (!isAbsolute(input.workspace)) throw new Error("Agent workspace must be absolute");
    const snapshot = await this.gateway.request<{
      hash?: string;
      config: { agents?: { entries?: Record<string, AgentEntry> } };
    }>("config.get", {});
    const entry = snapshot.config.agents?.entries?.[input.agentId];
    const desired: AgentEntry = {
      workspace: input.workspace,
      ...(input.tools !== undefined ? { tools: input.tools } : {}),
      ...(input.skills !== undefined ? { skills: input.skills } : {}),
      ...(input.rememberAcrossConversations !== undefined
        ? { memory: { search: { rememberAcrossConversations: input.rememberAcrossConversations } } }
        : {}),
    };
    if (entry) {
      if (entry.workspace !== input.workspace)
        throw new Error("Agent already has another workspace");
      const same =
        (input.identity === undefined ||
          sameJson(entry.identity, desiredIdentity(entry, input.identity))) &&
        (input.tools === undefined || sameJson(entry.tools, desired.tools)) &&
        (input.skills === undefined || sameJson(entry.skills, desired.skills)) &&
        (input.rememberAcrossConversations === undefined ||
          sameJson(
            entry.memory?.search?.rememberAcrossConversations ?? true,
            input.rememberAcrossConversations,
          ));
      if (same) return;
    }
    if (!snapshot.hash) throw new Error("Configuration revision is unavailable");
    await this.gateway.request("config.patch", {
      baseHash: snapshot.hash,
      raw: JSON.stringify({
        agents: {
          entries: {
            [input.agentId]: {
              workspace: input.workspace,
              memory: {
                search: {
                  rememberAcrossConversations:
                    input.rememberAcrossConversations ??
                    entry?.memory?.search?.rememberAcrossConversations ??
                    true,
                },
              },
              ...(input.tools !== undefined
                ? { tools: input.tools }
                : entry?.tools !== undefined
                  ? { tools: entry.tools }
                  : {}),
              ...(input.skills !== undefined
                ? { skills: input.skills }
                : entry?.skills !== undefined
                  ? { skills: entry.skills }
                  : {}),
              ...(input.identity !== undefined
                ? { identity: desiredIdentity(entry, input.identity) }
                : entry?.identity !== undefined
                  ? { identity: entry.identity }
                  : {}),
            },
          },
        },
      }),
      response: "summary",
    });
    const confirmed = await this.gateway.request<typeof snapshot>("config.get", {});
    const next = confirmed.config.agents?.entries?.[input.agentId];
    if (next?.workspace !== input.workspace) {
      throw new Error("Agent registration has not been confirmed; retry this import");
    }
  }

  async syncIdentities(
    entries: Array<{ agentId: string; identity: AgentIdentity }>,
  ): Promise<void> {
    const wanted = entries
      .map(({ agentId, identity }) => ({ agentId, name: identity.name?.trim() }))
      .filter((item): item is { agentId: string; name: string } => Boolean(item.name));
    if (!wanted.length) return;
    const snapshot = await this.gateway.request<{
      hash?: string;
      config: { agents?: { entries?: Record<string, AgentEntry> } };
    }>("config.get", {});
    const known = snapshot.config.agents?.entries ?? {};
    const patch: Record<string, { identity: AgentIdentity }> = {};
    for (const { agentId, name } of wanted) {
      validateAgentId(agentId);
      const entry = known[agentId];
      if (!entry || entry.identity?.name?.trim() === name) continue;
      patch[agentId] = { identity: { ...(entry.identity ?? {}), name } };
    }
    if (!Object.keys(patch).length) return;
    if (!snapshot.hash) throw new Error("Configuration revision is unavailable");
    try {
      await this.gateway.request(
        "config.patch",
        {
          baseHash: snapshot.hash,
          raw: JSON.stringify({ agents: { entries: patch } }),
          response: "summary",
        },
        { timeoutMs: 10_000 },
      );
    } catch (error) {
      // The patch may have landed even when the reply timed out (deferred channel reload).
      if (!/timeout|timed out/i.test(String((error as Error)?.message ?? error))) throw error;
      const confirmed = await this.gateway.request<typeof snapshot>("config.get", {});
      const after = confirmed.config.agents?.entries ?? {};
      const landed = Object.entries(patch).every(
        ([agentId, value]) =>
          after[agentId]?.identity?.name?.trim() === value.identity.name?.trim(),
      );
      if (!landed) throw error;
    }
  }
}

/** Merge the wanted name into any existing identity fields so emoji/theme are never lost. */
function desiredIdentity(entry: AgentEntry | undefined, identity: AgentIdentity): AgentIdentity {
  return {
    ...(entry?.identity ?? {}),
    ...identity,
    ...(identity.name !== undefined ? { name: identity.name.trim() } : {}),
  };
}
