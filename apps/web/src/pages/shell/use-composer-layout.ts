import { useLayoutEffect, useRef } from "react";

/** Hides the scrollbar while measuring and leaves the height at 0. */
function measureTextareaHeight(textarea: HTMLTextAreaElement) {
  const { style } = textarea;
  style.overflowY = "hidden";
  style.height = "0px";
  const height = textarea.scrollHeight;
  style.overflowY = "";
  return height;
}

function syncMirror(textarea: HTMLTextAreaElement, mirror: HTMLElement | null) {
  if (!mirror) return;
  mirror.style.direction = getComputedStyle(textarea).direction;
  mirror.style.scrollbarGutter = textarea.scrollHeight > textarea.clientHeight ? "stable" : "";
  mirror.scrollTop = textarea.scrollTop;
}

/**
 * Grows the textarea to fit its draft inside the composer card. The card keeps
 * the text above the toolbar at all times, so only the text height changes.
 *
 * Every step runs in a layout effect, before the frame is painted, so a new line
 * and a pasted block land at their final size in the same frame they arrive.
 */
export function useComposerLayout(draft: string) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const attachButtonRef = useRef<HTMLButtonElement>(null);
  const composerActionsRef = useRef<HTMLDivElement>(null);
  const composerBarRef = useRef<HTMLDivElement>(null);
  const composerFieldRef = useRef<HTMLDivElement>(null);
  /** The left control group in the toolbar, kept for layout consumers. */
  const composerLeftRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;

    function syncHeight() {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const contentHeight = measureTextareaHeight(textarea);
      textarea.style.height = `${contentHeight}px`;
      syncMirror(textarea, mirrorRef.current);
    }

    const scrolled = () => syncMirror(el, mirrorRef.current);
    el.addEventListener("scroll", scrolled);
    syncHeight();
    const observer = new ResizeObserver(() => syncHeight());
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
    composerLeftRef,
  };
}
