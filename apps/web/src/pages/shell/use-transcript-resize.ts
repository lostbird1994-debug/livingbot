import type { RefObject } from "react";
import { useLayoutEffect } from "react";

/** Keep the reader's message in place when a rail changes the chat width, and leave the
 *  messages alone when a composer grows over the chat. */
export function useTranscriptResize(
  scrollRef: RefObject<HTMLDivElement | null>,
  following: RefObject<boolean>,
  jumpScrolling: RefObject<boolean>,
  restoring?: RefObject<unknown>,
  onUserInput?: () => void,
) {
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let width = element.clientWidth;
    const contentWidth = () => {
      const style = getComputedStyle(element);
      return (
        element.clientWidth -
        parseFloat(style.paddingLeft || "0") -
        parseFloat(style.paddingRight || "0")
      );
    };
    let measure = contentWidth();
    let height = element.clientHeight;
    let anchor: { row: HTMLElement; offset: number } | undefined;
    // New text can land in a second layout pass at this width, so the row is held over a
    // few frames. While it is held, the anchor is fixed: a scroll we caused is not the
    // reader moving, and a real gesture cancels the hold instead.
    let settling = false;
    let frame = 0;

    const remember = () => {
      if (restoring?.current != null) return;
      // Layout can emit a scroll before ResizeObserver runs. Keep the old anchor
      // until the new width has been compensated.
      if (element.clientWidth !== width || contentWidth() !== measure) return;
      if (settling) return;
      const top = element.getBoundingClientRect().top;
      const rows = element.querySelectorAll<HTMLElement>(
        "[data-message-id], [data-testid=time-separator]",
      );
      // Only measure logarithmically many rows, including in long histories.
      let start = 0;
      let end = rows.length;
      while (start < end) {
        const middle = (start + end) >>> 1;
        if (rows[middle]!.getBoundingClientRect().bottom <= top) start = middle + 1;
        else end = middle;
      }
      const row = rows[start];
      // The row's offset inside the viewport, which the compensation restores.
      anchor = row ? { row, offset: row.getBoundingClientRect().top - top } : undefined;
    };

    const correct = () => {
      if (
        restoring?.current != null ||
        jumpScrolling.current ||
        !anchor ||
        !element.contains(anchor.row)
      )
        return;
      const drift =
        anchor.row.getBoundingClientRect().top -
        element.getBoundingClientRect().top -
        anchor.offset;
      if (Math.abs(drift) >= 0.5) element.scrollTop += drift;
    };

    // A gesture means the reader has taken the viewport back; stop holding the old row.
    const release = () => {
      if (onUserInput) onUserInput();
      else if (restoring) restoring.current = null;
      if (!settling) return;
      settling = false;
      cancelAnimationFrame(frame);
      frame = 0;
    };

    const hold = (passes: number) => {
      settling = true;
      cancelAnimationFrame(frame);
      let left = passes;
      const step = () => {
        correct();
        if (left-- > 0) {
          frame = requestAnimationFrame(step);
          return;
        }
        settling = false;
        frame = 0;
        remember();
      };
      frame = requestAnimationFrame(step);
    };

    const observer = new ResizeObserver(() => {
      if (element.clientWidth !== width || contentWidth() !== measure) {
        width = element.clientWidth;
        measure = contentWidth();
        height = element.clientHeight;
        if (restoring?.current != null) return;
        if (!jumpScrolling.current) {
          // Reflow is not a new reply. Keep the visible content still even if
          // the reader was at the tail before the width changed.
          if (element.scrollHeight - element.scrollTop - element.clientHeight > 1)
            following.current = false;
          if (anchor) {
            // Correct before this frame paints, then keep holding while later layout
            // passes land at the new width.
            correct();
            hold(3);
          } else {
            // The first observation only learns where the reader is.
            remember();
          }
          return;
        }
      } else if (element.clientHeight !== height) {
        // The composer sits on the transcript's bottom edge and grows over it as the
        // draft wraps. That height is not content: scrolling to the end here would
        // lift every message by a line the moment a draft wraps, which reads as the
        // page moving under your own typing. The rows keep the screen position the
        // reader gave them, the draft covers as much of the tail as it takes, and
        // sending is what brings the end back into view.
        height = element.clientHeight;
      }
      remember();
    });
    remember();
    element.addEventListener("scroll", remember, { passive: true });
    for (const gesture of ["pointerdown", "wheel", "touchstart", "keydown"])
      element.addEventListener(gesture, release, { passive: true });
    // The turn margin changes padding from its parent's ResizeObserver. Watch
    // the content box too, including a second reflow at the same viewport width.
    observer.observe(element, { box: "content-box" });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      element.removeEventListener("scroll", remember);
      for (const gesture of ["pointerdown", "wheel", "touchstart", "keydown"])
        element.removeEventListener(gesture, release);
    };
  }, [scrollRef, following, jumpScrolling, restoring, onUserInput]);
}
