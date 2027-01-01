import type {
  FeedbackIntent,
  FeedbackReason,
  FeedbackSentiment,
  ThreadMessage,
} from "@livingbot/contracts";

/** What came of saving a verdict: success, or a message the feedback dialog can show in place. */
export type FeedbackSubmitResult = { ok: true } | { ok: false; error?: string };

/** Saves one quality verdict on a bot reply; `null` withdraws it. */
export type MessageFeedbackHandler = (
  message: ThreadMessage,
  sentiment: FeedbackSentiment | null,
  reasons: FeedbackReason[],
  note: string,
  /** Up votes only: plain praise (default), a reusable method, or a personal taste. */
  intent?: FeedbackIntent,
) => Promise<FeedbackSubmitResult>;
