import { useLingui } from "@lingui/react/macro";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { panelBar } from "./panel-bar";

export type PanelStripTab = {
  id: string;
  label: string;
  /** Home stays put; sections and files close. */
  closable: boolean;
};

/**
 * The panel's top row: one tab per open surface, the way a browser lists pages. Overflow scrolls
 * sideways without a visible bar, and the shown tab is always brought back into view.
 */
export function PanelTabStrip({
  tabs,
  activeId,
  onSelect,
  onClose,
  actions,
}: {
  tabs: readonly PanelStripTab[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  actions?: ReactNode;
}) {
  const { t } = useLingui();
  const shown = useRef<HTMLDivElement>(null);
  useEffect(() => {
    shown.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId]);
  return (
    <nav
      className={`app-no-drag ${panelBar} gap-1 border-b border-border/60 px-2`}
      aria-label={t`Panel tabs`}
    >
      <div
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="tablist"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          return (
            <div
              key={tab.id}
              ref={active ? shown : undefined}
              className={`group/tab flex h-7 max-w-44 shrink-0 items-center rounded-md ${
                active ? "bg-muted" : "hover:bg-muted/50"
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                title={tab.label}
                onClick={() => onSelect(tab.id)}
                className={`h-7 min-w-0 rounded-md px-2 text-[13px] ${
                  active ? "text-foreground" : "text-muted-foreground"
                } ${tab.closable ? "" : "pe-2.5"}`}
              >
                <span className="block max-w-36 truncate">{tab.label}</span>
              </button>
              {tab.closable ? (
                <button
                  type="button"
                  aria-label={t`Close ${tab.label}`}
                  onClick={() => onClose(tab.id)}
                  className="me-1 grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground"
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      {actions}
    </nav>
  );
}
