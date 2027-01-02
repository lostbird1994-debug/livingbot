import { Trans, useLingui } from "@lingui/react/macro";
import { ExternalLinkOpenProvider } from "@livingbot/chat-ui/web";
import type {
  AgentSkillCatalogEntry,
  Bot,
  Group,
  Me,
  SpaceMemoryConfig,
  ThreadMessage,
  VoiceStatus,
} from "@livingbot/contracts";
import { UPSTREAM_UPDATES_ENABLED } from "@livingbot/contracts";
import {
  answerableAskMessageIds,
  channelMessageSender,
  chatUserBubbleColors,
  dismissableAskMessageIds,
  foldPeerReplies,
  groupBotsForSidebar,
  isActive,
  isRunWorking,
  memberName,
} from "@livingbot/core";
import { fetchFresh, writeSaved } from "@livingbot/core/query";
import { BotAvatar, Button, GroupAvatar, toast } from "@livingbot/ui-web";
import { useIsMobile } from "@livingbot/ui-web/hooks/use-mobile";
import { useQuery } from "@tanstack/react-query";
import {
  Camera,
  FolderPlus,
  Monitor,
  Moon,
  Palette,
  Phone,
  Plug,
  Plus,
  ScrollText,
  Settings,
  Sun,
  Users,
} from "lucide-react";
import {
  Activity,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useParams } from "react-router-dom";
import { GoalFlowCard } from "../components/goal/GoalFlowCard";
import { ChatBackgroundLayer } from "../components/ChatBackgroundLayer";
import { GLOBAL_CHAT_BACKGROUND_ID } from "../lib/chat-background";
import { groupBackgroundTarget, setSettingsScope } from "../lib/layered-settings";
import { ComputerUpdateProgress } from "../components/ComputerUpdateProgress";
import { DesktopPermissionsBanner } from "../components/DesktopPermissionsBanner";
import { CallCard, CallReturnBar } from "../components/call/CallCard";
import { IncomingCall } from "../components/call/IncomingCall";
import { PageLoading } from "../components/PageLoading";
import { VoiceAssistant } from "../components/voice/VoiceAssistant";
import { webPageAvailable } from "../components/WebPagePanel";
import type { ArtifactTarget } from "../lib/artifact-open";
import { OPEN_BOARD_EVENT } from "../lib/board-presence";
import { peekBootstrapSeed } from "../lib/bootstrap";
import type { BotsSidebarDensity } from "../lib/bots-sidebar-density-pref";
import {
  getBotsSidebarDensity,
  subscribeBotsSidebarDensity,
} from "../lib/bots-sidebar-density-pref";
import { readBotsSidebarCollapsed, writeBotsSidebarCollapsed } from "../lib/bots-sidebar-pref";
import {
  getSidebarGroupOrder,
  setSidebarGroupOrder,
  subscribeSidebarGroupOrder,
} from "../lib/sidebar-group-order";
import { setCallMinimized, startCall, useCallSession } from "../lib/call-session";
import { getChatAvatarVisible, subscribeChatAvatar } from "../lib/chat-avatar-preference";
import {
  getComposerEnterToSend,
  subscribeComposerEnterToSend,
} from "../lib/composer-enter-to-send-pref";
import { computersAreUnavailable } from "../lib/computer-sandbox";
import { desktopBridge } from "../lib/desktop";
import { DocumentTabsProvider, useDocumentTabs } from "../lib/document-tabs";
import { hasOpenDialog } from "../lib/has-open-dialog";
import {
  localConnected,
  localConnection,
  localRpc,
  subscribeLocalResults,
  useLocalInventoryUpdates,
  useLocalSession,
} from "../lib/local-workbench";
import { getLinkOpenMode, subscribeOpeningPrefs } from "../lib/opening-prefs";
import { markAfterPaint, markOnce } from "../lib/performance";
import { usePreloadRecoveryState } from "../lib/preload-recovery";
import { lastChatKey, lastChatOf, queryClient, spaceQueries, spaceSeedKey } from "../lib/query";
import type { Panel } from "../lib/right-panel-state";
import { isPanelSection, rightPanelStorageKey } from "../lib/right-panel-state";
import { createSpaceRpc, selectedSpaceId, selectSpace } from "../lib/rpc";
import { markShellReady, useSpaceEpoch } from "../lib/space-switch";
import { activeThreadRuns, liveThreadRunIds } from "../lib/thread-events";
import {
  messagesAboveFloor,
  newestMessageSeq,
  readThreadHiddenThrough,
  subscribeThreadHiddenChanged,
  writeThreadHiddenThrough,
} from "../lib/thread-view-hide";
import { getToolActivityEnabled, subscribeToolActivity } from "../lib/tool-activity-preference";
import { useTurnRailPreference } from "../lib/turn-rail-preference";
import { useTurnTitleBackfill } from "../lib/turn-title-backfill";
import type { AppearancePreference } from "../lib/ui-appearance";
import {
  APPEARANCE_PREFERENCES,
  getUiAppearancePreference,
  setUiAppearance,
} from "../lib/ui-appearance";
import { useDesktopBadge } from "../lib/use-desktop-badge";
import { errorText } from "../lib/user-error";
import { HostComputerPrompt } from "./HostComputerPrompt";
import { RoutineList } from "./RoutineEditor";
import { useSettingsNavItems } from "./settings-nav";
import { ArchivedChats } from "./shell/archived-chats";
import type { AvatarDockAction } from "./shell/avatar-dock";
import { AvatarDock } from "./shell/avatar-dock";
import { AvatarStudioPopover } from "./shell/avatar-studio-popover";
import { BotPanorama } from "./shell/bot-panorama";
import { ChatContextMenu } from "./shell/chat-context-menu";
import { ChatHeader } from "./shell/chat-header";
import { FALLBACK_BOT_COLOR } from "./shell/chat-shared";
import type { CommandPaletteAction } from "./shell/command-palette";
import { BackgroundTaskBar } from "./shell/background-task-bar";
import { Composer } from "./shell/composer";
import { ComposerUsage } from "./shell/composer-usage";
import { useConversationUsage } from "./shell/use-conversation-usage";
import { ComputerOverlay } from "./shell/computer-overlay";
import { ComputerPanel } from "./shell/computer-panel";
import { ConversationFindPanel } from "./shell/conversation-find-panel";
import type { CreateBotDialogInput } from "./shell/create-bot-dialog";
import type { ImportSetupTarget } from "./shell/import-setup-card";
import { ShellDialogs, useShellDialogs } from "./shell/shell-dialogs";
import { PromptPaletteHost } from "./shell/prompt-palette";
import { openPromptPalette } from "../lib/prompt-events";
import { RemoteGroupPage, RemoteGroupSidebarSection } from "../components/remote/RemoteGroupWorkspace";
import { ProjectGoalBar } from "../components/goal/ProjectGoalBar";
import { ProjectGoalTodos } from "../components/goal/ProjectGoalTodos";
import { ProjectSidebarSection } from "../components/goal/project-sidebar-section";
import { useGoalHomeQuery, useGoalsQuery } from "../lib/local-goals";
import { AppOverlays, SettingsOverlays } from "./shell/shell-overlays";
import { GroupApprovalPrompt } from "../components/remote/GroupApprovalPrompt";
import { cycleBotId, useShellShortcuts } from "./shell/shell-shortcuts";
import { focusSidebarSearch, ShellSidebar } from "./shell/shell-sidebar";
import { ShellSidePanel } from "./shell/side-panel";
import { BotsSidebarLayout } from "./shell/sidebar-layout";
import { SidebarRoster } from "./shell/sidebar-roster";
import {
  commitSpaceRename,
  countUnreadChats,
  sidebarGroupOrderKey,
  sidebarGroupsForSpaces,
} from "./shell/space-sidebar";
import { TaskConversationPanels } from "./shell/task-conversation-panels";
import { TaskTabs, useBotTaskTabs } from "./shell/task-tabs";
import { Transcript } from "./shell/transcript";
import { useBrowserNotifications } from "./shell/use-browser-notifications";
import { useChatRead } from "./shell/use-chat-read";
import { useComposerActions } from "./shell/use-composer-actions";
import { useConversationBoard } from "./shell/use-conversation-board";
import { useComposerMentions } from "./shell/use-composer-mentions";
import { useComputerControls, useComputerState } from "./shell/use-computer";
import { useMessageJump } from "./shell/use-message-jump";
import { useMobileSidebar } from "./shell/use-mobile-sidebar";
import { useReadAloud } from "./shell/use-read-aloud";
import { useRightPanel, useRightPanelRestore } from "./shell/use-right-panel";
import { useRoutineEditor } from "./shell/use-routine-editor";
import { useShellNavigation } from "./shell/use-shell-navigation";
import { useSidebarExpansion } from "./shell/use-sidebar-expansion";
import { useSidebarSearch } from "./shell/use-sidebar-search";
import { useRosterDrop, useSpaceBootstrap, useSpaceRoster } from "./shell/use-space-roster";
import { useOpenSpaceChat } from "./shell/use-space-switch";
import { useThreadState } from "./shell/use-thread-state";
import { useThreadSync } from "./shell/use-thread-sync";
import { WorkspaceModules } from "./shell/workspace-modules";
import type { WorkspaceView } from "./shell/workspace-navigation";
import { WorkspaceRail, workspaceView } from "./shell/workspace-navigation";
import { UserProfileDialog } from "../components/UserProfileDialog";
import { useUserProfile } from "../lib/user-profile";
import type { SettingsSection } from "./shell-overlay";

const NO_AGENT_SKILLS: AgentSkillCatalogEntry[] = [];
const NO_PROVIDERS: string[] = [];
const NO_SIDEBAR_GROUP_ORDER: readonly string[] = [];

/** A file opened on the shelf gets room for a page, and leaves its list usable beside it. */
const FILES_PANEL_WIDTH = 640;
const FILES_PANEL_WIDTH_KEY = "livingbot:right-panel-width:files";
const FILES_LIST_MIN_WIDTH = 360;

export function ShellPage() {
  // A new key per space switch, so nothing from the previous space survives it.
  const spaceEpoch = useSpaceEpoch();
  return <SpaceShell key={spaceEpoch} />;
}

function SpaceShell() {
  const { t } = useLingui();
  const { botId, groupId, remoteGroupId } = useParams();
  const { pathname } = useLocation();
  const [shellSpaceId] = useState(selectedSpaceId);
  const [rpc] = useState(() => createSpaceRpc(shellSpaceId));
  const session = useLocalSession();
  const userId = session.data?.user.id;
  // Held from the first render, so Cmd/Ctrl+N works before the sidebar has data.
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  // A revisited space, or the shell reopened from another page, starts from what it showed
  // last time while its fresh bootstrap loads.
  const [{ seed, startChat }] = useState(() => {
    const primed = peekBootstrapSeed(botId);
    if (primed) return { seed: primed, startChat: undefined };
    const cached = queryClient.getQueryData(spaceSeedKey(userId ?? null, shellSpaceId));
    const lastChat = queryClient.getQueryData(lastChatKey(userId ?? null, shellSpaceId));
    return { seed: cached, startChat: botId || groupId ? undefined : lastChatOf(cached, lastChat) };
  });
  const [settingsBusy, setSettingsBusy] = useState(false);
  const {
    navigate,
    navigationRevision,
    overlayRevision,
    alive,
    searchParams,
    setSearchParams,
    searchParamsRef,
    redirectKeepingOverlay,
    overlay,
    setOverlay,
  } = useShellNavigation(settingsBusy);
  const view = pathname.startsWith("/app/artifacts")
    ? "deliveries"
    : pathname.startsWith("/app/insights")
      ? "insights"
      : pathname.startsWith("/app/goals")
        ? "goals"
        : remoteGroupId
          ? null
          : (workspaceView(searchParams.get("view")) ?? (!botId && !groupId ? "bots" : null));
  const settingsOpen = overlay?.kind === "settings";
  // /app/goals is the goal home: the CEO's own chat, not a separate workspace page.
  const goalHomeRoute = pathname === "/app/goals" || pathname === "/app/goals/";
  // Remembers the chat the rail's "会话" entry goes back to after a workspace page took the area.
  const lastChatPath = useRef<string | null>(null);
  if (view === null && (botId || groupId)) {
    lastChatPath.current = groupId ? `/app/g/${groupId}` : `/app/${botId}`;
  }
  function openWorkspace(next: WorkspaceView) {
    if (settingsBusy) return;
    setOverlay(null);
    if (next === "insights") navigate({ pathname: "/app/insights", search: "" });
    else if (next === "goals") navigate({ pathname: "/app/goals", search: "" });
    else navigate({ pathname: "/app", search: `?view=${next}` });
  }
  useEffect(() => {
    if (
      localConnected() &&
      overlay?.kind === "settings" &&
      ["connections", "vault", "space-vault"].includes(overlay.section)
    ) {
      navigate({ pathname: "/app", search: "?view=abilities" }, { replace: true });
    }
  }, [overlay, navigate]);
  const queries = spaceQueries(userId ?? null, shellSpaceId);
  const roster = useSpaceRoster({ rpc, seed, botId, groupId, navigate, redirectKeepingOverlay });
  const {
    groups,
    setGroups,
    bots,
    setBots,
    botsRef,
    botSections,
    spaces,
    setSpaces,
    archivedBots,
    archivedGroups,
    initialBotsLoaded,
    initialLoadFailed,
    bootstrapMe,
    setBootstrapMe,
    refreshBots,
  } = roster;
  const goalHome = useGoalHomeQuery().data;
  // The goal home stays under the Goals rail entry while showing the CEO's chat.
  const goalHomeBot = goalHomeRoute ? bots.find((bot) => bot.id === goalHome?.botId) : undefined;
  const goalHomeOpen = Boolean(goalHomeBot);
  const workspaceOpen = view !== null && !goalHomeOpen;
  function openChat() {
    if (settingsBusy) return;
    setOverlay(null);
    const last = lastChatPath.current;
    if (last) {
      navigate(last);
      return;
    }
    const cached = lastChatOf(
      queryClient.getQueryData(spaceSeedKey(userId ?? null, shellSpaceId)),
      queryClient.getQueryData(lastChatKey(userId ?? null, shellSpaceId)),
    );
    if (cached) {
      navigate(cached.groupId ? `/app/g/${cached.groupId}` : `/app/${cached.botId}`);
      return;
    }
    if (bots[0]) navigate(`/app/${bots[0].id}`);
    else if (groups[0]) navigate(`/app/g/${groups[0].id}`);
  }
  // Model defaults live in the kernel config, so a shell that opened while the kernel was
  // still booting fills them in once the backend reports the kernel is ready.
  const refreshModelDefaults = useCallback(async () => {
    if (!localConnected()) return;
    try {
      const defaults = (await localRpc("modelDefaults")) as Partial<
        Pick<Me, "needsModel" | "defaultProvider" | "defaultModel">
      > | null;
      if (defaults)
        setBootstrapMe((current) => (current ? { ...current, ...defaults } : current));
    } catch {
      // The next kernel.ready event or a later bootstrap retries.
    }
  }, [setBootstrapMe]);
  useLocalInventoryUpdates(
    async (types) => {
      const reset = types.has("journal.reset");
      const reads: Promise<unknown>[] = [];
      if (
        reset ||
        ["previews.ready", "kernel.ready", "tasks.changed", "bots.changed", "botSections.changed", "conversations.changed"].some(
          (type) => types.has(type),
        )
      )
        reads.push(refreshBots());
      if (reset || types.has("tasks.changed"))
        reads.push(queryClient.invalidateQueries({ queryKey: queries.runs.list.key() }));
      if (reset || types.has("artifacts.changed"))
        reads.push(queryClient.invalidateQueries({ queryKey: queries.artifacts.listSpace.key() }));
      if (reset || types.has("routines.changed") || types.has("kernel.ready"))
        reads.push(queryClient.invalidateQueries({ queryKey: queries.routines.list.key() }));
      if (reset || types.has("kernel.ready")) reads.push(refreshModelDefaults());
      await Promise.all(reads);
    },
    [
      "tasks.changed",
      "bots.changed",
      "botSections.changed",
      "conversations.changed",
      "artifacts.changed",
      "routines.changed",
      "notifications.changed",
      "kernel.ready",
      "previews.ready",
    ],
  );
  useEffect(() => subscribeLocalResults(navigate), [navigate]);
  const { collapsedSidebarSections, toggleSidebarSection } = useSidebarExpansion(userId);
  const [botsSidebarCollapsed, setBotsSidebarCollapsed] = useState(false);
  useEffect(() => {
    setBotsSidebarCollapsed(readBotsSidebarCollapsed(userId));
  }, [userId]);
  const search = useSidebarSearch({ rpc, navigate });
  const thread = useThreadState();
  const { snapshot } = thread;
  const showToolActivity = useSyncExternalStore(
    subscribeToolActivity,
    getToolActivityEnabled,
    () => true,
  );
  const botsSidebarDensity = useSyncExternalStore<BotsSidebarDensity>(
    subscribeBotsSidebarDensity,
    getBotsSidebarDensity,
    () => "comfortable",
  );
  const sidebarGroupOrder = useSyncExternalStore(
    subscribeSidebarGroupOrder,
    getSidebarGroupOrder,
    () => NO_SIDEBAR_GROUP_ORDER,
  );
  const enterToSend = useSyncExternalStore(
    subscribeComposerEnterToSend,
    getComposerEnterToSend,
    () => false,
  );
  const rightPanel = useRightPanel({ searchParams, setSearchParams });
  const { panel, setPanel } = rightPanel;
  const [findOpen, setFindOpen] = useState(false);
  const [panelFullscreen, setPanelFullscreen] = useState(false);
  // Closing the panel also leaves full screen, so reopening starts as a normal column.
  useEffect(() => {
    if (!panel) setPanelFullscreen(false);
  }, [panel]);
  const lastPanelTab = useRef<Panel>("home");
  // Reopening the panel returns to the tab the person left it on.
  if (panel === "home" || isPanelSection(panel)) lastPanelTab.current = panel;
  const [peerConversation, setPeerConversation] = usePreloadRecoveryState<{
    peerBotId: string;
    peerBotName: string;
  } | null>("peerConversation", null);
  const agentSkillsQuery = useQuery(queries.agentSkills.list.queryOptions());
  const agentSkills = agentSkillsQuery.data ?? NO_AGENT_SKILLS;
  const setAgentSkills = useCallback(
    (skills: AgentSkillCatalogEntry[]) =>
      void writeSaved(queryClient, queries.agentSkills.list.queryKey(), () => skills),
    [queries],
  );
  const refreshAgentSkills = useCallback(() => {
    if (localConnected()) {
      void localRpc("agentSkills.methods").then((methods) => {
        setAgentSkills(methods as AgentSkillCatalogEntry[]);
      }).catch(() => { /* Keep the last saved list while reconnecting. */ });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: queries.agentSkills.list.queryKey() });
  }, [queries, setAgentSkills]);
  const [teachBusy, setTeachBusy] = useState(false);
  const messagingStatus = useQuery({
    ...queries.messaging.status.queryOptions(),
    enabled: Boolean(session.data?.user),
  }).data;
  const messagingSurfaceEnabled = messagingStatus?.enabled ?? false;
  const messagingProviders = messagingStatus?.providers ?? NO_PROVIDERS;
  const memoryConfigQuery = useQuery(queries.memory.providerConfig.queryOptions());
  // Undefined while it first loads; null when the space has none or it could not be read.
  const memoryProviderConfig: SpaceMemoryConfig | null | undefined =
    memoryConfigQuery.data !== undefined
      ? memoryConfigQuery.data
      : memoryConfigQuery.isError
        ? null
        : undefined;
  const call = useCallSession();
  const [avatarStudioOpen, setAvatarStudioOpen] = useState(false);
  const [todoOpen, setTodoOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  // One header popover at a time: opening either closes the other.
  const changeTodoOpen = useCallback((open: boolean) => {
    setTodoOpen(open);
    if (open) setScheduleOpen(false);
  }, []);
  const changeScheduleOpen = useCallback((open: boolean) => {
    setScheduleOpen(open);
    if (open) setTodoOpen(false);
  }, []);
  const userProfile = useUserProfile();
  const [userProfileOpen, setUserProfileOpen] = useState(false);
  const localUser = localConnected();
  /** Calls a bot: the LivingBot call card on the full-duplex engine (qwen-audio
   *  realtime model behind it). Without a usable voice setup it opens settings. */
  const callBot = (bot: Bot) => {
    if (!bootstrapMe?.phoneCallsEnabled) return;
    if (!voiceStatus?.ready) {
      openSettings("voice");
      return;
    }
    startCall({
      botId: bot.id,
      botName: bot.name,
      botColor: bot.color,
      botAvatarSet: bot.avatarSet,
      realtime: true,
    });
  };
  const voiceStatus: VoiceStatus | null =
    useQuery(queries.voice.status.queryOptions()).data ?? null;
  const { mobileSidebarOpen, setMobileSidebarOpen, swipeHandlers } = useMobileSidebar();
  const isMobileSidebar = useIsMobile();
  const miniSidebar = botsSidebarCollapsed && !isMobileSidebar;
  // Desktop workspace pages take the whole area beside the rail; the mobile drawer still opens for navigation.
  // The goal home is a chat inside the Goals destination, so it keeps the sidebar.
  const sidebarVisible = !(workspaceOpen && !goalHomeRoute && !isMobileSidebar);
  const [botMenu, setBotMenu] = useState<{ kind: "bot" | "group"; id: string } | null>(null);
  const closeBotMenu = useCallback(() => setBotMenu(null), []);
  const currentSpaceId = selectedSpaceId() ?? bootstrapMe?.spaceId ?? null;
  // null: settings follow the space the app is showing.
  const settingsSpaceId = overlay?.kind === "settings" ? overlay.spaceId : null;
  const settingsSpace =
    spaces.find((space) => space.id === (settingsSpaceId ?? currentSpaceId)) ?? null;
  // Never fall back to another space's settings when the edited space goes away.
  const settingsSpaceGone = initialBotsLoaded && settingsSpaceId !== null && !settingsSpace;
  useEffect(() => {
    if (settingsSpaceGone) setOverlay(null);
  }, [settingsSpaceGone]);
  // The app menu owns Cmd+, because macOS takes it before the page sees a keydown.
  const openSettingsRef = useRef(openSettings);
  openSettingsRef.current = openSettings;
  useEffect(() => desktopBridge()?.settings?.onOpen(() => openSettingsRef.current("general")), []);

  const inGroup = Boolean(groupId);
  const chatPanelOpen = inGroup
    ? panel === "group-settings" || panel === "document"
    : panel === "computer" ||
      panel === "routines" ||
      panel === "routine" ||
      panel === "home" ||
      panel === "document" ||
      panel === "board";
  // Until the route names the chat reopened from cache, that chat stands in for it.
  const routeChat = botId || groupId ? undefined : startChat;
  const active = goalHomeOpen
    ? goalHomeBot
    : view !== null || inGroup || remoteGroupId || routeChat?.groupId
      ? undefined
      : (bots.find((b) => b.id === (botId ?? routeChat?.botId)) ?? bots[0]);
  // Header popovers belong to one Bot's chat; switching chats leaves them closed.
  useEffect(() => {
    setTodoOpen(false);
    setScheduleOpen(false);
  }, [active?.id]);
  const selectBot = useCallback(
    (id: string) => {
      setMobileSidebarOpen(false);
      navigate(`/app/${id}`);
    },
    [navigate, setMobileSidebarOpen],
  );
  const userBubble = useMemo(
    () => (active ? chatUserBubbleColors(active.color, active.id) : undefined),
    [active?.color, active?.id],
  );
  const activeBotForDesktop = active?.id;
  const fallbackBotForDesktop = active ? undefined : bots[0]?.id;
  useEffect(() => {
    if (!activeBotForDesktop) return;
    void (async () => {
      const connection = await localConnection();
      if (!connection) return;
      await fetch(`${connection.origin}/api/desktop/active-bot`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${connection.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ botId: activeBotForDesktop }),
      }).catch(() => {});
    })();
  }, [activeBotForDesktop]);
  // On overview views there is no open Bot yet; keep the last one, or seed the first Bot once.
  useEffect(() => {
    if (activeBotForDesktop || !fallbackBotForDesktop) return;
    void (async () => {
      const connection = await localConnection();
      if (!connection) return;
      const headers = { authorization: `Bearer ${connection.token}` };
      const saved = await fetch(`${connection.origin}/api/desktop/active-bot`, { headers })
        .then((response) => response.json())
        .catch(() => null);
      if (saved?.botId) return;
      await fetch(`${connection.origin}/api/desktop/active-bot`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ botId: fallbackBotForDesktop }),
      }).catch(() => {});
    })();
  }, [activeBotForDesktop, fallbackBotForDesktop]);
  const activeGroup = groups.find((group) => group.id === groupId);
  // The chat on screen decides which Bot and group layer applies to layered chat settings.
  useEffect(() => {
    if (inGroup || workspaceOpen || remoteGroupId) {
      setSettingsScope({});
      return;
    }
    setSettingsScope({ botId: active?.id, spaceId: active?.spaceId });
  }, [inGroup, view, remoteGroupId, active?.id, active?.spaceId]);
  const activeBotId = useRef<string | undefined>(inGroup ? undefined : active?.id);
  activeBotId.current = inGroup ? undefined : active?.id;
  const activeGroupId = useRef<string | undefined>(groupId);
  activeGroupId.current = groupId;
  const computerState = useComputerState({ rpc, panel, activeId: active?.id, activeBotId });
  const { computer, computerOpen, setComputerOpen, booting, commitComputer } = computerState;
  const cycleBots = useMemo(
    () => groupBotsForSidebar(bots, botSections).flatMap((group) => group.bots),
    [bots, botSections],
  );
  const dialogs = useShellDialogs();
  useShellShortcuts({
    run: (shortcut) => {
      if (shortcut.type === "prompts") {
        openPromptPalette();
        return true;
      }
      if (settingsBusy) return true;
      switch (shortcut.type) {
        case "command-menu":
          dialogs.setCommandPaletteOpen((open) => !open);
          return true;
        case "new":
          setCreateMenuOpen(true);
          return true;
        case "back":
        case "forward":
          void navigate(shortcut.type === "back" ? -1 : 1);
          return true;
      }
      // The full-screen computer covers the sidebar and takes the keyboard.
      if (computerOpen) return false;
      if (shortcut.type === "toggle-sidebar") {
        if (isMobileSidebar) setMobileSidebarOpen((open) => !open);
        else setBotsSidebarCollapsedPref(!botsSidebarCollapsed);
        return true;
      }
      if (shortcut.type === "search") {
        if (isMobileSidebar) setMobileSidebarOpen(true);
        else if (botsSidebarCollapsed) setBotsSidebarCollapsedPref(false);
        focusSidebarSearch();
        return true;
      }
      if (shortcut.type === "todos") {
        if (hasOpenDialog(document, true)) return true;
        if (active && !inGroup) {
          setScheduleOpen(false);
          setTodoOpen((open) => !open);
        }
        return true;
      }
      // The command menu picks its own Cmd/Ctrl+1–9 from what it lists.
      if (hasOpenDialog(document, true)) return false;
      const botId =
        shortcut.type === "bot"
          ? cycleBots[shortcut.index]?.id
          : cycleBotId(cycleBots, active?.id, shortcut.type === "next-bot" ? 1 : -1);
      if (!botId) return false;
      selectBot(botId);
      return true;
    },
    onTyping: () => {
      if (computerOpen || hasOpenDialog(document, true)) return;
      document
        .querySelector<HTMLTextAreaElement>('textarea[name="chat-message"]:not(:disabled)')
        ?.focus();
    },
  });
  useSpaceBootstrap({
    rpc,
    roster,
    thread,
    commitComputer,
    userId,
    shellSpaceId,
    seed,
    startChat,
    botId,
    groupId,
    chat: groupId ? { groupId } : active ? { botId: active.id } : undefined,
    navigate,
    redirectKeepingOverlay,
  });
  const { notifyBrowserForEvent, flushPendingBrowserNotifications } =
    useBrowserNotifications(botsRef);
  const { speakingMessageId, speakMessage } = useReadAloud({
    active,
    snapshot,
    callBotId: call?.botId,
    activeBotId,
  });
  const read = useChatRead({ rpc, active, groupId, activeGroup, setBots, setGroups });
  const {
    refreshThread,
    refreshGroupThread,
    refreshThreadRef,
    refreshGroupThreadRef,
    refreshActiveThread,
    loadOlder,
    loadingOlder,
    terminalRunReceipts,
  } = useThreadSync({
    rpc,
    queries,
    thread,
    computerState,
    seed,
    active,
    inGroup,
    groupId,
    activeGroup,
    activeBotId,
    activeGroupId,
    botsRef,
    searchParamsRef,
    refreshBots,
    notifyBrowserForEvent,
    markBotReadIfVisible: read.markBotReadIfVisible,
    markGroupReadOnReply: read.markGroupReadOnReply,
  });
  const {
    editorProps: routineEditorProps,
    deleteDialogProps: deleteRoutineDialogProps,
    editingRoutine,
    restoreRoutine,
    editRoutine,
    startRoutine,
    toggleRoutine,
    resetRoutineTarget,
    leaveRoutine,
    addSkillRoutine,
  } = useRoutineEditor({
    rpc,
    active,
    activeBotId,
    timezone: bootstrapMe?.timezone,
    setBots,
    refreshThread,
    setPanel,
    messageProviders: messagingProviders,
  });
  // Until this visit's read lands, a bot shows the routines and skills it had last time.
  const activeRoutines =
    inGroup || !active
      ? []
      : thread.routinesBotId === active.id
        ? thread.routines
        : (queryClient.getQueryData(
            queries.routines.list.queryKey({ input: { botId: active.id } }),
          ) ?? []);
  const activeTaughtSkills = !active
    ? []
    : thread.taughtSkillsBotId === active.id
      ? thread.taughtSkills
      : (queryClient.getQueryData(queries.skills.list.queryKey({ input: { botId: active.id } })) ??
        []);
  const recordingSkill = activeTaughtSkills.find((skill) => skill.status === "recording") ?? null;

  const goalsQuery = useGoalsQuery();
  const goalSummaries = goalsQuery.data ?? [];
  // The goal home is the CEO's own private chat: an empty one introduces how goal mode runs.
  const isGoalHome = !inGroup && Boolean(active && goalHome?.botId === active.id);
  const activeGoal = groupId
    ? goalSummaries.find((summary) => summary.goal.conversationId === groupId)
    : undefined;
  const sidebarSpaces = useMemo(() => {
    const goalConversationIds = new Set(
      goalSummaries.map((summary) => summary.goal.conversationId),
    );
    // Project groups live in the 「项目」 partition, never in the ordinary chat roster.
    function hideGoalGroups<T extends { id: string }>(list: T[]): T[] {
      return list.filter((group) => !goalConversationIds.has(group.id));
    }
    const withLive = (space: (typeof spaces)[number]) =>
      space.id === bootstrapMe?.spaceId
        ? { ...space, bots, groups: hideGoalGroups(groups), botSections: [] }
        : { ...space, groups: hideGoalGroups(space.groups), botSections: [] };
    const list =
      spaces.length > 0
        ? spaces.map(withLive)
        : bootstrapMe
          ? [
              {
                id: bootstrapMe.spaceId,
                name: "未分组",
                isDefault: true,
                hasContent: true,
                canRename: false,
                canDelete: false,
                bots,
                groups: hideGoalGroups(groups),
                botSections: [],
              },
            ]
          : [];
    // The built-in space is the ungrouped bucket, not a named group.
    return list.map((space) => ({
      ...space,
      name: space.id === "local" ? "未分组" : space.name,
    }));
  }, [bootstrapMe, bots, groups, spaces, goalSummaries]);
  const sidebarGroups = useMemo(
    () =>
      sidebarGroupsForSpaces(
        sidebarSpaces,
        miniSidebar ? "" : search.query,
        { pinned: t`Pinned`, unassigned: t`Unassigned` },
        sidebarGroupOrder,
      ),
    [sidebarSpaces, search.query, miniSidebar, t, sidebarGroupOrder],
  );
  const reorderSidebarGroup = useCallback(
    (sourceKey: string, targetKey: string, position: "before" | "after") => {
      if (sourceKey === targetKey || sourceKey === "pinned") return;
      const keys = sidebarGroups
        .map((group) => sidebarGroupOrderKey(group))
        .filter((key) => key !== "pinned");
      if (!keys.includes(sourceKey) || !keys.includes(targetKey)) return;
      const next = keys.filter((key) => key !== sourceKey);
      const targetIndex = next.indexOf(targetKey);
      next.splice(position === "before" ? targetIndex : targetIndex + 1, 0, sourceKey);
      const trailing = sidebarGroupOrder.filter((key) => !next.includes(key));
      setSidebarGroupOrder([...next, ...trailing]);
    },
    [sidebarGroups, sidebarGroupOrder],
  );
  // The Dock badge ignores the roster search box: a filter must not hide unread chats.
  const unreadChatCount = useMemo(
    () => countUnreadChats(sidebarGroupsForSpaces(sidebarSpaces, "")),
    [sidebarSpaces],
  );
  useDesktopBadge(userId ? unreadChatCount : 0);
  const openSpaceChat = useOpenSpaceChat({
    bootstrapSpaceId: bootstrapMe?.spaceId,
    userId,
    navigate,
    navigationRevision,
    overlayRevision,
    closeMobileSidebar: () => setMobileSidebarOpen(false),
  });

  const taskTabs = useBotTaskTabs(
    inGroup ? undefined : active,
    rpc,
    `${shellSpaceId}:${userId ?? ""}`,
    searchParamsRef.current.get("task"),
  );
  const selectedTask = taskTabs.enabled ? taskTabs.selected : null;
  const documentTabs = useDocumentTabs(
    `${shellSpaceId}:${userId ?? ""}:${groupId ?? active?.id ?? ""}`,
  );
  // Open files sit beside the conversation, so switching sessions leaves them alone.
  const openDocument = useCallback(
    (document: Parameters<typeof documentTabs.open>[0]) => {
      documentTabs.open(document);
      setPanel("document");
    },
    [documentTabs.open, setPanel],
  );
  // A document tab can disappear without a click (scope change, refresh); never leave it blank.
  useEffect(() => {
    if (panel !== "document" || documentTabs.selected) return;
    // The shelf's panel has no home tab, so it closes rather than showing an empty one.
    setPanel(view === "deliveries" || !active ? null : "home");
  }, [panel, documentTabs.selected, view, active, setPanel]);
  // Closing a file's tab hands the panel back to the tab it came from.
  const closeDocumentTab = useCallback(
    (id: string) => {
      const last = documentTabs.opened.length <= 1;
      documentTabs.close(id);
      if (!last) return;
      if (view === "deliveries") {
        setPanel(null);
        // The open file is in the address, so the last tab closing returns to the list.
        navigate("/app/artifacts", { replace: true });
        return;
      }
      setPanel("home");
    },
    [documentTabs.close, documentTabs.opened.length, setPanel, view, navigate],
  );
  const selectDocumentTab = useCallback(
    (id: string) => {
      documentTabs.select(id);
      setPanel("document");
    },
    [documentTabs.select, setPanel],
  );
  // A link the person chose to read inside the app opens beside the chat, address and all.
  const [webPage, setWebPage] = useState<string | null>(null);
  const linkOpenMode = useSyncExternalStore(subscribeOpeningPrefs, getLinkOpenMode);
  // The panel shows the address, so there nothing asks before opening; a browser tab cannot.
  const opensLinksBeside = linkOpenMode === "in-app" && webPageAvailable();
  const openReplyLink = useCallback(
    (url: string) => {
      if (opensLinksBeside) {
        setWebPage(url);
        setPanel("web");
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
    },
    [opensLinksBeside, setPanel],
  );
  const closeWebPage = useCallback(() => {
    setWebPage(null);
    setPanel("home");
  }, [setPanel]);
  const activeSnapshot = inGroup
    ? snapshot?.groupId === groupId
      ? snapshot
      : null
    : snapshot?.botId === active?.id
      ? snapshot
      : null;
  // The dashboard lives on a private chat's kernel session; groups and overview pages have none.
  const boardConversationId =
    !inGroup && active && view === null
      ? (activeSnapshot?.threadId ?? active.threadId ?? null)
      : null;
  const board = useConversationBoard(boardConversationId);
  const boardWidgetCounts = useRef(new Map<string, number>());
  const boardAutoOpened = useRef(new Set<string>());
  const boardPresentationApplied = useRef<string | null>(null);
  // First time a widget lands on a chat's board, bring the board tab forward. Only once.
  useEffect(() => {
    const snap = board.snapshot;
    if (!boardConversationId || !snap) return;
    const count = snap.widgets.length;
    const previous = boardWidgetCounts.current.get(boardConversationId);
    boardWidgetCounts.current.set(boardConversationId, count);
    if (previous === undefined || previous >= count) return;
    if (previous === 0 && count > 0 && !boardAutoOpened.current.has(boardConversationId)) {
      boardAutoOpened.current.add(boardConversationId);
      setPanel("board");
    }
  }, [boardConversationId, board.snapshot, setPanel]);
  // A saved `expanded` default opens the panel full screen; local toggles stay local until saved.
  useEffect(() => {
    if (panel !== "board") {
      if (!panel) boardPresentationApplied.current = null;
      return;
    }
    const snap = board.snapshot;
    if (!boardConversationId || !snap) return;
    if (boardPresentationApplied.current === boardConversationId) return;
    boardPresentationApplied.current = boardConversationId;
    setPanelFullscreen(snap.presentation === "expanded");
  }, [panel, boardConversationId, board.snapshot]);
  useEffect(() => {
    const handleOpenBoard = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string }>).detail;
      if (!boardConversationId || detail?.conversationId !== boardConversationId) return;
      setPanel("board");
    };
    window.addEventListener(OPEN_BOARD_EVENT, handleOpenBoard);
    return () => window.removeEventListener(OPEN_BOARD_EVENT, handleOpenBoard);
  }, [boardConversationId, setPanel]);
  // The composer's web-search pill and context-source button belong to the open conversation.
  // The bot or group already carries its thread id, so they stay in place while the next chat's
  // snapshot is still loading instead of showing up a beat after the switch.
  const composerThreadId = inGroup
    ? (activeSnapshot?.threadId ?? activeGroup?.threadId)
    : (activeSnapshot?.threadId ?? active?.threadId);
  // The next chat's messages are a round trip away. Leave the conversation already on screen
  // until they arrive, so switching reads as one swap instead of blanking the pane and refilling it.
  const previousSnapshot =
    activeSnapshot === null &&
    snapshot !== null &&
    (inGroup ? snapshot.groupId !== undefined : snapshot.groupId === undefined)
      ? snapshot
      : null;
  const shownSnapshot = activeSnapshot ?? previousSnapshot;
  // A floor this device folded away. It only decides what paints, so the messages it hides are
  // still on the server and still count as history for the bot.
  const [hidden, setHidden] = useState<{ threadId: string; throughSeq: number } | null>(null);
  const openThreadId = activeSnapshot?.threadId;
  useEffect(() => {
    if (!openThreadId) {
      setHidden(null);
      return;
    }
    const throughSeq = readThreadHiddenThrough(userId, openThreadId);
    setHidden(throughSeq === null ? null : { threadId: openThreadId, throughSeq });
  }, [userId, openThreadId]);
  // A side panel (shared group settings) can fold this chat away or restore it.
  useEffect(
    () =>
      subscribeThreadHiddenChanged((threadId) => {
        if (!openThreadId || threadId !== openThreadId) return;
        const throughSeq = readThreadHiddenThrough(userId, openThreadId);
        setHidden(throughSeq === null ? null : { threadId: openThreadId, throughSeq });
      }),
    [userId, openThreadId],
  );
  const hiddenThrough = hidden && hidden.threadId === openThreadId ? hidden.throughSeq : null;
  const currentRuns = activeThreadRuns(activeSnapshot);
  const answerableAskIds = useMemo(() => answerableAskMessageIds(activeSnapshot), [activeSnapshot]);
  const dismissableAskIds = useMemo(
    () => dismissableAskMessageIds(activeSnapshot, userId),
    [activeSnapshot, userId],
  );
  const workingRuns = currentRuns.filter((run) => isRunWorking(run.status));
  const transcriptRunning = workingRuns.length > 0;
  const liveRunIds = useMemo(() => liveThreadRunIds(activeSnapshot), [activeSnapshot]);
  const composerRunning = currentRuns.some((run) => isActive(run.status));
  const conversationUsageQuery = useConversationUsage({
    queries,
    target: inGroup ? { groupId: groupId ?? "" } : { botId: active?.id ?? "" },
    enabled: Boolean(activeSnapshot?.threadId),
    running: composerRunning,
    revision: `${activeSnapshot?.run?.id ?? ""}:${activeSnapshot?.run?.status ?? ""}`,
  });
  const transcript = useMemo(
    () =>
      foldPeerReplies(messagesAboveFloor(activeSnapshot?.messages ?? [], hiddenThrough), {
        includePeerReceipts: true,
      }),
    [activeSnapshot?.messages, hiddenThrough],
  );
  // What the transcript paints: its own chat, or the one still on screen while this opens.
  const shownTranscript = useMemo(
    () =>
      activeSnapshot
        ? transcript
        : foldPeerReplies(previousSnapshot?.messages ?? [], { includePeerReceipts: true }),
    [activeSnapshot, transcript, previousSnapshot],
  );
  // The margin column only takes a lane while the chat has turns to list.
  const turnRail = useTurnRailPreference();
  const transcriptArtifactTarget = useMemo<ArtifactTarget>(
    () => (inGroup ? { groupId: groupId ?? "" } : { botId: active?.id ?? "" }),
    [active?.id, groupId, inGroup],
  );
  const nameTurns = useCallback(
    (messageIds: string[]) => rpc.threads.nameTurns({ ...transcriptArtifactTarget, messageIds }),
    [rpc, transcriptArtifactTarget],
  );
  const refreshForTitles = useCallback(() => void refreshActiveThread(), [refreshActiveThread]);
  useTurnTitleBackfill(transcript.messages, nameTurns, refreshForTitles, turnRail.enabled);
  const transcriptMembers = activeSnapshot?.members ?? activeGroup?.members;
  const resolveTranscriptBot = useCallback(
    (botId: string) => {
      const bot = bots.find((candidate) => candidate.id === botId);
      if (bot) return bot;
      return transcriptMembers?.find((member) => member.botId === botId);
    },
    [bots, transcriptMembers],
  );
  const resolveTranscriptMemberName = useCallback(
    (botId: string | undefined) => memberName(transcriptMembers, botId),
    [transcriptMembers],
  );
  const allRosterBots = useMemo(
    () => sidebarSpaces.flatMap((space) => space.bots),
    [sidebarSpaces],
  );
  const { composerMentionTargets, setFooterLogos } = useComposerMentions({
    rpc,
    queries,
    bots,
    // A private chat can reach every Bot the reader owns, not just this space's roster.
    mentionBots: allRosterBots,
    groups,
    inGroup,
    groupId,
    activeBotId: inGroup ? undefined : active?.id,
    integrationsOpen: overlay?.kind === "integrations",
    initialBotsLoaded,
  });
  const artifactLister = useMemo(() => {
    if (inGroup || !active) return undefined;
    const botId = active.id;
    return async (query: string) => {
      const page = await rpc.artifacts.listSpace({
        botId,
        ...(query ? { query } : {}),
        limit: 60,
      });
      return page.items.map((item) => ({
        id: item.id,
        name: item.name,
        mimeType: item.mimeType,
        size: item.size,
        ...(item.workspacePath ? { workspacePath: item.workspacePath } : {}),
      }));
    };
  }, [active, inGroup, rpc]);
  const shellReady =
    initialBotsLoaded &&
    !initialLoadFailed &&
    (workspaceOpen
      ? true
      : inGroup
        ? Boolean(activeGroup && activeSnapshot)
        : bots.length === 0 || Boolean(active && activeSnapshot));

  useLayoutEffect(() => {
    if (initialBotsLoaded) {
      markOnce("rk:renderer:bots-committed");
      markAfterPaint("rk:renderer:bots-painted");
    }
    if (active && snapshot?.botId === active.id) {
      markOnce("rk:renderer:thread-committed");
      markAfterPaint("rk:renderer:thread-painted");
    }
    if (shellReady) {
      markShellReady();
      markOnce("rk:renderer:shell-ready");
      markAfterPaint("rk:renderer:shell-painted");
    }
  }, [active, initialBotsLoaded, shellReady, snapshot?.botId]);

  const { scrollRequest, clearScrollRequest, jumpToReplyMessage, jumpToHistoryMessage } =
    useMessageJump({
      rpc,
      queries,
      thread,
      commitComputer,
      transcript,
      active,
      inGroup,
      groupId,
      activeBotId,
      activeGroupId,
      searchParams,
      setSearchParams,
      setPanel,
      setPanelState: rightPanel.setPanelState,
      editRoutine,
      resetRoutineTarget,
    });
  const computerControls = useComputerControls({
    rpc,
    state: computerState,
    panel,
    active,
    bots,
    botsRef,
    activeBotId,
    activeGroupId,
    runStatus: snapshot?.run?.status,
    sandboxProvider: bootstrapMe?.sandboxProvider,
    localWorkspace: bootstrapMe?.computerHost === "this-mac",
    refreshThread,
    refreshGroupThread: (id) => refreshGroupThreadRef.current(id),
  });
  const { computerBot, openComputer } = computerControls;
  const composer = useComposerActions({
    rpc,
    activeId: active?.id,
    inGroup,
    groupId,
    activeBotId,
    activeGroupId,
    botsRef,
    bootstrapMe,
    activeSnapshot,
    navigate,
    refreshBots,
    refreshThreadRef,
    refreshGroupThreadRef,
    updateSnapshot: thread.updateSnapshot,
    terminalRunReceipts,
    computerRef: computerState.computerRef,
    commitComputer,
    clearReadBoundary: read.clearReadBoundary,
    flushPendingBrowserNotifications,
  });
  const { sending, sendError, stopRun } = composer;
  function openChatSettings(kind: "bot" | "group", id: string) {
    // A bot's settings now live in the Bot panel, so this opens it directly.
    if (kind === "bot") {
      openSettings("bot-role", bootstrapMe?.spaceId ?? null, id);
      return;
    }
    const destKey =
      userId && bootstrapMe?.spaceId
        ? rightPanelStorageKey(userId, bootstrapMe.spaceId, kind, id)
        : null;
    rightPanel.openPanelInChat(destKey, "group-settings", () => navigate(`/app/g/${id}`));
  }
  /** Folds what is on screen now out of this device's view. Nothing leaves the server. */
  function hideOpenConversation() {
    const snap = activeSnapshot;
    if (!snap) return;
    const throughSeq = newestMessageSeq(snap.messages);
    if (throughSeq === null) return;
    writeThreadHiddenThrough(userId, snap.threadId, throughSeq);
    setHidden({ threadId: snap.threadId, throughSeq });
  }

  function showAllMessages() {
    if (!openThreadId) return;
    writeThreadHiddenThrough(userId, openThreadId, null);
    setHidden(null);
  }

  /** Packages this bot as a file the user keeps: its profile, memory, tasks and files. */
  async function exportBot(bot: Bot) {
    try {
      const manifest = await rpc.export.bot({ botId: bot.id });
      const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${bot.name.toLowerCase().replace(/\s+/g, "-")}-export.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(errorText(error));
    }
  }

  const replyTargetName = composer.replyTarget
    ? composer.replyTarget.role === "user"
      ? (channelMessageSender(composer.replyTarget.blocks) ?? t`You`)
      : (resolveTranscriptMemberName(composer.replyTarget.botId) ?? active?.name ?? t`Bot`)
    : undefined;
  useRightPanelRestore({
    rightPanel,
    userId,
    spaceId: bootstrapMe?.spaceId,
    inGroup,
    panelTarget: inGroup ? activeGroup?.id : active?.id,
    activeId: active?.id,
    routines: thread.routines,
    routinesBotId: thread.routinesBotId,
    searchParams,
    editingRoutineId: editingRoutine?.id,
    restoreRoutine,
    leaveRoutine,
  });
  const rosterDrop = useRosterDrop({
    rpc,
    bots: allRosterBots,
    refreshBots,
    refreshGroupThread: (id) => refreshGroupThreadRef.current(id),
    activeGroupId,
    setSendError: composer.setSendError,
  });

  const openBot = useCallback((id: string) => navigate(`/app/${id}`), [navigate]);
  // An import's setup checklist re-checks on each thread refresh, so refresh once setup closes.
  const importSetupOpen = useRef(false);
  useEffect(() => {
    if (!importSetupOpen.current || overlay || searchParams.has("routine")) return;
    importSetupOpen.current = false;
    void refreshActiveThread();
  }, [overlay, searchParams, refreshActiveThread]);
  const setOverlayRef = useRef(setOverlay);
  useLayoutEffect(() => {
    setOverlayRef.current = setOverlay;
  }, [setOverlay]);
  const replyToMessage = useCallback(
    (message: ThreadMessage) => {
      composer.setReplyTarget(message);
      composer.setReplyQuote(null);
    },
    [composer.setReplyQuote, composer.setReplyTarget],
  );
  const quoteMessage = useCallback(
    (message: ThreadMessage, quote: string) => {
      composer.setReplyTarget(message);
      composer.setReplyQuote(quote);
    },
    [composer.setReplyQuote, composer.setReplyTarget],
  );
  const openPeerMessages = useCallback(
    (peer: { peerBotId: string; peerBotName: string }) => {
      setPeerConversation(peer);
    },
    [setPeerConversation],
  );
  // A group turn belongs to several bots, so only a bot's own chat offers the retry.
  const retryTurn = useCallback(
    async (message: ThreadMessage) => {
      if (inGroup) return;
      try {
        await rpc.threads.retry({ ...transcriptArtifactTarget, messageId: message.id });
        await refreshActiveThread();
        // A routine reply stays in place while its schedule runs again, so say that the run started.
        if (message.routine) toast.success("已重新运行定时任务，结果会显示在这里");
      } catch (error) {
        toast.error(errorText(error));
      }
    },
    [inGroup, rpc, transcriptArtifactTarget, refreshActiveThread],
  );
  const editQuestion = useCallback(
    async (message: ThreadMessage, text: string) => {
      try {
        await rpc.threads.edit({ ...transcriptArtifactTarget, messageId: message.id, text });
        await refreshActiveThread();
      } catch (error) {
        toast.error(errorText(error));
        throw error;
      }
    },
    [rpc, transcriptArtifactTarget, refreshActiveThread],
  );
  const openImportSetup = useCallback(
    (target: ImportSetupTarget) => {
      importSetupOpen.current = true;
      if (target.kind === "models")
        setOverlayRef.current({ kind: "settings", section: "models", spaceId: null });
      else if (target.kind === "mcp")
        setOverlayRef.current({ kind: "mcp", serverId: target.serverId });
      else {
        setSearchParams((current) => {
          const next = new URLSearchParams(current);
          next.set("routine", target.routineId);
          return next;
        });
      }
    },
    [setSearchParams],
  );
  const stopTeaching = useCallback(async () => {
    const id = activeBotId.current;
    if (!id || teachBusy) return;
    const recording = thread.taughtSkills.find(
      (skill) => skill.status === "recording" && thread.taughtSkillsBotId === id,
    );
    if (!recording) return;
    setTeachBusy(true);
    try {
      await rpc.skills.stop({ skillId: recording.id });
      await refreshThreadRef.current(id);
      setComputerOpen(false);
    } finally {
      setTeachBusy(false);
    }
  }, [teachBusy, thread.taughtSkills, thread.taughtSkillsBotId]);
  // Teach chrome needs skills applied before this resolves — refreshThread only
  // kicks skills.list off in the background, so Stop teaching would never mount
  // if that background call failed or lagged behind local recovery.
  const refreshActiveTeaching = useCallback(async () => {
    const id = activeBotId.current;
    if (!id) return;
    await refreshThreadRef.current(id);
    const skills = await fetchFresh(
      queryClient,
      queries.skills.list.queryOptions({ input: { botId: id } }),
    );
    if (activeBotId.current !== id) return;
    thread.setTaughtSkills(skills);
    thread.setTaughtSkillsBotId(id);
  }, []);

  function setBotsSidebarCollapsedPref(collapsed: boolean) {
    setBotsSidebarCollapsed(collapsed);
    writeBotsSidebarCollapsed(userId, collapsed);
  }

  function openSettings(
    section: SettingsSection = "general",
    spaceId: string | null = null,
    botId: string | null = null,
  ) {
    setOverlay({ kind: "settings", section, spaceId, botId });
  }

  // Space-scoped sections bind their own rpc client to this space, so another
  // space's settings open in place without switching the app or reloading.
  function openSpaceSettings(spaceId: string) {
    openSettings("space", spaceId);
  }

  const settingsAvailability = {
    messaging: messagingSurfaceEnabled,
    wallet: Boolean(bootstrapMe?.paymentWalletProvider),
    computer: computersAreUnavailable(bootstrapMe?.sandboxProvider),
    billing: bootstrapMe?.billingEnabled === true,
    updates: UPSTREAM_UPDATES_ENABLED && Boolean(desktopBridge()?.update),
  };
  // The palette reaches every panel's pages, so each one is listed.
  const settingsNavItems = [
    ...useSettingsNavItems("global", settingsAvailability),
    ...useSettingsNavItems("workspace", settingsAvailability),
    ...useSettingsNavItems("bot", settingsAvailability),
  ];
  // Every appearance the settings pane offers, so the shortcut menu always shows which one
  // is on. A theme missing here used to leave the whole group unchecked.
  const appearanceLabel: Record<AppearancePreference, string> = {
    system: t`System`,
    light: t`Light`,
    dark: t`Dark`,
    porcelain: t`Porcelain`,
    indigo: t`Indigo`,
    malachite: t`Malachite`,
    dai: t`Dai`,
  };
  const appearanceIcon: Record<AppearancePreference, typeof Sun> = {
    system: Monitor,
    light: Sun,
    dark: Moon,
    porcelain: Palette,
    indigo: Palette,
    malachite: Palette,
    dai: Palette,
  };

  const paletteActions: CommandPaletteAction[] = [
    {
      id: "new-bot",
      label: t`New bot`,
      icon: Plus,
      onSelect: () => dialogs.setCreateBotOpen(true),
    },
    {
      id: "new-group",
      label: t`New group chat`,
      icon: Users,
      onSelect: () => setPanel("create-group"),
    },
    {
      id: "new-space",
      label: t`New group`,
      icon: FolderPlus,
      onSelect: () => dialogs.setNewSpaceOpen(true),
    },
    {
      id: "integrations",
      label: t`Connect apps`,
      icon: Plug,
      onSelect: () => setOverlay({ kind: "integrations" }),
    },
    {
      id: "skills",
      label: t`Skills`,
      icon: ScrollText,
      onSelect: () => setOverlay({ kind: "skills" }),
    },
    {
      id: "new-prompt",
      label: t`新建提示词…`,
      icon: Plus,
      onSelect: () => openPromptPalette({ mode: "new" }),
    },
    {
      id: "open-prompts",
      label: t`打开提示词面板`,
      icon: ScrollText,
      onSelect: () => openPromptPalette(),
    },
    {
      id: "manage-prompts",
      label: t`管理提示词库…`,
      icon: Settings,
      onSelect: () => openSettings("prompts"),
    },
    ...settingsNavItems.map(({ id, label, icon }) => ({
      id: `settings-${id}`,
      label: t`Settings: ${label}`,
      icon,
      onSelect: () => openSettings(id),
    })),
    ...APPEARANCE_PREFERENCES.map((value) => ({
      id: `appearance-${value}`,
      label: t`Appearance: ${appearanceLabel[value]}`,
      icon: appearanceIcon[value],
      checked: getUiAppearancePreference() === value,
      onSelect: () => setUiAppearance(value),
    })),
  ];

  async function renameSpace(spaceId: string, name: string) {
    await commitSpaceRename({
      rename: async () => {
        await rpc.spaces.rename({ spaceId, name });
      },
      apply: () => {
        setSpaces((current) =>
          current.map((space) => (space.id === spaceId ? { ...space, name } : space)),
        );
      },
      refresh: () => refreshBots(),
    });
  }

  async function removeSpace(spaceId: string) {
    const result = await rpc.spaces.remove({ spaceId });
    if (!alive.current) return;
    setPanel(null);
    const effectiveSpaceId = selectedSpaceId() ?? bootstrapMe?.spaceId;
    if (effectiveSpaceId === spaceId) {
      // The auth boundary changed, so reload like a space switch.
      if (selectSpace(result.activeSpaceId)) {
        window.location.assign("/app");
        return;
      }
    }
    await refreshBots(true);
  }

  function openCreatedBot(bot: Bot) {
    roster.addCreatedBot(bot);
    navigate(`/app/${bot.id}`);
    setPanel(null);
  }

  async function createBot(input: CreateBotDialogInput) {
    const isFirstBot = botsRef.current.length === 0;
    const bot = await rpc.bots.create({ ...input, notifyOnFinish: true });
    openCreatedBot(bot);
    dialogs.closeCreateBot();
    dialogs.setTemplatesOpen(false);
    await composer.startFocusPrompt(bot.id, isFirstBot);
    await refreshBots().catch(() => undefined);
  }

  // Menus open from the whole sidebar roster, including Bots and groups in other spaces.
  // Other spaces arrive as list projections; the menu only reads their identity and state.
  const contextBot = (
    botMenu?.kind === "bot" ? allRosterBots.find((bot) => bot.id === botMenu.id) : undefined
  ) as unknown as Bot | undefined;
  const contextGroup = (
    botMenu?.kind === "group"
      ? (groups.find((group) => group.id === botMenu.id) ??
        spaces.flatMap((space) => space.groups).find((group) => group.id === botMenu.id))
      : undefined
  ) as unknown as Group | undefined;
  const botMenuContent =
    contextBot || contextGroup ? (
      <ChatContextMenu
        rpc={rpc}
        bot={contextBot}
        group={contextGroup}
        spaces={spaces.map((space) => ({
          id: space.id,
          name: space.id === "local" ? "未分组" : space.name,
        }))}
        currentSpaceId={contextBot ? (contextBot.spaceId ?? "local") : undefined}
        onClose={closeBotMenu}
        refreshBots={refreshBots}
        read={read}
        dialogs={dialogs}
        openChatSettings={openChatSettings}
        navigate={navigate}
      />
    ) : null;
  // Session actions live in the header menu whether or not the tab row is showing.
  const headerShowsSessionActions = taskTabs.enabled;
  const headerSessionCount = taskTabs.tasks.length + taskTabs.drafts.length;
  const showChatAvatar = useSyncExternalStore(
    subscribeChatAvatar,
    getChatAvatarVisible,
    () => true,
  );
  function toggleChatPanel() {
    if (chatPanelOpen) setPanel(null);
    else if (inGroup) setPanel("group-settings");
    else if (active) {
      setPanel(lastPanelTab.current);
      // Refresh run/computer so Take control isn't stuck on a stale busyBotName.
      void refreshThread(active.id).catch(() => undefined);
    }
  }
  /** Avatar edits save the same way the Bot panel's own avatar editor does. */
  function saveAvatar(color: string, nextAvatarSet?: Bot["avatarSet"]) {
    if (!active) return;
    void rpc.bots
      .update({
        botId: active.id,
        color,
        ...(nextAvatarSet !== undefined ? { avatarSet: nextAvatarSet } : {}),
      })
      .then(() => refreshBots())
      .catch((error) => toast.error(errorText(error)));
  }
  function startCallWithActive() {
    if (!active) return;
    if (call?.botId === active.id) {
      setCallMinimized(false);
      return;
    }
    callBot(active);
  }
  // A group has no avatar to change and no call to start, so its ring stays empty.
  const avatarDockActions: AvatarDockAction[] = !active
    ? []
    : [
        {
          key: "avatar",
          label: t`Customize bot avatar`,
          icon: Camera,
          onSelect: () => setAvatarStudioOpen(true),
        },
        {
          key: "settings",
          label: t`Bot settings`,
          icon: Settings,
          onSelect: () => openSettings("bot-role", bootstrapMe?.spaceId ?? null, active.id),
        },
        ...(bootstrapMe?.phoneCallsEnabled
          ? [{ key: "call", label: t`Call`, icon: Phone, onSelect: startCallWithActive }]
          : []),
      ];

  if (remoteGroupId) {
    return (
      <RemoteGroupPage
        key={remoteGroupId}
        remoteGroupId={remoteGroupId}
        onNavigate={(path) => navigate(path)}
      />
    );
  }

  const shell = (
    <BotsSidebarLayout
      userId={userId}
      collapsed={botsSidebarCollapsed}
      onCollapsedChange={setBotsSidebarCollapsedPref}
      onPreviewCollapsedChange={setBotsSidebarCollapsed}
      computerOpen={computerOpen}
      sidebarVisible={sidebarVisible}
      data-testid="shell-root"
      data-ready={shellReady}
      className="relative flex h-full min-h-0 min-w-0 overflow-clip bg-background text-foreground/90 [&[data-resizing-sidebar]_*[data-slot=sidebar-gap]]:transition-none [&[data-resizing-sidebar]_*[data-slot=sidebar-container]]:transition-none"
      {...swipeHandlers}
    >
      <ComputerUpdateProgress
        onCompleted={() => {
          if (active) void refreshThread(active.id);
        }}
      />
      <DesktopPermissionsBanner />
      {bootstrapMe !== undefined ? (
        <HostComputerPrompt initialMe={bootstrapMe ?? undefined} onMeUpdated={setBootstrapMe} />
      ) : null}
      <WorkspaceRail
        view={view}
        settingsOpen={settingsOpen}
        onOpenChat={openChat}
        onNavigate={openWorkspace}
        profile={localUser ? userProfile : undefined}
        onOpenProfile={localUser ? () => setUserProfileOpen(true) : undefined}
        onOpenSettings={localUser ? () => openSettings("general") : undefined}
      />
      {localUser ? (
        <UserProfileDialog open={userProfileOpen} onOpenChange={setUserProfileOpen} />
      ) : null}
      {sidebarVisible ? (
        <ShellSidebar
        workspaceView={view}
        settingsOpen={settingsOpen}
        onWorkspaceNavigate={openWorkspace}
        isMobile={isMobileSidebar}
        mobileOpen={mobileSidebarOpen}
        setMobileOpen={setMobileSidebarOpen}
        density={botsSidebarDensity}
        collapsed={botsSidebarCollapsed}
        mini={miniSidebar}
        setCollapsedPref={setBotsSidebarCollapsedPref}
        createMenuOpen={createMenuOpen}
        setCreateMenuOpen={setCreateMenuOpen}
        search={search}
        bots={bots}
        setPanel={setPanel}
        navigate={navigate}
        setNewSpaceOpen={dialogs.setNewSpaceOpen}
        setCreateBotOpen={dialogs.setCreateBotOpen}
        roster={
          <>
          <SidebarRoster
            mini={miniSidebar}
            sidebarGroups={sidebarGroups}
            collapsedSidebarSections={collapsedSidebarSections}
            rosterDropKey={rosterDrop.rosterDropKey}
            setRosterDropKey={rosterDrop.setRosterDropKey}
            rosterDropAction={rosterDrop.rosterDropAction}
            applyRosterDrop={rosterDrop.applyRosterDrop}
            openSpaceChat={openSpaceChat}
            spaceMenuAnchor={dialogs.spaceMenuAnchor}
            setSpaceMenu={dialogs.setSpaceMenu}
            toggleSidebarSection={toggleSidebarSection}
            inGroup={inGroup}
            active={active}
            activeGroup={activeGroup}
            botsSidebarDensity={botsSidebarDensity}
            dismissedRunErrorIds={composer.dismissedRunErrorIds}
            displayedRunError={composer.displayedRunError}
            draggedBotId={rosterDrop.draggedBotId}
            setDraggedBotId={rosterDrop.setDraggedBotId}
            botMenu={botMenu}
            setBotMenu={setBotMenu}
            reorderSidebarGroup={search.query ? undefined : reorderSidebarGroup}
            activeSnapshot={activeSnapshot}
            botMenuContent={botMenuContent}
          />
          <ProjectSidebarSection
            goals={goalSummaries}
            activeConversationId={groupId}
            mini={miniSidebar}
            onNavigate={(conversationId) => {
              // Goal groups are hidden from the roster, so look up their space from the raw lists.
              const spaceId =
                spaces.find((space) => space.groups.some((group) => group.id === conversationId))
                  ?.id ??
                (groups.some((group) => group.id === conversationId)
                  ? bootstrapMe?.spaceId
                  : undefined);
              if (spaceId) openSpaceChat(spaceId, `/app/g/${conversationId}`);
              else navigate(`/app/g/${conversationId}`);
            }}
          />
          <RemoteGroupSidebarSection
            mini={miniSidebar}
            activeId={remoteGroupId}
            onNavigate={(id) => navigate(id ? `/app/r/${id}` : "/app")}
          />
          </>
        }
        archived={
          <ArchivedChats
            archivedBots={archivedBots}
            archivedGroups={archivedGroups}
            showSpaceSearch={search.showSpaceSearch}
            rpc={rpc}
            refreshBots={refreshBots}
            setDeleteTarget={dialogs.setDeleteTarget}
            setDeleteGroupTarget={dialogs.setDeleteGroupTarget}
          />
        }
        openSettings={openSettings}
      />
      ) : null}

      {/* Keep the composer's z-index inside the chat so phone overlays like the side panel cover it. */}
      {workspaceOpen ? (
        <main
          data-testid="workspace-main"
          aria-hidden={mobileSidebarOpen || undefined}
          inert={mobileSidebarOpen}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background"
        >
          {!mobileSidebarOpen && (
            <Button
              variant="ghost"
              size="sm"
              aria-label="打开导航"
              onClick={() => setMobileSidebarOpen(true)}
              className="absolute start-1 top-3 z-10 md:hidden"
            >
              ☰
            </Button>
          )}
          {view === "bots" ? (
            <BotPanorama
              bots={allRosterBots}
              loading={!initialBotsLoaded}
              loadFailed={initialLoadFailed}
              onOpen={(id) => {
                const space = sidebarSpaces.find((entry) =>
                  entry.bots.some((bot) => bot.id === id),
                );
                if (space) openSpaceChat(space.id, `/app/${id}`);
              }}
              onCreate={() => dialogs.setCreateBotOpen(true)}
              onSettings={(id) => {
                const space = sidebarSpaces.find((entry) =>
                  entry.bots.some((bot) => bot.id === id),
                );
                if (space) openSpaceChat(space.id, `/app/${id}?settings=bot-role&bot=${id}`);
              }}
              onMove={async (id, patch) => {
                const space = sidebarSpaces.find((entry) =>
                  entry.bots.some((bot) => bot.id === id),
                );
                await createSpaceRpc(space?.id ?? shellSpaceId).bots.update({
                  botId: id,
                  ...patch,
                });
                await refreshBots();
              }}
            />
          ) : (
            <WorkspaceModules
              view={view}
              bots={allRosterBots}
              agentSkills={agentSkills}
              navigate={navigate}
              openIntegrations={() =>
                localConnected() ? openWorkspace("abilities") : setOverlay({ kind: "integrations" })
              }
              openSkills={() => setOverlay({ kind: "skills" })}
            />
          )}
        </main>
      ) : null}
      <main
        data-space-switch="main"
        aria-hidden={mobileSidebarOpen || undefined}
        className={`${workspaceOpen ? "hidden" : "flex"} isolate relative min-w-0 flex-1 flex-col bg-background`}
        inert={mobileSidebarOpen || workspaceOpen}
      >
        {/* The picture spans the whole chat column, header and composer included. */}
        <ChatBackgroundLayer
          botId={
            inGroup
              ? activeGroup?.sharedGroupId
                ? null
                : GLOBAL_CHAT_BACKGROUND_ID
              : (active?.id ?? null)
          }
          allowGlobalFallback={!inGroup}
          groupTarget={
            !inGroup && active?.spaceId ? groupBackgroundTarget(active.spaceId) : null
          }
        />
        {/* Inside main so the composer and its menus stay above it. */}
        {!mobileSidebarOpen ? (
          <div
            data-testid="mobile-sidebar-swipe-edge"
            aria-hidden="true"
            className="absolute bottom-20 start-0 top-16 z-20 w-8 touch-none md:hidden"
          />
        ) : null}
        <CallReturnBar />
        {/* The header owns its own row: the transcript scrolls below it, never under it. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {showChatAvatar && (inGroup || active) ? (
            <AvatarDock
              size={72}
              className="absolute left-[22px] top-[58px] z-20"
              actions={inGroup ? [] : avatarDockActions}
            >
              <button
                type="button"
                aria-label="打开会话设置"
                aria-expanded={chatPanelOpen}
                onClick={toggleChatPanel}
                className="relative z-10 block rounded-full shadow-[0_6px_18px_-4px_rgba(15,23,42,0.28),0_2px_4px_rgba(15,23,42,0.10)] ring-1 ring-black/5 transition-transform duration-200 ease-out hover:scale-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99] motion-reduce:transition-none motion-reduce:hover:scale-100"
              >
                {inGroup ? (
                  <GroupAvatar
                    members={activeSnapshot?.members ?? activeGroup?.members ?? []}
                    size={72}
                  />
                ) : active ? (
                  <BotAvatar
                    avatarSet={active.avatarSet}
                    color={active.color}
                    identity={active.id}
                    size={72}
                    status={active.status}
                  />
                ) : null}
              </button>
              {active ? (
                <AvatarStudioPopover
                  hideTrigger
                  open={avatarStudioOpen}
                  onOpenChange={setAvatarStudioOpen}
                  value={active.color}
                  identity={active.id}
                  status={active.status}
                  avatarSet={active.avatarSet}
                  onChange={saveAvatar}
                />
              ) : null}
            </AvatarDock>
          ) : null}
          <ChatHeader
            inGroup={inGroup}
            active={active}
            activeGroup={activeGroup}
            activeSnapshot={activeSnapshot}
            panelOpen={chatPanelOpen}
            todoOpen={todoOpen}
            scheduleOpen={scheduleOpen}
            role={isGoalHome ? "你的 CEO：出方案、管 Bot、盯进度，向你汇报" : undefined}
            onTodoOpenChange={changeTodoOpen}
            onScheduleOpenChange={changeScheduleOpen}
            onNewSession={headerShowsSessionActions ? taskTabs.create : undefined}
            onAllSessions={headerShowsSessionActions ? () => taskTabs.setHistory(true) : undefined}
            sessionCount={headerSessionCount}
            onFind={() => (selectedTask ? taskTabs.requestFind() : setFindOpen(true))}
            onExportBot={!inGroup && active ? () => void exportBot(active) : undefined}
            onClearConversation={
              inGroup
                ? activeGroup && !activeGoal
                  ? () => dialogs.setClearTarget({ kind: "group", chat: activeGroup })
                  : undefined
                : active
                  ? () => dialogs.setClearTarget({ kind: "bot", chat: active })
                  : undefined
            }
            onShowAllMessages={hiddenThrough === null ? undefined : showAllMessages}
            onOpenNavigation={() => setMobileSidebarOpen(true)}
            onTogglePanel={toggleChatPanel}
            onOpenActivity={(activity) => {
              if (activity.kind === "group" && activity.conversationId) {
                navigate(`/app/g/${activity.conversationId}`);
                return;
              }
              if (activity.kind === "chat" && active) {
                navigate(`/app/${active.id}`);
                return;
              }
              navigate({ pathname: "/app", search: "?view=tasks" });
            }}
            onOpenChannels={
              !inGroup && active
                ? () => openSettings("bot-channels", bootstrapMe?.spaceId ?? null, active.id)
                : undefined
            }
          />
          {inGroup && activeGoal ? (
            <>
              <ProjectGoalBar summary={activeGoal} />
              <ProjectGoalTodos goalId={activeGoal.goal.id} />
            </>
          ) : null}
          {hiddenThrough !== null ? (
            <div className="flex items-center justify-center gap-2 border-b border-border bg-card/60 px-4 py-2 text-xs text-muted-foreground">
              <span>已在这台电脑上隐藏更早的聊天记录</span>
              <button type="button" className="text-primary hover:underline" onClick={showAllMessages}>
                显示已隐藏的消息
              </button>
            </div>
          ) : null}
          <TaskTabs state={taskTabs} />
          <div className="flex min-h-0 flex-1 flex-col">
            {active && taskTabs.opened.length > 0 ? (
              <Activity mode={selectedTask ? "visible" : "hidden"}>
                <TaskConversationPanels
                  key={active.id}
                  bot={active}
                  tabKey={selectedTask ?? taskTabs.opened[0]!}
                  opened={taskTabs.opened}
                  sessions={taskTabs.tasks}
                  draftTitleFor={taskTabs.draftTitle}
                  rpc={rpc}
                  scope={`${shellSpaceId}:${userId ?? ""}`}
                  userId={userId ?? ""}
                  enterToSend={enterToSend}
                  findRequest={taskTabs.findRequest}
                  scrollSpots={thread.scrollSpots.current}
                  onStarted={taskTabs.adopt}
                  onChanged={taskTabs.refresh}
                  onOpenBot={openBot}
                  onOpenComputer={() => computerControls.onOpenComputer(active.id)}
                />
              </Activity>
            ) : null}
            {selectedTask ? null : !active && !activeGroup && initialBotsLoaded ? (
              <div className="grid flex-1 place-items-center">
                <Button onClick={() => dialogs.setCreateBotOpen(true)}>
                  <Plus size={16} aria-hidden="true" />
                  <Trans>New bot</Trans>
                </Button>
              </div>
            ) : (
              <ExternalLinkOpenProvider open={openReplyLink} confirm={!opensLinksBeside}>
                <Transcript
                  key={shownSnapshot?.threadId}
                  scrollRef={thread.messageScroll}
                  threadKey={shownSnapshot?.threadId}
                  spots={thread.scrollSpots.current}
                  scrollRequest={scrollRequest}
                  onScrollRequestHandled={clearScrollRequest}
                  followRequest={composer.sentCount}
                  waitingCount={composer.queuedMessages.length}
                  artifactTarget={transcriptArtifactTarget}
                  transcript={shownTranscript}
                  pendingSends={composer.pendingSends}
                  onRetryPendingSend={composer.retryPendingSend}
                  showToolActivity={showToolActivity}
                  olderCursor={hiddenThrough === null ? (shownSnapshot?.olderCursor ?? null) : null}
                  unreadAfterSeq={read.unreadAfterSeq}
                  loadingOlder={loadingOlder}
                  answerableAskIds={answerableAskIds}
                  dismissableAskIds={dismissableAskIds}
                  running={transcriptRunning}
                  sending={composer.sending}
                  activeRunIds={liveRunIds}
                  userBubble={userBubble}
                  onCallBack={
                    bootstrapMe?.phoneCallsEnabled && !inGroup && active
                      ? () => callBot(active)
                      : undefined
                  }
                  onLoadOlder={loadOlder}
                  onOpenBot={openBot}
                  onAnswer={composer.answerMessage}
                  onReply={replyToMessage}
                  onQuote={quoteMessage}
                  onFeedback={composer.submitFeedback}
                  onJumpToMessage={jumpToReplyMessage}
                  onOpenPeerMessages={openPeerMessages}
                  memberName={resolveTranscriptMemberName}
                  peerBot={resolveTranscriptBot}
                  peerInboxBotId={inGroup ? undefined : active?.id}
                  onRefresh={refreshActiveThread}
                  onBotChanged={refreshBots}
                  onAddRoutine={addSkillRoutine}
                  voiceReady={Boolean(voiceStatus?.ready)}
                  speakingMessageId={speakingMessageId}
                  onSpeak={speakMessage}
                  onOpenComputer={computerControls.onOpenComputer}
                  onOpenImportSetup={openImportSetup}
                  onRetryTurn={inGroup ? undefined : retryTurn}
                  onSubmitEdit={inGroup ? undefined : editQuestion}
                  emptyState={isGoalHome ? <GoalFlowCard /> : undefined}
                  loading={!activeSnapshot}
                />
              </ExternalLinkOpenProvider>
            )}
          </div>
        </div>
        {active || activeGroup ? (
          <Activity mode={selectedTask ? "hidden" : "visible"}>
            {/* Let messages continue behind the composer's rounded top corners. */}
            <div className="pointer-events-none relative z-30 -mt-7">
              {recordingSkill ? (
                <div className="pointer-events-auto bg-background px-6 pb-2 text-center text-[13px] text-destructive">
                  <Trans>Teaching in progress. Stop teaching before sending a new message.</Trans>
                </div>
              ) : null}
              <BackgroundTaskBar
                rpc={rpc}
                queries={queries}
                conversationId={activeSnapshot?.threadId}
              />
              <Composer
                draftKey={inGroup ? `group:${groupId}` : `bot:${active?.id}`}
                contextSourceTarget={
                  !inGroup && active && composerThreadId
                    ? { conversationId: composerThreadId, botId: active.id }
                    : undefined
                }
                enterToSend={enterToSend}
                activeName={
                  inGroup ? (activeGroup?.name ?? activeSnapshot?.groupName) : active?.name
                }
                targetLabel={
                  isGoalHome
                    ? shownTranscript.messages.length === 0
                      ? "说说你想达成什么，一句话就行…"
                      : "继续和 CEO 说…"
                    : inGroup && activeGoal
                      ? "直接说要做什么，CEO 会安排"
                      : undefined
                }
                running={composerRunning}
                disabled={Boolean(recordingSkill)}
                pendingAttachments={composer.composerAttachments}
                attachmentNotice={composer.attachmentNotice}
                sendError={sendError}
                imageConfirmation={composer.imageConfirmation}
                onDraftEdited={composer.clearImageConfirmation}
                onOpenModels={() => {
                  // A group's failed run belongs to one member; change that bot's model.
                  const failedBotId =
                    inGroup && composer.displayedRunError ? activeSnapshot?.run?.botId : null;
                  if (active && !inGroup) {
                    openSettings("bot-model", bootstrapMe?.spaceId ?? null, active.id);
                  } else if (failedBotId) {
                    openSettings("bot-model", bootstrapMe?.spaceId ?? null, failedBotId);
                  } else openSettings("models");
                }}
                onOpenConnections={() => openSettings("models")}
                runError={composer.displayedRunError}
                runErrorId={composer.displayedRunErrorId}
                runErrorTaskName={activeSnapshot?.run?.routineName}
                onRunErrorPresented={composer.handleRunErrorPresented}
                onDismissError={composer.dismissComposerError}
                sending={sending}
                fileInputRef={composer.fileInputRef}
                onAttachmentPick={composer.onAttachmentPick}
                onRemoveAttachment={composer.removeAttachment}
                onSend={composer.sendMessage}
                onSendOutcome={composer.settleSendOutcome}
                queuedMessages={composer.queuedMessages}
                restoredDraft={composer.restoredDraft}
                onQueueSend={composer.sendQueuedMessage}
                onQueueWithdraw={composer.withdrawQueuedMessage}
                onQueueRemove={composer.removeQueuedMessage}
                onQueueReorder={composer.reorderQueuedMessages}
                onStop={stopRun}
                dictationTranscribe={voiceStatus ? Boolean(voiceStatus.transcribe) : undefined}
                artifactTarget={transcriptArtifactTarget}
                replyTarget={composer.replyTarget}
                replyQuote={composer.replyQuote}
                replyTargetName={replyTargetName}
                onClearReply={composer.clearReply}
                mentionTargets={composerMentionTargets}
                listArtifacts={artifactLister}
                agentSkills={agentSkills}
                onSlashOpen={refreshAgentSkills}
              />
              <ComposerUsage
                usage={conversationUsageQuery.data}
                failed={conversationUsageQuery.isError}
              />
            </div>
          </Activity>
        ) : null}
      </main>

      <CallCard onSettings={() => openSettings("voice")} />
      <IncomingCall
        bots={bootstrapMe?.phoneCallsEnabled ? bots : []}
        transcribe={voiceStatus ? Boolean(voiceStatus.transcribe) : undefined}
        onAnswered={(botId) => navigate(`/app/${botId}`)}
      />

      <VoiceAssistant
        bots={bots}
        activeBotId={inGroup ? null : active?.id}
        onWake={selectBot}
      />

      {active || activeGroup ? (
        <ConversationFindPanel
          key={`${bootstrapMe?.spaceId}:${activeGroup?.id ?? active?.id}`}
          rpc={rpc}
          target={activeGroup ? { groupId: activeGroup.id } : { botId: active!.id }}
          title={activeGroup?.name ?? active?.name ?? ""}
          people={
            activeGroup
              ? activeGroup.members.map((member) => ({
                  id: member.botId,
                  name: member.name,
                  color: member.color,
                  avatarSet: member.avatarSet,
                }))
              : active
                ? [
                    {
                      id: active.id,
                      name: active.name,
                      color: active.color,
                      avatarSet: active.avatarSet,
                    },
                  ]
                : []
          }
          open={findOpen}
          onClose={() => setFindOpen(false)}
          onJump={jumpToHistoryMessage}
          onOpenLink={openReplyLink}
        />
      ) : null}

      <ShellSidePanel
        openSections={rightPanel.openSections}
        onCloseSection={rightPanel.closePanelSection}
        documents={documentTabs.opened}
        selectedDocument={documentTabs.selected}
        onSelectDocument={selectDocumentTab}
        onCloseDocument={closeDocumentTab}
        webPage={webPage}
        onCloseWebPage={closeWebPage}
        fullscreen={panelFullscreen}
        onToggleFullscreen={() => setPanelFullscreen((value) => !value)}
        onCollapse={() => {
          setPanel(null);
          // The shelf keeps the open file in the address; collapsing it goes back to the list.
          if (view === "deliveries") navigate("/app/artifacts", { replace: true });
        }}
        defaultWidth={view === "deliveries" ? FILES_PANEL_WIDTH : undefined}
        storageKey={view === "deliveries" ? FILES_PANEL_WIDTH_KEY : undefined}
        minCompanionWidth={view === "deliveries" ? FILES_LIST_MIN_WIDTH : undefined}
        rpc={rpc}
        spaceName={spaces.find((space) => space.id === active?.spaceId)?.name}
        // The shelf's panel holds open files and forms only; a chat's panel must not dock beside the list.
        panel={
          view === "deliveries"
            ? panel === "document" || panel === "create-group" || panel === "import-agent"
              ? panel
              : null
            : workspaceOpen && panel !== "create-group" && panel !== "import-agent"
              ? null
              : panel
        }
        setPanel={setPanel}
        active={active}
        activeGroup={activeGroup}
        bots={bots}
        groups={groups}
        setBots={setBots}
        setGroups={setGroups}
        navigate={navigate}
        refreshBots={refreshBots}
        refreshThread={refreshThread}
        refreshGroupThread={refreshGroupThread}
        computer={computer}
        computerOpen={computerOpen}
        booting={booting}
        computerPanel={
          active ? (
            <ComputerPanel
              bot={active}
              computer={computer}
              computerOpen={computerOpen}
              embeddedScreenUrl={computerControls.embeddedScreenUrl}
              screenFrameKey={computerState.screenFrameKey}
              screenFrameRef={computerState.setScreenFrame}
              computerScreenError={computerControls.computerScreenError}
              computerBooting={computerControls.computerBooting}
              booting={booting}
              showingRecoveryHint={computerControls.showingRecoveryHint}
              showComputerRecoveryHint={computerControls.showComputerRecoveryHint}
              sandboxProvider={bootstrapMe?.sandboxProvider}
              localWorkspace={bootstrapMe?.computerHost === "this-mac"}
              onRecovered={(sandboxProvider) => {
                setBootstrapMe((prev) => (prev ? { ...prev, sandboxProvider } : prev));
                computerControls.holdComputerRecovery();
              }}
              onRecoveryDismissed={computerControls.releaseComputerRecovery}
              onOpenComputerSettings={() => openSettings("computer")}
              onOpen={() => void openComputer()}
            />
          ) : null
        }
        routinesPanel={
          <RoutineList
            routines={activeRoutines}
            runningRoutineId={
              snapshot?.run && isActive(snapshot.run.status)
                ? (snapshot.run.routineId ?? undefined)
                : undefined
            }
            onCreate={() => startRoutine()}
            onEdit={startRoutine}
            onToggle={toggleRoutine}
          />
        }
        routineEditorProps={routineEditorProps}
        openBot={openBot}
        openCreatedBot={openCreatedBot}
        memoryProviderConfigured={memoryProviderConfig != null}
        setAgentSkills={setAgentSkills}
        board={board}
        boardConversationId={boardConversationId}
        boardBotId={active?.id}
      />

      <Suspense fallback={null}>
        <ShellDialogs
          dialogs={dialogs}
          rpc={rpc}
          spaces={spaces}
          bots={bots}
          activeId={active?.id}
          activeGroupId={activeGroup?.id}
          alive={alive}
          navigate={navigate}
          setPanel={setPanel}
          refreshBots={refreshBots}
          removeSpace={removeSpace}
          renameSpace={renameSpace}
          openSpaceSettings={openSpaceSettings}
          closeMobileSidebar={() => setMobileSidebarOpen(false)}
          createBot={createBot}
          clearOpenThread={() => {
            thread.resetHistory();
            thread.updateSnapshot((current) =>
              current ? { ...current, messages: [], olderCursor: null, run: null } : current,
            );
          }}
          hideOpenConversation={hideOpenConversation}
          deleteRoutineDialogProps={deleteRoutineDialogProps}
          paletteActions={paletteActions}
        />
        <AppOverlays
          overlay={overlay}
          setOverlay={setOverlay}
          activeBotId={activeBotId.current}
          stdioEnabled={bootstrapMe?.mcpStdioEnabled === true}
          onConnectedAppsChange={setFooterLogos}
        />
        <GroupApprovalPrompt />
        <PromptPaletteHost />
      </Suspense>

      <Suspense fallback={null}>
        <SettingsOverlays
          onBusyChange={setSettingsBusy}
          rpc={rpc}
          queries={queries}
          overlay={overlay}
          setOverlay={setOverlay}
          settingsSpace={settingsSpace}
          showSettings={settingsSpaceId === null || Boolean(settingsSpace)}
          spaces={spaces}
          renameSpace={renameSpace}
          refreshSpaces={() => refreshBots()}
          alive={alive}
          user={session.data?.user}
          bootstrapMe={bootstrapMe}
          setBootstrapMe={setBootstrapMe}
          peerConversation={peerConversation}
          setPeerConversation={setPeerConversation}
          active={active}
          peerBot={resolveTranscriptBot}
        />
      </Suspense>

      {computerOpen && computerBot ? (
        <ComputerOverlay
          bot={computerBot}
          computer={computer}
          computerViewport={computerState.computerViewport}
          recordingSkill={recordingSkill}
          teachBusy={teachBusy}
          hasControl={computerControls.hasControl}
          composerRunning={composerRunning}
          sending={sending}
          booting={booting}
          runStatus={snapshot?.run?.status}
          sendError={sendError}
          embeddedScreenUrl={computerControls.embeddedScreenUrl}
          screenFrameKey={computerState.screenFrameKey}
          screenFrameRef={computerState.setScreenFrame}
          computerScreenError={computerControls.computerScreenError}
          computerBooting={computerControls.computerBooting}
          onStopTeaching={stopTeaching}
          onStopRun={() => void stopRun()}
          onRelease={computerControls.releaseComputer}
          onTakeControl={() => void openComputer(computerBot.id, true)}
          onStart={() => void openComputer(computerBot.id)}
          onRefreshTeaching={refreshActiveTeaching}
          onRefreshComputer={async () => {
            await computerControls.refreshComputerFor(computerBot.id);
          }}
          onClose={() => setComputerOpen(false)}
        />
      ) : null}
    </BotsSidebarLayout>
  );

  // Empty chrome until the first bot list lands would flash "Select a bot" before the chat.
  return initialBotsLoaded || initialLoadFailed ? (
    <DocumentTabsProvider value={openDocument}>{shell}</DocumentTabsProvider>
  ) : (
    <PageLoading />
  );
}
