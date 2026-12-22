import { isAbsolute } from "node:path";
import { validateAgentId } from "./config.ts";
import type { GatewayRequests } from "./contracts.ts";

export interface AgentRegistration {
  ensure(input: {
    agentId: string;
    workspace: string;
    /** Native tool policy override (for isolated guest agents). */
    tools?: Record<string, unknown>;
    /** Native skill allowlist; an empty list disables every skill for this agent. */
    skills?: string[];
    rememberAcrossConversations?: boolean;
  }): Promise<void>;
}

type AgentEntry = {
  workspace?: string;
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
  constructor(gateway: GatewayRequests) { this.gateway = gateway; }

  async ensure(input: {
    agentId: string;
    workspace: string;
    tools?: Record<string, unknown>;
    skills?: string[];
    rememberAcrossConversations?: boolean;
  }): Promise<void> {
    validateAgentId(input.agentId);
    if (!isAbsolute(input.workspace)) throw new Error("Agent workspace must be absolute");
    const snapshot = await this.gateway.request<{
      hash?: string; config: { agents?: { entries?: Record<string, AgentEntry> } };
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
      if (entry.workspace !== input.workspace) throw new Error("Agent already has another workspace");
      const same =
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
      raw: JSON.stringify({ agents: { entries: { [input.agentId]: {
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
      } } } }),
      response: "summary",
    });
    const confirmed = await this.gateway.request<typeof snapshot>("config.get", {});
    const next = confirmed.config.agents?.entries?.[input.agentId];
    if (next?.workspace !== input.workspace) {
      throw new Error("Agent registration has not been confirmed; retry this import");
    }
  }
}
