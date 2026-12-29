import { Trans, useLingui } from "@lingui/react/macro";
import type { NavLink } from "@livingbot/contracts";
import {
  Button,
  buttonVariants,
  Popover,
  PopoverContent,
  PopoverTrigger,
  toast,
} from "@livingbot/ui-web";
import {
  BookOpen,
  Download,
  FolderOpen,
  Gauge,
  Link2,
  LogOut,
  ScrollText,
  Settings,
  SquareKanban,
  Subtitles,
  UserPlus,
  UserRound,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { localVoiceFetch } from "../lib/local-workbench";
import type { SettingsPanel } from "../pages/settings-nav";
import { useSidebarUpdate } from "./DesktopUpdates";
import { IconTooltip } from "./IconTooltip";

type SkydiveUiState = "off" | "starting" | "idle" | "active" | "error";
type SkydiveActivity = "idle" | "listening" | "hearing" | "thinking" | "speaking";
type SkydiveControl = "place-captions" | "open-settings" | "stop";

const SKYDIVE_AVAILABLE_KEY = "livingbot.skydive.available";

function normalizeSkydiveState(value: unknown): SkydiveUiState {
  return value === "starting" || value === "idle" || value === "active" || value === "error"
    ? value
    : "off";
}

function normalizeSkydiveActivity(value: unknown): SkydiveActivity {
  return value === "listening" || value === "hearing" || value === "thinking" || value === "speaking"
    ? value
    : "idle";
}

/** The icon itself tells the story: logo at rest, spinner while booting, bars while talking,
 * dots while thinking, and a warning mark when something failed. */
function SkydiveGlyph({
  state,
  activity,
}: {
  state: SkydiveUiState;
  activity: SkydiveActivity;
}) {
  if (state === "starting") {
    return (
      <span aria-hidden="true" className="skydive-glyph skydive-glyph-busy">
        <span className="skydive-spinner" />
      </span>
    );
  }
  if (state === "error") {
    return (
      <span aria-hidden="true" className="skydive-glyph skydive-glyph-error">
        !
      </span>
    );
  }
  if (state === "active") {
    if (activity === "thinking") {
      return (
        <span aria-hidden="true" className="skydive-glyph skydive-glyph-active">
          <span className="skydive-dots">
            <i />
            <i />
            <i />
          </span>
        </span>
      );
    }
    const wave = activity === "speaking" || activity === "hearing" ? activity : "listening";
    return (
      <span aria-hidden="true" className="skydive-glyph skydive-glyph-active">
        <span className={`skydive-wave skydive-wave-${wave}`}>
          <i />
          <i />
          <i />
          <i />
        </span>
      </span>
    );
  }
  return <img src="/miniskydive.png" alt="" className="size-[20px] shrink-0 rounded-[5px]" />;
}

type Props = {
  mini?: boolean;
  /** A local install has no account menu; settings live in the rail. */
  local?: boolean;
  name?: string;
  initials?: string | null;
  image?: string | null;
  email?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSkills?: () => void;
  onBoard?: () => void;
  links?: NavLink[];
  onLink?: (link: NavLink) => void;
  onArtifacts?: () => void;
  onSettings?: (panel: SettingsPanel) => void;
  onUsage?: () => void;
  onInvite?: () => void;
  onLogOut?: () => void;
  signingOut?: boolean;
  logOutError?: string | null;
};

export function SidebarFooter({
  mini = false,
  local = false,
  name = "",
  initials,
  image,
  email,
  open = false,
  onOpenChange,
  onSkills,
  onBoard,
  links = [],
  onLink,
  onArtifacts,
  onSettings,
  onUsage,
  onInvite,
  onLogOut,
  signingOut = false,
  logOutError,
}: Props) {
  const { t } = useLingui();
  const update = useSidebarUpdate();
  const [skydiveAvailable, setSkydiveAvailable] = useState(() => {
    try {
      return localStorage.getItem(SKYDIVE_AVAILABLE_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [skydiveState, setSkydiveState] = useState<SkydiveUiState>("off");
  const [skydiveActivity, setSkydiveActivity] = useState<SkydiveActivity>("idle");
  const [skydiveBusy, setSkydiveBusy] = useState(false);
  const [skydiveMenu, setSkydiveMenu] = useState<{ left: number; top: number } | null>(null);
  const skydiveButtonRef = useRef<HTMLButtonElement | null>(null);
  const skydiveMenuRef = useRef<HTMLDivElement | null>(null);

  const refreshSkydiveStatus = useCallback(async () => {
    try {
      const response = await localVoiceFetch("/api/skydive/status", { method: "GET" });
      if (!response.ok) return;
      const status = (await response.json()) as {
        available?: boolean;
        state?: string;
        activity?: string;
      } | null;
      const available = Boolean(status?.available);
      setSkydiveAvailable(available);
      try {
        localStorage.setItem(SKYDIVE_AVAILABLE_KEY, available ? "1" : "0");
      } catch {
        // Storage can be unavailable in private shells; showing the entry is still safe.
      }
      setSkydiveState(available ? normalizeSkydiveState(status?.state) : "off");
      setSkydiveActivity(available ? normalizeSkydiveActivity(status?.activity) : "idle");
    } catch {
      // Keep the last known state; the next poll retries.
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const poll = () => {
      if (alive && !document.hidden) void refreshSkydiveStatus();
    };
    void refreshSkydiveStatus();
    const timer = window.setInterval(poll, 500);
    const onVisibility = () => {
      if (!document.hidden) void refreshSkydiveStatus();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshSkydiveStatus]);

  useEffect(() => {
    if (!skydiveMenu) return;
    const first = skydiveMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const menu = skydiveMenuRef.current;
      if (menu && event.target instanceof Node && menu.contains(event.target)) return;
      setSkydiveMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [skydiveMenu]);

  function skydiveButtonElement(): HTMLButtonElement | null {
    return (
      skydiveButtonRef.current ??
      document.querySelector<HTMLButtonElement>('[data-testid="skydive-button"]')
    );
  }

  function openSkydiveMenu() {
    const button = skydiveButtonElement();
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const width = 184;
    const height = 84;
    const compact = rect.width < 72;
    const left = compact
      ? Math.min(rect.right + 8, Math.max(8, window.innerWidth - width - 8))
      : Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    const top = compact
      ? Math.min(Math.max(8, rect.top), Math.max(8, window.innerHeight - height - 8))
      : Math.max(8, rect.top - height - 8);
    setSkydiveMenu({ left, top });
  }

  useEffect(() => {
    if (!skydiveMenu) return;
    const close = () => setSkydiveMenu(null);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [skydiveMenu]);

  async function postSkydiveControl(action: SkydiveControl) {
    const response = await localVoiceFetch("/api/skydive/control", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (!response.ok) throw new Error(String(response.status));
  }

  async function sendSkydiveControl(action: "place-captions" | "open-settings") {
    setSkydiveMenu(null);
    try {
      await postSkydiveControl(action);
      void refreshSkydiveStatus();
    } catch {
      toast.error("没能打开 MiniSkydive，确认它还在本机后再试一次");
    }
  }

  async function activateSkydive() {
    if (skydiveBusy) return;
    setSkydiveBusy(true);
    try {
      if (skydiveState === "active") {
        await postSkydiveControl("stop");
      } else {
        const response = await localVoiceFetch("/api/skydive/wake", { method: "POST" });
        if (!response.ok) throw new Error(String(response.status));
      }
      void refreshSkydiveStatus();
    } catch {
      toast.error("没能打开 MiniSkydive，确认它还在本机后再试一次");
    } finally {
      setSkydiveBusy(false);
    }
  }

  const [failedImage, setFailedImage] = useState<string | null>(null);
  const skydiveStatusText =
    skydiveState === "active"
      ? skydiveActivity === "thinking"
        ? t`正在思考，点击停止`
        : skydiveActivity === "speaking"
          ? t`正在回答，点击停止`
          : skydiveActivity === "hearing"
            ? t`正在听你说，点击停止`
            : t`正在听，点击停止`
      : skydiveState === "starting"
        ? t`正在启动…`
        : skydiveState === "error"
          ? t`出错了，点击重试`
          : t`叫 Sky 开始对话`;
  const skydiveLabel = `MiniSkydive · ${skydiveStatusText}`;
  const skydiveButtonClass = mini
    ? "grid size-9 shrink-0 place-items-center"
    : "flex h-9 min-w-0 flex-1 items-center justify-center gap-2 px-2.5 text-sm font-medium";
  return (
    <div
      data-testid="sidebar-footer"
      className={`flex shrink-0 items-center gap-2 bg-transparent ${mini ? "flex-col px-1 py-2" : "px-2.5 py-3"}`}
    >
      {local ? null : (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger
          data-testid="user-menu-trigger"
          aria-label={t`Account menu for ${name}`}
          className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-primary text-sm font-medium text-primary-foreground outline-none transition-colors hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          {image && failedImage !== image ? (
            <img
              src={image}
              alt=""
              className="size-full object-cover"
              onError={() => setFailedImage(image)}
            />
          ) : initials ? (
            initials
          ) : (
            <UserRound size={18} aria-hidden="true" />
          )}
        </PopoverTrigger>
        {open ? (
          <PopoverContent
            side="top"
            sideOffset={8}
            align="start"
            className="max-h-(--available-height) w-[295px] max-w-[calc(100vw-69px)] gap-0 overflow-y-auto p-1 *:shrink-0 data-closed:animate-none"
          >
            <div
              data-testid="account-menu-header"
              className="mb-1 min-w-0 border-b border-border px-2.5 py-2.5"
            >
              <p className="truncate text-sm font-medium">{name}</p>
              {email && email !== name ? (
                <p className="truncate text-xs text-muted-foreground">{email}</p>
              ) : null}
            </div>
            <Button
              variant="ghost"
              data-testid="account-menu-settings"
              className="h-9 w-full justify-start gap-2.5 font-normal"
              onClick={() => onSettings?.("global")}
            >
              <Settings className="text-muted-foreground" strokeWidth={1.75} />
              <Trans>Settings</Trans>
            </Button>
            <Button
              variant="ghost"
              className="h-9 w-full justify-start gap-2.5 font-normal"
              onClick={onSkills}
            >
              <ScrollText className="text-muted-foreground" strokeWidth={1.75} />
              <Trans>Skills</Trans>
            </Button>
            <Button
              variant="ghost"
              className="h-9 w-full justify-start gap-2.5 font-normal"
              onClick={onArtifacts}
            >
              <FolderOpen className="text-muted-foreground" strokeWidth={1.75} />
              <Trans>Artifacts</Trans>
            </Button>
            {onBoard ? (
              <Button
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                onClick={onBoard}
              >
                <SquareKanban className="text-muted-foreground" strokeWidth={1.75} />
                <Trans>Board</Trans>
              </Button>
            ) : null}
            {links.map((link) => (
              <Button
                key={link.id}
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                onClick={() => onLink?.(link)}
              >
                <Link2 className="text-muted-foreground" strokeWidth={1.75} />
                {link.label}
              </Button>
            ))}
            <Button
              variant="ghost"
              className="h-9 w-full justify-start gap-2.5 font-normal"
              onClick={onUsage}
            >
              <Gauge className="text-muted-foreground" strokeWidth={1.75} />
              <Trans>Usage</Trans>
            </Button>
            <div className="my-1 border-t border-border" />
            {onInvite ? (
              <Button
                variant="ghost"
                className="h-9 w-full justify-start gap-2.5 font-normal"
                onClick={onInvite}
              >
                <UserPlus className="text-muted-foreground" strokeWidth={1.75} />
                <Trans>Invite friends</Trans>
              </Button>
            ) : null}
            <a
              className={`${buttonVariants({ variant: "ghost" })} h-9 w-full justify-start gap-2.5 font-normal`}
              href="https://github.com/lostbird1994-debug/livingbot/blob/main/docs/self-host.md"
              target="_blank"
              rel="noreferrer"
            >
              <BookOpen className="text-muted-foreground" strokeWidth={1.75} />
              <Trans>Docs</Trans>
            </a>
            <div className="my-1 border-t border-border" />
            <Button
              variant="ghost"
              className="h-9 w-full justify-start gap-2.5 font-normal"
              disabled={signingOut}
              onClick={onLogOut}
            >
              <LogOut className="text-muted-foreground" strokeWidth={1.75} />
              <Trans>Log out</Trans>
            </Button>
            {logOutError ? (
              <p role="alert" className="px-2.5 pt-1 pb-2 text-[13px] text-destructive">
                {logOutError}
              </p>
            ) : null}
          </PopoverContent>
        ) : null}
      </Popover>
      )}
      {skydiveAvailable ? (
        <IconTooltip label={skydiveStatusText}>
          <button
            ref={skydiveButtonRef}
            type="button"
            data-testid="skydive-button"
            data-skydive-state={skydiveState}
            data-skydive-activity={skydiveState === "active" ? skydiveActivity : undefined}
            aria-label={skydiveLabel}
            aria-haspopup="menu"
            aria-expanded={skydiveMenu ? true : undefined}
            aria-busy={skydiveBusy || skydiveState === "starting"}
            title={t`右键：摆放字幕或设置`}
            onClick={() => void activateSkydive()}
            onContextMenu={(event) => {
              event.preventDefault();
              openSkydiveMenu();
            }}
            onKeyDown={(event) => {
              if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                event.preventDefault();
                openSkydiveMenu();
              }
            }}
            className={`skydive-entry skydive-entry-${skydiveState} relative outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
              mini ? "rounded-full" : "rounded-lg"
            } border border-[color-mix(in_srgb,var(--status-working)_28%,transparent)] bg-[color-mix(in_srgb,var(--status-working)_14%,transparent)] text-status-working hover:border-[color-mix(in_srgb,var(--status-working)_42%,transparent)] hover:bg-[color-mix(in_srgb,var(--status-working)_20%,transparent)] ${skydiveButtonClass}`}
          >
            <SkydiveGlyph state={skydiveState} activity={skydiveActivity} />
            {mini ? null : <span className="truncate">MiniSkydive</span>}
          </button>
        </IconTooltip>
      ) : null}
      {skydiveMenu
        ? createPortal(
            <div
              ref={skydiveMenuRef}
              role="menu"
              aria-label="MiniSkydive"
              data-testid="skydive-menu"
              className="fixed z-50 min-w-40 rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none"
              style={{ left: skydiveMenu.left, top: skydiveMenu.top }}
              onKeyDown={(event) => {
                const items = [
                  ...(skydiveMenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ??
                    []),
                ];
                const index = items.indexOf(document.activeElement as HTMLElement);
                if (event.key === "Escape") {
                  event.preventDefault();
                  setSkydiveMenu(null);
                  window.setTimeout(() => skydiveButtonElement()?.focus(), 0);
                } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const step = event.key === "ArrowDown" ? 1 : -1;
                  items[(index + step + items.length) % items.length]?.focus();
                } else if (event.key === "Tab") {
                  setSkydiveMenu(null);
                }
              }}
            >
              <button
                type="button"
                role="menuitem"
                data-testid="skydive-menu-place-captions"
                className="flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-hidden select-none hover:bg-accent focus:bg-accent focus:text-accent-foreground"
                onClick={() => void sendSkydiveControl("place-captions")}
              >
                <Subtitles
                  className="size-4 text-muted-foreground"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                {t`摆放字幕…`}
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="skydive-menu-settings"
                className="flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-hidden select-none hover:bg-accent focus:bg-accent focus:text-accent-foreground"
                onClick={() => void sendSkydiveControl("open-settings")}
              >
                <Settings
                  className="size-4 text-muted-foreground"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                {t`设置…`}
              </button>
            </div>,
            document.body,
          )
        : null}
      {update.available ? (
        <IconTooltip label={t`Install update`}>
          <Button
            size="icon-lg"
            className="rounded-full"
            aria-label={t`Install update`}
            disabled={update.busy}
            onClick={update.install}
          >
            <Download aria-hidden="true" />
          </Button>
        </IconTooltip>
      ) : null}
    </div>
  );
}
