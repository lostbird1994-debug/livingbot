import { useLingui } from "@lingui/react/macro";
import { Button } from "@livingbot/ui-web";
import { Maximize2, Minimize2, PanelRightClose } from "lucide-react";

/**
 * The right panel's top row. It is the chat header's height — 36px of controls plus the
 * same 8px padding — so both columns start their content on one line.
 */
export const panelBar = "flex h-[52px] shrink-0 items-center gap-1.5";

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
    <div className="flex shrink-0 items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={fullscreen ? t`Exit full screen` : t`Full screen`}
        title={fullscreen ? t`Exit full screen` : t`Full screen`}
        aria-pressed={fullscreen}
        onClick={onToggleFullscreen}
        className="rounded-full text-muted-foreground"
      >
        {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t`Close panel`}
        title={t`Close panel`}
        onClick={onCollapse}
        className="rounded-full text-muted-foreground"
      >
        <PanelRightClose size={16} />
      </Button>
    </div>
  );
}
