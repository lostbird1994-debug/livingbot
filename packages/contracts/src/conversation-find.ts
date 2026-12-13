import * as z from "zod";

export const ConversationFindFilters = z.object({
  /** One mode per tab: the whole record, files, pictures and videos, or the links replies carried. */
  mode: z.enum(["messages", "files", "media", "links"]),
  query: z.string().max(200).default(""),
  sender: z.enum(["all", "user", "bot"]).default("all"),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  before: z.number().int().nonnegative().optional(),
});
const common = {
  id: z.string(),
  messageId: z.string(),
  seq: z.number().int(),
  role: z.enum(["user", "bot"]),
  /** Which Bot spoke, so a group can put the right face on each row. */
  botId: z.string().optional(),
  senderName: z.string(),
  createdAt: z.iso.datetime(),
};
export const ConversationFindItem = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("message"), snippet: z.string() }),
  z.object({
    ...common,
    kind: z.literal("file"),
    name: z.string(),
    mimeType: z.string(),
    size: z.number().nonnegative().optional(),
    artifactId: z.string().optional(),
    path: z.string().optional(),
  }),
  z.object({
    ...common,
    kind: z.literal("link"),
    url: z.string(),
    /** The anchor text, or the address itself when the message only pasted it. */
    title: z.string(),
    host: z.string(),
  }),
]);
export type ConversationFindItem = z.infer<typeof ConversationFindItem>;
export type ConversationFindFilters = z.infer<typeof ConversationFindFilters>;
export const ConversationFindPage = z.object({
  items: z.array(ConversationFindItem),
  nextBefore: z.number().int().nonnegative().nullable(),
});
