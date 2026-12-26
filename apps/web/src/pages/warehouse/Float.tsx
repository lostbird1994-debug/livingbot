import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** A fixed popover anchored below (or above) a trigger; closes on outside press or Escape. */
export function FloatingPanel({
  anchor,
  label,
  role = "menu",
  width = 232,
  onClose,
  children,
}: {
  anchor: DOMRect;
  label: string;
  role?: "menu" | "dialog";
  width?: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ left: 8, top: 8, visibility: "hidden" });

  useLayoutEffect(() => {
    const box = ref.current;
    const height = box?.offsetHeight ?? 0;
    const viewportWidth = window.innerWidth || 1024;
    const viewportHeight = window.innerHeight || 768;
    let left = Math.max(8, Math.min(anchor.right - width, viewportWidth - width - 8));
    let top = anchor.bottom + 6;
    if (top + height > viewportHeight - 8) top = Math.max(8, anchor.top - height - 6);
    if (left < 8) left = 8;
    setStyle({ left, top, visibility: "visible" });
  }, [anchor, width]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: role 由调用方决定，只会是 menu 或 dialog。
    <div
      ref={ref}
      role={role}
      aria-label={label}
      className="fixed z-50 rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-[0_12px_32px_rgba(0,0,0,0.14),0_2px_6px_rgba(0,0,0,0.06)]"
      style={{ ...style, width }}
    >
      {children}
    </div>
  );
}
