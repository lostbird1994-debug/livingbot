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
 * The panel's top row: one tab per open surface, the way a browser lists pages. Every tab is the
 * same width — the row is shared between them — so the labels read as one set instead of a ragged
 * row that grows with each name. Long names cut off, and only a row too crowded for the 80px floor
 * scrolls sideways, without a visible bar. The shown tab is always brought back into view. Closing
 * is a second step: the button appears on the tab you point at or focus, so the row stays quiet.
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
      className={`app-no-drag ${panelBar} border-b border-border/60 px-3`}
      aria-label={t`Panel tabs`}
    >
      <div
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="tablist"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          return (
            <div
              key={tab.id}
              ref={active ? shown : undefined}
              className={`group/tab flex h-8 max-w-60 min-w-20 flex-1 basis-0 items-center rounded-md ${
                active ? "bg-muted" : "hover:bg-muted/50"
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                title={tab.label}
                onClick={() => onSelect(tab.id)}
                className={`flex h-8 min-w-0 flex-1 items-center text-start text-[13px] ${
                  tab.closable ? "ps-2.5 pe-0.5" : "px-2.5"
                } ${active ? "font-medium text-foreground" : "text-muted-foreground"}`}
              >
                <span className="block w-full truncate">{tab.label}</span>
              </button>
              {tab.closable ? (
                <button
                  type="button"
                  aria-label={t`Close ${tab.label}`}
                  onClick={() => onClose(tab.id)}
                  className={`me-1 grid size-4 shrink-0 place-items-center rounded-full text-muted-foreground transition-opacity hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 group-hover/tab:opacity-100 ${
                    active ? "opacity-100" : "opacity-0"
                  }`}
                >
                  <X size={11} />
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
