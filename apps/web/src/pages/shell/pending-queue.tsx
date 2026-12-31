import { useLingui } from "@lingui/react/macro";
import type { QueuedMessage } from "@livingbot/contracts";
import { GripVertical, Loader2, Pencil, Send, Trash2 } from "lucide-react";
import type { DragEvent } from "react";
import { useEffect, useRef, useState } from "react";

/** A waiting row, or one still on its way to the server (`pending`) that cannot be acted on yet. */
export type QueueStripItem = QueuedMessage & { pending?: boolean };

type DropSpot = { id: string; position: "before" | "after" };

const NO_ROWS: readonly QueueStripItem[] = [];

/**
 * The messages typed while the bot is still answering. They wait above the composer in
 * order, can be dragged, sent now, taken back for editing, or dropped.
 *
 * The strip is always mounted and opens/closes by its height, so a message joining the
 * queue glides in above the input instead of pushing the whole conversation up in a jump.
 * A row still on its way to the server keeps the exact frame it will have once it lands,
 * with its controls fading in, so confirming it moves nothing.
 */
export function PendingQueue({
  items,
  onSend,
  onWithdraw,
  onRemove,
  onReorder,
}: {
  items: readonly QueueStripItem[];
  onSend: (item: QueuedMessage) => void | Promise<void>;
  onWithdraw: (item: QueuedMessage) => void | Promise<void>;
  onRemove: (item: QueuedMessage) => void | Promise<void>;
  onReorder: (ids: string[]) => void | Promise<void>;
}) {
  const { t } = useLingui();
  const listRef = useRef<HTMLUListElement>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropSpot, setDropSpot] = useState<DropSpot | null>(null);
  const count = items.length;
  // The rows keep showing while the strip slides shut, so a leaving message fades with it.
  const lastRows = useRef<readonly QueueStripItem[]>(items);
  if (count) lastRows.current = items;
  const [visible, setVisible] = useState(count > 0);
  useEffect(() => {
    if (count) {
      setVisible(true);
      return;
    }
    const timer = window.setTimeout(() => setVisible(false), 220);
    return () => window.clearTimeout(timer);
  }, [count]);
  const rows = count ? items : visible ? lastRows.current : NO_ROWS;
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [count]);

  function previewOf(item: QueuedMessage): { prefixes: string[]; body: string } {
    const attachments = item.attachments ?? [];
    const prefixes: string[] = [];
    if (attachments.some((attachment) => attachment.mimeType.startsWith("image/"))) {
      prefixes.push(`[${t`Image`}]`);
    }
    if (attachments.some((attachment) => !attachment.mimeType.startsWith("image/"))) {
      prefixes.push(`[${t`File`}]`);
    }
    if (item.replyToMessageId) prefixes.push(`[${t`Reply`}]`);
    return { prefixes, body: item.text.trim() };
  }

  function handleDragStart(event: DragEvent<HTMLLIElement>, id: string) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
    setDraggingId(id);
  }

  function handleDragOver(event: DragEvent<HTMLLIElement>, item: QueueStripItem) {
    // A row still reaching the server has no place on it yet, so nothing lands beside it.
    if (!draggingId || item.pending) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const position: DropSpot["position"] =
      event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    setDropSpot((current) =>
      current?.id === item.id && current.position === position ? current : { id: item.id, position },
    );
  }

  function handleDrop(event: DragEvent<HTMLLIElement>) {
    event.preventDefault();
    const sourceId = draggingId;
    const spot = dropSpot;
    setDraggingId(null);
    setDropSpot(null);
    if (!sourceId || !spot || sourceId === spot.id) return;
    const ids = items
      .filter((item) => !item.pending)
      .map((item) => item.id)
      .filter((id) => id !== sourceId);
    const targetIndex = ids.indexOf(spot.id);
    if (targetIndex < 0) return;
    ids.splice(spot.position === "before" ? targetIndex : targetIndex + 1, 0, sourceId);
    const currentIds = items.map((item) => item.id);
    if (ids.some((id, index) => id !== currentIds[index])) void onReorder(ids);
  }

  function endDrag() {
    setDraggingId(null);
    setDropSpot(null);
  }

  const open = count > 0;
  return (
    <div
      data-open={open}
      aria-hidden={open ? undefined : true}
      className={`queue-strip${open ? "" : " pointer-events-none"}`}
    >
      <div className="min-h-0 overflow-hidden">
        {rows.length ? (
          <div
            data-testid="pending-queue"
            className="mb-2 overflow-hidden rounded-[18px] border border-border bg-background/95 shadow-sm backdrop-blur"
          >
            <ul
              ref={listRef}
              aria-label={t`Queued`}
              className="max-h-[168px] overflow-y-auto"
            >
              {rows.map((item, index) => {
                const { prefixes, body } = previewOf(item);
                const preview = body || prefixes.join(" ");
                const pending = item.pending === true;
                const failed = item.error !== undefined;
                return (
                  <li
                    key={item.id}
                    draggable={!pending}
                    onDragStart={(event) => {
                      if (!pending) handleDragStart(event, item.id);
                    }}
                    onDragOver={(event) => handleDragOver(event, item)}
                    onDrop={handleDrop}
                    onDragEnd={endDrag}
                    className={`relative flex items-center gap-1.5 px-2 py-1.5 text-[13px] ${
                      index > 0 ? "border-t border-border/60" : ""
                    } ${draggingId === item.id ? "opacity-40" : ""}`}
                  >
                    {dropSpot?.id === item.id ? (
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-ring ${
                          dropSpot.position === "before" ? "-top-px" : "-bottom-px"
                        }`}
                      />
                    ) : null}
                    <span
                      aria-hidden="true"
                      className="relative flex size-3.5 shrink-0 items-center justify-center text-muted-foreground/60"
                    >
                      <Loader2
                        size={14}
                        strokeWidth={1.8}
                        className={`absolute animate-spin transition-opacity duration-150 ${
                          pending ? "opacity-100" : "opacity-0"
                        }`}
                      />
                      <GripVertical
                        size={14}
                        strokeWidth={1.8}
                        className={`absolute transition-opacity duration-150 ${
                          pending ? "opacity-0" : "cursor-grab opacity-100 active:cursor-grabbing"
                        }`}
                      />
                    </span>
                    <span
                      className={`min-w-0 flex-1 truncate ${failed ? "text-destructive" : "text-foreground/80"}`}
                      dir="auto"
                      title={failed ? `${preview}\n${item.error}` : preview}
                    >
                      {prefixes.length ? (
                        <span className="text-muted-foreground">{prefixes.join(" ")} </span>
                      ) : null}
                      {body}
                    </span>
                    <span
                      className={`flex shrink-0 items-center gap-1.5 ${
                        pending ? "pointer-events-none" : ""
                      }`}
                    >
                      <button
                        type="button"
                        disabled={pending}
                        aria-hidden={pending || undefined}
                        tabIndex={pending ? -1 : undefined}
                        aria-label={`${t`Send`} ${preview}`}
                        title={t`Send`}
                        onClick={() => void onSend(item)}
                        className={`flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,opacity] duration-150 hover:bg-accent hover:text-foreground ${
                          pending ? "opacity-0" : "opacity-100"
                        }`}
                      >
                        <Send size={13} strokeWidth={1.8} />
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        aria-hidden={pending || undefined}
                        tabIndex={pending ? -1 : undefined}
                        aria-label={`${t`Edit`} ${preview}`}
                        title={t`Edit`}
                        onClick={() => void onWithdraw(item)}
                        className={`flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,opacity] duration-150 hover:bg-accent hover:text-foreground ${
                          pending ? "opacity-0" : "opacity-100"
                        }`}
                      >
                        <Pencil size={13} strokeWidth={1.8} />
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        aria-hidden={pending || undefined}
                        tabIndex={pending ? -1 : undefined}
                        aria-label={`${t`Delete`} ${preview}`}
                        title={t`Delete`}
                        onClick={() => void onRemove(item)}
                        className={`flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,opacity] duration-150 hover:bg-accent hover:text-foreground ${
                          pending ? "opacity-0" : "opacity-100"
                        }`}
                      >
                        <Trash2 size={13} strokeWidth={1.8} />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
