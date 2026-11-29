import type {
  AgentSkillCatalogEntry,
  Bot,
  ComputerStatus,
  Group,
  ThreadSnapshot,
} from "@livingbot/contracts";
import type { ComponentProps, Dispatch, ReactNode, SetStateAction } from "react";
import { ComputerMaintenanceActions } from "../../components/ComputerMaintenanceActions";
import type { DocumentTab } from "../../lib/document-tabs";
import { localConnected } from "../../lib/local-workbench";
import type { Panel, PanelSection } from "../../lib/right-panel-state";
import { isPanelSection } from "../../lib/right-panel-state";
import type { createSpaceRpc } from "../../lib/rpc";
import { computerPanelNeedsMaintenance } from "../../lib/thread-events";
import { CreateGroupForm, GroupSettings } from "../GroupPanel";
import { ResizableSidePanel } from "../ResizableSidePanel";
import { RoutineEditor } from "../RoutineEditor";
import type { SettingsSection } from "../shell-overlay";
import { AgentImportForm } from "./agent-import";
import type { BotPanelTab } from "./bot-panel";
import { BotSettings } from "./bot-panel";
import { DocumentBody } from "./document-panel";
import { PanelActions } from "./panel-bar";
import { PanelHome } from "./panel-home";
import { SECTION_META } from "./panel-sections";
import type { PanelStripTab } from "./panel-tab-strip";
import { PanelTabStrip } from "./panel-tab-strip";
import { firstThreadRoute } from "./use-shell-navigation";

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
  modelFocusRequest,
  openSettings,
  memoryProviderConfigured,
  setAgentSkills,
  onClearBot,
  findPanel,
  fullscreen,
  onToggleFullscreen,
  onCollapse,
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
  findPanel?: ReactNode;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onCollapse: () => void;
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
  modelFocusRequest: number;
  openSettings: (section: SettingsSection, spaceId?: string | null, botId?: string | null) => void;
  memoryProviderConfigured: boolean;
  setAgentSkills: (skills: AgentSkillCatalogEntry[]) => void;
  onClearBot: (bot: Bot) => void;
}) {
  const open = Boolean(
    panel &&
      (active ||
        activeGroup ||
        panel === "import-agent" ||
        panel === "create-group" ||
        panel === "document" ||
        panel === "home"),
  );
  const section = isPanelSection(panel) ? panel : null;
  const tabsShown = panel === "home" || section !== null || panel === "document";

  // Only the sections this bot actually has: skills need the local service, 养鱼 its project.
  const available: PanelSection[] = active
    ? (["computer", "loaded", "skills", "routines", "settings", "whale"] as const).filter(
        (entry) =>
          (entry !== "skills" || localConnected()) &&
          (entry !== "whale" || active.spawnKey === "bili-whale"),
      )
    : [];

  const stripTabs: PanelStripTab[] = [
    { id: "home", label: "首页", closable: false },
    ...openSections
      .filter((entry) => available.includes(entry))
      .map((entry) => ({ id: entry, label: SECTION_META[entry].label, closable: true })),
    ...documents.map((entry) => ({ id: `doc:${entry.id}`, label: entry.name, closable: true })),
  ];
  const activeTabId =
    panel === "document"
      ? selectedDocument
        ? `doc:${selectedDocument.id}`
        : "home"
      : (section ?? "home");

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
    <ResizableSidePanel open={open} panel={panel ?? "closed"} fullscreen={fullscreen}>
      <div className={panel === "find" ? "h-full min-h-0" : "hidden"}>{findPanel}</div>
      {open && tabsShown ? (
        <div className="flex h-full min-h-0 w-full flex-col">
          <PanelTabStrip
            tabs={stripTabs}
            activeId={activeTabId}
            onSelect={selectTab}
            onClose={closeTab}
            actions={
              <>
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
          {panel === "home" && active ? <PanelHome sections={available} onOpen={setPanel} /> : null}
          {panel === "document" && selectedDocument ? (
            <DocumentBody key={selectedDocument.id} document={selectedDocument} rpc={rpc} />
          ) : null}
          {section && active ? (
            <div className="rk-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-[17px]">
              <BotSettings
                key={active.id}
                bot={active}
                spaceName={spaceName}
                tab={section}
                showTabs={false}
                onTabChange={(tab: BotPanelTab) => {
                  setPanel(tab);
                  if (tab === "computer") void refreshThread(active.id).catch(() => undefined);
                }}
                computer={computerPanel}
                routines={routinesPanel}
                focusModel={modelFocusRequest}
                onOpenConnections={() => openSettings("models")}
                onOpenSettings={() => openSettings("bot-role", active.spaceId, active.id)}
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
                onExport={async () => {
                  const manifest = await rpc.export.bot({ botId: active.id });
                  const blob = new Blob([JSON.stringify(manifest, null, 2)], {
                    type: "application/json",
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `${active.name.toLowerCase().replace(/\s+/g, "-")}-export.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                onClear={() => onClearBot(active)}
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {open && panel !== "find" && !tabsShown ? (
        <div
          className={`rk-scroll h-full w-full overflow-y-auto px-5 pb-[17px] ${
            panel === "create-group" || panel === "import-agent" ? "py-[17px]" : ""
          }`}
        >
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
