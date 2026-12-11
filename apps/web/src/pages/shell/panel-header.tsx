import { useLingui } from "@lingui/react/macro";
import { Button } from "@livingbot/ui-web";
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";
import { panelBar } from "./panel-bar";

/**
 * The panel's top row when it is showing one thing rather than a list of tabs: the way back, what
 * this is, and the controls that belong to it. It sticks to the top of the panel body, so it
 * expects that body to pad itself sideways — every panel body does, by `px-5`.
 */
export function PanelHeader({
  title,
  onBack,
  backDisabled,
  badge,
  actions,
  inset,
}: {
  title: ReactNode;
  onBack?: () => void;
  backDisabled?: boolean;
  badge?: ReactNode;
  actions?: ReactNode;
  /**
   * For a body that caps its own width and centres it: the bar still runs edge to edge, but its
   * contents sit in the body's own padding and column, so the two left edges agree.
   */
  inset?: boolean;
}) {
  const { t } = useLingui();
  return (
    <header
      className={`app-no-drag sticky top-0 z-10 -mx-5 gap-2 border-b border-border/60 bg-background ${inset ? "px-5" : "px-3"} ${panelBar}`}
    >
      <div
        className={
          inset ? "mx-auto flex w-full min-w-0 max-w-[620px] flex-1 items-center gap-2" : "contents"
        }
      >
        {onBack ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t`Back`}
            disabled={backDisabled}
            onClick={onBack}
            className="rounded-md text-muted-foreground"
          >
            <ChevronLeft size={16} />
          </Button>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-foreground">{title}</span>
          {badge}
        </div>
        {actions}
      </div>
    </header>
  );
}

/** The marker a routine the library ships gets, next to a name it did not come with. */
export function SystemBadge({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-full border border-muted-foreground/50 px-1.5 text-[10px] leading-4 font-medium text-muted-foreground/70">
      {children}
    </span>
  );
}
