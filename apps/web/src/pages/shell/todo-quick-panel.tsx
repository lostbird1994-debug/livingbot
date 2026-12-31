import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, ScratchpadItem, ScratchpadItemStatus } from "@livingbot/contracts";
import { fetchFresh, writeSaved } from "@livingbot/core/query";
import { BotAvatar, Button, cn } from "@livingbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, ListTodo, Plus, X } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { localBotEventMatches, useLocalJournalRefresh } from "../../lib/local-workbench";
import { useSpaceQueries } from "../../lib/query";
import { useSpaceRpc } from "../../lib/space-rpc";
import { isApplePlatform } from "./shell-shortcuts";

const NO_ITEMS: ScratchpadItem[] = [];

/** Completion and delete play a short exit, then save; users who turned motion off save at once. */
function motionReduced() {
  return (
    document.documentElement.dataset.motion === "off" ||
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  );
}

type AnimPhase = "done" | "leaving";
type ToastState = { text: string; undo?: () => void };
type TodoBot = Pick<Bot, "id" | "name" | "color" | "avatarSet">;

/**
 * The chat's to-do popover: the one place a user looks at what their Bot noted down, and the
 * quickest place to add, tick or drop an item. Open state lives in the shell so the shortcut
 * and the header button drive the same panel.
 */
export function TodoQuickPanel({
  bot,
  open,
  onOpenChange,
}: {
  bot: TodoBot;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const list = queries.scratchpad.list.queryOptions({ input: { botId: bot.id, includeDone: true } });
  // The badge counts unfinished items even while the panel is shut, so this read always runs.
  const query = useQuery({
    ...list,
    refetchOnMount: "always",
    refetchInterval: 15_000,
  });
  useLocalJournalRefresh(
    ["scratchpad.changed"],
    async () => {
      await fetchFresh(queryClient, list);
    },
    (event) => localBotEventMatches(event, bot.id),
  );
  const items = query.data ?? NO_ITEMS;
  const openItems = items.filter((item) => item.status !== "done");
  const doneItems = items.filter((item) => item.status === "done");

  const [showDone, setShowDone] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState<Set<string>>(() => new Set());
  const [animating, setAnimating] = useState<Record<string, AnimPhase>>({});
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [bump, setBump] = useState(0);

  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<number | null>(null);
  const pendingRef = useRef(new Set<string>());
  const finishingRef = useRef(new Set<string>());
  const previousCount = useRef<number | null>(null);
  const popoverId = useId();
  const shortcut = isApplePlatform() ? "⌘⇧T" : "Ctrl+Shift+T";

  const latest = useRef({ openItems, selected });
  latest.current = { openItems, selected };
  const toggleRef = useRef<(item: ScratchpadItem) => void>(() => undefined);

  function clearToastTimer() {
    if (toastTimer.current !== null) {
      window.clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }
  }

  function hideToast() {
    clearToastTimer();
    setToast(null);
  }

  function showToast(next: ToastState) {
    clearToastTimer();
    setToast(next);
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = null;
      setToast(null);
    }, 5000);
  }

  useEffect(() => clearToastTimer, []);

  // Opening lands in the add field; closing puts the panel back to its first-run state.
  useEffect(() => {
    if (open) {
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    setSelected(null);
    setError(null);
    clearToastTimer();
    setToast(null);
  }, [open]);

  // Pulse the badge when the unfinished count moves, never on the first load.
  useEffect(() => {
    if (!query.data) return;
    if (previousCount.current !== null && previousCount.current !== openItems.length) {
      setBump((value) => value + 1);
    }
    previousCount.current = openItems.length;
  }, [query.data, openItems.length]);

  useEffect(() => {
    if (!open || !selected) return;
    const row = anchorRef.current?.querySelector<HTMLElement>(`[data-id="${selected}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [open, selected]);

  async function patchItems(update: (current: ScratchpadItem[]) => ScratchpadItem[]) {
    await writeSaved(queryClient, list.queryKey, (current) => update(current ?? []));
  }

  async function refresh() {
    await fetchFresh(queryClient, list);
  }

  function markFresh(id: string) {
    setJustAdded(id);
    window.setTimeout(() => {
      setJustAdded((current) => (current === id ? null : current));
    }, 1300);
  }

  async function addItem(raw: string) {
    const title = raw.trim().slice(0, 200);
    if (!title) return;
    const tempId = `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const stamp = new Date().toISOString();
    const temp: ScratchpadItem = {
      id: tempId,
      botId: bot.id,
      title,
      notes: "",
      status: "open",
      createdAt: stamp,
      updatedAt: stamp,
    };
    setError(null);
    markFresh(tempId);
    await patchItems((current) => [temp, ...current]);
    try {
      const created = await rpc.scratchpad.create({ botId: bot.id, title });
      await patchItems((current) =>
        current.map((entry) => (entry.id === tempId ? created : entry)),
      );
      markFresh(created.id);
      try {
        await refresh();
      } catch {
        // The confirmed item is already in the list.
      }
    } catch {
      await patchItems((current) => current.filter((entry) => entry.id !== tempId));
      setError(t`没记上，再试一次`);
      setDraft((current) => (current ? current : raw));
    }
  }

  async function saveStatus(item: ScratchpadItem, status: ScratchpadItemStatus) {
    if (pendingRef.current.has(item.id)) return false;
    pendingRef.current.add(item.id);
    setError(null);
    const before = item;
    await patchItems((current) =>
      current.map((entry) => (entry.id === item.id ? { ...entry, status } : entry)),
    );
    try {
      const updated = await rpc.scratchpad.update({ itemId: item.id, status });
      await patchItems((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      try {
        await refresh();
      } catch {
        // The saved item already shows.
      }
      return true;
    } catch {
      await patchItems((current) =>
        current.map((entry) => (entry.id === item.id ? before : entry)),
      );
      setError(t`没保存上，再试一次`);
      return false;
    } finally {
      pendingRef.current.delete(item.id);
    }
  }

  function toggle(item: ScratchpadItem) {
    if (item.status === "done") {
      if (pendingRef.current.has(item.id)) return;
      setSelected(null);
      void saveStatus(item, "open");
      return;
    }
    if (finishingRef.current.has(item.id) || animating[item.id]) return;
    const previous = item.status;
    const finish = () => {
      setAnimating((current) => {
        const { [item.id]: _removed, ...rest } = current;
        return rest;
      });
      setSelected(null);
      void saveStatus(item, "done").then((saved) => {
        finishingRef.current.delete(item.id);
        if (!saved) return;
        showToast({
          text: t`已完成`,
          undo: () => void saveStatus({ ...item, status: "done" }, previous),
        });
      });
    };
    finishingRef.current.add(item.id);
    if (motionReduced()) {
      finish();
      return;
    }
    // Strike it in place first, then fold the row into the completed group.
    setAnimating((current) => ({ ...current, [item.id]: "done" }));
    window.setTimeout(() => {
      setAnimating((current) => ({ ...current, [item.id]: "leaving" }));
      window.setTimeout(finish, 140);
    }, 230);
  }

  async function restoreItem(item: ScratchpadItem, index: number) {
    setError(null);
    try {
      const created = await rpc.scratchpad.create({
        botId: bot.id,
        title: item.title,
        status: item.status,
        notes: item.notes,
      });
      await patchItems((current) => {
        if (current.some((entry) => entry.id === created.id)) return current;
        const next = [...current];
        next.splice(Math.min(Math.max(index, 0), next.length), 0, created);
        return next;
      });
      try {
        await refresh();
      } catch {
        // The restored item already shows.
      }
    } catch {
      setError(t`没恢复上，再试一次`);
    }
  }

  function removeItem(item: ScratchpadItem) {
    if (pendingRef.current.has(item.id) || finishingRef.current.has(item.id)) return;
    const commit = () => {
      setAnimating((current) => {
        const { [item.id]: _removed, ...rest } = current;
        return rest;
      });
      setNotesOpen((current) => {
        if (!current.has(item.id)) return current;
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
      setSelected((current) => (current === item.id ? null : current));
      const index = items.findIndex((entry) => entry.id === item.id);
      pendingRef.current.add(item.id);
      void (async () => {
        setError(null);
        await patchItems((current) => current.filter((entry) => entry.id !== item.id));
        try {
          await rpc.scratchpad.remove({ itemId: item.id });
          try {
            await refresh();
          } catch {
            // Already gone locally.
          }
          showToast({ text: t`已删除`, undo: () => void restoreItem(item, index) });
        } catch {
          await patchItems((current) => {
            if (current.some((entry) => entry.id === item.id)) return current;
            const next = [...current];
            next.splice(Math.min(Math.max(index, 0), next.length), 0, item);
            return next;
          });
          setError(t`没删掉，再试一次`);
        } finally {
          pendingRef.current.delete(item.id);
        }
      })();
    };
    if (motionReduced()) {
      commit();
      return;
    }
    setAnimating((current) => ({ ...current, [item.id]: "leaving" }));
    window.setTimeout(commit, 140);
  }

  function toggleNotes(id: string) {
    setNotesOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  toggleRef.current = toggle;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && anchorRef.current?.contains(target)) return;
      onOpenChange(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
        triggerRef.current?.focus();
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest("input, textarea, select, [contenteditable='true']")) return;
      const openList = latest.current.openItems;
      if (!openList.length) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const ids = openList.map((entry) => entry.id);
        const current = latest.current.selected;
        const index = current ? ids.indexOf(current) : -1;
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next =
          index < 0 ? (step === 1 ? 0 : ids.length - 1) : (index + step + ids.length) % ids.length;
        setSelected(ids[next] ?? null);
        return;
      }
      if ((event.key === " " || event.key === "Enter") && latest.current.selected) {
        if (target.closest("button, a")) return;
        const item = openList.find((entry) => entry.id === latest.current.selected);
        if (!item) return;
        event.preventDefault();
        toggleRef.current(item);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onOpenChange]);

  function renderRow(item: ScratchpadItem) {
    const phase = animating[item.id];
    const done = item.status === "done" || phase === "done" || phase === "leaving";
    const notesShown = notesOpen.has(item.id);
    return (
      <li
        key={item.id}
        data-id={item.id}
        className={cn(
          "lb-todo-item",
          done && "lb-todo-done",
          selected === item.id && "lb-todo-selected",
          phase === "leaving" && "lb-todo-leaving",
          justAdded === item.id && "lb-todo-fresh",
        )}
      >
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          aria-label={done ? t`恢复未完成：${item.title}` : t`完成：${item.title}`}
          className="lb-todo-check"
          tabIndex={-1}
          onClick={() => toggle(item)}
        >
          <Check className="lb-todo-tick" size={12} strokeWidth={2.4} aria-hidden="true" />
        </button>
        <div className="lb-todo-item-body">
          <div className="lb-todo-item-title" dir="auto">
            {item.title}
          </div>
          {item.notes ? (
            <div className="lb-todo-item-notes" hidden={!notesShown} dir="auto">
              {item.notes}
            </div>
          ) : null}
        </div>
        {item.notes ? (
          <button
            type="button"
            className="lb-todo-note-toggle"
            aria-expanded={notesShown}
            title={t`备注`}
            tabIndex={-1}
            onClick={() => toggleNotes(item.id)}
          >
            <ChevronRight className="lb-todo-chev" size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>{t`备注`}</span>
          </button>
        ) : null}
        <button
          type="button"
          className="lb-todo-aux lb-todo-del"
          aria-label={t`删除`}
          title={t`删除`}
          tabIndex={-1}
          onClick={() => removeItem(item)}
        >
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </li>
    );
  }

  let body: ReactNode;
  if (query.isPending) {
    body = null;
  } else if (query.isError && !query.data) {
    body = (
      <div className="lb-todo-empty">
        <div className="lb-todo-empty-sub">
          <Trans>待办读取失败。</Trans>
          <button type="button" className="lb-todo-retry" onClick={() => void query.refetch()}>
            <Trans>重试</Trans>
          </button>
        </div>
      </div>
    );
  } else if (openItems.length === 0 && doneItems.length === 0) {
    body = (
      <div className="lb-todo-empty">
        <div className="lb-todo-empty-mark">
          <ListTodo size={16} strokeWidth={1.75} aria-hidden="true" />
        </div>
        <div className="lb-todo-empty-title">
          <Trans>还没有待办</Trans>
        </div>
        <div className="lb-todo-empty-sub">
          <Trans>
            在下面直接记一条，或在聊天里跟 {bot.name} 说「记一下：…」，它记下的都会出现在这里。
          </Trans>
        </div>
      </div>
    );
  } else {
    body = (
      <>
        {openItems.length === 0 ? (
          <div className="lb-todo-alldone">
            <div className="lb-todo-alldone-mark">
              <Check size={16} strokeWidth={2.4} aria-hidden="true" />
            </div>
            <div className="lb-todo-alldone-title">
              <Trans>都做完了</Trans>
            </div>
            <div className="lb-todo-alldone-sub">
              <Trans>{doneItems.length} 件事全部完成。</Trans>
            </div>
          </div>
        ) : (
          <ul className="lb-todo-items">{openItems.map(renderRow)}</ul>
        )}
        {doneItems.length > 0 ? (
          <div className="lb-todo-done-group">
            <button
              type="button"
              className="lb-todo-done-toggle"
              aria-expanded={showDone}
              onClick={() => setShowDone((value) => !value)}
            >
              <ChevronRight
                className="lb-todo-chev"
                size={13}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>
                <Trans>已完成</Trans>
              </span>
              <span className="lb-todo-count">{doneItems.length}</span>
            </button>
            {showDone ? (
              <ul className="lb-todo-items lb-todo-done-items">{doneItems.map(renderRow)}</ul>
            ) : null}
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div ref={anchorRef} className="lb-todo app-no-drag relative flex">
      <Button
        ref={triggerRef}
        variant="ghost"
        size="icon-lg"
        aria-label={openItems.length ? t`待办，${openItems.length} 件未完成` : t`待办`}
        aria-expanded={open}
        aria-controls={popoverId}
        title={t`待办（${shortcut}）`}
        onClick={() => {
          if (open) {
            onOpenChange(false);
            triggerRef.current?.focus();
          } else {
            onOpenChange(true);
          }
        }}
        className={cn(
          "lb-todo-trigger relative rounded-full text-muted-foreground hover:text-foreground",
          open && "bg-accent text-foreground",
        )}
      >
        <ListTodo strokeWidth={1.7} className="size-[19px]" aria-hidden="true" />
        {openItems.length > 0 ? (
          <span
            key={bump}
            className={cn("lb-todo-badge", bump > 0 && "lb-todo-badge-bump")}
            aria-hidden="true"
          >
            {openItems.length > 99 ? "99+" : openItems.length}
          </span>
        ) : null}
      </Button>
      <div
        id={popoverId}
        role="region"
        aria-label={t`待办`}
        className={cn("lb-todo-popover", open && "lb-todo-open")}
      >
        <div className="lb-todo-head">
          <span className="lb-todo-mark" aria-hidden="true">
            <ListTodo size={15} strokeWidth={1.75} />
          </span>
          <span className="lb-todo-title">
            <Trans>待办</Trans>
          </span>
          <span className="lb-todo-scope">
            <BotAvatar
              color={bot.color}
              avatarSet={bot.avatarSet}
              identity={bot.id}
              size={17}
              className="lb-todo-scope-avatar"
            />
            <b>{bot.name}</b>
          </span>
          <span className="lb-todo-keys" aria-hidden="true">
            <kbd className="lb-todo-kbd">{shortcut}</kbd>
          </span>
        </div>
        <form
          className="lb-todo-add"
          onSubmit={(event) => {
            event.preventDefault();
            const value = draft;
            setDraft("");
            void addItem(value);
            inputRef.current?.focus({ preventScroll: true });
          }}
        >
          <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            maxLength={200}
            autoComplete="off"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t`记一件待办，回车保存`}
            aria-label={t`添加待办`}
          />
          <span className="lb-todo-enter" aria-hidden="true">
            ↵
          </span>
        </form>
        <div className="lb-todo-body">{body}</div>
        {error ? (
          <div role="alert" className="lb-todo-error">
            {error}
          </div>
        ) : null}
        {toast ? (
          <div className="lb-todo-toast" role="status" aria-live="polite">
            <span>{toast.text}</span>
            {toast.undo ? (
              <button
                type="button"
                onClick={() => {
                  const undo = toast.undo;
                  hideToast();
                  undo?.();
                }}
              >
                <Trans>撤销</Trans>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
