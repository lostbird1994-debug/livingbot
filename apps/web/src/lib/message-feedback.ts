import type { FeedbackReason, FeedbackSentiment, ThreadMessage } from "@livingbot/contracts";

/** Saves one quality verdict on a bot reply; `null` withdraws it. False means it never reached the server. */
export type MessageFeedbackHandler = (
  message: ThreadMessage,
  sentiment: FeedbackSentiment | null,
  reasons: FeedbackReason[],
  note: string,
) => Promise<boolean>;
