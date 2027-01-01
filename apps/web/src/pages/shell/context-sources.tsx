import { Button } from "@livingbot/ui-web";
import { Check, FolderOpen, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { listSources } from "../warehouse/api";
import { displayTitle, matchesQuery, SOURCE_KIND_ORDER, SOURCE_KINDS } from "../warehouse/format";
import type { SourceKind, WarehouseSource } from "../warehouse/types";
import { ComposerChip } from "./composer-mentions";

export type ContextSourceTarget = { conversationId: string; botId: string };

function pitchOf(source: WarehouseSource): string {
  return (
    source.organize?.active?.pitch?.trim() ||
    source.organize?.proposal?.pitch?.trim() ||
    ""
  );
}

/**
 * The 资料仓库 sources chosen for the next message. They live only in the composer: sending
 * attaches them to that one turn (contextSourceIds), then the chips clear so the next message
 * starts fresh.
 */
export function useComposerContextSources(target: ContextSourceTarget | undefined) {
  const conversationId = target?.conversationId;
  const [sources, setSources] = useState<WarehouseSource[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<SourceKind | "all">("all");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setOpen(false);
    setQuery("");
    setKind("all");
    setError(null);
    // Another chat's picks must not linger; they belong to one message only.
    setSelectedIds([]);
    if (!conversationId) {
      setSources([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    listSources()
      .then((all) => {
        if (cancelled) return;
        setSources(all);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  const toggleSource = (source: WarehouseSource) => {
    setSelectedIds((current) =>
      current.includes(source.id)
        ? current.filter((id) => id !== source.id)
        : [...current, source.id],
    );
  };

  /** Adds a source without toggling it off when it is already selected. */
  const selectSource = (source: WarehouseSource) => {
    setSelectedIds((current) => (current.includes(source.id) ? current : [...current, source.id]));
  };

  const removeSource = (id: string) => {
    setSelectedIds((current) => current.filter((entry) => entry !== id));
  };

  /** Drops the turn's picks once the message is sent; the next message starts clean. */
  const clear = () => {
    setSelectedIds([]);
    setOpen(false);
    setQuery("");
    setKind("all");
  };

  /** Puts a failed send's picks back into the composer. */
  const restore = (ids: readonly string[]) => {
    if (!ids.length) return;
    setSelectedIds((current) => {
      const merged = [...current];
      for (const id of ids) if (!merged.includes(id)) merged.push(id);
      return merged;
    });
  };

  const toggleOpen = () => {
    if (!conversationId) return;
    if (!open) {
      setError(null);
      setLoading(true);
      void listSources()
        .then(setSources)
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : String(cause));
        })
        .finally(() => setLoading(false));
    }
    setOpen(!open);
  };

  const close = () => setOpen(false);

  const selectedSources = useMemo(
    () =>
      selectedIds.flatMap((id) => {
        const source = sources.find((entry) => entry.id === id);
        return source ? [source] : [];
      }),
    [selectedIds, sources],
  );

  return {
    enabled: Boolean(conversationId),
    open,
    query,
    setQuery,
    kind,
    setKind,
    error,
    loading,
    sources,
    selectedIds,
    selectedSources,
    toggleOpen,
    close,
    clear,
    restore,
    toggleSource,
    selectSource,
    removeSource,
  };
}

export type ContextSourcesController = ReturnType<typeof useComposerContextSources>;

/** One removable chip per pinned source, sitting in the composer field like the skill chip. */
export function ContextSourceChips({
  controller,
}: {
  controller: ContextSourcesController;
}) {
  if (!controller.enabled || !controller.selectedSources.length) return null;
  return (
    <>
      {controller.selectedSources.map((source) => {
        const visual = SOURCE_KINDS[source.kind];
        const Icon = visual.icon;
        const title = displayTitle(source);
        return (
          <ComposerChip
            key={source.id}
            data-testid="context-source-chip"
            icon={<Icon size={13} strokeWidth={1.7} className="shrink-0 text-muted-foreground/70" />}
            label={title}
            removeLabel={`移除语境来源 ${title}`}
            onRemove={() => controller.removeSource(source.id)}
          />
        );
      })}
    </>
  );
}

/** Folder button in the composer bar that opens the 资料仓库 source picker. */
export function ContextSourceTrigger({
  controller,
}: {
  controller: ContextSourcesController;
}) {
  if (!controller.enabled) return null;
  const active = controller.open || controller.selectedIds.length > 0;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-testid="context-source-trigger"
      aria-label="选择资料仓库来源作为对话语境"
      title="选择资料仓库来源作为对话语境"
      aria-haspopup="dialog"
      aria-expanded={controller.open}
      onClick={controller.toggleOpen}
      className={`size-8 shrink-0 rounded-full border transition-colors hover:bg-accent hover:text-foreground ${
        active
          ? "border-ring/50 bg-accent text-foreground"
          : "border-border bg-muted text-muted-foreground"
      }`}
    >
      <FolderOpen size={16} strokeWidth={1.8} />
    </Button>
  );
}

/** Search + kind filter over the 资料仓库 sources; clicking a row pins or unpins it. */
export function ContextSourcePicker({
  controller,
}: {
  controller: ContextSourcesController;
}) {
  if (!controller.enabled || !controller.open) return null;
  return <ContextSourcePickerPanel controller={controller} />;
}

function ContextSourcePickerPanel({
  controller,
}: {
  controller: ContextSourcesController;
}) {
  const { sources, query, kind, selectedIds, loading, error } = controller;
  const panelRef = useRef<HTMLDivElement>(null);
  const { close } = controller;
  const kinds = SOURCE_KIND_ORDER.filter((entry) => sources.some((source) => source.kind === entry));
  const visible = sources.filter(
    (source) =>
      (kind === "all" || source.kind === kind) && matchesQuery(source, query),
  );
  // Click anywhere outside the panel (or its trigger, which toggles itself) to dismiss it.
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (!target || panelRef.current?.contains(target)) return;
      if (target.closest?.('[data-testid="context-source-trigger"]')) return;
      close();
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [close]);
  return (
    <div
      ref={panelRef}
      data-testid="context-source-picker"
      role="dialog"
      aria-label="选择资料仓库来源"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
      className="mb-2 overflow-hidden rounded-[14px] border border-border bg-background shadow-sm"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Search size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
        <input
          autoFocus
          data-testid="context-source-search"
          value={query}
          onChange={(event) => controller.setQuery(event.target.value)}
          placeholder="搜索资料仓库来源"
          aria-label="搜索资料仓库来源"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div
        role="listbox"
        aria-label="资料仓库来源"
        aria-multiselectable="true"
        className="rk-thin-scroll max-h-64 overflow-y-auto p-1.5"
      >
        {error ? (
          <p role="alert" className="px-2.5 py-3 text-[12.5px] text-destructive">
            {error}
          </p>
        ) : loading && sources.length === 0 ? (
          <p className="px-2.5 py-3 text-[12.5px] text-muted-foreground">正在读取资料仓库…</p>
        ) : visible.length ? (
          visible.map((source) => {
            const visual = SOURCE_KINDS[source.kind];
            const Icon = visual.icon;
            const selected = selectedIds.includes(source.id);
            const pitch = pitchOf(source);
            return (
              <button
                key={source.id}
                type="button"
                role="option"
                data-testid="context-source-option"
                aria-selected={selected}
                onClick={() => controller.toggleSource(source)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-accent"
              >
                <span
                  className="grid size-6 shrink-0 place-items-center rounded-md"
                  style={{ background: visual.bg, color: visual.fg }}
                >
                  <Icon size={13} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[13px] text-foreground">
                    <span className="truncate">{displayTitle(source)}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {visual.label}
                    </span>
                  </span>
                  {pitch ? (
                    <span className="block truncate text-[11.5px] text-muted-foreground">
                      {pitch}
                    </span>
                  ) : null}
                </span>
                {selected ? (
                  <Check size={14} strokeWidth={2.4} aria-hidden="true" className="shrink-0 text-foreground" />
                ) : null}
              </button>
            );
          })
        ) : (
          <p className="px-2.5 py-3 text-[12.5px] text-muted-foreground">
            {sources.length ? "没有匹配的来源" : "资料仓库里还没有来源，先去「资料仓库」添加资料"}
          </p>
        )}
      </div>
      {kinds.length > 1 ? (
        <div className="flex flex-wrap gap-1 border-t border-border bg-muted/40 px-2.5 py-1.5">
          {(["all", ...kinds] as Array<SourceKind | "all">).map((entry) => {
            const label = entry === "all" ? "全部" : SOURCE_KINDS[entry].label;
            const active = kind === entry;
            return (
              <button
                key={entry}
                type="button"
                aria-pressed={active}
                onClick={() => controller.setKind(entry)}
                className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${
                  active
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : null}
      {controller.error ? (
        <p role="alert" className="border-t border-border px-3 py-2 text-[12px] text-destructive">
          {controller.error}
        </p>
      ) : null}
    </div>
  );
}
