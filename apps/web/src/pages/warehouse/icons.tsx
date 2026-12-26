import type { LucideIcon } from "lucide-react";
import { nodeVisual, SOURCE_KINDS } from "./format";
import type { MapNodeKind, SourceKind } from "./types";

export function SourceIcon({
  kind,
  size = "card",
}: {
  kind: SourceKind;
  size?: "card" | "tile" | "drawer";
}) {
  const visual = SOURCE_KINDS[kind] ?? SOURCE_KINDS.local_dir;
  const Icon: LucideIcon = visual.icon;
  const box =
    size === "tile"
      ? "size-9 rounded-[10px]"
      : size === "drawer"
        ? "size-9 rounded-[10px]"
        : "size-9 rounded-[10px]";
  const icon = size === "tile" ? "size-[19px]" : size === "drawer" ? "size-[18px]" : "size-[19px]";
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center ${box}`}
      style={{ backgroundColor: visual.bg, color: visual.fg }}
    >
      <Icon className={icon} strokeWidth={1.7} />
    </span>
  );
}

export function NodeIcon({ kind, className }: { kind: MapNodeKind; className?: string }) {
  const visual = nodeVisual(kind);
  const Icon = visual.icon;
  return (
    <Icon
      aria-hidden="true"
      className={className ?? "size-4 shrink-0"}
      strokeWidth={1.7}
      style={{ color: visual.color }}
    />
  );
}
