import * as z from "zod";
import { Id } from "./ids.js";

/** A quality verdict on a bot reply: the audit signal, never a conversation turn. */
export const FEEDBACK_SENTIMENTS = ["up", "down"] as const;
export const FeedbackSentimentSchema = z.enum(FEEDBACK_SENTIMENTS);
export type FeedbackSentiment = z.infer<typeof FeedbackSentimentSchema>;

/**
 * What a down vote may blame. These are stored codes, never display text: the audit stays
 * readable when a label is reworded or translated, and an offline reviewer can group by them.
 */
export const FEEDBACK_REASONS = [
  "misunderstood_question",
  "wrong_context",
  "vague_answer",
  "unprofessional",
  "too_slow",
  "repeated_mistake",
  "forgot",
  "other",
  // Retired codes: the panel no longer offers them, but earlier verdicts still carry them.
  "code_error",
  "code_format",
] as const;
export const FeedbackReasonSchema = z.enum(FEEDBACK_REASONS);
export type FeedbackReason = z.infer<typeof FeedbackReasonSchema>;

/** The reasons the down-vote panel offers today; retired codes stay out of this list. */
export const FEEDBACK_REASON_OPTIONS = [
  "misunderstood_question",
  "wrong_context",
  "vague_answer",
  "unprofessional",
  "too_slow",
  "repeated_mistake",
  "forgot",
  "other",
] as const;
export type FeedbackReasonOption = (typeof FEEDBACK_REASON_OPTIONS)[number];

export const FEEDBACK_NOTE_MAX_LENGTH = 2000;

/**
 * One reader's verdict on one message; `null` withdraws it, which is how a thumbs-up is
 * taken back. The note is only meaningful on a down vote.
 */
export const MessageFeedbackInputSchema = z.object({
  messageId: Id,
  sentiment: FeedbackSentimentSchema.nullable(),
  reasons: z.array(FeedbackReasonSchema).max(FEEDBACK_REASONS.length).default([]),
  note: z.string().trim().max(FEEDBACK_NOTE_MAX_LENGTH).optional(),
});
export type MessageFeedbackInput = z.infer<typeof MessageFeedbackInputSchema>;
