export type GroupMemberRef = {
  id: string;
  name: string;
};

export function memberName(
  members: readonly { botId: string; name: string }[] | undefined,
  botId: string | undefined,
): string | undefined {
  if (!botId || !members) return undefined;
  return members.find((member) => member.botId === botId)?.name;
}

const MENTION_PATTERN = /@([A-Za-z0-9][A-Za-z0-9_-]{0,39})/g;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasMentionToken(text: string, name: string): boolean {
  const normalized = name.trim();
  if (!normalized) return false;
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_-])@${escapeRegExp(normalized)}(?![\\p{L}\\p{N}_-])`,
    "iu",
  ).test(text);
}

export function parseMentionNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const name = match[1];
    if (name) names.add(name.toLowerCase());
  }
  return [...names];
}

export function resolveGroupTargetBotIds(input: {
  text: string;
  members: GroupMemberRef[];
  /** Bot ids from typed mention chips (non-members are ignored for wake). */
  explicitMentions?: string[];
}): string[] {
  const membersById = new Map(input.members.map((member) => [member.id, member]));
  const targetIds = new Set<string>();

  for (const mentionId of input.explicitMentions ?? []) {
    // Out-of-chat bots stay as @Name in the prompt; only members are woken here.
    if (membersById.has(mentionId)) targetIds.add(mentionId);
  }

  const names = ["everyone", ...input.members.map((member) => member.name.trim())]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  // Consume each mention once so a full name cannot also wake its prefix.
  const alternatives = names.map(escapeRegExp).join("|");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_-])@(${alternatives})(?![\\p{L}\\p{N}_-])`, "giu");
  const mentions = [...input.text.matchAll(pattern)].map((match) => match[1]!);
  const isMentioned = (name: string) => {
    const exactName = new RegExp(`^${escapeRegExp(name.trim())}$`, "iu");
    return mentions.some((mention) => exactName.test(mention));
  };

  if (isMentioned("everyone")) {
    for (const member of input.members) targetIds.add(member.id);
  } else {
    for (const member of input.members) {
      if (isMentioned(member.name)) targetIds.add(member.id);
    }
  }

  if (targetIds.size === 0 && input.members[0]) {
    targetIds.add(input.members[0].id);
  }

  return [...targetIds];
}

export function inferHandoffTargetName(prompt: string): string | undefined {
  const handoffMatch =
    /hand(?:\s+this|\s+off|\s+it)?\s+to\s+@?([A-Za-z0-9][A-Za-z0-9_-]{0,39})/i.exec(prompt) ??
    /@([A-Za-z0-9][A-Za-z0-9_-]{0,39})\s+take/i.exec(prompt);
  return handoffMatch?.[1];
}

export function inferHandoffTargetBotId(
  prompt: string,
  members: GroupMemberRef[],
): string | undefined {
  const handedTo = members.find((member) => {
    const escaped = escapeRegExp(member.name.trim());
    return escaped
      ? new RegExp(`\\bto\\s+@?${escaped}(?![\\p{L}\\p{N}_-])`, "iu").test(prompt)
      : false;
  });
  if (handedTo) return handedTo.id;
  const mentioned = members.find((member) => hasMentionToken(prompt, member.name));
  if (mentioned) return mentioned.id;
  const name = inferHandoffTargetName(prompt)?.toLowerCase();
  return name ? members.find((member) => member.name.toLowerCase() === name)?.id : undefined;
}

/** Entries a composer or API sends to name recipients: bare Bot ids or `{ kind, id }`. */
export type GroupMentionEntry = string | { kind?: string; id?: string };

/** `[Bot: name](bot:<id>)` tokens some clients store so a renamed Bot still resolves. */
const BOT_TOKEN_PATTERN = /\[Bot:\s*([^\]\n]+)\]\(bot:([A-Za-z0-9_-]+)\)/g;

/**
 * Blanks the parts of a message that look like prose but are not speech: fenced and inline
 * code, quoted lines, and `@` used as a file or folder prefix (`@src/app.ts`).
 */
function proseOnly(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split("\n")
    .map((line) => (/^\s{0,3}>/.test(line) ? "" : line))
    .join("\n")
    .replace(/@(?=[^\s@]*[\\/])/g, " ")
    .replace(/@[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8}\b/g, " ");
}

function namedMembers(
  text: string,
  members: readonly GroupMemberRef[],
): { botIds: string[]; everyone: boolean } {
  const cleaned = proseOnly(text);
  const ids = new Set<string>();
  for (const match of cleaned.matchAll(BOT_TOKEN_PATTERN)) {
    if (members.some((member) => member.id === match[2])) ids.add(match[2]!);
  }
  const names = [...new Set(members.map((member) => member.name.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  if (names.length) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}_-])@(${names.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}_-])`,
      "giu",
    );
    for (const match of cleaned.matchAll(pattern)) {
      const wanted = match[1]!.toLowerCase();
      for (const member of members) {
        if (member.name.trim().toLowerCase() === wanted) ids.add(member.id);
      }
    }
  }
  const everyone = /(?<![\p{L}\p{N}_-])@everyone(?![\p{L}\p{N}_-])/iu.test(cleaned);
  return { botIds: [...ids], everyone };
}

/**
 * Who a group message wakes: only the members it names. `@everyone` wakes every member, and a
 * message that names nobody wakes nobody — it stays in the room as chat. Non-members are ignored.
 */
export function resolveGroupTargets(input: {
  text: string;
  members: readonly GroupMemberRef[];
  mentions?: readonly GroupMentionEntry[];
}): { botIds: string[]; everyone: boolean } {
  const membersById = new Map(input.members.map((member) => [member.id, member]));
  const targetIds = new Set<string>();
  let everyone = false;
  for (const entry of input.mentions ?? []) {
    if (typeof entry === "string") {
      if (membersById.has(entry)) targetIds.add(entry);
      continue;
    }
    if (!entry) continue;
    if (entry.kind === "everyone") everyone = true;
    else if (typeof entry.id === "string" && membersById.has(entry.id)) targetIds.add(entry.id);
  }
  const named = namedMembers(input.text, input.members);
  for (const id of named.botIds) targetIds.add(id);
  if (everyone || named.everyone) {
    return { botIds: input.members.map((member) => member.id), everyone: true };
  }
  return { botIds: [...targetIds], everyone: false };
}

/**
 * Members a Bot's reply hands work to: the `@Name` it wrote in prose. Code, quotes and
 * file-like `@path` are not mentions, `@everyone` never starts a handoff from a reply, and a
 * Bot mentioning itself is not a handoff.
 */
export function replyMentions(input: {
  text: string;
  members: readonly GroupMemberRef[];
  fromBotId?: string;
}): string[] {
  return namedMembers(input.text, input.members).botIds.filter((id) => id !== input.fromBotId);
}

/** The first sentence around an `@Name`, used to trim a long reply for the Bot picking it up. */
export function excerptAroundMention(text: string, name: string, limit = 1200): string {
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (cleaned.length <= limit) return cleaned;
  const needle = `@${name}`;
  const index = cleaned.toLowerCase().lastIndexOf(needle.toLowerCase());
  const at = index >= 0 ? index : 0;
  const start = Math.max(0, cleaned.lastIndexOf("\n\n", at) + 1);
  const endBreak = cleaned.indexOf("\n\n", at);
  const end = endBreak >= 0 ? endBreak : cleaned.length;
  const slice = cleaned.slice(start, Math.min(end, start + limit)).trim();
  return slice || cleaned.slice(0, limit).trim();
}
