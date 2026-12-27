import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@livingbot/contracts";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@livingbot/ui-web";
import { Bell, PanelLeftOpen, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { IconTooltip } from "../../components/IconTooltip";
import { desktopBridge, windowChromeKind } from "../../lib/desktop";
import type { Panel } from "../../lib/right-panel-state";
import { WindowChrome } from "../WindowChrome";
import { BotCreatePicker } from "./bot-picker";

export function SidebarHeader({
  mini = false,
  createMenuOpen,
  setCreateMenuOpen,
  activityMode,
  toggleActivityMode,
  searchSlot,
  setBotsSidebarCollapsedPref,
  bots,
  setMobileSidebarOpen,
  setPanel,
  navigate,
  setNewSpaceOpen,
  setCreateBotOpen,
}: {
  mini?: boolean;
  createMenuOpen: boolean;
  setCreateMenuOpen: (open: boolean) => void;
  activityMode: boolean;
  toggleActivityMode: () => void;
  /** The always-present search field that shares this row on wide sidebars. */
  searchSlot?: ReactNode;
  setBotsSidebarCollapsedPref: (collapsed: boolean) => void;
  bots: Bot[];
  setMobileSidebarOpen: (open: boolean) => void;
  setPanel: (panel: Panel) => void;
  navigate: (path: string) => void;
  setNewSpaceOpen: (open: boolean) => void;
  setCreateBotOpen: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const hasWindowChrome = Boolean(desktopBridge());
  // The rail already clears the macOS traffic lights, so the sidebar header needs
  // no extra spacer on the left; only Windows/Linux custom window buttons remain.
  const showsWindowControls = windowChromeKind(desktopBridge()) === "controls";
  const toggleLabel = t`Show bots`;
  return (
    <div
      className={`app-drag flex items-center ${mini ? `flex-col gap-2 px-0 pb-2 ${hasWindowChrome ? "pt-4" : "pt-2"}` : "gap-2 px-3 pb-3 pt-4"}`}
    >
      {showsWindowControls ? <WindowChrome /> : null}
      {!mini && !hasWindowChrome ? (
        <button
          type="button"
          onClick={() => navigate("/app?view=bots")}
          aria-label="LivingBot 首页"
          className="app-no-drag flex shrink-0 items-center gap-2 text-base font-semibold tracking-tight"
        >
          <img src="/favicon.png" alt="" className="size-7 object-contain" />
          LivingBot
        </button>
      ) : null}
      {!mini && searchSlot ? <div className="min-w-0 flex-1">{searchSlot}</div> : null}
      <div className={`relative flex shrink-0 items-center gap-0.5 ${mini ? "flex-col" : ""}`}>
        <IconTooltip label={t`Activity`}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t`Activity`}
            aria-pressed={activityMode}
            data-activity-mode={activityMode ? "on" : "off"}
            onClick={toggleActivityMode}
            className={`app-no-drag flex h-7 w-7 items-center justify-center rounded-full ${
              activityMode
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground/70 hover:text-foreground/75"
            }`}
          >
            <Bell
              size={15}
              strokeWidth={1.8}
              fill={activityMode ? "currentColor" : "none"}
              aria-hidden="true"
            />
          </Button>
        </IconTooltip>
        {mini ? (
          <IconTooltip label={toggleLabel}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="app-no-drag hidden h-7 w-7 items-center justify-center rounded-full text-muted-foreground/70 hover:text-foreground/75 md:inline-flex"
              aria-label={toggleLabel}
              data-testid="restore-bots-sidebar"
              onClick={() => setBotsSidebarCollapsedPref(false)}
            >
              <PanelLeftOpen size={15} strokeWidth={1.8} aria-hidden="true" />
            </Button>
          </IconTooltip>
        ) : null}
        <Popover open={createMenuOpen} onOpenChange={setCreateMenuOpen}>
          <IconTooltip label={t`Create`}>
            <PopoverTrigger
              className="app-no-drag flex size-7 items-center justify-center rounded-full text-muted-foreground/70 outline-none hover:text-foreground/75 focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t`Create`}
              data-testid="create-menu-trigger"
            >
              <Plus size={15} strokeWidth={1.8} aria-hidden="true" />
            </PopoverTrigger>
          </IconTooltip>
          {/* Unmount with the state change so the panel it opens never coexists with the menu. */}
          {createMenuOpen ? (
            <PopoverContent
              align="end"
              className="app-no-drag w-auto gap-0 overflow-hidden p-0 data-closed:animate-none"
            >
              <BotCreatePicker
                bots={bots}
                onCreateBot={() => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  setCreateBotOpen(true);
                }}
                onOpenBot={(id) => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  navigate(`/app/${id}`);
                }}
                onCreateGroup={() => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  setPanel("create-group");
                }}
                onCreateSpace={() => {
                  setCreateMenuOpen(false);
                  setMobileSidebarOpen(false);
                  setNewSpaceOpen(true);
                }}
              />
            </PopoverContent>
          ) : null}
        </Popover>
      </div>
    </div>
  );
}
