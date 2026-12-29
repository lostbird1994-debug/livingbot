import { useLingui } from "@lingui/react/macro";
import type { Bot, SpaceMemoryConfig, SpaceNavigation } from "@livingbot/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from "@livingbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApprovalRulesSettings } from "../components/ApprovalRulesSettings";
import { InheritanceBadge } from "../components/InheritanceBadge";
import { SETTINGS_CONTENT_WIDTH } from "../components/SettingsRows";
import { SharedRulesSettings } from "../components/SharedRulesSettings";
import { ShortcutSettings } from "../components/ShortcutSettings";
import { SystemSettings } from "../components/SystemSettings";
import { useSpaceQueries } from "../lib/query";
import { SpaceRpcProvider, useSpaceRpc } from "../lib/space-rpc";
import { GeneralSettingsPanels, UsageSettingsPanel } from "./AccountSettingsOverlay";
import { BotChannelsSection } from "./BotChannelsSection";
import { DailyMaintenanceSettings } from "./DailyMaintenanceSettings";
import { GlobalDailyMaintenanceSettings } from "./GlobalDailyMaintenanceSettings";
import { GlobalNotificationSettings } from "./GlobalNotificationSettings";
import { LocalKnowledgeSettings } from "./LocalKnowledgeSettings";
import { ModelSettingsOverlay } from "./ModelSettingsOverlay";
import { MotionSettings } from "./MotionSettings";
import {
  NativeAdministratorSettings,
  NativeAdvancedSettings,
  NativeMemorySettings,
} from "./NativeSystemSettings";
import { SpaceRulesSection } from "./SpaceRulesSection";
import { SkydiveModelSettings } from "./SkydiveModelSettings";
import { BotFileFenceSettings, FileFenceSettings, GroupFileFenceSettings } from "./FileFenceSettings";
import { GroupApprovalSettings } from "./GroupApprovalSettings";
import { GroupChatSettings } from "./GroupChatSettings";
import { BotModelSettings, GroupModelSettings } from "./ModelInheritanceSettings";
import { SpaceSettingsPanel } from "./SpaceSettingsPanel";
import type { SettingsPanel } from "./settings-nav";
import {
  groupSettingsNav,
  settingsPanelOf,
  useSettingsNavItems,
  useSettingsPanelLabels,
} from "./settings-nav";
import type { BotSettingsPage } from "./shell/bot-panel";
import { BotSettings } from "./shell/bot-panel";
import type { SettingsSpace } from "./shell/dialogs";
import type { SettingsSection } from "./shell-overlay";
import { VoiceSettingsOverlay } from "./VoiceSettingsOverlay";
import { WebSearchSettings } from "./WebSearchSettings";
import "./settings-layout.css";

/** Which workspace or bot a panel edits, shown above its pages so the target is never implied. */
function ScopeBar({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <div data-testid="settings-scope" className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <span className="shrink-0 text-[12.5px] text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function WorkspaceScope({
  spaces,
  space,
  onSpaceChange,
  disabled = false,
}: {
  spaces: { id: string; name: string }[];
  space: SettingsSpace | null;
  onSpaceChange: (spaceId: string) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  return (
    <ScopeBar label={t`Editing`}>
      <NativeSelect
        aria-label="分组"
        className="max-w-64"
        value={space?.id ?? ""}
        disabled={disabled || spaces.length < 2}
        onChange={(event) => {
          if (event.target.value) onSpaceChange(event.target.value);
        }}
      >
        {spaces.length ? null : <NativeSelectOption value="">还没有分组</NativeSelectOption>}
        {spaces.map((option) => (
          <NativeSelectOption key={option.id} value={option.id}>
            {option.id === "local" ? "未分组" : option.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </ScopeBar>
  );
}

/** A bot somewhere in the account, with the space it lives in so a picker can cross spaces. */
type BotChoice = { id: string; name: string; spaceId: string; spaceName: string };

function botChoicesOf(navigation: SpaceNavigation | undefined): BotChoice[] {
  return (navigation?.spaces ?? []).flatMap((space) =>
    space.bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      spaceId: bot.spaceId ?? space.id,
      spaceName: space.name,
    })),
  );
}

function BotScope({
  bots,
  botId,
  onBotChange,
  disabled = false,
}: {
  bots: BotChoice[];
  botId: string | null;
  onBotChange: (botId: string) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const bySpace = new Map<string, { name: string; bots: BotChoice[] }>();
  for (const bot of bots) {
    const group = bySpace.get(bot.spaceId) ?? { name: bot.spaceName, bots: [] };
    group.bots.push(bot);
    bySpace.set(bot.spaceId, group);
  }
  return (
    <ScopeBar label={t`Editing`}>
      <NativeSelect
        aria-label={t`Bot`}
        className="max-w-64"
        value={botId ?? ""}
        disabled={disabled || bots.length < 2}
        onChange={(event) => {
          if (event.target.value) onBotChange(event.target.value);
        }}
      >
        {bots.length ? null : <NativeSelectOption value="">还没有 Bot</NativeSelectOption>}
        {bySpace.size > 1
          ? [...bySpace.entries()].map(([spaceId, group]) => (
              <NativeSelectOptGroup key={spaceId} label={group.name}>
                {group.bots.map((bot) => (
                  <NativeSelectOption key={bot.id} value={bot.id}>
                    {bot.name}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
            ))
          : bots.map((bot) => (
              <NativeSelectOption key={bot.id} value={bot.id}>
                {bot.name}
              </NativeSelectOption>
            ))}
      </NativeSelect>
    </ScopeBar>
  );
}

/** The account's own settings: one copy every workspace starts from. */
function GlobalPages({
  section,
  email,
  name,
  timezone,
  onTimezoneChange,
  onVoiceBusy,
  onClose,
}: {
  section: SettingsSection;
  email?: string | null;
  name: string;
  timezone: string | null;
  onTimezoneChange: (timezone: string) => Promise<void>;
  onVoiceBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  if (section === "memory") return <NativeMemorySettings onBusyChange={onVoiceBusy} />;
  if (section === "advanced") return <NativeAdvancedSettings onBusyChange={onVoiceBusy} />;
  if (section === "administrator") return <NativeAdministratorSettings />;
  if (section === "maintenance") return <GlobalDailyMaintenanceSettings />;
  if (section === "notifications") return <GlobalNotificationSettings />;
  if (section === "system") return <SystemSettings />;
  if (section === "rules") return <SharedRulesSettings />;
  if (section === "shortcuts") return <ShortcutSettings />;
  if (section === "motion") return <MotionSettings />;
  if (section === "general" || section === "chat" || section === "regional") {
    return (
      <GeneralSettingsPanels
        section={section === "general" ? "appearance" : section}
        email={email}
        name={name}
        timezone={timezone}
        onTimezoneChange={onTimezoneChange}
      />
    );
  }
  if (section === "confirmations") return <ApprovalRulesSettings scope="account" />;
  if (section === "models") {
    return (
      <ModelSettingsOverlay embedded scope="account" onClose={onClose} onBusyChange={onVoiceBusy} />
    );
  }
  if (section === "voice") {
    return (
      <VoiceSettingsOverlay embedded scope="account" onClose={onClose} onBusyChange={onVoiceBusy} />
    );
  }
  if (section === "skydive") return <SkydiveModelSettings />;
  if (section === "web-search") return <WebSearchSettings />;
  if (section === "file-fence") return <FileFenceSettings />;
  return null;
}

/** The memory provider the bound workspace uses. */
function MemoryPage({
  spaceId,
  onClose,
  onBusyChange,
}: {
  spaceId?: string;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  void onClose;
  void onBusyChange;
  return <LocalKnowledgeSettings spaceId={spaceId} />;
}

/** Usage for the bound workspace, read on its own so switching workspaces follows along. */
function UsagePage() {
  const queries = useSpaceQueries();
  const usage = useQuery(queries.usage.summary.queryOptions());
  const ref = useRef<HTMLDivElement>(null);
  return <UsageSettingsPanel usage={usage.data ?? null} panelRef={ref} />;
}

/** One workspace's own settings. */
function WorkspacePages({
  section,
  space,
  onRenameSpace,
  onClose,
  onBusyChange,
  onSectionChange,
}: {
  section: SettingsSection;
  space: SettingsSpace | null;
  onRenameSpace?: (spaceId: string, name: string) => Promise<void>;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  onSectionChange: (section: SettingsSection) => void;
}) {
  if (section === "space") {
    return space ? (
      <SpaceSettingsPanel
        key={space.id}
        space={space}
        onRename={(name) => onRenameSpace?.(space.id, name) ?? Promise.resolve()}
        onBusyChange={onBusyChange}
        onOpenSection={onSectionChange}
      />
    ) : null;
  }
  if (section === "space-rules") {
    return space ? <SpaceRulesSection space={space} /> : null;
  }
  if (section === "space-chat") {
    return space ? <GroupChatSettings spaceId={space.id} spaceName={space.name} /> : null;
  }
  if (section === "space-models") {
    return space ? <GroupModelSettings spaceId={space.id} spaceName={space.name} /> : null;
  }
  if (section === "space-voice") {
    return (
      <VoiceSettingsOverlay
        embedded
        scope="space"
        onClose={onClose}
        onBusyChange={onBusyChange}
      />
    );
  }
  if (section === "space-confirmations") {
    return space ? <GroupApprovalSettings spaceId={space.id} /> : null;
  }
  if (section === "space-maintenance") {
    return space ? <GlobalDailyMaintenanceSettings spaceId={space.id} /> : null;
  }
  if (section === "space-file-fence") {
    return space ? <GroupFileFenceSettings spaceId={space.id} /> : null;
  }
  if (section === "space-tools") {
    return (
      <div className="space-y-4" data-testid="group-tools-settings">
        <p className="text-sm text-muted-foreground">
          工具与连接由所有 Bot 共用，分组不单独设置。某个 Bot 的权限在「Bot → 工具与连接」里查看。
        </p>
      </div>
    );
  }
  if (section === "memory") {
    return <MemoryPage spaceId={space?.id} onClose={onClose} onBusyChange={onBusyChange} />;
  }
  if (section === "usage") return <UsagePage />;
  return null;
}

/** The section id a Bot page lives at. */
const BOT_PAGES: Partial<Record<SettingsSection, BotSettingsPage>> = {
  "bot-role": "role",
  "bot-model": "model",
  "bot-appearance": "appearance",
  "bot-notifications": "notifications",
  "bot-memory": "memory",
  "bot-voice": "voice",
  "bot-tools": "tools",
  "bot-channels": "channels",
};

/** One bot's own settings; the shared header selects its target. */
function BotPages({
  section,
  botId,
  onBusyChange,
}: {
  section: SettingsSection;
  botId: string | null;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const bots = (botsQuery.data ?? []).filter((bot) => !bot.archivedAt);
  const bot: Bot | undefined = botId
    ? bots.find((item) => item.id === botId)
    : bots[0];
  const memoryQuery = useQuery({
    ...queries.memory.providerConfig.queryOptions(),
    enabled: Boolean(bot),
  });
  const page = BOT_PAGES[section] ?? "role";
  return (
    <div
      data-testid="settings-scroll"
      className="settings-content rk-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
    >
      <div className={`settings-page-content space-y-4 ${SETTINGS_CONTENT_WIDTH}`}>
        {bot ? (
          <>
            {section === "bot-review" ? (
              <DailyMaintenanceSettings key={bot.id} botId={bot.id} />
            ) : section === "bot-file-fence" ? (
              <BotFileFenceSettings
                key={bot.id}
                botId={bot.id}
                spaceId={bot.spaceId ?? "local"}
              />
            ) : page === "model" ? (
              <BotModelSettings key={bot.id} botId={bot.id} botName={bot.name} />
            ) : page === "memory" ? (
              <LocalKnowledgeSettings key={bot.id} botId={bot.id} onBusyChange={onBusyChange} />
            ) : page === "tools" ? (
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">工具与连接由所有 Bot 共用，不按 Bot 分开设置。</p>
                <div className="flex flex-wrap gap-3">
                  <a
                    href="/app?view=abilities"
                    className="inline-flex h-9 items-center rounded-lg border border-border px-3 text-sm hover:bg-accent"
                  >
                    共享能力
                  </a>
                </div>
              </div>
            ) : page === "channels" ? (
              <BotChannelsSection key={bot.id} botId={bot.id} />
            ) : (
              <BotSettings
                key={bot.id}
                page={page}
                bot={bot}
                memoryProviderConfigured={memoryQuery.data != null}
                onSave={async ({ computerMode, ...patch }) => {
                  onBusyChange(true);
                  try {
                    if (computerMode !== undefined && computerMode !== bot.computerMode) {
                      await rpc.bots.setComputer({ botId: bot.id, mode: computerMode });
                    }
                    await rpc.bots.update({ botId: bot.id, ...patch });
                    await queryClient.invalidateQueries({ queryKey: queries.bots.list.queryKey() });
                  } finally {
                    onBusyChange(false);
                  }
                }}
              />
            )}
          </>
        ) : botsQuery.isPending ? null : (
          <div className="space-y-1">
            <p className="text-sm text-foreground">还没有 Bot</p>
            <p className="text-[13px] text-muted-foreground">
              {t`Create a bot in the sidebar to configure it here.`}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export function SettingsOverlay({
  embedded = false,
  space,
  spaces = [],
  onSpaceChange,
  onRenameSpace,
  botId = null,
  onBotChange,
  email,
  name,
  timezone,
  onTimezoneChange,
  requestedSection,
  onSectionChange,
  onClose,
  onVoiceStatusMaybeChanged,
  onBusyChange,
}: {
  onBusyChange?: (busy: boolean) => void;
  embedded?: boolean;
  /** The space the workspace panel edits; it need not be the selected space. */
  space?: SettingsSpace | null;
  spaces?: { id: string; name: string }[];
  onSpaceChange?: (spaceId: string) => void;
  onRenameSpace?: (spaceId: string, name: string) => Promise<void>;
  /** The bot the bot panel edits; null follows the first bot of the workspace. */
  botId?: string | null;
  onBotChange?: (botId: string) => void;
  email?: string | null;
  name: string;
  timezone: string | null;
  onTimezoneChange: (timezone: string) => Promise<void>;
  requestedSection: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  onClose: () => void;
  onVoiceStatusMaybeChanged?: () => void | Promise<void>;
}) {
  const { t } = useLingui();
  const panelRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (embedded) setHost(document.getElementById("workspace-settings-host"));
  }, [embedded]);
  const [settingsSearch, setSettingsSearch] = useState("");
  // Voice, memory and a workspace's own pages each hold the dialog while they save.
  const [busy, setBusy] = useState(false);
  const native = true;
  const panelLabels = useSettingsPanelLabels();
  const availability = {
    native,
    messaging: false,
    wallet: false,
    computer: false,
    billing: false,
    updates: false,
  };
  const globalNav = useSettingsNavItems("global", availability);
  const workspaceNav = useSettingsNavItems("workspace", availability);
  const botNav = useSettingsNavItems("bot", availability);
  const groups = [
    { panel: "global" as const, items: globalNav },
    { panel: "workspace" as const, items: workspaceNav },
    { panel: "bot" as const, items: botNav },
  ];
  const allItems = groups.flatMap((group) => group.items);
  const oldSection: Partial<Record<SettingsSection, SettingsSection>> = {
    data: "advanced",
    vault: "general",
    "space-vault": "general",
    wallet: "general",
    billing: "general",
    updates: "general",
    messaging: "general",
    computer: "general",
  };
  const requested = oldSection[requestedSection] ?? requestedSection;
  const section = allItems.some((item) => item.id === requested) ? requested : "general";
  const panel: SettingsPanel = settingsPanelOf(section, native);
  const queries = useSpaceQueries();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const botChoices = useMemo(() => botChoicesOf(navigation.data), [navigation.data]);
  // A named bot may live in another space; with no bot named, the bound space's first bot leads.
  const activeBot =
    botChoices.find((bot) => bot.id === botId) ??
    botChoices.find((bot) => bot.spaceId === space?.id) ??
    botChoices[0] ??
    null;
  const navItems = groups.find((group) => group.panel === panel)!.items;
  const term = settingsSearch.trim().toLocaleLowerCase();
  // The nav lists one panel at a time, so a search narrows that panel instead of jumping scope.
  const visibleGroups = groupSettingsNav(panel, navItems, native)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) =>
        `${item.label} ${item.keywords ?? ""}`.toLocaleLowerCase().includes(term),
      ),
    }))
    .filter((group) => group.items.length > 0);
  const visibleItems = visibleGroups.flatMap((group) => group.items);
  const panelBusy = busy;
  useEffect(() => {
    onBusyChange?.(panelBusy);
    return () => onBusyChange?.(false);
  }, [panelBusy, onBusyChange]);
  // Every panel acts on one target: the workspace panel binds the space it edits, the bot
  // panel binds the space its bot lives in (the picker may cross spaces), the global panel reads account-wide.
  const boundSpaceId =
    panel === "global"
      ? null
      : panel === "bot"
        ? (activeBot?.spaceId ?? space?.id ?? null)
        : (space?.id ?? null);

  const sectionTitle = navItems.find((item) => item.id === section)?.label ?? panelLabels[panel];

  async function refreshVoiceStatus() {
    await onVoiceStatusMaybeChanged?.();
  }

  // Leaving is immediate, so the URL updates in the same tick; voice readiness refreshes behind it.
  function leaveSettings(next: () => void) {
    if (panelBusy) return;
    void refreshVoiceStatus();
    next();
  }

  function requestClose() {
    leaveSettings(onClose);
  }

  const content = (
    <div
      ref={panelRef}
      data-testid="user-settings"
      data-settings-section={section}
      data-settings-panel={panel}
      className="settings-workspace flex h-full min-h-0 min-w-0 flex-1 flex-col bg-sidebar"
    >
      {embedded ? (
        <h2 className="sr-only">设置</h2>
      ) : (
        <DialogTitle className="sr-only">设置</DialogTitle>
      )}
      <div className="settings-shell">
        <aside className="settings-sidebar">
          <div className="settings-search app-no-drag">
            <Search className="settings-search__icon" />
            <Input
              type="search"
              aria-label="搜索设置"
              placeholder="搜索设置"
              value={settingsSearch}
              disabled={panelBusy}
              onChange={(event) => setSettingsSearch(event.target.value)}
              className="ps-7 text-[13px]"
            />
          </div>
          <fieldset aria-label="设置范围" className="settings-scope app-no-drag">
            {(["global", "workspace", "bot"] as const).map((target) => (
              <button
                key={target}
                type="button"
                className="settings-scope__item"
                aria-pressed={panel === target}
                disabled={panelBusy}
                onClick={() => {
                  setSettingsSearch("");
                  onSectionChange(
                    target === "global" ? "general" : target === "workspace" ? "space" : "bot-role",
                  );
                }}
              >
                {target === "global" ? "全局" : target === "workspace" ? "分组" : "Bot"}
              </button>
            ))}
          </fieldset>
          <div className="settings-scope-divider" aria-hidden="true" />
          <nav
            data-testid="settings-nav"
            aria-label="设置分类"
            className="settings-nav rk-scroll app-no-drag"
          >
            {visibleGroups.map((group) => (
              <section key={group.label}>
                <h2 className="settings-nav-group__title">{group.label}</h2>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`settings-nav-${item.id}`}
                      aria-current={item.id === section ? "page" : undefined}
                      disabled={panelBusy}
                      onClick={() => onSectionChange(item.id)}
                      className="settings-nav-item"
                    >
                      <Icon className="settings-nav-item__icon" strokeWidth={1.6} />
                      <span className="settings-nav-item__label">{item.label}</span>
                    </button>
                  );
                })}
              </section>
            ))}
            {!visibleItems.length && (
              <p role="status" className="px-2.5 py-1 text-[13px] text-muted-foreground">
                没有匹配的设置
              </p>
            )}
          </nav>
          <div className="settings-mobile-nav">
            <NativeSelect
              aria-label="设置分类"
              value={visibleItems.some((item) => item.id === section) ? section : ""}
              disabled={panelBusy}
              onChange={(event) => onSectionChange(event.target.value as SettingsSection)}
            >
              <NativeSelectOption value="" disabled>
                {visibleItems.length ? "选择设置" : "没有匹配的设置"}
              </NativeSelectOption>
              {visibleGroups.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.items.map((item) => (
                    <NativeSelectOption key={item.id} value={item.id}>
                      {item.label}
                    </NativeSelectOption>
                  ))}
                </optgroup>
              ))}
            </NativeSelect>
          </div>
        </aside>
        <div className="settings-main">
          <div data-testid="settings-header" className="settings-head">
            <h2 className="settings-page-heading">{sectionTitle}</h2>
            <div className="settings-head__right app-no-drag">
              <SpaceRpcProvider spaceId={boundSpaceId}>
                {panel === "global" ? null : panel === "workspace" ? (
                  <WorkspaceScope
                    disabled={panelBusy}
                    spaces={spaces}
                    space={space ?? null}
                    onSpaceChange={(next) => onSpaceChange?.(next)}
                  />
                ) : (
                  <BotScope
                    bots={botChoices}
                    botId={activeBot?.id ?? null}
                    disabled={panelBusy}
                    onBotChange={(next) => onBotChange?.(next)}
                  />
                )}
              </SpaceRpcProvider>
              <Button
                aria-label={t`Close settings`}
                variant="ghost"
                size="icon-sm"
                disabled={panelBusy}
                onClick={requestClose}
              >
                <XIcon />
              </Button>
            </div>
          </div>
          <SpaceRpcProvider spaceId={boundSpaceId}>
            {panel === "bot" ? (
              <BotPages section={section} botId={activeBot?.id ?? null} onBusyChange={setBusy} />
            ) : (
              <div
                key={boundSpaceId ?? panel}
                data-testid="settings-scroll"
                className="settings-content rk-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
              >
                <div className="settings-page-content w-full min-w-0">
                  {panel === "workspace" ? (
                    <WorkspacePages
                      section={section}
                      space={space ?? null}
                      onRenameSpace={onRenameSpace}
                      onClose={requestClose}
                      onBusyChange={setBusy}
                      onSectionChange={onSectionChange}
                    />
                  ) : (
                    <GlobalPages
                      section={section}
                      email={email}
                      name={name}
                      timezone={timezone}
                      onTimezoneChange={onTimezoneChange}
                      onVoiceBusy={setBusy}
                      onClose={requestClose}
                    />
                  )}
                </div>
              </div>
            )}
          </SpaceRpcProvider>
        </div>
      </div>
    </div>
  );
  if (embedded) return host ? createPortal(content, host) : null;
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        if (panelBusy) {
          details.cancel();
          return;
        }
        requestClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={() => panelRef.current}
        className="flex h-[680px] max-h-[calc(100%-2rem)] w-[920px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-2xl bg-sidebar p-0 sm:max-w-[920px]"
      >
        {content}
      </DialogContent>
    </Dialog>
  );
}
