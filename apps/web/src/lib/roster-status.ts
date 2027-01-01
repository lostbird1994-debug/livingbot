import type { BotActivity } from "@livingbot/contracts";
import { t } from "@lingui/core/macro";

export function rosterHasUndismissedRunError(
  runErrorId: string | null | undefined,
  dismissedRunErrorIds: ReadonlySet<string>,
): boolean {
  return Boolean(runErrorId && !dismissedRunErrorIds.has(runErrorId));
}

/** Short sidebar label while a bot is queued, starting, or running. Null keeps the message preview. */
export function rosterWorkStatusLabel(status: string): string | null {
  switch (status) {
    case "queued":
      return t`Waiting in line…`;
    case "leased":
      return t`Starting…`;
    case "running":
      return t`Working…`;
    default:
      return null;
  }
}

/** What a busy Bot is doing, in the sidebar's words. Null keeps the plain "Working…" label. */
export function rosterActivityLabel(activity: BotActivity | null | undefined): string | null {
  if (!activity) return null;
  const title = activity.title.trim();
  switch (activity.kind) {
    case "routine":
      return title ? t`Scheduled task · ${title}` : t`Running a scheduled task…`;
    case "subagent":
      return title ? t`Subtask · ${title}` : t`Working on a subtask…`;
    case "group":
      return title ? t`Group chat · ${title}` : t`Working in a group chat…`;
    case "otherChat":
      return title ? t`Other chat · ${title}` : t`Working in another chat…`;
    case "internal":
      return title ? t`Internal task · ${title}` : t`Handling an internal task…`;
    default:
      return null;
  }
}

/** Compact rows keep actionable status visible in place of the message preview. */
export function compactRosterStatusLabel(status: string): string | null {
  const workStatus = rosterWorkStatusLabel(status);
  if (workStatus) return workStatus;
  switch (status) {
    case "waiting_input":
      return t`Needs an answer`;
    case "waiting_takeover":
      return t`Needs you`;
    case "failed":
      return t`Error`;
    default:
      return null;
  }
}

/**
 * The work a Bot is doing somewhere other than the chat on screen. Routine runs stay out of
 * the chat header: they are frequent and have nothing to do with the conversation open here.
 */
export function elsewhereActivity(
  activity: BotActivity | null | undefined,
  currentConversationId: string | undefined,
): BotActivity | null {
  if (!activity || activity.kind === "routine") return null;
  if (currentConversationId && activity.conversationId === currentConversationId) return null;
  return activity;
}

/** The chat header's one line naming what the Bot is busy with elsewhere. */
export function elsewhereActivityLabel(activity: BotActivity): string {
  const title = activity.title.trim();
  if (title) return t`Busy elsewhere: ${title}`;
  switch (activity.kind) {
    case "group":
      return t`Busy in a group chat…`;
    case "subagent":
      return t`Busy on a subtask elsewhere…`;
    case "internal":
      return t`Handling an internal task…`;
    default:
      return t`Busy in another chat…`;
  }
}

/** How long the work has been going, in whole minutes then hours. Null under a minute. */
export function activityAgeLabel(startedAt: number, now = Date.now()): string | null {
  const minutes = Math.floor((now - startedAt) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return null;
  if (minutes < 60) return t`${minutes} min`;
  return t`${Math.floor(minutes / 60)} h`;
}
