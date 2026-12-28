import { Button } from "@livingbot/ui-web";
import { Check, FolderOpen, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  listSources,
  readConversationContext,
  saveConversationContext,
} from "../warehouse/api";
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

/** The 资料仓库 sources pinned in the private composer, kept in sync with the backend. */
export function useComposerContextSources(target: ContextSourceTarget | undefined) {
  const conversationId = target?.conversationId;
  const [sources, setSources] = useState<WarehouseSource[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<SourceKind | "all">("all");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const activeConversation = useRef<string | undefined>(conversationId);
  activeConversation.current = conversationId;

  useEffect(() => {
    setOpen(false);
    setQuery("");
    setKind("all");
    setError(null);
    // Another chat's pins must not linger while this chat's own are on the way.
    setSelectedIds([]);
    if (!conversationId) {
      setSources([]);
      return;
    }
    let cancelled = false;
    Promise.all([listSources(), readConversationContext(conversationId)])
      .then(([all, ids]) => {
        if (cancelled) return;
        setSources(all);
        setSelectedIds(ids);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  const persist = async (nextIds: string[]) => {
    if (!conversationId) return;
    const conversation = conversationId;
    const previous = selectedIds;
    setSelectedIds(nextIds);
    setError(null);
    setSaving(true);
    try {
      const saved = await saveConversationContext(conversation, nextIds);
      if (activeConversation.current === conversation) setSelectedIds(saved);
    } catch (cause: unknown) {
      if (activeConversation.current === conversation) {
        setSelectedIds(previous);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (activeConversation.current === conversation) setSaving(false);
    }
  };

  const toggleSource = (source: WarehouseSource) => {
    const next = selectedIds.includes(source.id)
      ? selectedIds.filter((id) => id !== source.id)
      : [...selectedIds, source.id];
    void persist(next);
  };

  const removeSource = (id: string) => {
    if (!selectedIds.includes(id)) return;
    void persist(selectedIds.filter((entry) => entry !== id));
  };

  const toggleOpen = () => {
    if (!conversationId) return;
    if (!open) void listSources().then(setSources).catch(() => undefined);
    setError(null);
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
    saving,
    sources,
    selectedIds,
    selectedSources,
    toggleOpen,
    close,
    toggleSource,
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
      aria-haspopup="listbox"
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
  const { sources, query, kind, selectedIds } = controller;
  const kinds = SOURCE_KIND_ORDER.filter((entry) => sources.some((source) => source.kind === entry));
  const visible = sources.filter(
    (source) =>
      (kind === "all" || source.kind === kind) && matchesQuery(source, query),
  );
  return (
    <div
      data-testid="context-source-picker"
      role="listbox"
      aria-label="资料仓库来源"
      aria-multiselectable="true"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          controller.close();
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
      {kinds.length > 1 ? (
        <div className="flex flex-wrap gap-1 border-b border-border px-2.5 py-1.5">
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
      <div className="max-h-64 overflow-y-auto p-1.5">
        {visible.length ? (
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
            {sources.length ? "没有匹配的来源" : "资料仓库里还没有来源，先去「资料仓库」添加路径"}
          </p>
        )}
      </div>
      {controller.error ? (
        <p role="alert" className="border-t border-border px-3 py-2 text-[12px] text-destructive">
          {controller.error}
        </p>
      ) : null}
    </div>
  );
}
