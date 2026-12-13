import type { LucideIcon } from "lucide-react";
import { useState } from "react";

export interface AvatarDockAction {
  key: string;
  /** What the cell does, for the button's accessible name. */
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
}

/**
 * The session avatar plus the arc of actions that unrolls around its lower-right edge.
 *
 * The arc is one continuous band, not separate round buttons: it hugs the circle, and the
 * available actions divide it evenly. The avatar sits against the top-left of the window, so
 * this is the only quadrant with room for the band to spread into.
 */
export function AvatarDock({
  size,
  actions,
  className,
  children,
}: {
  size: number;
  actions: readonly AvatarDockAction[];
  className?: string;
  children: React.ReactNode;
}) {
  const [lit, setLit] = useState<number | null>(null);

  const centre = size / 2;
  // Ring radius and stroke width are ratios of the avatar, so the band scales with it.
  const ring = size * (49 / 72);
  const stroke = size * (22 / 72);
  const startDeg = -22.5;
  const spanDeg = 135;
  // A round cap extends past the path's end, so the drawn path stops short of the band's ends.
  const capDeg = (stroke / 2 / ring) * (180 / Math.PI);
  // Each cell leaves its divider a little room, so a highlight never bleeds into its neighbour.
  const cellInsetDeg = 1.5;

  const rad = (deg: number) => (deg * Math.PI) / 180;
  const round = (value: number) => Math.round(value * 100) / 100;
  const point = (deg: number, radius: number) =>
    [centre + radius * Math.cos(rad(deg)), centre + radius * Math.sin(rad(deg))] as const;
  const arcPath = (fromDeg: number, toDeg: number, radius: number) => {
    const [x1, y1] = point(fromDeg, radius);
    const [x2, y2] = point(toDeg, radius);
    return `M${round(x1)} ${round(y1)} A${round(radius)} ${round(radius)} 0 0 1 ${round(x2)} ${round(y2)}`;
  };
  const arcLength = (fromDeg: number, toDeg: number, radius: number) =>
    round(radius * rad(toDeg - fromDeg));

  const bandFrom = startDeg + capDeg;
  const bandTo = startDeg + spanDeg - capDeg;
  const bandLength = arcLength(bandFrom, bandTo, ring);
  const cellDeg = spanDeg / actions.length;
  // The band hides behind a dash offset. Both offsets must clear the path's real length: a
  // round cap turns any leftover stub, however short, into a stray dot beside the avatar.
  const dashLength = bandLength + 8;
  const hiddenOffset = bandLength + 11;

  return (
    <div
      className={`lb-dock ${className ?? ""}`}
      style={{ width: size, height: size }}
      data-testid="avatar-dock"
    >
      {children}

      {actions.length > 0 ? (
        <>
          <svg
            className="lb-arc"
            viewBox={`0 0 ${size} ${size}`}
            aria-hidden="true"
            focusable="false"
          >
            {/* Spans the hairline between the avatar and the band so hover never drops out. */}
            <path
              className="lb-arc-bridge"
              style={
                {
                  "--lb-dash": arcLength(bandFrom, bandTo, centre) + 8,
                  "--lb-hide": arcLength(bandFrom, bandTo, centre) + 11,
                } as React.CSSProperties
              }
              d={arcPath(bandFrom, bandTo, centre)}
            />
            <path
              className="lb-arc-edge"
              style={
                { "--lb-dash": dashLength, "--lb-hide": hiddenOffset } as React.CSSProperties
              }
              d={arcPath(bandFrom, bandTo, ring)}
            />
            <path
              className="lb-arc-face"
              style={
                { "--lb-dash": dashLength, "--lb-hide": hiddenOffset } as React.CSSProperties
              }
              d={arcPath(bandFrom, bandTo, ring)}
            />
            {actions.map((action, index) => {
              const from = startDeg + cellDeg * index + cellInsetDeg;
              const to = startDeg + cellDeg * (index + 1) - cellInsetDeg;
              return (
                <path
                  key={action.key}
                  className="lb-arc-cell"
                  style={{ opacity: lit === index ? 1 : 0 }}
                  d={arcPath(from, to, ring)}
                />
              );
            })}
            {actions.slice(1).map((action, index) => {
              const deg = startDeg + cellDeg * (index + 1);
              const [x1, y1] = point(deg, ring - stroke / 2);
              const [x2, y2] = point(deg, ring + stroke / 2);
              return (
                <line
                  key={action.key}
                  className="lb-arc-divider"
                  x1={round(x1)}
                  y1={round(y1)}
                  x2={round(x2)}
                  y2={round(y2)}
                />
              );
            })}
          </svg>

          {actions.map((action, index) => {
            const [left, top] = point(startDeg + cellDeg * (index + 0.5), ring);
            const Icon = action.icon;
            return (
              <button
                key={action.key}
                type="button"
                className="lb-arc-zone"
                style={{ left, top, "--lb-i": index } as React.CSSProperties}
                aria-label={action.label}
                title={action.label}
                data-testid={`avatar-dock-${action.key}`}
                onPointerEnter={() => setLit(index)}
                onPointerLeave={() => setLit((current) => (current === index ? null : current))}
                onFocus={() => setLit(index)}
                onBlur={() => setLit((current) => (current === index ? null : current))}
                onClick={() => {
                  setLit(null);
                  action.onSelect();
                }}
              >
                <Icon size={14} strokeWidth={1.9} aria-hidden="true" />
              </button>
            );
          })}
        </>
      ) : null}
    </div>
  );
}
