import { useLingui } from "@lingui/react/macro";
import { Button } from "@livingbot/ui-web";
import { Maximize2, Minimize2, PanelRightClose } from "lucide-react";

/**
 * The right panel's top row. It is the chat header's height — 32px of controls with 10px of
 * breathing room above and below — so both columns start their content on one line.
 */
export const panelBar = "flex h-[52px] shrink-0 items-center gap-1";

/** Full screen and collapse, at the trailing edge of whatever owns the panel's top row. */
export function PanelActions({
  fullscreen,
  onToggleFullscreen,
  onCollapse,
}: {
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onCollapse: () => void;
}) {
  const { t } = useLingui();
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button
        variant="ghost"
        size="icon"
        aria-label={fullscreen ? t`Exit full screen` : t`Full screen`}
        title={fullscreen ? t`Exit full screen` : t`Full screen`}
        aria-pressed={fullscreen}
        onClick={onToggleFullscreen}
        className="rounded-md text-muted-foreground"
      >
        {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t`Close panel`}
        title={t`Close panel`}
        onClick={onCollapse}
        className="rounded-md text-muted-foreground"
      >
        <PanelRightClose size={16} />
      </Button>
    </div>
  );
}
