import { createHash } from "node:crypto";

/**
 * Deterministic engine identity for a Bot answering inside a shared group.
 * Each shared group gives every participating Bot its own isolated guest agent,
 * so its workspace, memory and tool policy stay separate from the personal Bot.
 */
export function guestAgentId(groupId: string, botId: string): string {
  const digest = createHash("sha256").update(JSON.stringify([groupId, botId])).digest("hex");
  return `sg${digest.slice(0, 16)}`;
}

/** Session key for a shared-group Bot turn; epoch rotates to start a clean session. */
export function sharedSessionKey(
  groupId: string,
  botId: string,
  epoch: number,
): string {
  return `agent:${guestAgentId(groupId, botId)}:livingbot:shared:${groupId}:${botId}:e${epoch}`;
}

const sharedSessionPattern =
  /^agent:(sg[a-f0-9]{16}):livingbot:shared:([a-zA-Z0-9-]+):([a-zA-Z0-9-]+):e(\d+)$/;

/** Parse a shared-group session key back into the group and Bot it belongs to. */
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
