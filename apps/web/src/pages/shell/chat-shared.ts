import { t } from "@lingui/core/macro";
import type { ThreadMessage } from "@livingbot/contracts";
import { previewMessageText as previewText } from "@livingbot/core";
import { readableMessageBlocks } from "../../lib/readable-error";

export type PendingAttachment = {
  id: string;
  threadKey: string;
  file: File;
  previewUrl?: string;
  /** Read once when the picture is picked, so its bubble is right on the first frame. */
  width?: number;
  height?: number;
};

/** Identity colour for bots the roster no longer knows about. */
export const FALLBACK_BOT_COLOR = "#85858A";

export function previewMessageText(message: ThreadMessage): string {
  return previewText(
    { ...message, blocks: readableMessageBlocks(message.blocks) },
    { photo: t`Photo`, attachment: t`Attachment`, message: t`Message` },
  );
}
