import type { ContextSourceRef, ReplyPreview, ThreadMessage } from "@livingbot/contracts";
import type { ThreadItem } from "@livingbot/core";

/** An attachment the bubble shows while its upload is still in flight. */
export type PendingSendAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /** The picked file, so the thumbnail needs no uploaded copy and a retry keeps its source. */
  file: File;
  /** The picture's own pixels, read when it was picked, so its bubble never resizes. */
  width?: number;
  height?: number;
};

/** A mention chip in the shape the send call takes it. */
export type PendingSendMention =
  | string
  | { kind: "bot" | "group" | "routine" | "connector"; id: string };

/** Everything a retry repeats, captured when the send was first attempted. */
export type PendingSendRequest = {
  target: { botId: string } | { groupId: string };
  imageHandling: "confirm" | "file";
  mentions?: PendingSendMention[];
  replyToMessageId?: string;
  replyQuote?: string;
  routineIds?: string[];
  /** 资料仓库 sources picked for this one turn; they apply only to this send. */
  contextSourceIds?: string[];
  /** Display names of those sources so the waiting bubble can show them before it lands. */
  contextSources?: ContextSourceRef[];
  /** The composer's own draft, kept with a queued message so its pencil can restore it. */
  draftText?: string;
  draftBindings?: unknown[];
};

/**
 * A message on its way to the server. It shows in the transcript before the submission
 * returns, and steps aside once the message the receipt names is in the transcript.
 */
export type PendingSend = {
  nonce: string;
  /** The chat it was sent to, after a group mention rerouted it. */
  threadKey: string;
  text: string;
  attachments: PendingSendAttachment[];
  status: "sending" | "accepted" | "failed";
  /**
   * The chat's turn was still running when this was sent, so the server keeps it in the
   * waiting queue: it is drawn in the strip above the composer, never as a sent bubble.
   */
  queueing?: boolean;
  /** Retained across retries, so newer messages do not move this bubble. */
  afterSeq?: number;
  createdAt: string;
  startedAt: number;
  /** The message the server created for this send, from its receipt. */
  messageId?: string;
  /** Why the last attempt failed, for the bubble's own line. */
  error?: string;
  imageConfirmation?: boolean;
  request: PendingSendRequest;
  /** Captured before the composer clears or the original message leaves the loaded window. */
  replyPreview?: ReplyPreview;
};

type DeliveredMessage = { id: string; role?: string; clientNonce?: string };

function deliveredBy(
  send: PendingSend,
  shown: ReadonlySet<string>,
  nonces: ReadonlySet<string>,
): boolean {
  return (send.messageId !== undefined && shown.has(send.messageId)) || nonces.has(send.nonce);
}

function userNonces(messages: readonly DeliveredMessage[]): Set<string> {
  return new Set(
    messages.flatMap((message) =>
      message.role === "user" && message.clientNonce ? [message.clientNonce] : [],
    ),
  );
}

/** The sends this chat still shows, because its transcript has not shown them yet. */
export function pendingSendsIn(
  sends: readonly PendingSend[],
  threadKey: string | undefined,
  messages: readonly DeliveredMessage[],
): PendingSend[] {
  if (!threadKey || !sends.length) return [];
  const shown = new Set(messages.map((message) => message.id));
  const nonces = userNonces(messages);
  return sends.filter((send) => send.threadKey === threadKey && !deliveredBy(send, shown, nonces));
}

/** The records the transcript now shows itself, so the shell can stop holding them. */
export function shownSends(
  sends: readonly PendingSend[],
  messages: readonly DeliveredMessage[],
): PendingSend[] {
  const shown = new Set(messages.map((message) => message.id));
  const nonces = userNonces(messages);
  return sends.filter((send) => deliveredBy(send, shown, nonces));
}

/** Insert local sends without reordering authoritative messages or splitting call cards. */
export function pendingTranscriptItems(
  items: ThreadItem<ThreadMessage>[],
  sends: readonly PendingSend[],
): (ThreadItem<ThreadMessage> | { kind: "pending"; send: PendingSend })[] {
  if (!sends.length) return items;
  const before = new Map<number, PendingSend[]>();
  for (const send of sends) {
    const index = items.findIndex((item) => {
      const message = item.kind === "message" ? item.message : item.messages[0];
      return (
        message &&
        (send.afterSeq === undefined
          ? message.createdAt > send.createdAt
          : message.seq > send.afterSeq)
      );
    });
    const position = index < 0 ? items.length : index;
    const bucket = before.get(position) ?? [];
    bucket.push(send);
    before.set(position, bucket);
  }
  const result: (ThreadItem<ThreadMessage> | { kind: "pending"; send: PendingSend })[] = [];
  for (let index = 0; index <= items.length; index++) {
    for (const send of before.get(index) ?? []) result.push({ kind: "pending", send });
    if (index < items.length) result.push(items[index]!);
  }
  return result;
}
