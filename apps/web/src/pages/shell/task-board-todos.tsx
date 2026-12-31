import type { Bot, ScratchpadItem, ScratchpadQuadrant } from "@livingbot/contracts";
import { fetchFresh, writeSaved } from "@livingbot/core/query";
import { BotAvatar, cn } from "@livingbot/ui-web";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Info, Plus, Search, Trash2 } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { TODO_QUADRANT_LABELS, formatTodoDate } from "../../components/todo-board";
import { useLocalJournalRefresh } from "../../lib/local-workbench";
import { useSpaceQueries } from "../../lib/query";
import { useSpaceRpc } from "../../lib/space-rpc";
import {
  countBotRecordedTodos,
  countOpenTodosByBot,
  filterTodos,
  groupTodosByQuadrant,
  normalizeTodoQuadrant,
  sortTodos,
} from "../../lib/task-todos";

type TodoBot = Pick<Bot, "id" | "name" | "color" | "avatarSet">;

export type TaskTodosHandle = { refresh: () => Promise<void> };

export type TaskTodosSummary = { open: number; done: number };

const QUADS: { key: ScratchpadQuadrant; name: string; hint: string; empty: string }[] = [
  {
    key: "urgent-important",
    name: TODO_QUADRANT_LABELS["urgent-important"],
    hint: "马上做",
    empty: "现在没有必须马上处理的事",
  },
  {
    key: "important-not-urgent",
    name: TODO_QUADRANT_LABELS["important-not-urgent"],
    hint: "排进日程",
    empty: "暂时没有需要提前安排的",
  },
  {
    key: "urgent-not-important",
    name: TODO_QUADRANT_LABELS["urgent-not-important"],
    hint: "能交出去就交",
    empty: "没有催着要办的杂事",
  },
  {
    key: "not-urgent-not-important",
    name: TODO_QUADRANT_LABELS["not-urgent-not-important"],
    hint: "有空再说",
    empty: "干干净净",
  },
];

const NO_ITEMS: ScratchpadItem[] = [];

function motionReduced() {
  return (
    document.documentElement.dataset.motion === "off" ||
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  );
}

const LEAVE_MS = 120;
const STRIKE_MS = 180;
const TOAST_MS = 6000;

function clipTitle(title: string, max = 16) {
  return title.length > max ? `${title.slice(0, max)}…` : title;
}

type AnimPhase = "done" | "leaving";
type ToastState = { text: string; undo?: () => void };
type MoveMenu = { id: string; left: number; top: number };

/**
 * The 任务 workspace's 待办 tab: every Bot's to-do list laid out on the Eisenhower grid.
 * Data comes from the same per-Bot scratchpad cache as the chat popover, so checking an
 * item here marks it done there too (and the other way round).
 */
export const TaskTodosPanel = forwardRef<
  TaskTodosHandle,
  {
    bots: Bot[];
    active: boolean;
    onSummary?: (summary: TaskTodosSummary) => void;
    onUpdatedAt?: (stamp: number) => void;
  }
>(function TaskTodosPanel({ bots: spaceBots, active, onSummary, onUpdatedAt }, ref) {
  const queries = useSpaceQueries();
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();

  // The 任务 page is handed only the current space's Bots; the board covers every space,
  // so the roster of all spaces is folded in and the props win when both list a Bot.
  const rosterQuery = useQuery({ ...queries.spaces.list.queryOptions(), retry: false });
  const roster = useMemo<TodoBot[]>(() => {
    const byId = new Map<string, TodoBot>();
    for (const bot of spaceBots) {
      byId.set(bot.id, {
        id: bot.id,
        name: bot.name,
        color: bot.color,
        avatarSet: bot.avatarSet,
      });
    }
    for (const space of rosterQuery.data?.spaces ?? []) {
      for (const bot of space.bots) {
        if (byId.has(bot.id)) continue;
        byId.set(bot.id, {
          id: bot.id,
          name: bot.name,
          color: bot.color,
          avatarSet: bot.avatarSet,
        });
      }
    }
    return [...byId.values()];
  }, [spaceBots, rosterQuery.data]);
  const botById = useMemo(() => new Map(roster.map((bot) => [bot.id, bot])), [roster]);
  const rosterIds = useMemo(() => new Set(roster.map((bot) => bot.id)), [roster]);

  const listOptions = (botId: string) =>
    queries.scratchpad.list.queryOptions({ input: { botId, includeDone: true } });

  const todoQueries = useQueries({
    queries: roster.map((bot) => ({
      ...listOptions(bot.id),
      refetchOnMount: "always" as const,
      refetchInterval: active ? 15_000 : false,
    })),
  });

  const loaded = todoQueries.some((entry) => entry.data !== undefined);
  const pending = roster.length > 0 && todoQueries.every((entry) => entry.isPending);
  const allFailed =
    roster.length > 0 && !loaded && todoQueries.every((entry) => entry.isError);
  const updatedStamp = todoQueries.reduce((max, entry) => Math.max(max, entry.dataUpdatedAt), 0);

  const items = todoQueries.flatMap((entry) => entry.data ?? NO_ITEMS);
  const openItems = items.filter((item) => item.status !== "done");
  const doneItems = sortTodos(
    items.filter((item) => item.status === "done"),
    "updated",
  );
  const itemsLoaded = loaded || items.length > 0;

  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;
  const onUpdatedAtRef = useRef(onUpdatedAt);
  onUpdatedAtRef.current = onUpdatedAt;
  const summaryKey = `${openItems.length}:${doneItems.length}`;
  useEffect(() => {
    if (!itemsLoaded) return;
    const [open, done] = summaryKey.split(":").map(Number);
    onSummaryRef.current?.({ open: open ?? 0, done: done ?? 0 });
  }, [summaryKey, itemsLoaded]);
  useEffect(() => {
    if (updatedStamp > 0) onUpdatedAtRef.current?.(updatedStamp);
  }, [updatedStamp]);

  const [botFilter, setBotFilter] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [animating, setAnimating] = useState<Record<string, AnimPhase>>({});
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [addQuad, setAddQuad] = useState<ScratchpadQuadrant | null>(null);
  const [addDraft, setAddDraft] = useState("");
  const [addBotId, setAddBotId] = useState("");
  const [menu, setMenu] = useState<MoveMenu | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropQuad, setDropQuad] = useState<ScratchpadQuadrant | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const addInputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<number | null>(null);
  const pendingRef = useRef(new Set<string>());
  const finishingRef = useRef(new Set<string>());

  const facet = { botId: botFilter, query };
  const visibleOpen = filterTodos(openItems, facet);
  const grouped = groupTodosByQuadrant(visibleOpen);
  const searchTerm = query.trim();
  const matchedOpen = visibleOpen.length;
  const doneScoped = doneItems.filter((item) => botFilter === null || item.botId === botFilter);
  const visibleDone = filterTodos(doneScoped, facet);
  const matchedDone = visibleDone.length;
  const openCounts = countOpenTodosByBot(openItems);
  const botRecordedCount = countBotRecordedTodos(openItems);
  const heroNeeded = itemsLoaded && openItems.length === 0 && !searchTerm && botFilter === null;
  const chipBots = roster.filter((bot) => {
    const total = items.filter((item) => item.botId === bot.id).length;
    return total > 0 || botFilter === bot.id;
  });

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
    }, TOAST_MS);
  }
  useEffect(() => () => clearToastTimer(), []);

  function markFresh(id: string) {
    setJustAdded(id);
    window.setTimeout(() => {
      setJustAdded((current) => (current === id ? null : current));
    }, 1300);
  }

  async function patchBot(
    botId: string,
    update: (current: ScratchpadItem[]) => ScratchpadItem[],
  ) {
    await writeSaved(queryClient, listOptions(botId).queryKey, (current) =>
      update(current ?? NO_ITEMS),
    );
  }

  function refreshBot(botId: string) {
    void fetchFresh(queryClient, listOptions(botId)).catch(() => undefined);
  }

  async function refreshAll() {
    await Promise.allSettled(
      roster.map((bot) => fetchFresh(queryClient, listOptions(bot.id))),
    );
  }
  const refreshRef = useRef(refreshAll);
  refreshRef.current = refreshAll;
  useImperativeHandle(
    ref,
    () => ({ refresh: () => refreshRef.current() }),
    [],
  );

  // Pull fresh lists when the tab becomes visible again instead of waiting for the timer.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) void refreshRef.current();
    wasActive.current = active;
  }, [active]);

  useLocalJournalRefresh(
    ["scratchpad.changed"],
    async () => {
      await refreshRef.current();
    },
    (event) => {
      if (typeof event.data.botId === "string") return rosterIds.has(event.data.botId);
      if (Array.isArray(event.data.botIds)) {
        return event.data.botIds.some((id) => typeof id === "string" && rosterIds.has(id));
      }
      return true;
    },
  );

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menu]);

  useEffect(() => {
    if (addQuad) addInputRef.current?.focus();
  }, [addQuad]);

  function closeAddForm() {
    setAddQuad(null);
    setAddDraft("");
  }

  function openAddForm(quad: ScratchpadQuadrant) {
    setError(null);
    setAddDraft("");
    setAddQuad(quad);
  }

  const ownerForAdd =
    botFilter !== null
      ? botFilter
      : addBotId && roster.some((bot) => bot.id === addBotId)
        ? addBotId
        : (roster[0]?.id ?? "");

  function toggleExpanded(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function describeValue(item: ScratchpadItem) {
    return item.source ? `来自${item.source}` : "";
  }

  async function recreateTodo(item: ScratchpadItem): Promise<ScratchpadItem | null> {
    try {
      const created = await rpc.scratchpad.create({
        botId: item.botId,
        title: item.title,
        status: item.status,
        notes: item.notes,
        quadrant: normalizeTodoQuadrant(item.quadrant),
        ...(item.source ? { source: item.source } : {}),
        ...(item.sourceRef ? { sourceRef: item.sourceRef } : {}),
      });
      await patchBot(item.botId, (current) =>
        current.some((entry) => entry.id === created.id) ? current : [...current, created],
      );
      refreshBot(item.botId);
      return created;
    } catch {
      return null;
    }
  }

  async function addItem(raw: string, quadrant: ScratchpadQuadrant, botId: string) {
    const title = raw.trim().slice(0, 200);
    if (!title) return true;
    const tempId = `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const stamp = new Date().toISOString();
    const temp: ScratchpadItem = {
      id: tempId,
      botId,
      title,
      notes: "",
      status: "open",
      createdAt: stamp,
      updatedAt: stamp,
      quadrant,
    };
    setError(null);
    markFresh(tempId);
    await patchBot(botId, (current) => [temp, ...current]);
    try {
      const created = await rpc.scratchpad.create({ botId, title, quadrant });
      await patchBot(botId, (current) =>
        current.map((entry) => (entry.id === tempId ? created : entry)),
      );
      markFresh(created.id);
      refreshBot(botId);
      return true;
    } catch {
      await patchBot(botId, (current) => current.filter((entry) => entry.id !== tempId));
      setError("没记上，再试一次");
      return false;
    }
  }

  async function saveStatus(
    item: ScratchpadItem,
    status: ScratchpadItem["status"],
  ): Promise<boolean> {
    if (pendingRef.current.has(item.id)) return false;
    pendingRef.current.add(item.id);
    setError(null);
    const before = item;
    await patchBot(item.botId, (current) =>
      current.map((entry) => (entry.id === item.id ? { ...entry, status } : entry)),
    );
    try {
      const updated = await rpc.scratchpad.update({ itemId: item.id, status });
      await patchBot(item.botId, (current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      refreshBot(item.botId);
      return true;
    } catch {
      await patchBot(item.botId, (current) =>
        current.map((entry) => (entry.id === item.id ? before : entry)),
      );
      setError("没保存上，再试一次");
      return false;
    } finally {
      pendingRef.current.delete(item.id);
    }
  }

  function toggle(item: ScratchpadItem) {
    if (item.status === "done") {
      if (pendingRef.current.has(item.id)) return;
      void saveStatus(item, "open").then((saved) => {
        if (!saved) return;
        showToast({
          text: "已恢复为未完成",
          undo: () => void saveStatus({ ...item, status: "open" }, "done"),
        });
      });
      return;
    }
    if (finishingRef.current.has(item.id) || animating[item.id]) return;
    const previous = item.status;
    finishingRef.current.add(item.id);
    const finish = () => {
      setAnimating((current) => {
        const { [item.id]: _gone, ...rest } = current;
        return rest;
      });
      setExpanded((current) => {
        if (!current.has(item.id)) return current;
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
      setMenu((current) => (current?.id === item.id ? null : current));
      void saveStatus(item, "done").then((saved) => {
        finishingRef.current.delete(item.id);
        if (!saved) return;
        showToast({
          text: `已完成：${clipTitle(item.title)}`,
          undo: () => void saveStatus({ ...item, status: "done" }, previous),
        });
      });
    };
    if (motionReduced()) {
      finish();
      return;
    }
    setAnimating((current) => ({ ...current, [item.id]: "done" }));
    window.setTimeout(() => {
      setAnimating((current) => ({ ...current, [item.id]: "leaving" }));
      window.setTimeout(finish, LEAVE_MS);
    }, STRIKE_MS);
  }

  function removeItem(item: ScratchpadItem) {
    if (pendingRef.current.has(item.id) || finishingRef.current.has(item.id)) return;
    const commit = () => {
      setAnimating((current) => {
        const { [item.id]: _gone, ...rest } = current;
        return rest;
      });
      setExpanded((current) => {
        if (!current.has(item.id)) return current;
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
      setMenu((current) => (current?.id === item.id ? null : current));
      pendingRef.current.add(item.id);
      void (async () => {
        setError(null);
        await patchBot(item.botId, (current) =>
          current.filter((entry) => entry.id !== item.id),
        );
        try {
          await rpc.scratchpad.remove({ itemId: item.id });
          refreshBot(item.botId);
          showToast({
            text: "已删除",
            undo: () => {
              void (async () => {
                const created = await recreateTodo(item);
                if (!created) setError("没恢复上，再试一次");
              })();
            },
          });
        } catch {
          await patchBot(item.botId, (current) =>
            current.some((entry) => entry.id === item.id) ? current : [...current, item],
          );
          setError("没删掉，再试一次");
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
    window.setTimeout(commit, LEAVE_MS);
  }

  async function moveTodo(
    item: ScratchpadItem,
    to: ScratchpadQuadrant,
    announce = true,
  ) {
    const from = normalizeTodoQuadrant(item.quadrant);
    setMenu(null);
    if (from === to) return;
    if (pendingRef.current.has(item.id)) return;
    pendingRef.current.add(item.id);
    setError(null);
    await patchBot(item.botId, (current) =>
      current.map((entry) => (entry.id === item.id ? { ...entry, quadrant: to } : entry)),
    );
    try {
      const updated = await rpc.scratchpad.update({ itemId: item.id, quadrant: to });
      await patchBot(item.botId, (current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      refreshBot(item.botId);
      if (announce) {
        showToast({
          text: `已移到「${TODO_QUADRANT_LABELS[to]}」`,
          undo: () => void moveTodo({ ...item, quadrant: to }, from, false),
        });
      }
    } catch {
      await patchBot(item.botId, (current) =>
        current.map((entry) => (entry.id === item.id ? item : entry)),
      );
      setError("没保存上，再试一次");
    } finally {
      pendingRef.current.delete(item.id);
    }
  }

  async function restoreCleared(targets: ScratchpadItem[]) {
    setError(null);
    let failed = 0;
    for (const item of targets) {
      const created = await recreateTodo(item);
      if (!created) failed += 1;
    }
    if (failed > 0) setError("有几条没恢复上，再试一次");
    await refreshAll();
  }

  async function clearDone() {
    if (clearing) return;
    const targets = doneScoped;
    if (targets.length === 0) return;
    const ids = new Set(targets.map((item) => item.id));
    const botIds = [...new Set(targets.map((item) => item.botId))];
    setClearing(true);
    setError(null);
    setConfirmClear(false);
    try {
      for (const botId of botIds) await rpc.scratchpad.clearDone({ botId });
      await Promise.all(
        botIds.map((botId) =>
          patchBot(botId, (current) => current.filter((entry) => !ids.has(entry.id))),
        ),
      );
      void refreshAll();
      showToast({
        text: `已清空 ${targets.length} 件已完成`,
        undo: () => void restoreCleared(targets),
      });
    } catch {
      setError("没清掉，再试一次");
    } finally {
      setClearing(false);
    }
  }

  function submitAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const quadrant = addQuad;
    if (!quadrant) return;
    const raw = addDraft;
    if (!raw.trim()) {
      closeAddForm();
      return;
    }
    if (!ownerForAdd) {
      setError("还没有可记的 Bot");
      return;
    }
    const owner = ownerForAdd;
    closeAddForm();
    void addItem(raw, quadrant, owner).then((saved) => {
      if (saved) return;
      setAddQuad(quadrant);
      setAddDraft(raw);
    });
  }

  function openMoveMenu(item: ScratchpadItem, anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    const menuHeight = QUADS.length * 34 + 34;
    const left = Math.max(10, Math.min(rect.right + 6, window.innerWidth - 206));
    const top = Math.max(10, Math.min(rect.top - 6, window.innerHeight - menuHeight - 10));
    setMenu({ id: item.id, left, top });
  }

  function renderItem(item: ScratchpadItem, doneView = false) {
    const phase = animating[item.id];
    const done = doneView || item.status === "done" || phase === "done" || phase === "leaving";
    const isExpanded = expanded.has(item.id);
    const quadrant = normalizeTodoQuadrant(item.quadrant);
    const bot = botById.get(item.botId);
    const botName = bot?.name ?? "未知 Bot";
    const dateText = formatTodoDate(item.createdAt);
    const sourceText = describeValue(item);
    const menuOpen = menu?.id === item.id;
    const dragging = draggingId === item.id;
    return (
      <li
        key={item.id}
        data-id={item.id}
        draggable={!done}
        className={cn(
          "lb-qt-todo",
          `lb-q-${quadrant}`,
          done && "is-done",
          isExpanded && "is-expanded",
          dragging && "is-dragging",
          phase === "leaving" && "is-leaving",
          phase === "done" && "is-striking",
          justAdded === item.id && "is-fresh",
        )}
        onDragStart={(event) => {
          event.dataTransfer?.setData("text/plain", item.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          setDraggingId(item.id);
        }}
        onDragEnd={() => {
          setDraggingId(null);
          setDropQuad(null);
        }}
      >
        {doneView ? null : (
          <button
            type="button"
            className="lb-qt-edge"
            aria-label={`移动到其他象限：${item.title}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="点一下改象限，或直接拖动卡片"
            onClick={(event) => {
              event.stopPropagation();
              if (menuOpen) setMenu(null);
              else openMoveMenu(item, event.currentTarget);
            }}
          />
        )}
        <div className="lb-qt-main">
          <button
            type="button"
            role="checkbox"
            aria-checked={done}
            aria-label={`${done ? "恢复为未完成" : "完成"}：${item.title}`}
            className="lb-qt-check"
            onClick={(event) => {
              event.stopPropagation();
              toggle(item);
            }}
          >
            <Check size={10} strokeWidth={2.6} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="lb-qt-txt"
            aria-expanded={isExpanded}
            aria-label={`展开或收起：${item.title}`}
            onClick={() => toggleExpanded(item.id)}
          >
            <span className="lb-qt-title" dir="auto">
              {item.title}
            </span>
            {item.notes ? (
              <span className="lb-qt-note" dir="auto">
                {item.notes}
              </span>
            ) : null}
            <span className="lb-qt-meta">
              {bot ? (
                <BotAvatar
                  color={bot.color}
                  avatarSet={bot.avatarSet}
                  identity={bot.id}
                  size={15}
                />
              ) : null}
              <span className="lb-qt-who">{botName}</span>
              {dateText ? (
                <>
                  <span className="lb-qt-sep" aria-hidden="true">
                    ·
                  </span>
                  <span>{dateText}</span>
                </>
              ) : null}
              {sourceText ? (
                <span className="lb-qt-src" title={`来源：${item.source}`}>
                  {sourceText}
                </span>
              ) : null}
            </span>
          </button>
          <button
            type="button"
            className="lb-qt-del"
            aria-label={`删除：${item.title}`}
            title="删除"
            onClick={(event) => {
              event.stopPropagation();
              removeItem(item);
            }}
          >
            <Trash2 size={13} strokeWidth={1.7} aria-hidden="true" />
          </button>
        </div>
      </li>
    );
  }

  const doneToggleCount = doneScoped.length;

  let stateNote: string | null = null;
  if (roster.length === 0) {
    if (rosterQuery.isPending) stateNote = "正在读取待办…";
    else if (rosterQuery.isError) stateNote = "待办读取失败。";
    else stateNote = "还没有 Bot。先创建一个 Bot，就能和它一起记待办了。";
  } else if (pending && !loaded) {
    stateNote = "正在读取待办…";
  } else if (allFailed) {
    stateNote = "待办读取失败。";
  }

  return (
    <div className="lb-qt">
      <div className="lb-qt-bar">
        <div className="lb-qt-chips" role="group" aria-label="按 Bot 筛选待办">
          <button
            type="button"
            className="lb-qt-chip"
            aria-pressed={botFilter === null}
            onClick={() => setBotFilter(null)}
          >
            全部
            <span className="lb-qt-num">{openItems.length}</span>
          </button>
          {chipBots.map((bot) => (
            <button
              key={bot.id}
              type="button"
              className="lb-qt-chip"
              aria-pressed={botFilter === bot.id}
              onClick={() => setBotFilter(bot.id)}
            >
              <span className="lb-qt-chip-av" aria-hidden="true">
                <BotAvatar color={bot.color} avatarSet={bot.avatarSet} identity={bot.id} size={18} />
              </span>
              {bot.name}
              <span className="lb-qt-num">{openCounts.get(bot.id) ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="lb-qt-bar-right">
          <label className="lb-qt-search">
            <Search size={13} strokeWidth={1.8} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索待办或备注"
              aria-label="搜索待办或备注"
            />
          </label>
          <button
            type="button"
            className="lb-qt-ghost"
            aria-expanded={showDone}
            aria-controls="task-todo-done"
            onClick={() => {
              setShowDone((value) => !value);
              setConfirmClear(false);
            }}
          >
            已完成 <b>{doneToggleCount}</b>
            <ChevronDown size={12} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>
      </div>

      {stateNote ? (
        <div className={cn("lb-qt-state", allFailed && "is-error")} role={allFailed ? "alert" : "status"}>
          <span>{stateNote}</span>
          {allFailed || (roster.length === 0 && rosterQuery.isError) ? (
            <button
              type="button"
              className="lb-qt-btn"
              onClick={() => {
                if (rosterQuery.isError) void rosterQuery.refetch();
                void refreshAll();
              }}
            >
              重试
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="lb-qt-status">
            {searchTerm ? (
              <>
                <span>
                  找到 <b>{matchedOpen}</b> 件匹配
                </span>
                {matchedDone > 0 ? (
                  <>
                    <span className="lb-qt-sep" aria-hidden="true">
                      ·
                    </span>
                    <span>
                      已完成的里还有 <b>{matchedDone}</b> 件
                    </span>
                    {!showDone ? (
                      <button
                        type="button"
                        className="lb-qt-link"
                        onClick={() => setShowDone(true)}
                      >
                        查看已完成
                      </button>
                    ) : null}
                  </>
                ) : null}
                <button
                  type="button"
                  className="lb-qt-link"
                  onClick={() => setQuery("")}
                >
                  清除搜索
                </button>
              </>
            ) : botFilter !== null ? (
              <>
                <span>
                  只看「{botById.get(botFilter)?.name ?? "未知 Bot"}」记的 <b>{visibleOpen.length}</b> 件
                </span>
                <button type="button" className="lb-qt-link" onClick={() => setBotFilter(null)}>
                  看全部
                </button>
              </>
            ) : (
              <>
                <span>
                  未完成 <b>{openItems.length}</b> 件
                </span>
                {botRecordedCount > 0 ? (
                  <>
                    <span className="lb-qt-sep" aria-hidden="true">
                      ·
                    </span>
                    <span>
                      其中 <b>{botRecordedCount}</b> 件来自 Bot 的记录
                    </span>
                  </>
                ) : null}
                <span className="lb-qt-sep" aria-hidden="true">
                  ·
                </span>
                <span>
                  按 <code>⌘⇧T</code> 可随时快速记一条
                </span>
              </>
            )}
          </div>

          {heroNeeded ? (
            <div className="lb-qt-hero">
              <div className="lb-qt-hero-ring" aria-hidden="true">
                <Check size={17} strokeWidth={1.8} />
              </div>
              <h3>还没有待办</h3>
              <p>
                可以现在记一条，也可以在聊天里直接对 Bot 说「记一下：周五前回复续约邮件」。
              </p>
              <div className="lb-qt-hero-acts">
                <button
                  type="button"
                  className="lb-qt-btn is-primary"
                  onClick={() => openAddForm("urgent-important")}
                >
                  <Plus size={13} strokeWidth={2} aria-hidden="true" /> 记一条
                </button>
              </div>
            </div>
          ) : null}

          <div
            className="lb-qt-grid"
            aria-label="待办四象限"
            aria-busy={pending && !loaded ? "true" : undefined}
          >
            {QUADS.map((quad) => {
              const list = grouped[quad.key];
              const adding = addQuad === quad.key;
              return (
                <section
                  key={quad.key}
                  className={cn(
                    "lb-qt-qcell",
                    `lb-q-${quad.key}`,
                    dropQuad === quad.key && "is-drop",
                  )}
                  data-quad={quad.key}
                  aria-label={quad.name}
                  onDragOver={(event) => {
                    if (!draggingId) return;
                    event.preventDefault();
                    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
                    if (dropQuad !== quad.key) setDropQuad(quad.key);
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    if (dropQuad === quad.key) setDropQuad(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const id = draggingId || event.dataTransfer?.getData("text/plain") || "";
                    const dragged = items.find((entry) => entry.id === id);
                    setDropQuad(null);
                    setDraggingId(null);
                    if (dragged && dragged.status !== "done") void moveTodo(dragged, quad.key);
                  }}
                >
                  <div className="lb-qt-qhead">
                    <span className="lb-qt-qtag">{quad.name}</span>
                    <span className="lb-qt-qhint">{quad.hint}</span>
                    <span className="lb-qt-qspacer" />
                    <span className="lb-qt-qcount" aria-label={`${list.length} 件`}>
                      {list.length}
                    </span>
                    <button
                      type="button"
                      id={`task-todo-add-${quad.key}`}
                      className="lb-qt-qadd"
                      aria-label={`添加到「${quad.name}」`}
                      aria-expanded={adding}
                      title={`添加到「${quad.name}」`}
                      onClick={() => {
                        if (adding) {
                          closeAddForm();
                          return;
                        }
                        openAddForm(quad.key);
                      }}
                    >
                      <Plus size={14} strokeWidth={2} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="lb-qt-qbody">
                    {adding ? (
                      <form
                        className="lb-qt-addform"
                        onSubmit={submitAdd}
                        onBlur={(event) => {
                          if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
                            return;
                          }
                          if (!addDraft.trim()) closeAddForm();
                        }}
                      >
                        {botFilter === null && roster.length > 1 ? (
                          <select
                            className="lb-qt-addbot"
                            aria-label="记给哪个 Bot"
                            value={ownerForAdd}
                            onChange={(event) => setAddBotId(event.target.value)}
                          >
                            {roster.map((bot) => (
                              <option key={bot.id} value={bot.id}>
                                {bot.name}
                              </option>
                            ))}
                          </select>
                        ) : null}
                        <input
                          ref={addInputRef}
                          type="text"
                          maxLength={200}
                          autoComplete="off"
                          value={addDraft}
                          onChange={(event) => setAddDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key !== "Escape") return;
                            event.preventDefault();
                            const quadKey = quad.key;
                            closeAddForm();
                            window.setTimeout(() => {
                              document.getElementById(`task-todo-add-${quadKey}`)?.focus();
                            }, 0);
                          }}
                          placeholder={`记到「${quad.name}」… 回车保存，Esc 取消`}
                          aria-label={`记到「${quad.name}」`}
                        />
                        <span className="lb-qt-kbd" aria-hidden="true">
                          ↵
                        </span>
                      </form>
                    ) : null}
                    <ul className="lb-qt-items">
                      {list.map((item) => renderItem(item))}
                    </ul>
                    {list.length === 0 ? (
                      <div className="lb-qt-qempty">
                        {searchTerm || botFilter !== null ? "没有符合条件的待办" : quad.empty}
                      </div>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>

          <div className="lb-qt-done" id="task-todo-done" hidden={!showDone}>
            {showDone ? (
              <>
                <div className="lb-qt-done-head">
                  <span className="lb-qt-done-title">已完成</span>
                  <span className="lb-qt-done-count">{doneScoped.length} 件</span>
                  <span className="lb-qt-done-grow" />
                  {doneScoped.length > 0 ? (
                    <button
                      type="button"
                      className={cn("lb-qt-done-clear", confirmClear && "is-confirm")}
                      title="清空已完成的待办，此操作可撤销"
                      disabled={clearing}
                      onClick={() => {
                        if (!confirmClear) {
                          setConfirmClear(true);
                          return;
                        }
                        void clearDone();
                      }}
                      onBlur={() => setConfirmClear(false)}
                    >
                      {confirmClear ? "再点一次确认清空" : "清空已完成"}
                    </button>
                  ) : null}
                </div>
                {visibleDone.length > 0 ? (
                  <ul className="lb-qt-items lb-qt-done-items">
                    {visibleDone.map((item) => renderItem(item, true))}
                  </ul>
                ) : (
                  <div className="lb-qt-qempty">没有符合筛选条件的已完成待办</div>
                )}
              </>
            ) : null}
          </div>
        </>
      )}

      <div className="lb-qt-legend">
        <Info size={14} strokeWidth={1.7} aria-hidden="true" />
        <span>
          待办是你和 Bot 共用的一本账：在聊天里说「记一下…」，Bot 会记进对应象限；你勾掉的事，它不会再催。左侧色条点一下或直接拖动卡片，都能改象限。
        </span>
      </div>

      {error ? (
        <div role="alert" className="lb-qt-error">
          {error}
        </div>
      ) : null}

      {toast ? (
        <div className="lb-qt-toast" role="status" aria-live="polite">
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
              撤销
            </button>
          ) : null}
        </div>
      ) : null}

      {menu ? (
        <div
          ref={menuRef}
          className="lb-qt-move"
          role="menu"
          aria-label="移动到其他象限"
          style={{ left: menu.left, top: menu.top }}
        >
          <div className="lb-qt-move-title">移到哪个象限？</div>
          {QUADS.map((quad) => {
            const entry = items.find((item) => item.id === menu.id);
            const current = entry
              ? normalizeTodoQuadrant(entry.quadrant) === quad.key
              : false;
            return (
              <button
                key={quad.key}
                type="button"
                role="menuitem"
                className={`lb-qt-move-item lb-q-${quad.key}`}
                onClick={() => {
                  if (entry) void moveTodo(entry, quad.key);
                  else setMenu(null);
                }}
              >
                <span className="lb-qt-move-sw" aria-hidden="true" />
                <span>{quad.name}</span>
                {current ? <span className="lb-qt-move-cur">当前</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
});
