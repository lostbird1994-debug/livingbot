import type { PanelSection } from "../../lib/right-panel-state";
import { SECTION_META } from "./panel-sections";

/**
 * The panel's landing tab: pick a section and it opens as a tab of its own. Nothing here is a
 * switcher — the tab strip above owns what is open.
 */
export function PanelHome({
  sections,
  onOpen,
}: {
  sections: readonly PanelSection[];
  onOpen: (section: PanelSection) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 pt-4">
      <div className="grid grid-cols-3 gap-2">
        {sections.map((section) => {
          const { label, Icon } = SECTION_META[section];
          return (
            <button
              key={section}
              type="button"
              data-testid={`panel-home-${section}`}
              onClick={() => onOpen(section)}
              className="flex flex-col items-center gap-2 rounded-xl border border-border/60 px-2 py-4 text-muted-foreground transition-colors hover:border-border hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <Icon size={19} strokeWidth={1.7} aria-hidden="true" />
              <span className="text-[12.5px] leading-none">{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
