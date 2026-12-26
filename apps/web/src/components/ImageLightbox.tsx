import { useLingui } from "@lingui/react/macro";
import { Button, Dialog, DialogClose, DialogContent, DialogTitle } from "@livingbot/ui-web";
import { X } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const DOUBLE_CLICK_SCALE = 2.5;

type View = { scale: number; x: number; y: number };
type Point = { x: number; y: number };

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/**
 * The enlarged picture, with the gestures a chat user expects: wheel / trackpad pinch to
 * zoom (around the pointer), pinch with two fingers, double click to toggle, drag to pan.
 */
function ZoomableImage({
  src,
  name,
  onDismiss,
}: {
  src: string;
  name: string;
  onDismiss: () => void;
}) {
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const pinch = useRef<{
    distance: number;
    scale: number;
    originX: number;
    originY: number;
    midX: number;
    midY: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  // A press that starts and ends on the empty stage without dragging or pinching dismisses
  // the preview: the dialog itself fills the screen, so there is no backdrop outside it.
  const tap = useRef<{
    pointerId: number;
    x: number;
    y: number;
    onImage: boolean;
    moved: boolean;
  } | null>(null);

  const clampOffset = useCallback((scale: number, x: number, y: number): View => {
    const image = imgRef.current;
    if (!image || scale <= 1) return { scale, x: 0, y: 0 };
    const maxX = (image.offsetWidth * (scale - 1)) / 2;
    const maxY = (image.offsetHeight * (scale - 1)) / 2;
    return { scale, x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) };
  }, []);

  const commit = useCallback((next: View) => {
    viewRef.current = next;
    setView(next);
  }, []);

  const zoomAt = useCallback(
    (clientX: number, clientY: number, nextScale: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const px = clientX - (rect.left + rect.width / 2);
      const py = clientY - (rect.top + rect.height / 2);
      const current = viewRef.current;
      const scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
      const ratio = scale / current.scale;
      // Keep the point under the cursor still while the picture scales around it.
      const x = px - (px - current.x) * ratio;
      const y = py - (py - current.y) * ratio;
      commit(clampOffset(scale, x, y));
    },
    [clampOffset, commit],
  );

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      // A trackpad pinch arrives as a ctrl+wheel event with small deltas.
      const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0018));
      zoomAt(event.clientX, event.clientY, viewRef.current.scale * factor);
    };
    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [zoomAt]);

  const beginPinch = () => {
    const [a, b] = [...pointers.current.values()];
    if (!a || !b) return;
    const current = viewRef.current;
    pinch.current = {
      distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      scale: current.scale,
      originX: current.x,
      originY: current.y,
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
    drag.current = null;
    setDragging(true);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    tap.current =
      pointers.current.size === 1
        ? {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            onImage: event.target === imgRef.current,
            moved: false,
          }
        : null;
    if (pointers.current.size === 2) {
      beginPinch();
      return;
    }
    if (pointers.current.size === 1 && viewRef.current.scale > 1) {
      drag.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: viewRef.current.x,
        originY: viewRef.current.y,
      };
      setDragging(true);
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pendingTap = tap.current;
    if (
      pendingTap &&
      pendingTap.pointerId === event.pointerId &&
      !pendingTap.moved &&
      Math.hypot(event.clientX - pendingTap.x, event.clientY - pendingTap.y) > 4
    ) {
      pendingTap.moved = true;
    }
    const activePinch = pinch.current;
    if (activePinch && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      if (!a || !b) return;
      const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const scale = clamp(
        activePinch.scale * (distance / activePinch.distance),
        MIN_SCALE,
        MAX_SCALE,
      );
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      commit(
        clampOffset(
          scale,
          activePinch.originX + (midX - activePinch.midX),
          activePinch.originY + (midY - activePinch.midY),
        ),
      );
      return;
    }
    const currentDrag = drag.current;
    if (currentDrag && event.pointerId === currentDrag.pointerId) {
      const dx = event.clientX - currentDrag.startX;
      const dy = event.clientY - currentDrag.startY;
      commit(
        clampOffset(viewRef.current.scale, currentDrag.originX + dx, currentDrag.originY + dy),
      );
    }
  };

  const endPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) {
      drag.current = null;
      setDragging(false);
      const pendingTap = tap.current;
      tap.current = null;
      if (
        event.type === "pointerup" &&
        pendingTap &&
        pendingTap.pointerId === event.pointerId &&
        !pendingTap.onImage &&
        !pendingTap.moved
      ) {
        onDismiss();
      }
      return;
    }
    // One finger stays down after a pinch: it keeps panning from where it is now.
    const first = [...pointers.current.entries()][0];
    if (first && viewRef.current.scale > 1) {
      const [id, point] = first;
      drag.current = {
        pointerId: id,
        startX: point.x,
        startY: point.y,
        originX: viewRef.current.x,
        originY: viewRef.current.y,
      };
    }
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    zoomAt(
      event.clientX,
      event.clientY,
      viewRef.current.scale > 1 ? MIN_SCALE : DOUBLE_CLICK_SCALE,
    );
  };

  return (
    <div
      ref={stageRef}
      data-testid="image-lightbox-stage"
      role="application"
      aria-label={name}
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
      style={{
        touchAction: "none",
        cursor: view.scale > 1 ? (dragging ? "grabbing" : "grab") : "zoom-in",
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onDoubleClick={onDoubleClick}
    >
      <img
        ref={imgRef}
        src={src}
        alt={name}
        draggable={false}
        onLoad={() =>
          commit(clampOffset(viewRef.current.scale, viewRef.current.x, viewRef.current.y))
        }
        className="max-h-[85vh] max-w-[90vw] touch-none rounded-xl bg-white object-contain select-none"
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          transition: dragging ? "none" : "transform 120ms ease-out",
        }}
      />
    </div>
  );
}

/**
 * A full-size look at a picture already on screen. The thumbnail stays the only control,
 * so it carries the cursor and the label; this only adds the enlarged view.
 */
export function ImageLightbox({
  src,
  name,
  open,
  onOpenChange,
}: {
  src: string | null | undefined;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  if (!src) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        // Covers the whole window, so it must opt out of the desktop window's drag strip:
        // otherwise clicks on its top edge drag the window instead of reaching the controls.
        className="app-no-drag fixed inset-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 items-center justify-center rounded-none bg-transparent p-0 ring-0 sm:max-w-none"
      >
        <DialogTitle className="sr-only">{name}</DialogTitle>
        <DialogClose
          aria-label={t`Close image preview`}
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute end-2 top-2 z-10 bg-background/80 text-foreground hover:bg-background"
            />
          }
        >
          <X />
        </DialogClose>
        <ZoomableImage
          key={src}
          src={src}
          name={name}
          onDismiss={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
