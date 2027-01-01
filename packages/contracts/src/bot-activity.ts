import { z } from "zod";

/**
 * What a busy Bot is doing right now, in the words the reader uses for it. A Bot works in
 * several places at once — its own chat, a task session, a group, a scheduled routine, a
 * hidden ticket room — and the sidebar only says "Working…", which tells nobody what it is.
 */
export const BOT_ACTIVITY_KINDS = [
  "chat",
  "routine",
  "subagent",
  "group",
  "otherChat",
  "internal",
] as const;
export type BotActivityKind = (typeof BOT_ACTIVITY_KINDS)[number];

export const BotActivitySchema = z.object({
  kind: z.enum(BOT_ACTIVITY_KINDS),
  /** The task's own short title (a routine name, a question, a helper's brief). */
  title: z.string(),
  /** Where the work reports into: the reader's own chat when it is work for this chat. */
  conversationId: z.string(),
  startedAt: z.number(),
});
export type BotActivity = z.infer<typeof BotActivitySchema>;

/** A task that has been sitting in "stopping" longer than this is no longer really working. */
export const ACTIVITY_STUCK_STOP_MS = 60_000;

type ActivityTask = {
  botId?: string;
  status?: string;
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  stopRequestedAt?: number;
  conversationId?: string;
  reportConversationId?: string;
  routine?: unknown;
  delegation?: unknown;
  dailyReview?: unknown;
  idleReview?: unknown;
  feedbackTicket?: unknown;
  upvote?: unknown;
  designReview?: unknown;
};

type ActivityConversation = {
  kind?: string;
  main?: boolean;
  helperFor?: string;
  peerInboxFor?: string;
  feedbackTicketFor?: string;
  upvoteFor?: string;
  designReviewFor?: string;
};

function isWorking(task: ActivityTask, now: number): boolean {
  if (task.status === "queued" || task.status === "running" || task.status === "waiting")
    return true;
  if (task.status === "stopping") {
    return (
      typeof task.stopRequestedAt !== "number" ||
      now - task.stopRequestedAt <= ACTIVITY_STUCK_STOP_MS
    );
  }
  return false;
}

function kindOf(task: ActivityTask, conversation: ActivityConversation | undefined): BotActivityKind {
  if (task.delegation) return "subagent";
  if (task.routine || task.dailyReview || task.idleReview) return "routine";
  if (task.feedbackTicket || task.upvote || task.designReview) return "internal";
  if (
    conversation?.helperFor ||
    conversation?.peerInboxFor ||
    conversation?.feedbackTicketFor ||
    conversation?.upvoteFor ||
    conversation?.designReviewFor
  )
    return "internal";
  if (conversation?.kind === "group") return "group";
  if (conversation?.main) return "chat";
  return "otherChat";
}

/** The activity a single task stands for, or null when it is not being worked on. */
export function botActivityOf(
  task: ActivityTask,
  conversation: ActivityConversation | undefined,
  now = Date.now(),
): BotActivity | null {
  if (!isWorking(task, now)) return null;
  return {
    kind: kindOf(task, conversation),
    title: typeof task.title === "string" ? task.title.trim().slice(0, 160) : "",
    conversationId: task.reportConversationId ?? task.conversationId ?? "",
    startedAt: task.createdAt ?? 0,
  };
}

/**
 * The one piece of work a Bot is doing that the sidebar and the chat title speak about.
 * Running work outranks queued work; ties go to the task touched most recently.
 */
export function pickBotActivity(
  tasks: readonly ActivityTask[],
  botId: string,
  lookup: (conversationId: string) => ActivityConversation | undefined,
  now = Date.now(),
): BotActivity | null {
  const rank = (task: ActivityTask) =>
    task.status === "running" || task.status === "stopping" ? 0 : 1;
  const working = tasks
    .filter((task) => task.botId === botId && isWorking(task, now))
    .sort((left, right) => rank(left) - rank(right) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
  for (const task of working) {
    const activity = botActivityOf(task, lookup(task.conversationId ?? ""), now);
    if (activity) return activity;
  }
  return null;
}
