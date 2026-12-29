import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, Group, ThreadSnapshot } from "@livingbot/contracts";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@livingbot/ui-web";
import {
  Download,
  Eye,
  History,
  Menu,
  MessageSquare,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { FeedbackTicketWidget } from "../../components/feedback-tickets";
import { peerRosterStatus, usePeerLetters } from "../../components/peer-letters";
import { SharedGroupBadge } from "../../components/SharedGroupBadge";
import { ChannelBadges } from "./channel-badges";

/** The chat's title bar: a bare title and its rarer actions on the page background, with no rule under it. */
export function ChatHeader({
  inGroup,
  active,
  activeGroup,
  activeSnapshot,
  panelOpen,
  onOpenNavigation,
  onTogglePanel,
  onNewSession,
  onAllSessions,
  sessionCount,
  onFind,
  onExportBot,
  onClearConversation,
  onShowAllMessages,
  onOpenChannels,
}: {
  inGroup: boolean;
  active: Bot | undefined;
  activeGroup: Group | undefined;
  activeSnapshot: ThreadSnapshot | null;
  panelOpen: boolean;
  onOpenNavigation: () => void;
  onTogglePanel: () => void;
  /** Present while the chat has only its main session open and no tabs are shown. */
  onNewSession?: () => void;
  onAllSessions?: () => void;
  sessionCount?: number;
  onFind?: () => void;
  /** Packages this bot as a downloadable file. */
  onExportBot?: () => void;
  /** Opens the confirmation that clears this chat's conversation. */
  onClearConversation?: () => void;
  /** Present while this device is hiding messages that the server still holds. */
  onShowAllMessages?: () => void;
  /** Opens Bot settings → Channels when a channel badge is clicked. */
  onOpenChannels?: () => void;
}) {
  const { t } = useLingui();
  const peerLetters = usePeerLetters();
  const [feedbackPanelOpen, setFeedbackPanelOpen] = useState(false);
  // Like a typing indicator: what the Bot is waiting on right now shows under the chat title.
  const peerStatus = inGroup
    ? activeGroup
      ? peerRosterStatus(peerLetters, "group", activeGroup.id)
      : undefined
    : active
      ? peerRosterStatus(peerLetters, "bot", active.id)
      : undefined;
  return (
    <div className="app-drag relative z-10 flex items-center gap-2 px-3 py-2 md:px-[22px]">
      <Button
        variant="floating"
        size="icon-lg"
        aria-label={t`Open navigation`}
        onClick={onOpenNavigation}
        className="app-no-drag md:hidden"
      >
        <Menu strokeWidth={1.7} className="size-[19px]" />
      </Button>
      <div className="flex min-w-0 flex-col items-start">
        <Button
          variant="ghost"
          data-testid="bot-settings-trigger"
          aria-expanded={panelOpen}
          onClick={onTogglePanel}
          className="app-no-drag -ms-2 h-auto min-w-0 rounded-lg px-2 py-1 hover:bg-accent/60"
        >
          <span className="min-w-0 truncate text-[15px] font-medium text-foreground" dir="auto">
            {inGroup
              ? (activeGroup?.name ?? activeSnapshot?.groupName ?? t`Group`)
              : (active?.name ?? t`Select a bot`)}
          </span>
          {inGroup && activeGroup?.sharedGroupId ? <SharedGroupBadge /> : null}
        </Button>
        {peerStatus ? (
          <span
            role="status"
            aria-live="polite"
            data-testid="peer-status"
            className="flex max-w-full items-center gap-1.5 px-2 text-[12.5px] leading-4 text-muted-foreground"
          >
            <span aria-hidden="true" className="relative flex size-1.5 shrink-0">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary/45" />
              <span className="relative inline-flex size-1.5 rounded-full bg-primary/75" />
            </span>
            <span className="truncate">{peerStatus}</span>
          </span>
        ) : null}
      </div>
      {!inGroup && active ? <ChannelBadges botId={active.id} onOpen={onOpenChannels} /> : null}
      <div className="ms-auto flex shrink-0 items-center gap-1">
        <FeedbackTicketWidget open={feedbackPanelOpen} onOpenChange={setFeedbackPanelOpen} />
        {/* The panel owns its own collapse button; this is the way back once it is closed. */}
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label={panelOpen ? t`Hide panel` : t`Show panel`}
          aria-pressed={panelOpen}
          onClick={onTogglePanel}
          className="app-no-drag hidden rounded-full text-muted-foreground hover:text-foreground md:inline-flex"
        >
          {panelOpen ? (
            <PanelRightClose strokeWidth={1.7} className="size-[19px]" />
          ) : (
            <PanelRightOpen strokeWidth={1.7} className="size-[19px]" />
          )}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            data-testid="chat-more-button"
            aria-label={t`More`}
            render={
              <Button
                variant="ghost"
                size="icon-lg"
                className="app-no-drag rounded-full text-muted-foreground hover:text-foreground"
              />
            }
          >
            <MoreHorizontal strokeWidth={1.7} className="size-[19px]" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-44">
            {onNewSession ? (
              <DropdownMenuItem onClick={onNewSession}>
                <Plus />
                新建会话
              </DropdownMenuItem>
            ) : null}
            {onAllSessions ? (
              <DropdownMenuItem onClick={onAllSessions}>
                <History />
                全部会话
                {sessionCount ? (
                  <span className="ms-auto text-muted-foreground tabular-nums">{sessionCount}</span>
                ) : null}
              </DropdownMenuItem>
            ) : null}
            {onFind ? (
              <DropdownMenuItem onClick={onFind}>
                <Search />
                查找聊天记录
              </DropdownMenuItem>
            ) : null}
            {onExportBot ? (
              <DropdownMenuItem onClick={onExportBot}>
                <Download />
                导出此 Bot
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={() => setFeedbackPanelOpen(true)}>
              <MessageSquare />
              反馈记录
            </DropdownMenuItem>
            {onShowAllMessages ? (
              <DropdownMenuItem onClick={onShowAllMessages}>
                <Eye />
                <Trans>Show all messages</Trans>
              </DropdownMenuItem>
            ) : null}
            {onClearConversation ? (
              <DropdownMenuItem onClick={onClearConversation} className="text-destructive">
                <Trash2 />
                清空对话
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
