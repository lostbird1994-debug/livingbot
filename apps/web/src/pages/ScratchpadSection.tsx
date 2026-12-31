import { Trans, useLingui } from "@lingui/react/macro";
import type { ScratchpadItem } from "@livingbot/contracts";
import { fetchFresh, writeSaved } from "@livingbot/core/query";
import { Button, Checkbox, Disclosure, Input, SectionHeading } from "@livingbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import { useState } from "react";
import { useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";

const NO_ITEMS: ScratchpadItem[] = [];

export function ScratchpadSection({ botId, active = true }: { botId: string; active?: boolean }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const list = queries.scratchpad.list.queryOptions({ input: { botId, includeDone: true } });
  // The bot edits its open work as it runs, so every open refreshes behind the cached list.
  const query = useQuery({
    ...list,
    enabled: active,
    refetchOnMount: "always",
    refetchInterval: active ? 15_000 : false,
  });
  const items = query.data ?? NO_ITEMS;
  const openItems = items.filter((item) => item.status !== "done");
  const doneItems = items.filter((item) => item.status === "done");
  const [showDone, setShowDone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setItems(update: (current: ScratchpadItem[]) => ScratchpadItem[]) {
    return writeSaved(queryClient, list.queryKey, (current) => update(current ?? []));
  }

  async function refresh() {
    await fetchFresh(queryClient, list);
  }

  async function addItem() {
    const title = draft.trim();
    if (!title || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await rpc.scratchpad.create({ botId, title });
      setDraft("");
      setAdding(false);
      await setItems((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      try {
        await refresh();
      } catch {
        setError(t`Saved, but list refresh failed`);
      }
    } catch {
      setError(t`Could not add`);
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(item: ScratchpadItem, status: ScratchpadItem["status"]) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await rpc.scratchpad.update({ itemId: item.id, status });
      await setItems((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      try {
        await refresh();
      } catch {
        setError(t`Saved, but list refresh failed`);
      }
    } catch {
      setError(t`Could not update`);
    } finally {
      setBusy(false);
    }
  }

  async function removeItem(item: ScratchpadItem) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await rpc.scratchpad.remove({ itemId: item.id });
      await setItems((current) => current.filter((entry) => entry.id !== item.id));
      try {
        await refresh();
      } catch {
        setError(t`Removed, but list refresh failed`);
      }
    } catch {
      setError(t`Could not remove`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section data-testid="bot-scratchpad">
      <SectionHeading className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <Trans>To-do list</Trans>
          {query.data ? (
            <span className="font-normal tabular-nums text-label text-muted-foreground">
              {items.length}
            </span>
          ) : null}
        </span>
        <Button
          variant="ghost"
          size="xs"
          aria-label={adding ? t`Hide new to-do` : t`Add to-do`}
          title={adding ? t`Hide new to-do` : t`Add to-do`}
          aria-expanded={adding}
          disabled={busy}
          onClick={() => setAdding((value) => !value)}
        >
          {adding ? <X className="size-4" /> : <Plus className="size-4" />}
          {adding ? <Trans>Show less</Trans> : <Trans>Add</Trans>}
        </Button>
      </SectionHeading>
      {query.isPending ? (
        <p role="status" className="py-4 text-body2 text-muted-foreground">
          <Trans>Loading tasks…</Trans>
        </p>
      ) : null}
      {query.isError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 py-2 text-body2 text-destructive"
        >
          <Trans>Could not load tasks</Trans>
          <Button variant="ghost" size="xs" onClick={() => void query.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </div>
      ) : null}
      {!query.isPending && !query.isError && !items.length && !adding ? (
        <p className="py-4 text-body2 text-muted-foreground">
          <Trans>No to-dos yet</Trans>
        </p>
      ) : null}
      {openItems.map((item) => (
        <TodoRow
          key={item.id}
          item={item}
          busy={busy}
          onStatus={(status) => void setStatus(item, status)}
          onRemove={() => void removeItem(item)}
        />
      ))}
      {doneItems.length > 0 ? (
        <div className="mt-2 border-t border-border/70 pt-1.5">
          <button
            type="button"
            aria-expanded={showDone}
            onClick={() => setShowDone((current) => !current)}
            className="flex w-full items-center gap-1 rounded-lg px-1 py-1.5 text-start text-label text-muted-foreground hover:text-foreground"
          >
            {showDone ? (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            <Trans>Completed</Trans>
            <span className="tabular-nums">{doneItems.length}</span>
          </button>
          {showDone ? (
            <div data-testid="todo-completed-list">
              {doneItems.map((item) => (
                <TodoRow
                  key={item.id}
                  item={item}
                  busy={busy}
                  onStatus={(status) => void setStatus(item, status)}
                  onRemove={() => void removeItem(item)}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {adding ? (
        <form
          className="flex flex-wrap items-center gap-2 pt-2"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !busy) {
              event.preventDefault();
              setDraft("");
              setAdding(false);
            }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void addItem();
          }}
        >
          <Input
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t`Add item`}
            aria-label={t`New to-do`}
            maxLength={200}
            className="min-w-32 flex-1"
          />
          <Button type="submit" variant="secondary" disabled={busy || !draft.trim()}>
            <Trans>Add</Trans>
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setDraft("");
              setAdding(false);
            }}
          >
            <Trans>Cancel</Trans>
          </Button>
        </form>
      ) : null}
      {error ? (
        <div role="alert" className="mt-2 text-caption text-destructive">
          {error}
        </div>
      ) : null}
    </section>
  );
}

function TodoRow({
  item,
  busy,
  onStatus,
  onRemove,
}: {
  item: ScratchpadItem;
  busy: boolean;
  onStatus: (status: ScratchpadItem["status"]) => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const done = item.status === "done";
  return (
    // Same row rhythm as the routine list: one target, hover bleeding past the text.
    <div className="group -mx-2 flex items-start gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/60 motion-reduce:transition-none">
      <Checkbox
        aria-label={done ? t`Reopen` : t`Complete`}
        checked={done}
        disabled={busy}
        onCheckedChange={(checked) => onStatus(checked ? "done" : "open")}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <div
          className={`break-words text-start text-body2 ${
            done ? "text-muted-foreground/80 line-through" : "text-foreground"
          }`}
          dir="auto"
        >
          {item.title}
        </div>
        {item.notes ? (
          <Disclosure
            summary={<Trans>Details</Trans>}
            className="mt-0.5 text-label text-muted-foreground"
            summaryClassName="min-h-6 hover:text-foreground"
            contentClassName="pt-1"
          >
            <div className="whitespace-pre-wrap break-words" dir="auto">
              {item.notes}
            </div>
          </Disclosure>
        ) : null}
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t`Remove`}
        disabled={busy}
        onClick={onRemove}
        className="-my-0.5 size-5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 [@media(pointer:coarse)]:opacity-100"
      >
        <X size={12} />
      </Button>
    </div>
  );
}
