import { useQuery } from "@tanstack/react-query";
import { ChannelIcon } from "../../components/ChannelIcon";
import { IconTooltip } from "../../components/IconTooltip";
import {
  CHANNEL_IDS,
  CHANNEL_LABELS,
  CHANNEL_PRIVATE_ONLY,
  botChannelsApi,
  botChannelsQueryKey,
  type ChannelCard,
} from "../../lib/local-bot-channels";
import { localConnected } from "../../lib/local-workbench";

/** Tooltip and accessible name for one badge: channel name first, then its state. */
export function badgeLabel(card: ChannelCard): string {
  const name = CHANNEL_LABELS[card.channel];
  const suffix = CHANNEL_PRIVATE_ONLY.has(card.channel) ? "（仅私聊）" : "";
  if (card.status === "error") return `${name} · 异常：${card.error ?? "未知原因"}`;
  if (card.running === false) return `${name} · 离线${suffix}`;
  if (card.running === undefined) return `${name} · 已连接${suffix}`;
  return `${name} · 在线${suffix}`;
}

/** Green = online, amber = offline or unknown, red = error. Never color alone: the label says it too. */
export function badgeDotClass(card: ChannelCard): string {
  if (card.status === "error") return "bg-red-500";
  if (card.status === "connected" && card.running === true) return "bg-emerald-500";
  return "bg-amber-500";
}

/**
 * Chat header badges: a small icon per configured channel with a status dot, right after the
 * Bot's name. Only channels that are connected or need attention take space.
 */
export function ChannelBadges({ botId, onOpen }: { botId?: string; onOpen?: () => void }) {
  const enabled = Boolean(botId) && localConnected();
  const query = useQuery({
    queryKey: botChannelsQueryKey(botId ?? ""),
    queryFn: async () => (await botChannelsApi.cards(botId ?? "")).cards,
    enabled,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  if (!botId || !enabled) return null;
  const configured = new Map(
    (query.data ?? [])
      .filter((card) => card.status !== "disconnected")
      .map((card) => [card.channel, card]),
  );
  if (!configured.size) return null;
  return (
    <div
      data-testid="channel-badges"
      className="app-no-drag flex shrink-0 items-center gap-0.5"
    >
      {CHANNEL_IDS.map((channel) => {
        const card = configured.get(channel);
        if (!card) return null;
        const label = badgeLabel(card);
        return (
          <IconTooltip key={channel} label={label}>
            <button
              type="button"
              data-testid={`channel-badge-${channel}`}
              aria-label={label}
              onClick={() => onOpen?.()}
              className="relative inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ChannelIcon channel={channel} className="size-4" />
              <span
                aria-hidden="true"
                data-testid={`channel-badge-dot-${channel}`}
                className={`absolute right-0.5 bottom-0.5 size-2 rounded-full ring-2 ring-background ${badgeDotClass(card)}`}
              />
            </button>
          </IconTooltip>
        );
      })}
    </div>
  );
}
