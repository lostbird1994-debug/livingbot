import { useLayoutEffect, useRef, useState } from "react";

/** Above one line (~28px); two lines clear this. */
const COMPOSER_SINGLE_LINE_MAX_PX = 36;
/** One-line `gap-x-3.5`, subtracted on each side of the text. */
const COMPOSER_ONE_LINE_GAP_PX = 14;
/** `gap-1.5` between a chip and the text sharing its line. */
const COMPOSER_CHIP_GAP_PX = 6;
/** Narrower than the expand check so a draft at the edge cannot flip. */
const COMPOSER_COLLAPSE_SLACK_PX = 16;

/** Hides the scrollbar while measuring and leaves the height at 0. */
function measureTextareaHeight(textarea: HTMLTextAreaElement, width?: number) {
  const { style } = textarea;
  style.overflowY = "hidden";
  if (width !== undefined) style.width = `${Math.max(1, width)}px`;
  style.height = "0px";
  const height = textarea.scrollHeight;
  style.overflowY = "";
  style.width = "";
  return height;
}

/**
 * Width the field's other children (mention/skill/connector chips, the dictation
 * strip) take from the text beside them. They are the same size in both grid
 * states, so this reads the same before and after expanding.
 */
function reserveBesideText(field: HTMLElement | null, line: HTMLElement | null) {
  if (!field || !line) return 0;
  let reserved = 0;
  for (const child of field.children) {
    // The text keeps its own slot; a hidden sibling (idle dictation input) uses no width.
    if (child === line || !(child instanceof HTMLElement) || child.offsetWidth === 0) continue;
    reserved += child.offsetWidth + COMPOSER_CHIP_GAP_PX;
  }
  return reserved;
}

export function spaceBetween(
  first: Pick<DOMRect, "left" | "right">,
  second: Pick<DOMRect, "left" | "right">,
) {
  return Math.max(first.left, second.left) - Math.min(first.right, second.right);
}

function syncMirror(textarea: HTMLTextAreaElement, mirror: HTMLElement | null) {
  if (!mirror) return;
  mirror.style.direction = getComputedStyle(textarea).direction;
  mirror.style.scrollbarGutter = textarea.scrollHeight > textarea.clientHeight ? "stable" : "";
  mirror.scrollTop = textarea.scrollTop;
}

/**
 * Grows the field to its text and decides whether the composer keeps one row or
 * stacks its controls under the text.
 *
 * Every step runs in a layout effect, before the frame is painted, so a new line
 * and a pasted block land at their final size in the same frame they arrive. An
 * animated version of this grew the bar and slid the field at the same time, and
 * the sliver of a frame where the two disagreed read as the whole box blinking.
 */
export function useComposerLayout(draft: string, hasChips: boolean) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const attachButtonRef = useRef<HTMLButtonElement>(null);
  const composerActionsRef = useRef<HTMLDivElement>(null);
  const composerBarRef = useRef<HTMLDivElement>(null);
  const composerFieldRef = useRef<HTMLDivElement>(null);
  const expanded = composerExpanded || hasChips;

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;

    function syncHeight() {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const contentHeight = measureTextareaHeight(textarea);
      textarea.style.height = `${contentHeight}px`;
      syncMirror(textarea, mirrorRef.current);
      if (draft.length === 0) {
        setComposerExpanded(false);
        return;
      }
      if (contentHeight > COMPOSER_SINGLE_LINE_MAX_PX) {
        setComposerExpanded(true);
        return;
      }
      const attach = attachButtonRef.current;
      const actions = composerActionsRef.current;
      if (!attach || !actions) return;
      // Everything the text does not get in the one-row grid: the controls either
      // side (both columns keep their width in either state) and the chips on its
      // line. Asking the width it would have *before* expanding keeps the decision
      // independent of the state it produces — asking the expanded width made a
      // draft that only fits once expanded flip the layout forever.
      const besideChips =
        spaceBetween(attach.getBoundingClientRect(), actions.getBoundingClientRect()) -
        2 * COMPOSER_ONE_LINE_GAP_PX -
        reserveBesideText(composerFieldRef.current, textarea.parentElement);
      const heightBeside = measureTextareaHeight(
        textarea,
        besideChips - COMPOSER_COLLAPSE_SLACK_PX,
      );
      textarea.style.height = `${contentHeight}px`;
      syncMirror(textarea, mirrorRef.current);
      setComposerExpanded(heightBeside > COMPOSER_SINGLE_LINE_MAX_PX);
    }

    const scrolled = () => syncMirror(el, mirrorRef.current);
    el.addEventListener("scroll", scrolled);
    syncHeight();
    let lastWidth = el.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const width = textarea.getBoundingClientRect().width;
      if (width === lastWidth) return;
      lastWidth = width;
      syncHeight();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", scrolled);
    };
  }, [draft]);

  return {
    textareaRef,
    mirrorRef,
    attachButtonRef,
    composerActionsRef,
    composerBarRef,
    composerFieldRef,
    expanded,
  };
}
