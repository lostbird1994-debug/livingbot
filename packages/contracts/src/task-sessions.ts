import * as z from "zod";
import { Id, IsoDate } from "./ids.js";

export const TaskSessionSchema = z.object({
  id: Id,
  botId: Id,
  threadId: Id,
  mainThreadId: Id,
  title: z.string(),
  modelProvider: z.string().nullable(),
  modelId: z.string().nullable(),
  thinkingLevel: z.string().nullable(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  archivedAt: IsoDate.nullable(),
  unread: z.boolean(),
  latestRunId: Id.nullable(),
  status: z.string(),
  resourceWaitReason: z.string().nullable(),
});
export type TaskSession = z.infer<typeof TaskSessionSchema>;

/** One background helper (a sub-agent child task) as the chat's task strip shows it. */
export const BackgroundTaskSchema = z.object({
  taskId: Id,
  botId: Id,
  title: z.string(),
  executor: z.string(),
  sessionKey: z.string(),
  parentTaskId: Id.optional(),
  conversationId: Id,
  executionConversationId: Id,
  status: z.string(),
  active: z.boolean(),
  stopRequestedAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  error: z.string().optional(),
});
export type BackgroundTask = z.infer<typeof BackgroundTaskSchema>;
