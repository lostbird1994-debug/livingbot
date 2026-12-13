import { useLingui } from "@lingui/react/macro";
import { LinkifiedText } from "@livingbot/chat-ui/web";
import { Button } from "@livingbot/ui-web";
import { Paperclip, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { ImageSize } from "../../lib/image-size";
import type { PendingSend, PendingSendAttachment } from "../../lib/pending-send";
import { measureSend } from "../../lib/performance";
import { ReplyLine } from "./chat-context";
import { MessageImage } from "./message-cards";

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
  first = false,
}: {
  send: PendingSend;
  onRetry?: (nonce: string, imageHandling?: "file") => void;
  replyAuthor?: string;
  onJumpToMessage?: (id: string) => void;
  /** Opens the chat, so it takes the same opening gap the message will have in its place. */
  first?: boolean;
}) {
  const { t } = useLingui();
  useEffect(() => {
    measureSend("bubble", send.startedAt);
  }, [send.startedAt]);
  const pictures = send.attachments.filter((attachment) =>
    attachment.mimeType.startsWith("image/"),
  );
  const others = send.attachments.filter((attachment) => !attachment.mimeType.startsWith("image/"));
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
      <div className="relative flex justify-end">
        <div className="relative w-fit min-w-0 max-w-[min(84%,calc(100%_-_8rem),39rem)] [@media(hover:none)]:max-w-[min(84%,39rem)]">
          <div
            data-testid="pending-message-bubble"
            className={`max-w-full text-chat-user-foreground${
              send.text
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
            {send.text ? <LinkifiedText>{send.text}</LinkifiedText> : null}
          </div>
          {/* The rail the landed message will carry. Reserving it here keeps the row the
              same height the moment the send is confirmed, so the bubble does not shift. */}
          <div
            aria-hidden="true"
            className="mt-2 min-h-11 [@media(hover:hover)_and_(pointer:fine)]:min-h-7"
          />
        </div>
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
