import { i18n } from "@lingui/core";
import type { Bot, Routine, RoutineOverviewEntry, RoutineRun } from "@livingbot/contracts";
import { normalizeRunError } from "@livingbot/core";
import { Checkbox, cn } from "@livingbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlarmClock,
  ChevronRight,
  LoaderCircle,
  Lock,
  Mic,
  Pencil,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { useClickDictation } from "../../components/composer/DictationInput";
import { localTaskBoard } from "../../lib/local-tasks";
import { localTimezone } from "../../lib/local-timezone";
import { localBotEventMatches, useLocalJournalRefresh } from "../../lib/local-workbench";
import { useSpaceQueries } from "../../lib/query";
import { translateRunError } from "../../lib/run-error";
import { useSpaceRpc } from "../../lib/space-rpc";
import { ROUTINES_KEY } from "../../lib/task-board";
import { errorText } from "../../lib/user-error";
import {
  bucketForEntry,
  defaultPicker,
  formatRunWhen,
  type PickerState,
  pickerFromSchedule,
  pickerMatches,
  pickerToSchedule,
  type ScheduleBucket,
  scheduleParts,
} from "./schedule-model";
import { SchedulePickerFields } from "./schedule-picker";

export type ScheduleBot = Pick<Bot, "id" | "name" | "color"> & { avatarSet?: Bot["avatarSet"] };

const IDLE_REVIEW_DESCRIPTION = "系统空闲时会回顾最近的对话，把值得记住的经验写进记忆和技能。";

const BUCKETS: Array<{
  key: ScheduleBucket;
  label: string;
  color: string;
  soft: string;
  hover: string;
  hint?: string;
}> = [
  {
    key: "today",
    label: "今天",
    color: "#c88426",
    soft: "rgba(200,132,38,.10)",
    hover: "rgba(200,132,38,.18)",
  },
  {
    key: "tomorrow",
    label: "明天",
    color: "#3d7ebc",
    soft: "rgba(61,126,188,.09)",
    hover: "rgba(61,126,188,.17)",
  },
  {
    key: "week",
    label: "本周",
    color: "#3f8f7a",
    soft: "rgba(63,143,122,.09)",
    hover: "rgba(63,143,122,.17)",
  },
  {
    key: "later",
    label: "更晚",
    color: "#8f959c",
    soft: "rgba(143,149,156,.11)",
    hover: "rgba(143,149,156,.19)",
  },
  {
    key: "paused",
    label: "已暂停",
    color: "#8f959c",
    soft: "rgba(143,149,156,.10)",
    hover: "rgba(143,149,156,.17)",
  },
  {
    key: "idle",
    label: "无固定时间",
    color: "#8f7bb5",
    soft: "rgba(143,123,181,.10)",
    hover: "rgba(143,123,181,.17)",
    hint: "空闲时触发 · 系统自动",
  },
];

type ToastState = { text: string; action?: { label: string; run: () => void } };

type RecordRow = {
  key: string;
  tone: "ok" | "fail" | "idle";
  label: string;
  at: string;
  summary: string;
};

/** One-line status under a timeline entry. */
function subtitleFor(entry: RoutineOverviewEntry, now: Date): { text: string; fail: boolean } {
  if (entry.enabled) {
    if (entry.kind === "idle-review" && !entry.last) {
      return { text: "等待空闲时触发", fail: false };
    }
    if (!entry.last) return { text: "还没有运行过", fail: false };
    const when = formatRunWhen(entry.last.at, now);
    if (entry.last.outcome === "failed") return { text: `上次失败 · ${when}`, fail: true };
    if (entry.last.outcome === "cancelled") return { text: `上次已取消 · ${when}`, fail: false };
    return { text: `上次成功 · ${when}`, fail: false };
  }
  const last = entry.last;
  const outcome = last
    ? last.outcome === "failed"
      ? "失败"
      : last.outcome === "cancelled"
        ? "取消"
        : "成功"
    : "";
  const suffix = last ? ` · 上次${outcome} ${formatRunWhen(last.at, now)}` : "";
  const reason = entry.disabledReason ? ` · ${entry.disabledReason}` : "";
  return { text: `已暂停${suffix}${reason}`, fail: false };
}

function errorSummary(details: string, locale: string): string {
  return normalizeRunError(details, translateRunError, locale).summary;
}

function recordFromLast(entry: RoutineOverviewEntry, now: Date, locale: string): RecordRow[] {
  const last = entry.last;
  if (!last) return [];
  const at = formatRunWhen(last.at, now);
  if (last.outcome === "failed") {
    return [
      {
        key: "last",
        tone: "fail",
        label: "失败",
        at,
        summary: last.error ? errorSummary(last.error, locale) : "未确认完成",
      },
    ];
  }
  if (last.outcome === "cancelled") {
    return [{ key: "last", tone: "idle", label: "已取消", at, summary: last.error ?? "" }];
  }
  return [{ key: "last", tone: "ok", label: "成功", at, summary: last.summary ?? "" }];
}

function recordsFromHistory(
  entry: RoutineOverviewEntry,
  runs: RoutineRun[],
  now: Date,
  locale: string,
): RecordRow[] {
  return runs.slice(0, 3).map((run, index) => {
    const at = formatRunWhen(run.completedAt ?? run.startedAt ?? run.createdAt, now);
    if (run.status === "failed") {
      return {
        key: run.id,
        tone: "fail",
        label: "失败",
        at,
        summary: run.error ? errorSummary(run.error, locale) : "运行失败",
      };
    }
    if (run.status === "completed") {
      const summary =
        index === 0 && entry.last?.outcome === "completed" ? (entry.last.summary ?? "") : "";
      return { key: run.id, tone: "ok", label: "成功", at, summary };
    }
    if (run.status === "cancelled") {
      return { key: run.id, tone: "idle", label: "已取消", at, summary: "" };
    }
    if (run.status === "queued" || run.status === "leased" || run.status === "running") {
      return { key: run.id, tone: "idle", label: "进行中", at, summary: "" };
    }
    return { key: run.id, tone: "idle", label: "等待处理", at, summary: "" };
  });
}

/**
 * The single merged run-records block inside an expanded entry. Real routine history comes
 * first; entries without a history feed (or while it loads) fall back to the overview's
 * latest outcome.
 */
function RunRecords({ entry }: { entry: RoutineOverviewEntry }) {
  const queries = useSpaceQueries();
  const routineId = entry.kind === "routine" ? entry.id : null;
  const history = useQuery({
    ...queries.routines.history.queryOptions({ input: { routineId: routineId ?? "", limit: 3 } }),
    enabled: Boolean(routineId),
    retry: false,
  });
  const now = new Date();
  const locale = i18n.locale || "zh-CN";
  const runs = history.data?.runs ?? null;
  const rows =
    runs && runs.length > 0
      ? recordsFromHistory(entry, runs, now, locale)
      : recordFromLast(entry, now, locale);

  return (
    <div className="tl-sec">
      <div className="tl-sec-title">运行记录</div>
      {rows.length > 0 ? (
        <ul className="tl-records">
          {rows.map((row) => (
            <li key={row.key}>
              <span
                className={cn("pt", row.tone === "fail" && "fail", row.tone === "idle" && "idle")}
              />
              <span className="at">{row.at}</span>
              <span
                className={cn(
                  "st",
                  row.tone === "ok" && "ok",
                  row.tone === "fail" && "fail",
                  row.tone === "idle" && "idle",
                )}
              >
                {row.label}
              </span>
              {row.summary ? (
                <span className="rs" title={row.summary}>
                  {row.summary}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <div className="tl-records-empty">
          {entry.running ? "正在运行，完成后会记录在这里" : "还没有运行记录"}
        </div>
      )}
    </div>
  );
}

function ScheduleEditForm({
  entry,
  routine,
  onCancel,
  onSaved,
}: {
  entry: RoutineOverviewEntry;
  routine: Routine;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const rpc = useSpaceRpc();
  const fieldId = useId();
  const [name, setName] = useState(routine.name);
  const [prompt, setPrompt] = useState(routine.prompt);
  const [initial] = useState<PickerState | null>(() =>
    pickerFromSchedule(entry.schedule, new Date()),
  );
  const [picker, setPicker] = useState<PickerState | null>(initial);
  const [runInBackground, setRunInBackground] = useState(routine.runInBackground === true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (saving) return;
    const trimmedName = name.trim();
    const trimmedPrompt = prompt.trim();
    if (!trimmedName || !trimmedPrompt) {
      setError("名称和内容不能为空");
      return;
    }
    const patch: {
      routineId: string;
      name: string;
      prompt: string;
      crons?: string[];
      timezone?: string;
      runAt?: string;
      runInBackground?: boolean;
    } = { routineId: entry.id, name: trimmedName, prompt: trimmedPrompt };
    if (runInBackground !== (routine.runInBackground === true)) {
      patch.runInBackground = runInBackground;
    }
    if (initial && picker && !pickerMatches(picker, initial)) {
      const next = pickerToSchedule(picker, new Date());
      if ("error" in next) {
        setError(next.error);
        return;
      }
      patch.crons = next.crons;
      patch.timezone = localTimezone();
      if (next.runAt) patch.runAt = next.runAt;
    }
    setSaving(true);
    setError(null);
    try {
      await rpc.routines.update(patch);
      onSaved();
    } catch (cause) {
      setError(errorText(cause, "没保存上，再试一次"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="tl-detail">
      <div className="tl-edit">
        <div className="tl-field">
          <label htmlFor={`${fieldId}-name`}>名称</label>
          <input
            id={`${fieldId}-name`}
            type="text"
            value={name}
            maxLength={80}
            aria-label="名称"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="tl-field">
          <label htmlFor={`${fieldId}-prompt`}>要做的事</label>
          <textarea
            id={`${fieldId}-prompt`}
            value={prompt}
            aria-label="要做的事"
            onChange={(event) => setPrompt(event.target.value)}
          />
        </div>
        <div className="tl-field">
          <span className="tl-field-label">时间</span>
          {picker ? (
            <SchedulePickerFields picker={picker} onChange={setPicker} now={new Date()} />
          ) : (
            <span className="tl-edit-note">
              当前的时间规则是「{scheduleParts(entry.schedule).timeLabel}
              」，这里只改名称和内容。
            </span>
          )}
        </div>
        <div className="tl-field">
          <span className="tl-field-label">执行方式</span>
          <label className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground">
            <Checkbox
              checked={runInBackground}
              onCheckedChange={(checked) => setRunInBackground(checked === true)}
            />
            独立后台执行
          </label>
        </div>
        {error ? (
          <div role="alert" className="tl-edit-error">
            {error}
          </div>
        ) : null}
        <div className="tl-foot">
          <button
            type="button"
            className="tl-btn primary"
            disabled={saving}
            onClick={() => void save()}
          >
            {saving ? "保存中…" : "保存"}
          </button>
          <button type="button" className="tl-btn" disabled={saving} onClick={onCancel}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The schedule timeline behind the chat header popover: upcoming routines grouped by when
 * they next run, plus pause/resume, run-now, inline edit, delete and a merged run-records
 * block. Every entry belongs to the Bot whose chat is open.
 */
export function ScheduleBoard({
  bot,
  open = true,
  inputRef,
  onSummary,
}: {
  bot: ScheduleBot;
  open?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  onSummary?: (summary: { running: number; enabled: number }) => void;
}) {
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();

  const overview = useQuery({
    queryKey: ROUTINES_KEY,
    queryFn: async () => (await localTaskBoard()).overview(),
    retry: false,
    refetchInterval: open ? 15_000 : false,
  });
  const routineOptions = queries.routines.list.queryOptions({ input: { botId: bot.id } });
  const routineList = useQuery({ ...routineOptions, refetchOnMount: "always" });

  const refresh = async () => {
    await Promise.all([overview.refetch(), routineList.refetch()]);
  };

  useLocalJournalRefresh(
    ["tasks.changed", "routines.changed", "runs.changed", "kernel.ready"],
    async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ROUTINES_KEY }),
        queryClient.invalidateQueries({ queryKey: queries.routines.list.key() }),
      ]);
    },
    (event) => localBotEventMatches(event, bot.id),
  );

  // Opening the panel (or switching Bot while it is open) always reads fresh data.
  const openRef = useRef(open);
  useEffect(() => {
    if (openRef.current === open && open) return;
    openRef.current = open;
    void queryClient.invalidateQueries({ queryKey: ROUTINES_KEY });
    void queryClient.invalidateQueries({ queryKey: queries.routines.list.key() });
  }, [open, bot.id, queryClient, queries]);

  const entries = (overview.data?.routines ?? []).filter((entry) => entry.botId === bot.id);
  const routineById = new Map((routineList.data ?? []).map((routine) => [routine.id, routine]));

  const [draft, setDraft] = useState("");
  const [picker, setPicker] = useState<PickerState>(() => defaultPicker());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [enabledOverride, setEnabledOverride] = useState<Record<string, boolean>>({});
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [runInBackground, setRunInBackground] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const ownInputRef = useRef<HTMLInputElement>(null);
  const fieldRef = inputRef ?? ownInputRef;
  const toastTimer = useRef<number | null>(null);
  const freshTimer = useRef<number | null>(null);
  const pendingRef = useRef(new Set<string>());
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // Snapshot the previous running/enabled counts so the popover badge can pulse on change.
  const runningCount = entries.filter((entry) => entry.running).length;
  const enabledCount = entries.filter((entry) => entry.enabled).length;
  const hasData = overview.data !== undefined;
  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;
  useEffect(() => {
    if (!hasData) return;
    onSummaryRef.current?.({ running: runningCount, enabled: enabledCount });
  }, [hasData, runningCount, enabledCount]);

  // A fresh overview (after a toggle/refetch) supersedes the optimistic switch state.
  useEffect(() => {
    setEnabledOverride({});
  }, [overview.dataUpdatedAt]);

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
    toastTimer.current = window.setTimeout(
      () => {
        toastTimer.current = null;
        setToast(null);
      },
      next.action ? 3600 : 2200,
    );
  }

  function markFresh(id: string) {
    setJustAdded(id);
    if (freshTimer.current !== null) window.clearTimeout(freshTimer.current);
    freshTimer.current = window.setTimeout(() => {
      freshTimer.current = null;
      setJustAdded((current) => (current === id ? null : current));
    }, 1300);
  }

  function setBusy(id: string, busy: boolean) {
    setBusyIds((current) => {
      const next = new Set(current);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  // Closing resets the composer, picker, open detail and any editing in progress.
  function resetSession() {
    setDraft("");
    setPicker(defaultPicker());
    setExpandedId(null);
    setEditingId(null);
    setConfirmId(null);
    setJustAdded(null);
    setError(null);
    clearToastTimer();
    setToast(null);
  }
  const resetRef = useRef(resetSession);
  resetRef.current = resetSession;
  useEffect(() => {
    resetRef.current();
  }, [bot.id, open]);
  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
      if (freshTimer.current !== null) window.clearTimeout(freshTimer.current);
    },
    [],
  );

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

  function effectiveEnabled(entry: RoutineOverviewEntry): boolean {
    return enabledOverride[entry.id] ?? entry.enabled;
  }

  async function createCronRoutine(input: {
    botId: string; name: string; prompt: string; crons: string[]; timezone: string; runInBackground?: boolean;
  }) {
    const client = await localTaskBoard();
    return client.createRoutine({
      botId: input.botId, name: input.name, message: input.prompt,
      schedule: { kind: "cron", expr: input.crons[0]!, tz: input.timezone },
      runInBackground: input.runInBackground,
    });
  }

  async function createFromDraft() {
    const text = draft.trim();
    if (!text || adding) return;
    const schedule = pickerToSchedule(picker, new Date());
    if ("error" in schedule) {
      showToast({ text: schedule.error });
      return;
    }
    setAdding(true);
    setError(null);
    const name = text.slice(0, 40);
    try {
      let id: string;
      if (schedule.runAt) {
        const client = await localTaskBoard();
        const created = await client.createRoutine({
          botId: bot.id, name, message: text,
          schedule: { kind: "at", at: schedule.runAt }, runInBackground,
        });
        id = created.id;
      } else {
        const created = await createCronRoutine({
          botId: bot.id,
          name,
          prompt: text,
          crons: schedule.crons,
          timezone: localTimezone(),
          runInBackground,
        });
        id = created.id;
      }
      setDraft("");
      setPicker(defaultPicker());
      setRunInBackground(false);
      markFresh(id);
      await refresh();
      showToast({
        text: `已添加「${name}」`,
        action: { label: "撤销", run: () => void undoCreate(id, name) },
      });
      fieldRef.current?.focus({ preventScroll: true });
    } catch (cause) {
      setError(errorText(cause, "没添加上，再试一次"));
    } finally {
      setAdding(false);
    }
  }

  async function undoCreate(id: string, name: string) {
    try {
      await rpc.routines.remove({ routineId: id });
      await refresh();
      showToast({ text: `已撤销「${name}」` });
    } catch {
      showToast({ text: "没能撤销，请在任务页删除" });
    }
  }

  async function toggleEntry(entry: RoutineOverviewEntry, next: boolean) {
    if (!entry.toggleable || pendingRef.current.has(entry.id)) return;
    pendingRef.current.add(entry.id);
    setBusy(entry.id, true);
    setEnabledOverride((current) => ({ ...current, [entry.id]: next }));
    try {
      const client = await localTaskBoard();
      if (entry.kind === "idle-review") await client.setIdleReviewEnabled(next);
      else await client.setRoutineEnabled(entry.id, next);
      await refresh();
      if (next) {
        showToast({ text: `已启用「${entry.name}」` });
      } else {
        showToast({
          text: `已暂停「${entry.name}」`,
          action: { label: "撤销", run: () => void toggleEntry(entry, true) },
        });
      }
    } catch {
      setEnabledOverride((current) => {
        const { [entry.id]: _removed, ...rest } = current;
        return rest;
      });
      showToast({ text: "没保存上，再试一次" });
    } finally {
      pendingRef.current.delete(entry.id);
      setBusy(entry.id, false);
    }
  }

  async function runNow(entry: RoutineOverviewEntry) {
    if (entry.running || pendingRef.current.has(entry.id)) return;
    pendingRef.current.add(entry.id);
    setBusy(entry.id, true);
    try {
      const client = await localTaskBoard();
      if (entry.kind === "idle-review") {
        const result = await client.runIdleReviewNow();
        showToast({ text: result.result === "running" ? "空闲复盘正在运行" : "已开始" });
      } else {
        const result = await client.runRoutineNow(entry.id);
        if (result.deferred) showToast({ text: "等 Bot 空闲后运行" });
        else showToast({ text: result.started ? `已开始「${entry.name}」` : "已提交，稍后开始" });
      }
      await refresh();
    } catch {
      showToast({ text: "没能运行，再试一次" });
    } finally {
      pendingRef.current.delete(entry.id);
      setBusy(entry.id, false);
    }
  }

  function restorable(entry: RoutineOverviewEntry, routine: Routine | undefined): boolean {
    if (!routine || entry.source === "system") return false;
    if (entry.schedule.kind === "every") return true;
    if (entry.schedule.kind === "at") return Date.parse(entry.schedule.at) > Date.now();
    return entry.schedule.kind === "cron";
  }

  async function restoreEntry(entry: RoutineOverviewEntry, routine: Routine) {
    try {
      if (entry.schedule.kind === "at" && Date.parse(entry.schedule.at) > Date.now()) {
        const client = await localTaskBoard();
        await client.createRoutine({
          botId: entry.botId,
          name: routine.name,
          message: routine.prompt,
          schedule: { kind: "at", at: entry.schedule.at },
          runInBackground: routine.runInBackground,
        });
      } else if (entry.schedule.kind === "every") {
        const client = await localTaskBoard();
        await client.createRoutine({
          botId: entry.botId,
          name: routine.name,
          message: routine.prompt,
          schedule: { kind: "every", everyMs: entry.schedule.everyMs },
          runInBackground: routine.runInBackground,
        });
      } else if (entry.schedule.kind === "cron") {
        await createCronRoutine({
          botId: entry.botId,
          name: routine.name,
          prompt: routine.prompt,
          crons: [entry.schedule.expr],
          timezone: entry.schedule.tz,
          runInBackground: routine.runInBackground,
        });
      }
      await refresh();
      showToast({ text: `已恢复「${entry.name}」` });
    } catch {
      showToast({ text: "没能恢复，请重新创建" });
    }
  }

  async function deleteEntry(entry: RoutineOverviewEntry, routine: Routine | undefined) {
    if (pendingRef.current.has(entry.id)) return;
    pendingRef.current.add(entry.id);
    setBusy(entry.id, true);
    try {
      await rpc.routines.remove({ routineId: entry.id });
      setConfirmId(null);
      setExpandedId((current) => (current === entry.id ? null : current));
      setEditingId((current) => (current === entry.id ? null : current));
      await refresh();
      const canUndo = routine !== undefined && restorable(entry, routine);
      showToast({
        text: `已删除「${entry.name}」`,
        ...(canUndo
          ? {
              action: {
                label: "撤销",
                run: () => {
                  if (routine) void restoreEntry(entry, routine);
                },
              },
            }
          : {}),
      });
    } catch {
      showToast({ text: "没删掉，再试一次" });
    } finally {
      pendingRef.current.delete(entry.id);
      setBusy(entry.id, false);
    }
  }

  function toggleExpanded(id: string) {
    setExpandedId((current) => {
      const next = current === id ? null : id;
      setConfirmId(null);
      if (editingId !== null && editingId !== id) setEditingId(null);
      return next;
    });
  }

  const now = new Date();
  const buckets = new Map<ScheduleBucket, RoutineOverviewEntry[]>();
  for (const entry of entries) {
    const bucket = bucketForEntry(entry, now);
    const list = buckets.get(bucket) ?? [];
    list.push(entry);
    buckets.set(bucket, list);
  }
  const groups = BUCKETS.map((bucket) => ({
    ...bucket,
    entries: (buckets.get(bucket.key) ?? [])
      .slice()
      .sort(
        (a, b) =>
          (a.nextRunAt ?? Number.MAX_SAFE_INTEGER) - (b.nextRunAt ?? Number.MAX_SAFE_INTEGER) ||
          a.name.localeCompare(b.name),
      ),
  })).filter((group) => group.entries.length > 0);

  function renderDetail(entry: RoutineOverviewEntry, routine: Routine | undefined): ReactNode {
    if (editingId === entry.id && routine) {
      return (
        <ScheduleEditForm
          key={entry.id}
          entry={entry}
          routine={routine}
          onCancel={() => setEditingId(null)}
          onSaved={() => {
            setEditingId(null);
            showToast({ text: "已保存修改" });
            void refresh();
          }}
        />
      );
    }
    const promptText =
      entry.kind === "idle-review" ? IDLE_REVIEW_DESCRIPTION : (routine?.prompt ?? "");
    const confirming = confirmId === entry.id;
    const locked = !entry.toggleable;
    const isSystem = entry.source === "system";
    const busy = busyIds.has(entry.id);
    return (
      <div className="tl-detail">
        {promptText ? <div className="tl-prompt">{promptText}</div> : null}
        <RunRecords entry={entry} />
        {confirming ? (
          <div className="tl-foot">
            <span className="tl-confirm">
              <span>删除这个定时事项？</span>
              <span className="sp" />
            </span>
            <button
              type="button"
              className="tl-btn danger-solid"
              disabled={busy}
              onClick={() => void deleteEntry(entry, routine)}
            >
              删除
            </button>
            <button type="button" className="tl-btn" onClick={() => setConfirmId(null)}>
              取消
            </button>
          </div>
        ) : locked ? (
          <div className="tl-foot">
            <span className="tl-note">
              <Lock size={11} aria-hidden="true" />
              {entry.disabledReason ?? "由高级设置管理，不可修改"}
            </span>
          </div>
        ) : isSystem ? (
          <div className="tl-foot">
            <button
              type="button"
              className="tl-btn primary"
              disabled={entry.running || busy}
              onClick={() => void runNow(entry)}
            >
              <Play size={12} aria-hidden="true" />
              {entry.running ? "运行中…" : "立即运行"}
            </button>
            <span className="tl-note">系统内置，不可编辑或删除</span>
          </div>
        ) : (
          <div className="tl-foot">
            <button
              type="button"
              className="tl-btn primary"
              disabled={entry.running || busy}
              onClick={() => void runNow(entry)}
            >
              <Play size={12} aria-hidden="true" />
              {entry.running ? "运行中…" : "立即运行"}
            </button>
            <button
              type="button"
              className="tl-btn"
              disabled={!routine || busy}
              onClick={() => {
                setConfirmId(null);
                setEditingId(entry.id);
              }}
            >
              <Pencil size={12} aria-hidden="true" />
              编辑
            </button>
            <button
              type="button"
              className="tl-btn danger"
              disabled={busy}
              onClick={() => {
                setEditingId(null);
                setConfirmId(entry.id);
              }}
            >
              <Trash2 size={12} aria-hidden="true" />
              删除
            </button>
          </div>
        )}
      </div>
    );
  }

  function renderEntry(entry: RoutineOverviewEntry): ReactNode {
    const openDetail = expandedId === entry.id;
    const enabled = effectiveEnabled(entry);
    const paused = !enabled;
    const parts = scheduleParts(entry.schedule, { nextRunAt: entry.nextRunAt, now });
    const showRepeat = entry.schedule.kind !== "idle" && parts.repeat !== "";
    const sub = subtitleFor(entry, now);
    const routine = routineById.get(entry.id);
    const busy = busyIds.has(entry.id);
    return (
      <li
        key={entry.id}
        data-id={entry.id}
        className={cn(
          "tl-item",
          openDetail && "open",
          paused && "paused",
          entry.running && "running",
          entry.source === "system" && "system",
          justAdded === entry.id && "fresh",
        )}
      >
        <span className="tl-node" aria-hidden="true">
          <span className="tl-dot" />
        </span>
        <div className="tl-card">
          <div className="tl-row">
            <button
              type="button"
              className="tl-main"
              aria-expanded={openDetail}
              onClick={() => toggleExpanded(entry.id)}
            >
              <span className="tl-meta">
                <span className="tl-time">{parts.timeLabel}</span>
                {showRepeat ? <span className="tl-repeat">{parts.repeat}</span> : null}
                {entry.source === "system" ? <span className="tl-sys">系统内置</span> : null}
              </span>
              <span className="tl-name">{entry.name}</span>
              <span className={cn("tl-sub", sub.fail && "fail")}>
                {entry.running ? (
                  <span className="tl-live">
                    <i aria-hidden="true" />
                    运行中…
                  </span>
                ) : (
                  <span className="txt">{sub.text}</span>
                )}
              </span>
            </button>
            <span className="tl-chev" aria-hidden="true">
              <ChevronRight size={13} />
            </span>
            {entry.toggleable ? (
              <button
                type="button"
                role="switch"
                className="tl-switch"
                aria-checked={enabled}
                aria-label={enabled ? `暂停 ${entry.name}` : `启用 ${entry.name}`}
                title={enabled ? "点击暂停" : "点击启用"}
                disabled={busy}
                onClick={() => void toggleEntry(entry, !enabled)}
              />
            ) : (
              <span className="tl-lock" title={entry.disabledReason ?? "由高级设置管理，不可修改"}>
                <Lock size={12} aria-hidden="true" />
              </span>
            )}
          </div>
          {openDetail ? renderDetail(entry, routine) : null}
        </div>
      </li>
    );
  }

  let body: ReactNode;
  if (overview.isPending) {
    body = null;
  } else if (overview.isError && !overview.data) {
    body = (
      <div className="lb-sched-empty" role="alert">
        <span>
          定时事项读取失败。
          <button type="button" className="lb-sched-retry" onClick={() => void overview.refetch()}>
            重试
          </button>
        </span>
      </div>
    );
  } else if (groups.length === 0) {
    body = (
      <div className="tl-empty">
        <AlarmClock size={26} strokeWidth={1.5} aria-hidden="true" />
        <b>还没有定时事项</b>
        <span>在上面写一件要做的事，回车选个时间</span>
      </div>
    );
  } else {
    body = groups.map((group) => (
      <section
        key={group.key}
        className="tl-group"
        style={
          {
            "--g": group.color,
            "--g-soft": group.soft,
            "--g-soft-hover": group.hover,
          } as CSSProperties
        }
      >
        <div className="tl-group-head">
          <span className="tl-group-title">{group.label}</span>
          {group.hint ? <span className="tl-group-hint">{group.hint}</span> : null}
          <span className="tl-group-count">{group.entries.length}</span>
        </div>
        <ul className={cn("tl-list", group.entries.length === 1 && "single")}>
          {group.entries.map(renderEntry)}
        </ul>
      </section>
    ));
  }

  const recording = talk.recording !== null;
  const micLabel = recording ? "结束语音输入" : "语音输入";
  const pickerVisible = draft.trim().length > 0;

  return (
    <>
      <form
        className="lb-sched-add"
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft.trim()) return;
          fieldRef.current?.blur();
        }}
      >
        <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
        <input
          ref={fieldRef}
          type="text"
          maxLength={200}
          autoComplete="off"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setError(null);
          }}
          placeholder="定一件定时要做的事，回车选时间"
          aria-label="新建定时事项"
        />
        <button
          type="button"
          className={cn("lb-sched-mic", recording && "lb-sched-mic-recording")}
          aria-label={micLabel}
          aria-pressed={recording}
          title={recording ? "再点一下结束，转成文字" : "语音输入：点一下开始说"}
          data-testid="schedule-dictation-toggle"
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
        <div role="alert" className="lb-sched-dictation-note">
          {talk.notice}
        </div>
      ) : null}
      {pickerVisible ? (
        <div className="chips">
          <div className="chips-hint">什么时候提醒你：「{draft.trim()}」</div>
          <label className="flex items-center gap-2 px-1 py-1 text-xs text-muted-foreground">
            <Checkbox checked={runInBackground} onCheckedChange={(checked) => setRunInBackground(checked === true)} />
            独立后台执行
          </label>
          <SchedulePickerFields
            picker={picker}
            onChange={setPicker}
            now={new Date()}
            action={
              <button
                type="button"
                className="chip chip-go"
                disabled={adding}
                onClick={() => void createFromDraft()}
              >
                {adding ? "添加中…" : "添加"}
              </button>
            }
          />
        </div>
      ) : null}
      <div className="lb-sched-body">{body}</div>
      {error ? (
        <div role="alert" className="lb-sched-error">
          {error}
        </div>
      ) : null}
      {toast ? (
        <div className="lb-sched-toast show" role="status" aria-live="polite">
          <span>{toast.text}</span>
          {toast.action ? (
            <button
              type="button"
              onClick={() => {
                const action = toast.action;
                hideToast();
                action?.run();
              }}
            >
              {toast.action.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
