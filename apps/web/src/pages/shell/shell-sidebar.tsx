import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@livingbot/contracts";
import { Button, Sidebar } from "@livingbot/ui-web";
import { Search, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { SidebarFooter } from "../../components/SidebarFooter";
import type { BotsSidebarDensity } from "../../lib/bots-sidebar-density-pref";
import { localConnected } from "../../lib/local-workbench";
import type { Panel } from "../../lib/right-panel-state";
import { WORKSPACE_RAIL_WIDTH } from "../../lib/workspace-rail";
import { ActivityList } from "../ActivityList";
import { SpaceSearchResults } from "../SpaceSearch";
import { SETTINGS_PANEL_DEFAULT } from "../settings-nav";
import type { SettingsSection } from "../shell-overlay";
import { SidebarHeader } from "./sidebar-header";
import type { SidebarSearch } from "./use-sidebar-search";
import type { WorkspaceView } from "./workspace-navigation";
import { WorkspaceNavigation } from "./workspace-navigation";

/** Focuses the search box once it renders, its text selected so typing replaces it. */
export function focusSidebarSearch() {
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLInputElement>('input[name="sidebar-search"]');
    input?.focus();
    input?.select();
  });
}

/** The bots sidebar: a drawer on phones, collapsible to icons elsewhere. */
export function ShellSidebar({
  isMobile,
  mobileOpen,
  setMobileOpen,
  density,
  collapsed,
  mini,
  setCollapsedPref,
  createMenuOpen,
  setCreateMenuOpen,
  search,
  bots,
  setPanel,
  navigate,
  setNewSpaceOpen,
  setCreateBotOpen,
  roster,
  archived,
  openSettings,
  workspaceView,
  settingsOpen,
  onWorkspaceNavigate,
}: {
  isMobile: boolean;
  mobileOpen: boolean;
  setMobileOpen: (open: boolean) => void;
  density: BotsSidebarDensity;
  collapsed: boolean;
  mini: boolean;
  setCollapsedPref: (collapsed: boolean) => void;
  createMenuOpen: boolean;
  setCreateMenuOpen: (open: boolean) => void;
  search: SidebarSearch;
  bots: Bot[];
  setPanel: (panel: Panel) => void;
  navigate: (path: string) => void;
  setNewSpaceOpen: (open: boolean) => void;
  setCreateBotOpen: (open: boolean) => void;
  roster: ReactNode;
  archived: ReactNode;
  openSettings: (section: SettingsSection) => void;
  workspaceView: WorkspaceView | null;
  settingsOpen: boolean;
  onWorkspaceNavigate: (view: WorkspaceView) => void;
}) {
  const { t } = useLingui();
  const local = localConnected();
  const {
    query,
    setQuery,
    searchResults,
    searchLoading,
    showSpaceSearch,
    jumpToSearchHit,
    activityMode,
    toggleActivityMode,
    activityFilters,
    setActivityFilters,
    activityFiltersExpanded,
    setActivityFiltersExpanded,
    activityFiltersId,
    activityFilterCount,
  } = search;
  const searchSlot = mini ? null : (
    <div
      data-testid="sidebar-search"
      className="app-no-drag flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 text-muted-foreground focus-within:border-ring"
    >
      <Search size={14} strokeWidth={1.8} aria-hidden="true" className="shrink-0" />
      <input
        value={activityMode ? activityFilters.query : query}
        onChange={(e) => {
          if (activityMode) setActivityFilters({ ...activityFilters, query: e.target.value });
          else setQuery(e.target.value);
        }}
        onKeyDown={(event) => {
          if (
            event.key !== "Escape" ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229
          )
            return;
          if (activityMode) {
            setActivityFilters({ ...activityFilters, query: "" });
            return;
          }
          setQuery("");
        }}
        placeholder={activityMode ? t`Search runs` : t`Search`}
        aria-label={activityMode ? t`Search runs` : t`Search`}
        autoComplete="off"
        name="sidebar-search"
        className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground/80"
      />
      {activityMode ? (
        <button
          type="button"
          aria-label={t`Filters`}
          aria-expanded={activityFiltersExpanded}
          aria-controls={activityFiltersId}
          onClick={() => setActivityFiltersExpanded((expanded) => !expanded)}
          className="relative grid size-5 shrink-0 place-items-center rounded-md hover:bg-accent hover:text-foreground"
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          {activityFilterCount > 0 ? (
            <span
              data-testid="activity-filter-indicator"
              aria-hidden="true"
              className="absolute end-0 top-0 size-1.5 rounded-full bg-primary"
            />
          ) : null}
        </button>
      ) : null}
    </div>
  );
  return (
    <>
      <button
        type="button"
        aria-label={t`Close navigation`}
        aria-hidden={mobileOpen ? undefined : true}
        inert={mobileOpen ? undefined : true}
        tabIndex={mobileOpen ? undefined : -1}
        onClick={() => setMobileOpen(false)}
        className={`absolute inset-y-0 end-0 start-[min(calc(100%-48px),316px)] z-30 bg-overlay transition-opacity duration-150 ease-out motion-reduce:transition-none md:hidden ${
          mobileOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <Sidebar
        collapsible={isMobile ? "none" : "icon"}
        side={document.documentElement.dir === "rtl" ? "right" : "left"}
        style={isMobile ? undefined : { insetInlineStart: WORKSPACE_RAIL_WIDTH }}
        data-testid="bots-sidebar"
        data-space-switch="sidebar"
        inert={isMobile && !mobileOpen ? true : undefined}
        aria-hidden={isMobile && !mobileOpen ? true : undefined}
        data-bots-sidebar-density={density}
        data-collapsed={collapsed ? "true" : "false"}
        className={
          isMobile
            ? `absolute inset-y-0 start-0 z-40 flex w-[calc(100%-48px)] max-w-[316px] shrink-0 flex-col border-e border-sidebar-border bg-sidebar transition-transform duration-200 ease-out motion-reduce:transition-none ${mobileOpen ? "translate-x-0" : "-translate-x-full rtl:translate-x-full"}`
            : "h-full overflow-hidden border-sidebar-border"
        }
      >
        <SidebarHeader
          mini={mini}
          createMenuOpen={createMenuOpen}
          setCreateMenuOpen={setCreateMenuOpen}
          activityMode={activityMode}
          toggleActivityMode={() => {
            if (mini) setCollapsedPref(false);
            toggleActivityMode();
          }}
          searchSlot={searchSlot}
          setBotsSidebarCollapsedPref={setCollapsedPref}
          bots={bots}
          setMobileSidebarOpen={setMobileOpen}
          setPanel={setPanel}
          navigate={navigate}
          setNewSpaceOpen={setNewSpaceOpen}
          setCreateBotOpen={setCreateBotOpen}
        />
        {isMobile ? (
          <WorkspaceNavigation
            view={workspaceView}
            settingsOpen={settingsOpen}
            onNavigate={(view) => {
              setMobileOpen(false);
              onWorkspaceNavigate(view);
            }}
          />
        ) : null}
        <div className="rk-scroll scroll-fade-y scroll-fade-12 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 pb-2.5">
          {showSpaceSearch && !mini ? (
            <SpaceSearchResults
              query={searchResults.query || query.trim()}
              conversations={searchResults.conversations}
              messageGroups={searchResults.messageGroups}
              files={searchResults.files}
              loading={searchLoading}
              onSelect={(hit) => jumpToSearchHit(hit)}
              bots={bots}
            />
          ) : (
            <>
              {activityMode && !mini ? (
                <ActivityList
                  filters={activityFilters}
                  onFiltersChange={setActivityFilters}
                  filtersExpanded={activityFiltersExpanded}
                  filtersId={activityFiltersId}
                  onOpenRun={(run) => {
                    setMobileOpen(false);
                    if (run.groupId) navigate(`/app/g/${run.groupId}`);
                    else navigate(`/app/${run.botId}`);
                  }}
                />
              ) : null}
              {roster}
            </>
          )}
          <div className={mini ? "hidden" : "contents"}>{archived}</div>
        </div>
        <ShellSidebarFooter mini={mini} />
      </Sidebar>
    </>
  );
}

function ShellSidebarFooter({ mini }: { mini: boolean }) {
  return <SidebarFooter mini={mini} local />;
}
