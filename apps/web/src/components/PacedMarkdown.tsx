import type { ChatMarkdownProps } from "@livingbot/chat-ui/web";
import { ChatMarkdown } from "@livingbot/chat-ui/web";
import { memo } from "react";
import { useRevealedText } from "../lib/use-stream-reveal";

/**
 * Markdown for reply text that may still be streaming.
 *
 * The paced reveal lives here rather than in the transcript so only this subtree
 * re-renders as characters are released; the surrounding message stays put.
 */
export const PacedMarkdown = memo(function PacedMarkdown({
  text,
  streaming = false,
  streamKey,
  renderMention,
  renderLocalFile,
}: Omit<ChatMarkdownProps, "children"> & { text: string; streamKey: string }) {
  const shown = useRevealedText(text, streaming, streamKey);
  return (
    <ChatMarkdown
      streaming={streaming || shown !== text}
      renderMention={renderMention}
      renderLocalFile={renderLocalFile}
    >
      {shown}
    </ChatMarkdown>
  );
});
