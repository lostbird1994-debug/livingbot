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
  UserPlus,
  UserRound,
} from "lucide-react";
import { useEffect, useState } from "react";
import { localVoiceFetch } from "../lib/local-workbench";
import type { SettingsPanel } from "../pages/settings-nav";
import { useSidebarUpdate } from "./DesktopUpdates";
import { IconTooltip } from "./IconTooltip";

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
  const [skydiveAvailable, setSkydiveAvailable] = useState(false);
  const [skydiveBusy, setSkydiveBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    localVoiceFetch("/api/skydive/status", { method: "GET" })
      .then((response) => (response.ok ? response.json() : null))
      .then((status: { available?: boolean } | null) => {
        if (alive) setSkydiveAvailable(Boolean(status?.available));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  async function launchSkydive() {
    if (skydiveBusy) return;
    setSkydiveBusy(true);
    try {
      const response = await localVoiceFetch("/api/skydive/open", { method: "POST" });
      if (!response.ok) throw new Error(String(response.status));
    } catch {
      toast.error("没能打开 MiniSkydive，确认它还在本机后再试一次");
    } finally {
      setSkydiveBusy(false);
    }
  }
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const skydiveLabel = t`Wake MiniSkydive to control this Mac by voice or typing`;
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
        <IconTooltip label={skydiveLabel}>
          {mini ? (
            <button
              type="button"
              data-testid="skydive-button"
              aria-label={skydiveLabel}
              disabled={skydiveBusy}
              onClick={() => void launchSkydive()}
              className="grid size-9 shrink-0 place-items-center rounded-full border border-[color-mix(in_srgb,var(--status-working)_28%,transparent)] bg-[color-mix(in_srgb,var(--status-working)_14%,transparent)] outline-none transition-colors hover:border-[color-mix(in_srgb,var(--status-working)_42%,transparent)] hover:bg-[color-mix(in_srgb,var(--status-working)_20%,transparent)] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              <img src="/miniskydive.png" alt="" className="size-[20px] rounded-[5px]" />
            </button>
          ) : (
            <button
              type="button"
              data-testid="skydive-button"
              aria-label={skydiveLabel}
              disabled={skydiveBusy}
              onClick={() => void launchSkydive()}
              className="flex h-9 min-w-0 flex-1 items-center justify-center gap-2 rounded-lg border border-[color-mix(in_srgb,var(--status-working)_28%,transparent)] bg-[color-mix(in_srgb,var(--status-working)_14%,transparent)] px-2.5 text-sm font-medium text-status-working outline-none transition-colors hover:border-[color-mix(in_srgb,var(--status-working)_42%,transparent)] hover:bg-[color-mix(in_srgb,var(--status-working)_20%,transparent)] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              <img src="/miniskydive.png" alt="" className="size-[18px] shrink-0 rounded-[5px]" />
              <span className="truncate">MiniSkydive</span>
            </button>
          )}
        </IconTooltip>
      ) : null}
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
