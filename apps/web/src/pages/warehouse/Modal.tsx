import { X } from "lucide-react";
import { type ReactNode, useEffect, useId } from "react";
import { createPortal } from "react-dom";

/** Centered modal dialog shared by add / remove / relocate and the guide editor. */
export function Modal({
  title,
  onClose,
  footer,
  children,
  size = "default",
  portal = false,
}: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  size?: "default" | "large";
  /** Mount under document.body so an ancestor with a CSS transform (e.g. a hover-lifted card) can't offset it. */
  portal?: boolean;
}) {
  const titleId = useId();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Capture phase + stop: a modal opened on top of the drawer closes only itself.
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const large = size === "large";
  const dialog = (
    // biome-ignore lint/a11y/noStaticElementInteractions: 点遮罩关闭是对话框的常见交互。
    <div
      className="fixed inset-0 z-[100] grid place-items-center bg-[rgba(20,20,20,0.32)] p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={
          large
            ? "flex max-h-[calc(100vh-48px)] w-[min(880px,100%)] flex-col overflow-hidden rounded-2xl bg-background p-5 shadow-[0_24px_64px_rgba(0,0,0,0.22)]"
            : "max-h-[calc(100vh-48px)] w-[min(470px,100%)] overflow-auto rounded-2xl bg-background p-5 shadow-[0_24px_64px_rgba(0,0,0,0.22)]"
        }
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="m-0 text-[15px] font-semibold tracking-[-0.008em]">
            {title}
          </h2>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="grid size-[30px] shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        {children}
        {footer ? (
          <footer className="mt-4 flex shrink-0 justify-end gap-2">{footer}</footer>
        ) : null}
      </div>
    </div>
  );
  return portal ? createPortal(dialog, document.body) : dialog;
}
