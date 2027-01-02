import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, BotActivity, Group, ThreadSnapshot } from "@livingbot/contracts";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@livingbot/ui-web";
import {
  ChevronRight,
  Download,
  Eye,
  History,
  Menu,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { DesignReviewTicketWidget } from "../../components/design-review-tickets";
import { FeedbackTicketWidget } from "../../components/feedback-tickets";
import { peerActivity, usePeerLetters } from "../../components/peer-letters";
import { SharedGroupBadge } from "../../components/SharedGroupBadge";
import {
  activityAgeLabel,
  elsewhereActivity,
  elsewhereActivityLabel,
} from "../../lib/roster-status";
import { ChannelBadges } from "./channel-badges";
import { ScheduleQuickPanel } from "./schedule-quick-panel";
import { TodoQuickPanel } from "./todo-quick-panel";

/** The chat's title bar: a bare title and its rarer actions on the page background, with no rule under it. */
export function ChatHeader({
  inGroup,
  active,
  activeGroup,
  activeSnapshot,
  panelOpen,
  todoOpen,
  scheduleOpen,
  role,
  onTodoOpenChange,
  onScheduleOpenChange,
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
  onOpenActivity,
}: {
  inGroup: boolean;
  active: Bot | undefined;
  activeGroup: Group | undefined;
  activeSnapshot: ThreadSnapshot | null;
  panelOpen: boolean;
  todoOpen: boolean;
  scheduleOpen: boolean;
  /** One line under the title saying what this chat is for (the goal home names the CEO's job). */
  role?: string;
  onTodoOpenChange: (open: boolean) => void;
  onScheduleOpenChange: (open: boolean) => void;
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
  /** Opens the place where this Bot is busy when it is working outside the open chat. */
  onOpenActivity?: (activity: BotActivity) => void;
}) {
  const { t } = useLingui();
  const peerLetters = usePeerLetters();
  // Fixed workflows (feedback handling, design review, …) share the top-right slot; one panel open at a time.
  const [openWorkflow, setOpenWorkflow] = useState<"feedback" | "design" | null>(null);
  // A feedback capsule from another Bot keeps its owner in its label while this chat is on screen.
  const contextBotName = inGroup ? activeGroup?.name : active?.name;
  // A single Bot's chat only shows that Bot's records; groups have no single owner to scope to.
  const contextBotId = !inGroup ? active?.id : undefined;
  // Like a typing indicator: what this chat is waiting on (or being asked by) right now.
  const peerStatus = inGroup
    ? activeGroup
      ? peerActivity(peerLetters, "group", activeGroup.id)
      : undefined
    : active
      ? peerActivity(peerLetters, "bot", active.id)
      : undefined;
  // Work the Bot is doing in another chat, a group, a hidden room or a scheduled task's
  // session. The chat on screen looks idle in that case, so the title says where it went.
  const elsewhere =
    !inGroup && active ? elsewhereActivity(active.activity, activeSnapshot?.threadId) : null;
  const [now, setNow] = useState(() => Date.now());
  const elsewhereKey = elsewhere
    ? `${elsewhere.kind}:${elsewhere.conversationId}:${elsewhere.startedAt}`
    : "";
  useEffect(() => {
    if (!elsewhereKey) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 20_000);
    return () => window.clearInterval(timer);
  }, [elsewhereKey]);
  const elsewhereAge = elsewhere ? activityAgeLabel(elsewhere.startedAt, now) : null;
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
            <span className="truncate">{peerStatus.text}</span>
          </span>
        ) : elsewhere ? (
          <button
            type="button"
            data-testid="bot-busy-elsewhere"
            onClick={() => onOpenActivity?.(elsewhere)}
            className="app-no-drag flex max-w-full items-center gap-1.5 rounded-md px-2 text-start text-[12.5px] leading-4 text-muted-foreground hover:text-foreground"
          >
            <span aria-hidden="true" className="relative flex size-1.5 shrink-0">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-status-working/45" />
              <span className="relative inline-flex size-1.5 rounded-full bg-status-working/75" />
            </span>
            <span role="status" aria-live="polite" className="truncate">
              {elsewhereActivityLabel(elsewhere)}
              {elsewhereAge ? ` · ${elsewhereAge}` : ""}
            </span>
            {onOpenActivity ? (
              <ChevronRight size={12} aria-hidden="true" className="shrink-0" />
            ) : null}
          </button>
        ) : role ? (
          <span
            data-testid="chat-role"
            className="max-w-full truncate px-2 text-[12.5px] leading-4 text-muted-foreground"
          >
            {role}
          </span>
        ) : null}
      </div>
      {!inGroup && active ? <ChannelBadges botId={active.id} onOpen={onOpenChannels} /> : null}
      <div className="ms-auto flex shrink-0 items-center gap-1">
        <FeedbackTicketWidget
          open={openWorkflow === "feedback"}
          onOpenChange={(next) => setOpenWorkflow(next ? "feedback" : null)}
          contextBotId={contextBotId}
          contextBotName={contextBotName}
        />
        <DesignReviewTicketWidget
          open={openWorkflow === "design"}
          onOpenChange={(next) => setOpenWorkflow(next ? "design" : null)}
          contextBotId={contextBotId}
          contextBotName={contextBotName}
        />
        {!inGroup && active ? (
          <>
            <ScheduleQuickPanel
              bot={active}
              open={scheduleOpen}
              onOpenChange={onScheduleOpenChange}
            />
            <TodoQuickPanel bot={active} open={todoOpen} onOpenChange={onTodoOpenChange} />
          </>
        ) : null}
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
            {onShowAllMessages ? (
              <DropdownMenuItem onClick={onShowAllMessages}>
                <Eye />
                <Trans>Show all messages</Trans>
              </DropdownMenuItem>
            ) : null}
            {onClearConversation ? <DropdownMenuSeparator /> : null}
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
