import { useLingui } from "@lingui/react/macro";
import { cn } from "@livingbot/ui-web";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChatTurn } from "../../lib/turn-titles";

/** Vertical pitch of the lines in the closed strip and of the rows in the open list. */
const COMPACT_STEP = 14;
const EXPANDED_STEP = 28;
const ROW_HEIGHT = 26;
const ROW_GAP = 2;
const MAX_PANEL_HEIGHT = 400;
/** Opening is slow and settles into place; closing is quick, so the panel never lingers. */
const EXPAND_MS = 543;
const COLLAPSE_MS = 343;
const OPEN_DELAY_MS = 60;
const CLOSE_DELAY_MS = 180;
/** How many titles the hidden sizer measures; the widest one sets the panel's width. */
const SIZER_SAMPLES = 12;
const MAX_TITLE_CHARS = 160;

/**
 * The chat's margin: one hairline per turn, laid along the pane's own edge and starting under the
 * header's name. Pointing at the strip widens the same column into a list, so the titles unfold out
 * of the margin instead of replacing it with a card. The strip keeps at most the chosen number of
 * lines, centred on the turn being read; the open list still holds every turn.
 *
 * The panel opens by growing out of the strip: the clip, each row's position and the label's
 * opacity all move on the same slow curve, and the row under the reader keeps its place on screen.
 * Closing reverses the same shape on a shorter curve.
 */
export function TurnRail({
  turns,
  activeId,
  onJump,
  visibleCount = 25,
}: {
  turns: readonly ChatTurn[];
  activeId: string | null;
  onJump: (messageId: string) => void;
  visibleCount?: number;
}) {
  const { t } = useLingui();
  const navRef = useRef<HTMLElement>(null);
  const hitRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [settled, setSettled] = useState(false);
  const [hoveredId, setHoveredId] = useState<string>();
  const [fade, setFade] = useState({ top: false, bottom: false });
  // The list's scroll position in the closed strip's own geometry, kept so closing can put the
  // strip back exactly where it was and so the reader's turn stays put across the change.
  const compactScrollTop = useRef(0);
  const expandedScrollTop = useRef(0);
  // The strip position the closing panel is folding back into, frozen for that one transaction.
  const foldingScrollTop = useRef(0);
  const openTimer = useRef<number>(undefined);
  const closeTimer = useRef<number>(undefined);
  const commitTimer = useRef<number>(undefined);

  const geometry = useMemo(
    () => railGeometry(turns.length, visibleCount),
    [turns.length, visibleCount],
  );
  const activeIndex = useMemo(
    () => (activeId ? turns.findIndex((turn) => turn.id === activeId) : -1),
    [turns, activeId],
  );
  const sizerTitles = useMemo(() => widestTitles(turns, SIZER_SAMPLES), [turns]);

  const compactTop = useCallback(
    (index: number) => geometry.compactOffset + 17 + index * COMPACT_STEP,
    [geometry.compactOffset],
  );
  const expandedTop = useCallback((index: number) => 21 + index * EXPANDED_STEP, []);

  const findRow = useCallback(
    (id: string) =>
      [...(listRef.current?.querySelectorAll<HTMLElement>("[data-turn-id]") ?? [])].find(
        (row) => row.dataset.turnId === id,
      ),
    [],
  );

  const syncFade = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const end = list.scrollHeight - list.clientHeight;
    const next = { top: list.scrollTop > 1, bottom: list.scrollTop < end - 1 };
    setFade((previous) =>
      previous.top === next.top && previous.bottom === next.bottom ? previous : next,
    );
  }, []);

  /** Move the list without animating: the rows are already where they should look. */
  const commitScroll = useCallback((scrollTop: number) => {
    const root = navRef.current;
    const list = listRef.current;
    if (!root || !list) return;
    root.classList.add("rk-turn-rail--commit");
    root.style.setProperty("--rk-turn-rail-open-offset", "0px");
    root.style.setProperty("--rk-turn-rail-close-compensation", "0px");
    list.scrollTop = scrollTop;
    // Read a layout value so the jump lands before transitions are allowed back.
    root.getBoundingClientRect();
    root.classList.remove("rk-turn-rail--commit");
  }, []);

  const openRail = useCallback(() => {
    if (open) return;
    // Coming back before the panel finished folding: the list is still holding the tall
    // positions, so its scroll must not be mistaken for the strip's own.
    const folding = commitTimer.current !== undefined;
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(commitTimer.current);
    openTimer.current = undefined;
    closeTimer.current = undefined;
    commitTimer.current = undefined;
    const root = navRef.current;
    const list = listRef.current;
    const index = activeIndex;
    if (root && list && index >= 0) {
      const row = findRow(activeId ?? "");
      const listBox = list.getBoundingClientRect();
      const rowBox = row?.getBoundingClientRect();
      if (rowBox) {
        // Where the row sits on screen now, so the open list can keep it exactly there — as far
        // as the row can go while still sitting whole inside the list it is opening into.
        const onScreen = (rowBox.top + rowBox.bottom) / 2 - listBox.top;
        if (!folding) compactScrollTop.current = list.scrollTop;
        const rowTop = expandedTop(index) - ROW_HEIGHT / 2;
        expandedScrollTop.current = clampScroll(
          // Hold the row where it is, but never far enough to cut it off at either edge.
          Math.max(
            Math.max(0, rowTop + ROW_HEIGHT - list.clientHeight),
            Math.min(expandedTop(index) - onScreen, rowTop),
          ),
          list.scrollHeight,
          list.clientHeight,
        );
        root.style.setProperty(
          "--rk-turn-rail-open-offset",
          `${list.scrollTop - expandedScrollTop.current}px`,
        );
      }
    }
    setOpen(true);
    setSettled(false);
    const finish = () => {
      commitTimer.current = undefined;
      commitScroll(expandedScrollTop.current);
      setSettled(true);
      syncFade();
    };
    if (reducedMotion()) {
      finish();
      return;
    }
    commitTimer.current = window.setTimeout(finish, EXPAND_MS);
  }, [open, activeIndex, activeId, findRow, expandedTop, commitScroll, syncFade]);

  const closeRail = useCallback(() => {
    if (!open) return;
    window.clearTimeout(openTimer.current);
    window.clearTimeout(commitTimer.current);
    openTimer.current = undefined;
    commitTimer.current = undefined;
    const root = navRef.current;
    const list = listRef.current;
    foldingScrollTop.current = compactScrollTop.current;
    if (root && list) {
      // Hold every row where it is while the list shrinks back into the strip.
      root.style.setProperty(
        "--rk-turn-rail-close-compensation",
        `${list.scrollTop - foldingScrollTop.current}px`,
      );
    }
    setOpen(false);
    setSettled(false);
    setHoveredId(undefined);
    const finish = () => {
      commitTimer.current = undefined;
      commitScroll(foldingScrollTop.current);
      compactScrollTop.current = foldingScrollTop.current;
      syncFade();
    };
    if (reducedMotion()) {
      finish();
      return;
    }
    commitTimer.current = window.setTimeout(finish, COLLAPSE_MS);
  }, [open, commitScroll, syncFade]);

  // Passing the strip on the way somewhere else should not open it, and leaving for a moment
  // should not close it: both directions wait for the pointer to settle.
  const scheduleOpen = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
    if (open || openTimer.current !== undefined) return;
    openTimer.current = window.setTimeout(() => {
      openTimer.current = undefined;
      openRail();
    }, OPEN_DELAY_MS);
  }, [open, openRail]);

  const scheduleClose = useCallback(() => {
    window.clearTimeout(openTimer.current);
    openTimer.current = undefined;
    if (!open || closeTimer.current !== undefined) return;
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined;
      closeRail();
    }, CLOSE_DELAY_MS);
  }, [open, closeRail]);

  useEffect(
    () => () => {
      window.clearTimeout(openTimer.current);
      window.clearTimeout(closeTimer.current);
      window.clearTimeout(commitTimer.current);
    },
    [],
  );

  // Follow the reader. Closed, the strip recentres on the turn being read; open, the list keeps
  // that row on screen. Both keep the remembered strip position in step with it.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (activeIndex >= 0) {
      compactScrollTop.current = compactScrollTopFor(
        activeIndex,
        compactScrollTop.current,
        geometry,
      );
    }
    if (!open) {
      // While the panel is still folding back the rows are held by the close compensation;
      // moving the strip now would pull them out from under it.
      if (commitTimer.current === undefined) list.scrollTop = compactScrollTop.current;
      return;
    }
    if (!activeId) return;
    const listBox = list.getBoundingClientRect();
    const rowBox = findRow(activeId)?.getBoundingClientRect();
    if (!rowBox) return;
    if (rowBox.top >= listBox.top && rowBox.bottom <= listBox.bottom) return;
    list.scrollTop = clampScroll(
      list.scrollTop + (rowBox.top + rowBox.bottom - listBox.top - listBox.bottom) / 2,
      list.scrollHeight,
      list.clientHeight,
    );
  }, [activeId, activeIndex, open, geometry.compactOffset, geometry.compactContentHeight, findRow]);

  // A newly opened list has to know whether it overflows before it paints its edges.
  useLayoutEffect(() => {
    syncFade();
  }, [syncFade, open, geometry.expandedHeight, turns.length]);

  const railVars = {
    "--rk-turn-rail-compact-height": `${geometry.compactHeight}px`,
    "--rk-turn-rail-closed-inset-y": `${geometry.closedInsetY}px`,
    "--rk-turn-rail-expanded-inset-y": `${geometry.expandedInsetY}px`,
    "--rk-turn-rail-expanded-height": `${geometry.expandedHeight}px`,
    "--rk-turn-rail-outer-height": `${geometry.outerHeight}px`,
    "--rk-turn-rail-rows-height": `${geometry.rowsHeight}px`,
  } as CSSProperties;

  const label = t`Turns in this chat`;

  return (
    <nav
      ref={navRef}
      aria-label={label}
      data-testid="turn-rail"
      style={railVars}
      className={cn(
        "rk-turn-rail hidden shrink-0 md:block",
        open && "rk-turn-rail--open",
        settled && "rk-turn-rail--settled",
      )}
      onMouseEnter={scheduleOpen}
      onMouseLeave={scheduleClose}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) closeRail();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Hand the caret back to the entrance before the list is taken out of reach, so Escape
        // leaves the keyboard where it started instead of dropping it into the chat.
        hitRef.current?.focus();
        closeRail();
      }}
    >
      {/* First in the margin, so tabbing from it reaches the rows rather than the transcript. */}
      <button
        ref={hitRef}
        type="button"
        className="rk-turn-rail-hit"
        aria-label={label}
        aria-expanded={open}
        onMouseEnter={scheduleOpen}
        onFocus={openRail}
      />
      <div className="rk-turn-rail-panel-outer">
        <div className="rk-turn-rail-surface" />
        {/* Kept out of reach until it opens: the strip is the only thing there is to point at. */}
        <div className="rk-turn-rail-panel" inert={!open}>
          <div className="rk-turn-rail-sizer" aria-hidden="true">
            {sizerTitles.map((title, index) => (
              <span key={index}>{title}</span>
            ))}
          </div>
          <div
            ref={listRef}
            data-testid="turn-rail-list"
            className={cn(
              "rk-turn-rail-list",
              fade.top && "rk-turn-rail-list--fade-top",
              fade.bottom && "rk-turn-rail-list--fade-bottom",
            )}
            onScroll={syncFade}
          >
            <div className="rk-turn-rail-rows">
              {turns.map((turn, index) => {
                const active = turn.id === activeId;
                return (
                  <button
                    key={turn.id}
                    type="button"
                    data-turn-id={turn.id}
                    aria-current={active ? "location" : undefined}
                    style={
                      {
                        "--rk-turn-rail-compact-y": `${compactTop(index)}px`,
                        "--rk-turn-rail-expanded-y": `${expandedTop(index)}px`,
                      } as CSSProperties
                    }
                    className={cn(
                      "rk-turn-rail-item",
                      turn.id === hoveredId && "rk-turn-rail-item--hovered",
                      active && "rk-turn-rail-item--active",
                    )}
                    onMouseEnter={() => setHoveredId(turn.id)}
                    onMouseLeave={() =>
                      setHoveredId((previous) => (previous === turn.id ? undefined : previous))
                    }
                    onFocus={() => setHoveredId(turn.id)}
                    onBlur={() =>
                      setHoveredId((previous) => (previous === turn.id ? undefined : previous))
                    }
                    onClick={() => {
                      compactScrollTop.current = compactScrollTopFor(
                        index,
                        compactScrollTop.current,
                        geometry,
                      );
                      onJump(turn.id);
                    }}
                  >
                    <span className="rk-turn-rail-text">
                      {truncate(turn.title, MAX_TITLE_CHARS)}
                    </span>
                    <span aria-hidden="true" className="rk-turn-rail-indicator" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </nav>
  );
}

function railGeometry(turnCount: number, visibleCount: number) {
  const strip = Math.min(turnCount, visibleCount);
  const compactContentHeight = turnCount * COMPACT_STEP + 20;
  // A strip that has to scroll shows exactly the chosen number of lines: one pitch each, plus
  // the row's own box — still short of the next line's pitch, so no extra one peeks in. A strip
  // that holds every turn is measured by its rows' own boxes instead.
  const compactHeight =
    turnCount > strip ? (strip - 1) * COMPACT_STEP + ROW_HEIGHT : turnCount * COMPACT_STEP + 20;
  const expandedContentHeight = turnCount * ROW_HEIGHT + Math.max(0, turnCount - 1) * ROW_GAP + 16;
  const expandedHeight = Math.min(MAX_PANEL_HEIGHT, expandedContentHeight);
  const outerHeight = Math.max(compactHeight, expandedHeight);
  // The window sits in the middle of the tall panel, and the lines start where it starts.
  const closedInsetY = Math.max(0, (outerHeight - compactHeight) / 2);
  const expandedInsetY = (outerHeight - expandedHeight) / 2;
  return {
    compactHeight,
    compactContentHeight,
    expandedHeight,
    outerHeight,
    rowsHeight: Math.max(compactContentHeight, expandedContentHeight),
    closedInsetY,
    expandedInsetY,
    compactOffset: closedInsetY,
    // Where the strip's window sits inside the tall list the open panel also scrolls.
    bandTop: closedInsetY - expandedInsetY,
    bandCenter: closedInsetY - expandedInsetY + compactHeight / 2,
    // The last line can be brought to the bottom of the strip but no further.
    maxCompactScroll: Math.max(0, compactContentHeight - compactHeight),
  };
}

/**
 * The closed strip is a window, not the whole list: a turn only counts as visible when its line
 * sits inside that window, and the window can only scroll within the lines themselves.
 */
function compactScrollTopFor(
  index: number,
  current: number,
  geometry: ReturnType<typeof railGeometry>,
): number {
  const center = geometry.compactOffset + 17 + index * COMPACT_STEP;
  if (center - 13 >= geometry.bandTop && center + 13 <= geometry.bandTop + geometry.compactHeight) {
    return current;
  }
  return Math.max(0, Math.min(center - geometry.bandCenter, geometry.maxCompactScroll));
}

function clampScroll(top: number, contentHeight: number, viewportHeight: number): number {
  return Math.max(0, Math.min(Math.max(0, contentHeight - viewportHeight), top));
}

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/**
 * The panel is only as wide as its longest title needs, so the hidden sizer repeats the widest
 * few. A CJK character is about twice as wide as a Latin one, which is enough to pick them.
 */
function widestTitles(turns: readonly ChatTurn[], limit: number): string[] {
  const ranked = turns
    .map((turn) => ({ title: turn.title, width: estimateWidth(turn.title) }))
    .sort((a, b) => b.width - a.width)
    .slice(0, limit);
  return ranked.map((entry) => truncate(entry.title, MAX_TITLE_CHARS));
}

function estimateWidth(text: string): number {
  let width = 0;
  for (const character of text) width += character.codePointAt(0)! > 0x2e7f ? 2 : 1;
  return width;
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}
