import { AlertCircle, Loader2, MoreHorizontal } from "lucide-react";
import type { MouseEvent } from "react";
import { cardStatus, displayTitle } from "./format";
import { SourceIcon } from "./icons";
import { type CardCallbacks, primaryTitle } from "./SourceCard";
import type { WarehouseSource } from "./types";

/** Compact "navigation page" tile: icon + name, actions appear on hover or focus. */
export function SourceTile({
  source,
  menuOpen,
  actions,
}: {
  source: WarehouseSource;
  menuOpen: boolean;
  actions: Pick<CardCallbacks, "onPrimary" | "onMenu">;
}) {
  const status = cardStatus(source);
  const title = displayTitle(source);
  const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    actions.onMenu(source, event.currentTarget.getBoundingClientRect());
  };
  return (
    <article
      className="group relative rounded-xl transition-colors duration-150 hover:bg-accent/60"
      data-source-id={source.id}
    >
      <button
        type="button"
        title={primaryTitle(source)}
        aria-label={`打开 ${title}`}
        onClick={() => actions.onPrimary(source)}
        className="flex h-full w-full flex-col items-center justify-center gap-1.5 rounded-xl px-2 pb-2.5 pt-3.5 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <SourceIcon kind={source.kind} size="tile" />
        <span className="w-full truncate text-[12px] font-medium leading-[1.25] text-foreground/85">
          {title}
        </span>
      </button>
      {status === "missing" ? (
        <span
          title="找不到原件"
          className="pointer-events-none absolute left-1.5 top-1.5 grid size-[18px] place-items-center rounded-full"
          style={{ backgroundColor: "#fbf0dc", color: "#aa6300" }}
        >
          <AlertCircle aria-hidden="true" className="size-3" />
        </span>
      ) : null}
      {status === "running" ? (
        <span
          title="运行中"
          className="pointer-events-none absolute left-2 top-2 size-2 rounded-full bg-[#00854a] ring-2 ring-background"
        />
      ) : null}
      {status === "scanning" || status === "starting" ? (
        <span className="pointer-events-none absolute right-6 top-2 grid place-items-center">
          <Loader2 aria-hidden="true" className="size-3 animate-spin text-muted-foreground" />
        </span>
      ) : null}
      <button
        type="button"
        aria-label="更多操作"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={openMenu}
        className="absolute right-1 top-1 grid size-6 place-items-center rounded-lg text-muted-foreground opacity-0 transition hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100"
      >
        <MoreHorizontal aria-hidden="true" className="size-[15px]" />
      </button>
    </article>
  );
}
