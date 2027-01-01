import { Button } from "@livingbot/ui-web";
import {
  ChartLine,
  Folder,
  LayoutGrid,
  Library,
  List,
  MessageSquare,
  Settings,
  Target,
  Wrench,
} from "lucide-react";
import { FeedbackHistoryEntry } from "../../components/feedback-tickets";
import { IconTooltip } from "../../components/IconTooltip";
import { UserAvatar } from "../../components/UserAvatar";
import { desktopBridge, windowChromeKind } from "../../lib/desktop";
import type { UserProfile } from "../../lib/user-profile";
import { WORKSPACE_RAIL_WIDTH } from "../../lib/workspace-rail";

export type WorkspaceView =
  | "bots"
  | "tasks"
  | "goals"
  | "deliveries"
  | "warehouse"
  | "abilities"
  | "insights";

export function workspaceView(value: string | null): WorkspaceView | null {
  return value === "bots" ||
    value === "tasks" ||
    value === "goals" ||
    value === "deliveries" ||
    value === "warehouse" ||
    value === "abilities" ||
    value === "insights"
    ? value
    : null;
}

const destinations = [
  { id: "bots", label: "广场", icon: LayoutGrid },
  { id: "tasks", label: "任务", icon: List },
  { id: "goals", label: "目标", icon: Target },
  { id: "deliveries", label: "产出", icon: Folder },
  { id: "warehouse", label: "资料仓库", icon: Library },
  { id: "abilities", label: "共享能力", icon: Wrench },
  { id: "insights", label: "运行看板", icon: ChartLine },
] as const;

/** The active entry takes a soft tint of the theme's primary color and a primary icon. */
function destinationTone(active: boolean) {
  return active
    ? "bg-primary/12 text-primary hover:bg-primary/18"
    : "text-muted-foreground hover:bg-accent hover:text-foreground";
}

/** The narrow desktop rail: the user's avatar, chats, the global destinations, and settings. */
export function WorkspaceRail({
  view,
  settingsOpen,
  onOpenChat,
  onNavigate,
  profile,
  onOpenProfile,
  onOpenSettings,
}: {
  view: WorkspaceView | null;
  settingsOpen: boolean;
  onOpenChat: () => void;
  onNavigate: (view: WorkspaceView) => void;
  /** The local user's profile; shown at the top of the rail when present. */
  profile?: UserProfile;
  onOpenProfile?: () => void;
  onOpenSettings?: () => void;
}) {
  // On macOS the traffic lights sit over the rail's top-left corner, so entries start below them.
  const clearsWindowControls = windowChromeKind(desktopBridge()) === "darwin";
  const chatActive = !settingsOpen && view === null;
  return (
    <nav
      aria-label="工作区导航"
      data-testid="workspace-rail"
      style={{ width: WORKSPACE_RAIL_WIDTH }}
      className={`app-drag hidden h-full shrink-0 flex-col items-center gap-1.5 border-e border-sidebar-border bg-sidebar md:flex ${
        clearsWindowControls ? "pt-12" : "pt-3"
      }`}
    >
      {profile && onOpenProfile ? (
        <IconTooltip label={profile.name || "个人资料"} side="right">
          <button
            type="button"
            data-testid="user-profile-trigger"
            aria-label="个人资料"
            onClick={onOpenProfile}
            className="app-no-drag grid size-10 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <UserAvatar profile={profile} size={32} />
          </button>
        </IconTooltip>
      ) : null}
      <IconTooltip label="会话" side="right">
        <Button
          variant="ghost"
          aria-label="会话"
          aria-current={chatActive ? "page" : undefined}
          onClick={onOpenChat}
          className={`app-no-drag size-10 rounded-xl ${destinationTone(chatActive)}`}
        >
          <MessageSquare className="size-5" strokeWidth={1.7} />
        </Button>
      </IconTooltip>
      {destinations.map(({ id, label, icon: Icon }) => {
        const active = !settingsOpen && view === id;
        return (
          <IconTooltip key={id} label={label} side="right">
            <Button
              variant="ghost"
              aria-label={label}
              aria-current={active ? "page" : undefined}
              onClick={() => onNavigate(id)}
              className={`app-no-drag size-10 rounded-xl ${destinationTone(active)}`}
            >
              <Icon className="size-5" strokeWidth={1.7} />
            </Button>
          </IconTooltip>
        );
      })}
      <div className="mt-auto flex flex-col items-center gap-1.5 pb-3">
        <IconTooltip label="反馈记录" side="right">
          <span className="inline-flex">
            <FeedbackHistoryEntry variant="rail" />
          </span>
        </IconTooltip>
        {onOpenSettings ? (
          <IconTooltip label="设置" side="right">
            <Button
              variant="ghost"
              aria-label="设置"
              data-testid="rail-settings-button"
              onClick={onOpenSettings}
              className={`app-no-drag size-10 rounded-xl ${destinationTone(settingsOpen)}`}
            >
              <Settings className="size-5" strokeWidth={1.7} />
            </Button>
          </IconTooltip>
        ) : null}
      </div>
    </nav>
  );
}

/** Labeled destinations for the mobile navigation drawer. */
export function WorkspaceNavigation({
  view,
  settingsOpen,
  onNavigate,
}: {
  view: WorkspaceView | null;
  settingsOpen: boolean;
  onNavigate: (view: WorkspaceView) => void;
}) {
  return (
    <nav aria-label="工作区导航" className="flex shrink-0 flex-col gap-0.5 px-3 pb-2">
      {destinations.map(({ id, label, icon: Icon }) => {
        const active = !settingsOpen && view === id;
        return (
          <Button
            key={id}
            variant="ghost"
            aria-label={label}
            aria-current={active ? "page" : undefined}
            onClick={() => onNavigate(id)}
            className={`h-9 justify-start gap-3 rounded-xl px-3 font-normal ${destinationTone(active)}`}
          >
            <Icon className="size-[18px] shrink-0" strokeWidth={1.7} />
            {label}
          </Button>
        );
      })}
      <div className="my-1 border-t border-border" />
      <FeedbackHistoryEntry variant="list" />
    </nav>
  );
}
