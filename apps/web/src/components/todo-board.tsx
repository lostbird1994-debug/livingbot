import type { Bot, ScratchpadItem, ScratchpadQuadrant } from "@livingbot/contracts";
import { DEFAULT_SCRATCHPAD_QUADRANT, SCRATCHPAD_QUADRANTS } from "@livingbot/contracts";
import { fetchFresh, writeSaved } from "@livingbot/core/query";
import { cn } from "@livingbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronRight,
  ListTodo,
  LoaderCircle,
  Mic,
  Plus,
  Trash2,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import { localBotEventMatches, useLocalJournalRefresh } from "../lib/local-workbench";
import { useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { useClickDictation } from "./composer/DictationInput";

const NO_ITEMS: ScratchpadItem[] = [];

export type TodoBot = Pick<Bot, "id" | "name" | "color"> & { avatarSet?: Bot["avatarSet"] };

export const TODO_QUADRANT_LABELS: Record<ScratchpadQuadrant, string> = {
  "urgent-important": "紧急重要",
  "important-not-urgent": "重要不紧急",
  "urgent-not-important": "紧急不重要",
  "not-urgent-not-important": "不重要不紧急",
};

function normalizeQuadrant(quadrant: ScratchpadItem["quadrant"]): ScratchpadQuadrant {
  return quadrant && (SCRATCHPAD_QUADRANTS as readonly string[]).includes(quadrant)
    ? quadrant
    : DEFAULT_SCRATCHPAD_QUADRANT;
}

/** Today / yesterday, then MM-DD, with the year only when it is a different one. */
export function formatTodoDate(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diffDays = Math.round((day(now) - day(date)) / 86_400_000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const dateOfMonth = String(date.getDate()).padStart(2, "0");
  if (date.getFullYear() === now.getFullYear()) return `${month}-${dateOfMonth}`;
  return `${date.getFullYear()}-${month}-${dateOfMonth}`;
}

/** Completion and delete play a short exit, then save; users who turned motion off save at once. */
function motionReduced() {
  return (
    document.documentElement.dataset.motion === "off" ||
    (typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  );
}

const LEAVE_MS = 120;
const STRIKE_MS = 180;

type AnimPhase = "done" | "leaving";
type ToastState = { text: string; undo?: () => void };

/**
 * The one to-do surface behind both the chat header popover and the right-panel section:
 * same add field (with click dictation), same quadrant groups, same date + note expansion,
 * same undo toast and same completed cleanup. Both hosts reuse its markup and styles.
 */
export function TodoBoard({
  bot,
  open = true,
  inputRef,
  onSummary,
}: {
  bot: TodoBot;
  open?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  onSummary?: (summary: { open: number; done: number }) => void;
}) {
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const list = queries.scratchpad.list.queryOptions({ input: { botId: bot.id, includeDone: true } });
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

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [quadrantMenu, setQuadrantMenu] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [animating, setAnimating] = useState<Record<string, AnimPhase>>({});
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const ownInputRef = useRef<HTMLInputElement>(null);
  const fieldRef = inputRef ?? ownInputRef;
  const toastTimer = useRef<number | null>(null);
  const pendingRef = useRef(new Set<string>());
  const finishingRef = useRef(new Set<string>());
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const summary = `${openItems.length}:${doneItems.length}`;
  const hasData = query.data !== undefined;
  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;
  useEffect(() => {
    if (!hasData) return;
    const [openCount, doneCount] = summary.split(":").map(Number);
    onSummaryRef.current?.({ open: openCount ?? 0, done: doneCount ?? 0 });
  }, [summary, hasData]);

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
    }, 6000);
  }

  // Closing resets the whole composer state; switching Bots never carries a draft or an open
  // note across, so pressing Enter can only ever add to the Bot whose list is on screen.
  function resetSession() {
    setDraft("");
    setExpanded(new Set());
    setQuadrantMenu(null);
    setShowDone(false);
    setConfirmClear(false);
    setClearing(false);
    setError(null);
    setJustAdded(null);
    clearToastTimer();
    setToast(null);
  }
  const resetRef = useRef(resetSession);
  resetRef.current = resetSession;
  useEffect(() => {
    resetRef.current();
  }, [bot.id, open]);
  useEffect(() => clearToastTimer, []);

  // Closing the popover cancels dictation; a new Bot gets a new dictation session.
  const dictationBase = useRef("");
  const talk = useClickDictation({
    disabled: !open,
    sessionKey: `${bot.id}:${open ? "open" : "closed"}`,
    onStart: () => {
      dictationBase.current = draftRef.current;
    },
    onLive: (text) => {
      const base = dictationBase.current;
      const merged = text ? (base ? `${base} ${text}` : text) : base;
      setDraft(merged.slice(0, 200));
    },
    onText: (text) => {
      const base = dictationBase.current;
      const merged = base ? `${base} ${text}` : text;
      setDraft(merged.slice(0, 200));
      fieldRef.current?.focus({ preventScroll: true });
    },
  });

  useEffect(() => {
    if (open && fieldRef.current) fieldRef.current.focus({ preventScroll: true });
  }, [open, bot.id]);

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
      void refresh().catch(() => undefined);
    } catch {
      await patchItems((current) => current.filter((entry) => entry.id !== tempId));
      setError("没记上，再试一次");
      setDraft((current) => (current ? current : raw));
    }
  }

  async function saveStatus(item: ScratchpadItem, status: ScratchpadItem["status"]) {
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
      void refresh().catch(() => undefined);
      return true;
    } catch {
      await patchItems((current) =>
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
        if (saved) showToast({ text: "已恢复为未完成" });
      });
      return;
    }
    if (finishingRef.current.has(item.id) || animating[item.id]) return;
    const previous = item.status;
    const finish = () => {
      setAnimating((current) => {
        const { [item.id]: _removed, ...rest } = current;
        return rest;
      });
      setExpanded((current) => {
        if (!current.has(item.id)) return current;
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
      void saveStatus(item, "done").then((saved) => {
        finishingRef.current.delete(item.id);
        if (!saved) return;
        showToast({
          text: "已完成",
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
      window.setTimeout(finish, LEAVE_MS);
    }, STRIKE_MS);
  }

  async function restoreItem(item: ScratchpadItem, index: number) {
    setError(null);
    try {
      const created = await rpc.scratchpad.create({
        botId: bot.id,
        title: item.title,
        status: item.status,
        notes: item.notes,
        ...(item.quadrant ? { quadrant: item.quadrant } : {}),
      });
      await patchItems((current) => {
        if (current.some((entry) => entry.id === created.id)) return current;
        const next = [...current];
        next.splice(Math.min(Math.max(index, 0), next.length), 0, created);
        return next;
      });
      void refresh().catch(() => undefined);
    } catch {
      setError("没恢复上，再试一次");
    }
  }

  function removeItem(item: ScratchpadItem) {
    if (pendingRef.current.has(item.id) || finishingRef.current.has(item.id)) return;
    const commit = () => {
      setAnimating((current) => {
        const { [item.id]: _removed, ...rest } = current;
        return rest;
      });
      setExpanded((current) => {
        if (!current.has(item.id)) return current;
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
      setQuadrantMenu((current) => (current === item.id ? null : current));
      const index = items.findIndex((entry) => entry.id === item.id);
      pendingRef.current.add(item.id);
      void (async () => {
        setError(null);
        await patchItems((current) => current.filter((entry) => entry.id !== item.id));
        try {
          await rpc.scratchpad.remove({ itemId: item.id });
          void refresh().catch(() => undefined);
          showToast({ text: "已删除", undo: () => void restoreItem(item, index) });
        } catch {
          await patchItems((current) => {
            if (current.some((entry) => entry.id === item.id)) return current;
            const next = [...current];
            next.splice(Math.min(Math.max(index, 0), next.length), 0, item);
            return next;
          });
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

  async function saveQuadrant(item: ScratchpadItem, quadrant: ScratchpadQuadrant) {
    setQuadrantMenu(null);
    if (normalizeQuadrant(item.quadrant) === quadrant) return;
    setError(null);
    const before = item;
    await patchItems((current) =>
      current.map((entry) =>
        entry.id === item.id ? { ...entry, quadrant, updatedAt: entry.updatedAt } : entry,
      ),
    );
    try {
      const updated = await rpc.scratchpad.update({ itemId: item.id, quadrant });
      await patchItems((current) =>
        current.map((entry) => (entry.id === updated.id ? updated : entry)),
      );
      void refresh().catch(() => undefined);
    } catch {
      await patchItems((current) =>
        current.map((entry) => (entry.id === item.id ? before : entry)),
      );
      setError("没保存上，再试一次");
    }
  }

  async function clearDone() {
    if (clearing) return;
    setClearing(true);
    setError(null);
    try {
      const result = await rpc.scratchpad.clearDone({ botId: bot.id });
      await patchItems((current) => current.filter((entry) => entry.status !== "done"));
      void refresh().catch(() => undefined);
      setConfirmClear(false);
      setShowDone(false);
      showToast({ text: `已清空 ${result?.cleared ?? doneItems.length} 条已完成` });
    } catch {
      setError("没清掉，再试一次");
    } finally {
      setClearing(false);
    }
  }

  function toggleExpanded(id: string) {
    setQuadrantMenu(null);
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function groupedOpenItems() {
    const groups = SCRATCHPAD_QUADRANTS.map((quadrant) => ({
      quadrant,
      items: openItems
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => normalizeQuadrant(item.quadrant) === quadrant)
        .sort((a, b) => {
          const at = a.item.createdAt || "";
          const bt = b.item.createdAt || "";
          if (at && bt && at !== bt) return bt.localeCompare(at);
          return a.index - b.index;
        })
        .map(({ item }) => item),
    }));
    return groups.filter((group) => group.items.length > 0);
  }

  function renderRow(item: ScratchpadItem) {
    const phase = animating[item.id];
    const done = item.status === "done" || phase === "done" || phase === "leaving";
    const isExpanded = expanded.has(item.id);
    const quadrant = normalizeQuadrant(item.quadrant);
    const quadrantLabel = TODO_QUADRANT_LABELS[quadrant];
    const dateText = formatTodoDate(item.createdAt);
    const pickerOpen = quadrantMenu === item.id;
    return (
      <li
        key={item.id}
        data-id={item.id}
        className={cn(
          "lb-todo-item",
          `lb-q-${quadrant}`,
          done && "lb-todo-done",
          isExpanded && "lb-todo-expanded",
          phase === "leaving" && "lb-todo-leaving",
          justAdded === item.id && "lb-todo-fresh",
        )}
        onClick={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest("button, a, input")) return;
          toggleExpanded(item.id);
        }}
      >
        <div className="lb-todo-row-main">
          {done ? (
            <span className="lb-todo-edge" aria-hidden="true" />
          ) : (
            <button
              type="button"
              className="lb-todo-edge"
              aria-label={`象限：${quadrantLabel}，点击修改`}
              aria-haspopup="true"
              aria-expanded={pickerOpen}
              title={`象限：${quadrantLabel}`}
              onClick={() => {
                setQuadrantMenu((current) => (current === item.id ? null : item.id));
              }}
            />
          )}
          <button
            type="button"
            role="checkbox"
            aria-checked={done}
            aria-label={done ? `恢复未完成：${item.title}` : `完成：${item.title}`}
            className="lb-todo-check"
            onClick={() => toggle(item)}
          >
            <Check className="lb-todo-tick" size={10} strokeWidth={2.6} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="lb-todo-row-toggle"
            aria-expanded={isExpanded}
            onClick={() => toggleExpanded(item.id)}
          >
            <span className="lb-todo-item-title" dir="auto">
              {item.title}
            </span>
            <ChevronRight className="lb-todo-chev lb-todo-row-chev" size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="lb-todo-aux lb-todo-del"
            aria-label="删除"
            title="删除"
            onClick={() => removeItem(item)}
          >
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        {pickerOpen ? (
          <div className="lb-todo-qmenu" role="group" aria-label="选择象限">
            {SCRATCHPAD_QUADRANTS.map((option) => (
              <button
                key={option}
                type="button"
                className={cn(
                  "lb-todo-qoption",
                  `lb-q-${option}`,
                  option === quadrant && "lb-todo-qoption-current",
                )}
                aria-pressed={option === quadrant}
                onClick={() => void saveQuadrant(item, option)}
              >
                <span className="lb-todo-qswatch" aria-hidden="true" />
                <span>{TODO_QUADRANT_LABELS[option]}</span>
              </button>
            ))}
          </div>
        ) : null}
        {isExpanded ? (
          <div className="lb-todo-detail">
            {dateText ? (
              <time className="lb-todo-date" dateTime={item.createdAt}>
                {dateText}
              </time>
            ) : null}
            {item.notes ? (
              <div className="lb-todo-item-notes" dir="auto">
                {item.notes}
              </div>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  }

  let body: ReactNode;
  if (query.isPending) {
    body = null;
  } else if (query.isError && !query.data) {
    body = (
      <div className="lb-todo-empty" role="alert">
        <div className="lb-todo-empty-sub">
          待办读取失败。
          <button type="button" className="lb-todo-retry" onClick={() => void query.refetch()}>
            重试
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
        <div className="lb-todo-empty-title">还没有待办</div>
        <div className="lb-todo-empty-sub">
          在上面记一条，或在聊天里跟 {bot.name} 说「记一下：…」，它记下的都会出现在这里。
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
            <div className="lb-todo-alldone-title">都做完了</div>
            <div className="lb-todo-alldone-sub">{doneItems.length} 件事全部完成。</div>
          </div>
        ) : (
          groupedOpenItems().map((group) => (
            <section
              key={group.quadrant}
              className={cn("lb-todo-group", `lb-q-${group.quadrant}`)}
              aria-label={TODO_QUADRANT_LABELS[group.quadrant]}
            >
              <div className="lb-todo-group-head">
                <span className="lb-todo-group-title">
                  {TODO_QUADRANT_LABELS[group.quadrant]}
                </span>
                <span className="lb-todo-count">{group.items.length}</span>
              </div>
              <ul className="lb-todo-items">{group.items.map(renderRow)}</ul>
            </section>
          ))
        )}
        {doneItems.length > 0 ? (
          <div className="lb-todo-done-group">
            <div className="lb-todo-done-head">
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
                <span>已完成</span>
                <span className="lb-todo-count">{doneItems.length}</span>
              </button>
              {confirmClear ? (
                <span className="lb-todo-clear-confirm" role="group" aria-label="确认清空已完成">
                  <span>清空 {doneItems.length} 条？</span>
                  <button
                    type="button"
                    className="lb-todo-clear-yes"
                    disabled={clearing}
                    onClick={() => void clearDone()}
                  >
                    {clearing ? "清空中…" : "清空"}
                  </button>
                  <button
                    type="button"
                    className="lb-todo-clear-no"
                    disabled={clearing}
                    onClick={() => setConfirmClear(false)}
                  >
                    取消
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="lb-todo-clear"
                  onClick={() => setConfirmClear(true)}
                >
                  清空已完成
                </button>
              )}
            </div>
            {showDone ? (
              <ul className="lb-todo-items lb-todo-done-items">
                {doneItems.map(renderRow)}
              </ul>
            ) : null}
          </div>
        ) : null}
      </>
    );
  }

  const recording = talk.recording !== null;
  const micLabel = recording ? "结束语音输入" : "语音输入";
  return (
    <>
      <form
        className="lb-todo-add"
        onSubmit={(event) => {
          event.preventDefault();
          const value = draft;
          setDraft("");
          void addItem(value);
          fieldRef.current?.focus({ preventScroll: true });
        }}
      >
        <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={fieldRef}
          type="text"
          maxLength={200}
          autoComplete="off"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="记一件待办，回车保存"
          aria-label="添加待办"
        />
        <button
          type="button"
          className={cn("lb-todo-mic", recording && "lb-todo-mic-recording")}
          aria-label={micLabel}
          aria-pressed={recording}
          title={recording ? "再点一下结束，转成文字" : "语音输入：点一下开始说"}
          data-testid="todo-dictation-toggle"
          disabled={talk.transcribing}
          onPointerDown={(event) => event.preventDefault()}
          onClick={talk.toggle}
        >
          {talk.transcribing ? (
            <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
          ) : (
            <Mic size={15} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      </form>
      {talk.notice ? (
        <div role="alert" className="lb-todo-dictation-note">
          {talk.notice}
        </div>
      ) : null}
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
              撤销
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
