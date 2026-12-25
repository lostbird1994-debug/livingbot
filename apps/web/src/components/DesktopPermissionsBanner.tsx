import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@livingbot/ui-web";
import type { LucideIcon } from "lucide-react";
import { Monitor, MousePointerClick, X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { desktopBridge } from "../lib/desktop";
import { localVoiceFetch } from "../lib/local-workbench";

/** How often to re-read the grants while a reminder is up, so a row leaves once switched on. */
const WATCH_MS = 2_500;

type PermissionId = "accessibility" | "screen" | "skydiveAccessibility" | "skydiveScreen";

const DISMISSED_KEY: Record<PermissionId, string> = {
  accessibility: "livingbot.accessibilityReminderDismissed",
  screen: "livingbot.screenRecordingReminderDismissed",
  skydiveAccessibility: "livingbot.skydiveAccessibilityReminderDismissed",
  skydiveScreen: "livingbot.skydiveScreenRecordingReminderDismissed",
};

function readDismissed(): Record<PermissionId, boolean> {
  try {
    return {
      accessibility: sessionStorage.getItem(DISMISSED_KEY.accessibility) === "1",
      screen: sessionStorage.getItem(DISMISSED_KEY.screen) === "1",
      skydiveAccessibility: sessionStorage.getItem(DISMISSED_KEY.skydiveAccessibility) === "1",
      skydiveScreen: sessionStorage.getItem(DISMISSED_KEY.skydiveScreen) === "1",
    };
  } catch {
    return {
      accessibility: false,
      screen: false,
      skydiveAccessibility: false,
      skydiveScreen: false,
    };
  }
}

type SkydivePermissionView = {
  available?: boolean;
  accessibility?: boolean | null;
  screenRecording?: boolean | null;
};

/**
 * macOS only tells the app a grant is missing through the dialog the shell raises on launch,
 * and that dialog can be dismissed. This quiet pill stays while a grant is still missing,
 * opens the exact system switch, and leaves on its own once granted. MiniSkydive's tools run
 * in its own Python process, so its grants are checked separately from LivingBot's.
 */
export function DesktopPermissionsBanner() {
  const { t } = useLingui();
  const desktop = desktopBridge();
  const permissions = desktop?.platform === "darwin" ? desktop.permissions : undefined;
  const [missing, setMissing] = useState<Record<PermissionId, boolean>>({
    accessibility: false,
    screen: false,
    skydiveAccessibility: false,
    skydiveScreen: false,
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
    const checkSkydive = () => {
      void localVoiceFetch("/api/skydive/permissions", { method: "GET" })
        .then((response) =>
          response.ok ? (response.json() as Promise<SkydivePermissionView>) : null,
        )
        .then((view) => {
          if (!live) return;
          if (!view?.available) {
            update("skydiveAccessibility", true);
            update("skydiveScreen", true);
            return;
          }
          update("skydiveAccessibility", view.accessibility !== false);
          update("skydiveScreen", view.screenRecording !== false);
        })
        .catch(() => undefined);
    };
    const check = () => {
      void permissions.hasAccessibility().then(
        (granted) => {
          if (live) update("accessibility", granted);
        },
        () => undefined,
      );
      const readScreen = permissions.hasScreenRecording;
      if (readScreen) {
        void readScreen().then(
          (granted) => {
            if (live) update("screen", granted);
          },
          () => undefined,
        );
      }
      checkSkydive();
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

  const requestSkydive = (kind: "accessibility" | "screenRecording") => () =>
    localVoiceFetch("/api/skydive/permissions/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind }),
    }).then(
      (response) => response.ok,
      () => false,
    );

  const rows: Array<{
    id: PermissionId;
    Icon: LucideIcon;
    message: ReactNode;
    request?: () => Promise<boolean>;
    open?: () => Promise<void>;
  }> = [
    {
      id: "accessibility",
      Icon: MousePointerClick,
      message: <Trans>Allow Accessibility for LivingBot to click and type on this Mac.</Trans>,
      request: permissions.requestAccessibility,
      open: permissions.openAccessibilitySettings,
    },
    {
      id: "skydiveAccessibility",
      Icon: MousePointerClick,
      message: (
        <Trans>Allow Accessibility for MiniSkydive to move the mouse, click and type.</Trans>
      ),
      request: requestSkydive("accessibility"),
      open: permissions.openAccessibilitySettings,
    },
    {
      id: "screen",
      Icon: Monitor,
      message: <Trans>Allow Screen Recording for LivingBot to take screenshots.</Trans>,
      request: permissions.requestScreenRecording,
      open: permissions.openScreenRecordingSettings,
    },
    {
      id: "skydiveScreen",
      Icon: Monitor,
      message: <Trans>Allow Screen Recording for MiniSkydive to take screenshots.</Trans>,
      request: requestSkydive("screenRecording"),
      open: permissions.openScreenRecordingSettings,
    },
  ];
  // One reminder at a time, in order: finish with click-and-type control before asking
  // for screen recording, so the two prompts never pile up over the window chrome.
  const visible = rows.filter((row) => missing[row.id] && !dismissed[row.id]).slice(0, 1);
  if (visible.length === 0) return null;

  // Portalled to the end of <body>: the chat title bar underneath is a window drag region, and
  // a no-drag box only cuts a hole in it when it comes later in the document.
  return createPortal(
    <div className="app-no-drag pointer-events-none fixed top-3 left-1/2 z-[100] flex max-w-[min(92vw,560px)] -translate-x-1/2 flex-col items-stretch gap-2">
      {visible.map(({ id, Icon, message, request, open }) => (
        <div
          key={id}
          role="status"
          className="app-no-drag pointer-events-auto flex items-center gap-2 rounded-xl border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg"
        >
          <Icon size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0">{message}</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              // macOS lists an app in a privacy pane only after it has asked. Once the stale row
              // is removed, opening the pane alone shows no LivingBot entry, so ask first — but
              // never let a slow probe swallow the click.
              const asked = Promise.resolve(request?.()).catch(() => undefined);
              const deadline = new Promise((resolve) => window.setTimeout(resolve, 800));
              void Promise.race([asked, deadline]).then(() => open?.());
            }}
          >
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
    </div>,
    document.body,
  );
}
