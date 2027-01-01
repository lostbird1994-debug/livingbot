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

/** What a reader meant by an up vote; absent (or praise) is plain thanks. */
export const FEEDBACK_INTENTS = ["praise", "method", "preference"] as const;
export const FeedbackIntentSchema = z.enum(FEEDBACK_INTENTS);
export type FeedbackIntent = z.infer<typeof FeedbackIntentSchema>;

/**
 * One reader's verdict on one message; `null` withdraws it, which is how a thumbs-up is
 * taken back. The note explains a down vote, or adds a line to a "I like this" up vote.
 */
export const MessageFeedbackInputSchema = z.object({
  messageId: Id,
  sentiment: FeedbackSentimentSchema.nullable(),
  reasons: z.array(FeedbackReasonSchema).max(FEEDBACK_REASONS.length).default([]),
  note: z.string().trim().max(FEEDBACK_NOTE_MAX_LENGTH).optional(),
  intent: FeedbackIntentSchema.optional(),
});
export type MessageFeedbackInput = z.infer<typeof MessageFeedbackInputSchema>;

/** A small diagram the client renders beside a feedback-ticket result (never an image). */
export const FeedbackVizSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("compare"),
    title: z.string().max(120).optional(),
    before: z.object({ label: z.string().max(80), value: z.string().max(80) }),
    after: z.object({ label: z.string().max(80), value: z.string().max(80) }),
  }),
  z.object({
    kind: z.literal("steps"),
    title: z.string().max(120).optional(),
    steps: z.array(z.string().max(160)).min(1).max(3),
  }),
  z.object({
    kind: z.literal("checklist"),
    title: z.string().max(120).optional(),
    items: z
      .array(
        z.object({
          text: z.string().max(160),
          result: z.enum(["pass", "fail", "skip"]),
          detail: z.string().max(160).optional(),
        }),
      )
      .min(1)
      .max(10),
  }),
]);
export type FeedbackViz = z.infer<typeof FeedbackVizSchema>;

/** Structured diagram carried by a delivered feedback outcome message. */
export const FeedbackCardSchema = z.object({
  ticketId: z.string().min(1),
  viz: FeedbackVizSchema.optional(),
});
export type FeedbackCard = z.infer<typeof FeedbackCardSchema>;
