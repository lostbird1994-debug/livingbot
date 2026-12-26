import { Building2, Bot, MessageCircle, Send } from "lucide-react";
import type { ChannelId } from "../lib/local-bot-channels";

/** One glyph per channel; used on the settings cards and the chat header badges. */
export function ChannelIcon({ channel, className }: { channel: ChannelId; className?: string }) {
  const Icon =
    channel === "feishu"
      ? Send
      : channel === "wecom"
        ? Building2
        : channel === "openclaw-weixin"
          ? MessageCircle
          : Bot;
  return <Icon className={className} strokeWidth={1.8} aria-hidden="true" />;
}
