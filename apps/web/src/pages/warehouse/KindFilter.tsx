import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import { FloatingPanel } from "./Float";
import { SOURCE_KIND_ORDER, SOURCE_KINDS } from "./format";
import type { SourceKind, WarehouseSource } from "./types";

/** Header dropdown filtering the list by where a source comes from (its kind). */
export function KindFilter({
  value,
  sources,
  onChange,
}: {
  value: SourceKind | "all";
  sources: WarehouseSource[];
  onChange: (value: SourceKind | "all") => void;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const counts = new Map<SourceKind, number>();
  for (const source of sources) counts.set(source.kind, (counts.get(source.kind) ?? 0) + 1);
  const kinds = SOURCE_KIND_ORDER.filter((kind) => counts.has(kind));
  const label = value === "all" ? "全部分类" : (SOURCE_KINDS[value]?.label ?? "全部分类");
  const options: Array<{ key: SourceKind | "all"; label: string; count: number }> = [
    { key: "all", label: "全部分类", count: sources.length },
    ...kinds.map((kind) => ({
      key: kind,
      label: SOURCE_KINDS[kind].label,
      count: counts.get(kind) ?? 0,
    })),
  ];
  return (
    <>
      <button
        type="button"
        aria-label="按分类筛选"
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onClick={(event) =>
          setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())
        }
        className="inline-flex h-[34px] items-center gap-1 rounded-[10px] border border-border bg-background px-3 text-[12.5px] text-foreground hover:bg-accent"
      >
        <span>{label}</span>
        <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
      </button>
      {anchor ? (
        <FloatingPanel
          anchor={anchor}
          label="按分类筛选"
          role="dialog"
          width={200}
          onClose={() => setAnchor(null)}
        >
          <div className="flex flex-col">
            {options.map((option) => (
              <button
                key={option.key}
                type="button"
                role="menuitemradio"
                aria-checked={value === option.key}
                onClick={() => {
                  setAnchor(null);
                  onChange(option.key);
                }}
                className="flex h-[34px] w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-accent"
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                <span className="text-xs text-muted-foreground">{option.count}</span>
                {value === option.key ? (
                  <Check aria-hidden="true" className="size-3.5" strokeWidth={2.4} />
                ) : null}
              </button>
            ))}
          </div>
        </FloatingPanel>
      ) : null}
    </>
  );
}
