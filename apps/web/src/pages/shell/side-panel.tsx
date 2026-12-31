import type {
  AgentSkillCatalogEntry,
  Bot,
  ComputerStatus,
  Group,
  ThreadSnapshot,
} from "@livingbot/contracts";
import type { ComponentProps, Dispatch, ReactNode, SetStateAction } from "react";
import { Suspense } from "react";
import { Button } from "@livingbot/ui-web";
import { LayoutDashboard } from "lucide-react";
import { ComputerMaintenanceActions } from "../../components/ComputerMaintenanceActions";
import { WebPagePanel, WebPageUnavailable, webPageAvailable } from "../../components/WebPagePanel";
import type { DocumentTab } from "../../lib/document-tabs";
import { localConnected } from "../../lib/local-workbench";
import type { Panel, PanelSection } from "../../lib/right-panel-state";
import { isPanelSection } from "../../lib/right-panel-state";
import { lazyComponent } from "../../lib/preload-recovery";
import type { createSpaceRpc } from "../../lib/rpc";
import { computerPanelNeedsMaintenance } from "../../lib/thread-events";
import { ArtifactsPage } from "../Artifacts";
import { CreateGroupForm, GroupSettings } from "../GroupPanel";
import { ResizableSidePanel } from "../ResizableSidePanel";
import { RoutineEditor } from "../RoutineEditor";
import { AgentImportForm } from "./agent-import";
import { BotSettings } from "./bot-panel";
import { DashboardPanel } from "./dashboard-panel";
import { DocumentBody } from "./document-panel";
import { PanelActions } from "./panel-bar";
import { PanelHome } from "./panel-home";
import { SECTION_META } from "./panel-sections";
import type { PanelStripTab } from "./panel-tab-strip";
import { PanelTabStrip } from "./panel-tab-strip";
import type { ConversationBoard } from "./use-conversation-board";
import { firstThreadRoute } from "./use-shell-navigation";

const ScratchpadSection = lazyComponent(() =>
  import("../ScratchpadSection").then((module) => module.ScratchpadSection),
);

/** A page tab names the site, the way a browser tab would. */
function webPageLabel(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./i, "");
  } catch {
    return "网页";
  }
}

/** The panel beside the chat: tabs for the bot's sections and open files, or a form. */
export function ShellSidePanel({
  rpc,
  panel,
  setPanel,
  openSections,
  onCloseSection,
  documents,
  selectedDocument,
  onSelectDocument,
  onCloseDocument,
  webPage,
  onCloseWebPage,
  active,
  spaceName,
  activeGroup,
  bots,
  groups,
  setBots,
  setGroups,
  navigate,
  refreshBots,
  refreshThread,
  refreshGroupThread,
  computer,
  computerOpen,
  booting,
  computerPanel,
  routinesPanel,
  routineEditorProps,
  openBot,
  openCreatedBot,
  memoryProviderConfigured,
  setAgentSkills,
  board,
  boardConversationId,
  boardBotId,
  fullscreen,
  onToggleFullscreen,
  onCollapse,
  defaultWidth,
  storageKey,
  minCompanionWidth,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  panel: Panel;
  setPanel: (panel: Panel) => void;
  openSections: PanelSection[];
  onCloseSection: (section: PanelSection) => void;
  documents: DocumentTab[];
  selectedDocument: DocumentTab | undefined;
  onSelectDocument: (id: string) => void;
  onCloseDocument: (id: string) => void;
  /** The address a link opened beside the chat, when one is showing. */
  webPage: string | null;
  onCloseWebPage: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onCollapse: () => void;
  /** A surface that opens files beside something other than a chat sets its own start width. */
  defaultWidth?: number;
  storageKey?: string;
  minCompanionWidth?: number;
  active: Bot | undefined;
  spaceName?: string;
  activeGroup: Group | undefined;
  bots: Bot[];
  groups: Group[];
  setBots: Dispatch<SetStateAction<Bot[]>>;
  setGroups: Dispatch<SetStateAction<Group[]>>;
  navigate: (path: string, options?: { replace?: boolean }) => void;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  refreshThread: (botId: string) => Promise<ThreadSnapshot>;
  refreshGroupThread: (groupId: string) => Promise<ThreadSnapshot>;
  computer: ComputerStatus | null;
  computerOpen: boolean;
  booting: boolean;
  computerPanel: ReactNode;
  routinesPanel: ReactNode;
  routineEditorProps: ComponentProps<typeof RoutineEditor> | null;
  openBot: (botId: string) => void;
  openCreatedBot: (bot: Bot) => void;
  memoryProviderConfigured: boolean;
  setAgentSkills: (skills: AgentSkillCatalogEntry[]) => void;
  /** The active private chat's dashboard; absent in groups and on other contexts. */
  board: ConversationBoard;
  boardConversationId?: string | null;
  boardBotId?: string;
}) {
  const open = Boolean(
    panel &&
      (active ||
        activeGroup ||
        panel === "import-agent" ||
        panel === "create-group" ||
        panel === "document" ||
        (panel === "web" && webPage) ||
        (panel === "home" && active)),
  );
  const section = isPanelSection(panel) ? panel : null;
  // Without a bot there are no sections to tab through: the shelf's panel holds open files only.
  const tabsShown = active
    ? panel === "home" || section !== null || panel === "document" || panel === "web"
    : panel === "document" || panel === "web";

  // The board tab only exists for a private chat whose Bot has pinned something (or while the
  // person keeps the tab open). Groups and chats without a board never show it.
  const boardAvailable = Boolean(
    active &&
      boardConversationId &&
      (board.snapshot?.widgets.length || openSections.includes("board")),
  );

  // Only the sections this bot actually has: skills need the local service.
  const available: PanelSection[] = active
    ? (
        [
          "board",
          "computer",
          "loaded",
          "skills",
          "routines",
          "todos",
          "artifacts",
        ] as const
      ).filter(
        (entry) =>
          (entry !== "board" || boardAvailable) && (entry !== "skills" || localConnected()),
      )
    : [];

  const stripTabs: PanelStripTab[] = [
    ...(active ? [{ id: "home", label: "首页", closable: false }] : []),
    ...openSections
      .filter((entry) => available.includes(entry))
      .map((entry) => ({ id: entry, label: SECTION_META[entry].label, closable: true })),
    ...documents.map((entry) => ({ id: `doc:${entry.id}`, label: entry.name, closable: true })),
    ...(webPage ? [{ id: "web", label: webPageLabel(webPage), closable: true }] : []),
  ];
  const activeTabId =
    panel === "document"
      ? selectedDocument
        ? `doc:${selectedDocument.id}`
        : (stripTabs[0]?.id ?? "home")
      : panel === "web" && webPage
        ? "web"
        : (section ?? (active ? "home" : (stripTabs[0]?.id ?? "home")));

  // The computer tab keeps its repair actions on the same row as the tabs.
  const maintenance =
    active && panel === "computer" && !computerOpen
      ? computerPanelNeedsMaintenance(computer?.state, booting)
      : false;

  function selectTab(id: string) {
    if (id.startsWith("doc:")) {
      onSelectDocument(id.slice("doc:".length));
      return;
    }
    setPanel(id as Panel);
  }

  function closeTab(id: string) {
    if (id === "web") {
      onCloseWebPage();
      return;
    }
    if (id.startsWith("doc:")) {
      onCloseDocument(id.slice("doc:".length));
      return;
    }
    onCloseSection(id as PanelSection);
  }

  async function createGroup(input: { name: string; botIds: string[] }) {
    const group = await rpc.groups.create(input);
    setGroups((current) =>
      current.some((item) => item.id === group.id) ? current : [group, ...current],
    );
    navigate(`/app/g/${group.id}`);
    setPanel(null);
    await refreshBots().catch(() => undefined);
  }

  return (
    <ResizableSidePanel
      open={open}
      panel={panel ?? "closed"}
      fullscreen={fullscreen}
      defaultWidth={defaultWidth}
      storageKey={storageKey}
      minCompanionWidth={minCompanionWidth}
    >
      {open && tabsShown ? (
        <div className="flex h-full min-h-0 w-full flex-col">
          <PanelTabStrip
            tabs={stripTabs}
            activeId={activeTabId}
            onSelect={selectTab}
            onClose={closeTab}
            actions={
              <>
                {boardAvailable && !openSections.includes("board") ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="打开看板"
                    title="打开看板"
                    onClick={() => setPanel("board")}
                    className="rounded-md text-muted-foreground"
                  >
                    <LayoutDashboard size={16} />
                  </Button>
                ) : null}
                {maintenance && active ? (
                  <ComputerMaintenanceActions
                    botId={active.id}
                    computer={computer}
                    onChanged={async () => {
                      await refreshThread(active.id);
                    }}
                  />
                ) : null}
                <PanelActions
                  fullscreen={fullscreen}
                  onToggleFullscreen={onToggleFullscreen}
                  onCollapse={onCollapse}
                />
              </>
            }
          />
          {panel === "home" && active ? (
            <PanelHome
              sections={available.filter((entry) => entry !== "board")}
              onOpen={setPanel}
            />
          ) : null}
          {panel === "document" && selectedDocument ? (
            <DocumentBody key={selectedDocument.id} document={selectedDocument} rpc={rpc} />
          ) : null}
          {/* Kept mounted while another tab shows: a page reloads if its frame goes away. */}
          {webPage ? (
            <div className={panel === "web" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              {webPageAvailable() ? (
                <WebPagePanel key={webPage} url={webPage} />
              ) : (
                <WebPageUnavailable url={webPage} />
              )}
            </div>
          ) : null}
          {section === "board" && active && boardConversationId ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <DashboardPanel
                key={boardConversationId}
                conversationId={boardConversationId}
                botId={boardBotId ?? active.id}
                board={board}
                fullscreen={fullscreen}
              />
            </div>
          ) : null}
          {section === "todos" && active ? (
            <div className="rk-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-[17px] pt-4">
              <Suspense fallback={null}>
                <ScratchpadSection key={active.id} botId={active.id} active={panel === "todos"} />
              </Suspense>
            </div>
          ) : null}
          {section === "artifacts" && active ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <Suspense fallback={null}>
                <ArtifactsPage key={active.id} embedded lockedBotId={active.id} />
              </Suspense>
            </div>
          ) : null}
          {section &&
          section !== "board" &&
          section !== "todos" &&
          section !== "artifacts" &&
          active ? (
            <div className="rk-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-[17px]">
              <BotSettings
                key={active.id}
                bot={active}
                spaceName={spaceName}
                tab={section}
                computer={computerPanel}
                routines={routinesPanel}
                memoryProviderConfigured={memoryProviderConfigured}
                onSkillsChange={setAgentSkills}
                onSave={async ({ computerMode, ...patch }) => {
                  if (computerMode !== undefined && computerMode !== active.computerMode) {
                    await rpc.bots.setComputer({
                      botId: active.id,
                      mode: computerMode,
                    });
                  }
                  const updated = await rpc.bots.update({ botId: active.id, ...patch });
                  setBots((current) =>
                    current.map((bot) => (bot.id === updated.id ? updated : bot)),
                  );
                  // Persistence succeeded; a failed navigation refresh must not undo the tool edit.
                  await refreshBots().catch(() => undefined);
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {open && !tabsShown ? (
        <div className="rk-scroll h-full w-full overflow-y-auto px-5 pb-[17px]">
          {panel === "create-group" ? (
            <CreateGroupForm
              bots={bots}
              onCancel={() => setPanel(null)}
              onCreate={(input) => createGroup(input)}
              onOpenBot={(botId) => {
                setPanel(null);
                openBot(botId);
              }}
            />
          ) : null}
          {panel === "group-settings" && activeGroup ? (
            <GroupSettings
              key={activeGroup.id}
              group={activeGroup}
              bots={bots}
              onSave={async (input) => {
                const updated = await rpc.groups.update({ groupId: activeGroup.id, ...input });
                setGroups((current) =>
                  current.map((group) => (group.id === updated.id ? updated : group)),
                );
                void Promise.all([refreshBots(), refreshGroupThread(activeGroup.id)]).catch(
                  () => undefined,
                );
              }}
              onRemove={async () => {
                await rpc.groups.remove({ groupId: activeGroup.id });
                const remainingGroups = groups.filter((group) => group.id !== activeGroup.id);
                setGroups(remainingGroups);
                setPanel(null);
                navigate(firstThreadRoute(bots, remainingGroups), { replace: true });
                await refreshBots().catch(() => undefined);
              }}
              onClose={() => setPanel(null)}
              onOpenBot={openBot}
              covered={computerOpen}
            />
          ) : null}
          {panel === "import-agent" ? (
            <AgentImportForm
              onClose={() => setPanel(null)}
              onCreated={(bot) => {
                openCreatedBot(bot);
                void refreshBots().catch(() => undefined);
              }}
            />
          ) : null}
          {panel === "routine" && routineEditorProps ? (
            <RoutineEditor {...routineEditorProps} />
          ) : null}
        </div>
      ) : null}
    </ResizableSidePanel>
  );
}
