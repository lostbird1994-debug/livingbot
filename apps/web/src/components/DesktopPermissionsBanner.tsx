import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@livingbot/ui-web";
import type { LucideIcon } from "lucide-react";
import { Monitor, MousePointerClick, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { desktopBridge } from "../lib/desktop";

/** How often to re-read the grants while a reminder is up, so a row leaves once switched on. */
const WATCH_MS = 2_500;

type PermissionId = "accessibility" | "screen";

const DISMISSED_KEY: Record<PermissionId, string> = {
  accessibility: "livingbot.accessibilityReminderDismissed",
  screen: "livingbot.screenRecordingReminderDismissed",
};

function readDismissed(): Record<PermissionId, boolean> {
  try {
    return {
      accessibility: sessionStorage.getItem(DISMISSED_KEY.accessibility) === "1",
      screen: sessionStorage.getItem(DISMISSED_KEY.screen) === "1",
    };
  } catch {
    return { accessibility: false, screen: false };
  }
}

/**
 * macOS only tells the app a grant is missing through the dialog the shell raises on launch,
 * and that dialog can be dismissed. This quiet pill stays while a grant is still missing,
 * opens the exact system switch, and leaves on its own once granted.
 */
export function DesktopPermissionsBanner() {
  const { t } = useLingui();
  const desktop = desktopBridge();
  const permissions = desktop?.platform === "darwin" ? desktop.permissions : undefined;
  const [missing, setMissing] = useState<Record<PermissionId, boolean>>({
    accessibility: false,
    screen: false,
  });
  const [dismissed, setDismissed] = useState(readDismissed);

  useEffect(() => {
    if (!permissions) return;
    let live = true;
    const update = (id: PermissionId, granted: boolean) => {
      setMissing((current) =>
        current[id] === !granted ? current : { ...current, [id]: !granted },
      );
    };
    const check = () => {
      void permissions.hasAccessibility().then(
        (granted) => {
          if (live) update("accessibility", granted);
        },
        () => undefined,
      );
      const readScreen = permissions.hasScreenRecording;
      if (!readScreen) return;
      void readScreen().then(
        (granted) => {
          if (live) update("screen", granted);
        },
        () => undefined,
      );
    };
    check();
    const timer = window.setInterval(check, WATCH_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [permissions]);

  if (!permissions) return null;

  const dismiss = (id: PermissionId) => {
    setDismissed((current) => ({ ...current, [id]: true }));
    try {
      sessionStorage.setItem(DISMISSED_KEY[id], "1");
    } catch {
      // A reminder that cannot remember its dismissal still leaves for this page view.
    }
  };

  const rows: Array<{
    id: PermissionId;
    Icon: LucideIcon;
    message: ReactNode;
    open?: () => Promise<void>;
  }> = [
    {
      id: "accessibility",
      Icon: MousePointerClick,
      message: <Trans>Allow Accessibility for LivingBot to click and type on this Mac.</Trans>,
      open: permissions.openAccessibilitySettings,
    },
    {
      id: "screen",
      Icon: Monitor,
      message: <Trans>Allow Screen Recording for LivingBot to take screenshots.</Trans>,
      open: permissions.openScreenRecordingSettings,
    },
  ];
  const visible = rows.filter((row) => missing[row.id] && !dismissed[row.id]);
  if (visible.length === 0) return null;

  return (
    <div className="pointer-events-none fixed top-3 left-1/2 z-50 flex max-w-[min(92vw,560px)] -translate-x-1/2 flex-col items-stretch gap-2">
      {visible.map(({ id, Icon, message, open }) => (
        <div
          key={id}
          role="status"
          className="pointer-events-auto flex items-center gap-2 rounded-xl border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg"
        >
          <Icon size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0">{message}</span>
          <Button size="sm" variant="secondary" onClick={() => void open?.()}>
            <Trans>Open Settings</Trans>
          </Button>
          <button
            type="button"
            aria-label={t`Dismiss`}
            className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => dismiss(id)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
