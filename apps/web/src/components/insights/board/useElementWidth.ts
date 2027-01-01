import { useCallback, useEffect, useState } from "react";

/**
 * Tracks an element's rendered pixel width so charts can draw at their real
 * size instead of stretching a fixed viewBox (which would scale text and
 * bar widths along with the card).
 *
 * Returns a callback ref to attach and the current width; `fallback` is used
 * until the first measurement lands (and in environments without
 * ResizeObserver). A callback ref matters because these charts mount with an
 * empty state before data arrives: the measured node only attaches once the
 * chart is actually rendered, so an effect keyed on first mount would miss it.
 */
export function useElementWidth<T extends HTMLElement>(fallback: number) {
  const [element, setElement] = useState<T | null>(null);
  const [measured, setMeasured] = useState(0);

  useEffect(() => {
    if (!element) return;
    const sync = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      setMeasured((current) => (next > 0 ? next : current));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  const ref = useCallback((node: T | null) => {
    setElement(node);
  }, []);

  return [ref, measured > 0 ? measured : fallback] as const;
}
