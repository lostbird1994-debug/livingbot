import { useLingui } from "@lingui/react/macro";
import type { BotAvatarSet } from "@livingbot/contracts";
import { Button } from "@livingbot/ui-web";
import { Paperclip, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { ImageSize } from "../../lib/image-size";
import type { PendingSend, PendingSendAttachment } from "../../lib/pending-send";
import { measureSend } from "../../lib/performance";
import { useUserProfile } from "../../lib/user-profile";
import { UserAvatar } from "../../components/UserAvatar";
import { ReplyLine } from "./chat-context";
import { MessageImage } from "./message-cards";
import { UserMessageContextSources, UserMessageText } from "./user-message-body";

/** The size of a picture whose pixels were read when it was picked. */
function attachmentSize(attachment: PendingSendAttachment): ImageSize | undefined {
  return attachment.width && attachment.height
    ? { width: attachment.width, height: attachment.height }
    : undefined;
}

/** The picked file's own thumbnail, so the bubble needs no uploaded copy. */
function PendingImage({
  attachment,
  shape,
}: {
  attachment: PendingSendAttachment;
  shape: "thumb" | "tile";
}) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const created = URL.createObjectURL(attachment.file);
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [attachment.file]);
  return (
    <MessageImage
      src={url}
      name={attachment.name}
      shape={shape}
      size={attachmentSize(attachment)}
    />
  );
}

/** The same picture layout the transcript will show once the send lands. */
function PendingPictures({ attachments }: { attachments: PendingSendAttachment[] }) {
  const shown = attachments.slice(0, 4);
  const first = shown[0];
  if (!first) return null;
  if (shown.length === 1) return <PendingImage attachment={first} shape="thumb" />;
  return (
    <div className="grid w-[280px] max-w-full grid-cols-2 gap-1.5">
      {shown.map((attachment) => (
        <PendingImage key={attachment.id} attachment={attachment} shape="tile" />
      ))}
    </div>
  );
}

/**
 * Your message before the transcript has it: the same bubble it will show, with the picked
 * files already in it. A failed send stays here with its own retry, because the composer may
 * have moved on to a different draft by then.
 */
export function PendingMessage({
  send,
  onRetry,
  replyAuthor,
  onJumpToMessage,
  peerBot,
  onOpenBot,
  first = false,
}: {
  send: PendingSend;
  onRetry?: (nonce: string, imageHandling?: "file") => void;
  replyAuthor?: string;
  onJumpToMessage?: (id: string) => void;
  /** The same bot resolver the landed bubble uses, so @Bot styling matches before delivery. */
  peerBot?: (
    botId: string,
  ) => { name?: string; color: string; avatarSet?: BotAvatarSet } | undefined;
  onOpenBot?: (botId: string) => void;
  /** Opens the chat, so it takes the same opening gap the message will have in its place. */
  first?: boolean;
}) {
  const { t } = useLingui();
  const userProfile = useUserProfile();
  useEffect(() => {
    measureSend("bubble", send.startedAt);
  }, [send.startedAt]);
  const pictures = send.attachments.filter((attachment) =>
    attachment.mimeType.startsWith("image/"),
  );
  const others = send.attachments.filter((attachment) => !attachment.mimeType.startsWith("image/"));
  const contextSources = send.request.contextSources ?? [];
  const botMentions = (send.request.mentions ?? []).flatMap((entry) => {
    const botId = typeof entry === "string" ? entry : entry.kind === "bot" ? entry.id : undefined;
    const name = botId ? peerBot?.(botId)?.name?.trim() : undefined;
    return botId && name ? [{ id: botId, name }] : [];
  });
  const mentionRefs = (send.request.mentions ?? []).flatMap((entry) => {
    if (typeof entry === "string" || entry.kind === "bot" || entry.kind === "group") return [];
    const name = entry.name?.trim();
    if (!name) return [];
    return [
      {
        kind: entry.kind,
        ...(entry.id ? { id: entry.id } : {}),
        name,
        ...(entry.fileKind ? { fileKind: entry.fileKind } : {}),
        ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
      },
    ];
  });
  const hasBubble = Boolean(send.text);
  const hasBody = hasBubble || pictures.length > 0 || others.length > 0;
  return (
    <div className={`group/message relative ${first ? "" : "mt-6 md:mt-8"}`}>
      <ReplyLine
        target={send.request.target}
        author={send.replyPreview?.role === "user" ? t`You` : (replyAuthor ?? t`Bot`)}
        onJump={onJumpToMessage}
        message={{
          id: send.nonce,
          threadId: send.threadKey,
          seq: 0,
          role: "user",
          blocks: [],
          createdAt: send.createdAt,
          replyToMessageId: send.request.replyToMessageId,
          replyQuote: send.request.replyQuote,
          replyPreview: send.replyPreview,
        }}
      />
      {contextSources.length ? (
        <UserMessageContextSources sources={contextSources} className="mb-1" />
      ) : null}
      <div className="relative flex items-start justify-end gap-2.5">
        <div className="relative flex w-fit min-w-0 max-w-[min(84%,39rem)] flex-col items-end gap-2">
          {hasBody ? (
            <div
              data-testid="pending-message-bubble"
              className={`max-w-full text-chat-user-foreground${
                hasBubble
                  ? " whitespace-pre-wrap wrap-anywhere rounded-[20px] rk-bubble-user px-[18px] py-3 text-body1"
                  : ""
              }`}
              dir="auto"
            >
              {pictures.length ? (
                <div className={send.text ? "mb-2" : ""}>
                  <PendingPictures attachments={pictures} />
                </div>
              ) : null}
              {others.map((attachment) => (
                <span
                  key={attachment.id}
                  className="me-2 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-foreground/15 bg-background/60 px-2 py-1 align-middle text-sm text-foreground"
                >
                  <Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="truncate">{attachment.name}</span>
                </span>
              ))}
              {send.text ? (
                <UserMessageText
                  text={send.text}
                  mentions={botMentions}
                  mentionRefs={mentionRefs}
                  resolveBot={peerBot}
                  onOpenBot={onOpenBot}
                />
              ) : null}
            </div>
          ) : null}
          {/* The rail the landed message will carry, with the same gap, margin and height the
              landed row has (the column's gap-2 plus the rail's mt-2), so the row keeps its
              exact height the moment the send is confirmed and the transcript stays put. */}
          <div
            aria-hidden="true"
            className="relative mt-2 flex min-h-11 w-full items-center [@media(hover:hover)_and_(pointer:fine)]:min-h-7"
          />
        </div>
        {/* The same portrait the landed message carries, so the row does not gain a face a beat late. */}
        <UserAvatar profile={userProfile} size={30} className="mt-0.5" />
      </div>
      {send.status === "failed" ? (
        <div
          data-testid="pending-message-failure"
          className="mt-1.5 flex items-center justify-end gap-1.5 text-[13px]"
        >
          <span className="max-w-[min(84%,39rem)] truncate text-destructive" dir="auto">
            {send.error}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onRetry?.(send.nonce)}
            className="h-6 shrink-0 gap-1 px-2 text-[13px]"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            {t`Retry`}
          </Button>
          {send.imageConfirmation ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onRetry?.(send.nonce, "file")}
              className="h-6 shrink-0 px-2 text-[13px]"
            >
              {t`Send as file`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
