import { createHash } from "node:crypto";

/**
 * Legacy deterministic guest agent id that older versions minted for a Bot answering
 * inside a shared group. Shared groups now run the Bot's own agent (its real workspace,
 * persona, memory and skills); this id is kept only to recognise and clean up old keys.
 */
export function guestAgentId(groupId: string, botId: string): string {
  const digest = createHash("sha256").update(JSON.stringify([groupId, botId])).digest("hex");
  return `sg${digest.slice(0, 16)}`;
}

/** True when the agent id is a legacy shared-group guest (`sg…`). */
export function isLegacyGuestAgentId(agentId: string): boolean {
  return /^sg[a-f0-9]{16}$/.test(agentId);
}

/**
 * Session key for a shared-group Bot turn. The Bot answers as its own agent (its real
 * agentId), and the `livingbot:shared:<gid>:<botId>:e<epoch>` suffix keeps shared-group
 * sessions apart from private chats and rotates the epoch to start a clean session.
 */
export function sharedSessionKey(
  agentId: string,
  groupId: string,
  botId: string,
  epoch: number,
): string {
  return `agent:${agentId}:livingbot:shared:${groupId}:${botId}:e${epoch}`;
}

const sharedSessionPattern =
  /^agent:([^:\s]+):livingbot:shared:([a-zA-Z0-9-]+):([a-zA-Z0-9-]+):e(\d+)$/;

/** Parse a shared-group session key back into the agent, group, Bot and epoch it belongs to. */
export function parseSharedSessionKey(
  sessionKey: string,
): { agentId: string; groupId: string; botId: string; epoch: number } | undefined {
  const match = sharedSessionPattern.exec(sessionKey);
  if (!match) return undefined;
  return {
    agentId: match[1]!,
    groupId: match[2]!,
    botId: match[3]!,
    epoch: Number(match[4]),
  };
}
