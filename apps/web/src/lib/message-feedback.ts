import type { FeedbackReason, FeedbackSentiment, ThreadMessage } from "@livingbot/contracts";

/** Saves one quality verdict on a bot reply. False means it never reached the server. */
export type MessageFeedbackHandler = (
  message: ThreadMessage,
  sentiment: FeedbackSentiment,
  reasons: FeedbackReason[],
  note: string,
) => Promise<boolean>;
