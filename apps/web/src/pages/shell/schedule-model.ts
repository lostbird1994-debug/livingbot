import type { RoutineOverviewSchedule } from "@livingbot/contracts";

export type ScheduleMode = "once" | "daily" | "weekly" | "monthly" | "weekday";
export type ScheduleBucket = "today" | "tomorrow" | "week" | "later" | "paused" | "idle";

/** The compact time picker's working state, shared by the create field and the inline editor. */
export type PickerState = {
  mode: ScheduleMode;
  /** Local calendar day (YYYY-MM-DD), only used by "once". */
  date: string;
  /** Local wall-clock time (HH:MM). */
  time: string;
  /** 0 = Sunday … 6 = Saturday, only used by "weekly". */
  weekday: number;
  /** 1…31, only used by "monthly". */
  monthday: number;
};

export const WEEKDAYS: Array<{ value: number; label: string }> = [
  { value: 1, label: "一" },
  { value: 2, label: "二" },
  { value: 3, label: "三" },
  { value: 4, label: "四" },
  { value: 5, label: "五" },
  { value: 6, label: "六" },
  { value: 0, label: "日" },
];

export function weekdayLabel(value: number): string {
  return WEEKDAYS.find((day) => day.value === value)?.label ?? "一";
}

export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function ymd(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseTime(time: string): [number, number] {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return [9, 0];
  return [Math.min(23, Number(match[1])), Math.min(59, Number(match[2]))];
}

function dayDiff(from: Date, to: Date): number {
  const startOf = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  return Math.round((startOf(to) - startOf(from)) / 86_400_000);
}

export function defaultPicker(now = new Date()): PickerState {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { mode: "once", date: ymd(tomorrow), time: "09:00", weekday: 1, monthday: 1 };
}

/**
 * The next local moment this picker fires. For "once" the picked moment is returned even when
 * it is already in the past (callers check that and refuse to save it).
 */
export function nextRunDate(picker: PickerState, now = new Date()): Date | null {
  const [hour, minute] = parseTime(picker.time);
  const at = (year: number, month: number, day: number) =>
    new Date(year, month, day, hour, minute, 0, 0);
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();

  if (picker.mode === "once") {
    const parts = picker.date.split("-").map(Number);
    if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return null;
    return at(parts[0]!, parts[1]! - 1, parts[2]!);
  }
  if (picker.mode === "daily") {
    const today = at(year, month, day);
    return today > now ? today : at(year, month, day + 1);
  }
  if (picker.mode === "weekly") {
    const diff = ((((picker.weekday % 7) + 7) % 7) - now.getDay() + 7) % 7;
    const candidate = at(year, month, day + diff);
    return candidate > now ? candidate : at(year, month, day + diff + 7);
  }
  if (picker.mode === "weekday") {
    for (let offset = 0; offset < 8; offset += 1) {
      const candidate = at(year, month, day + offset);
      const weekday = candidate.getDay();
      if (weekday === 0 || weekday === 6) continue;
      if (candidate > now) return candidate;
    }
    return at(year, month, day + 1);
  }
  // monthly: clamp 29–31 to the last day of shorter months.
  const monthday = Math.max(1, Math.min(31, Math.round(picker.monthday) || 1));
  const inMonth = (yearValue: number, monthValue: number) => {
    const lastDay = new Date(yearValue, monthValue + 1, 0).getDate();
    return at(yearValue, monthValue, Math.min(monthday, lastDay));
  };
  const current = inMonth(year, month);
  return current > now ? current : inMonth(year, month + 1);
}

export function bucketForDate(
  date: Date,
  now = new Date(),
): Exclude<ScheduleBucket, "paused" | "idle"> {
  const diff = dayDiff(now, date);
  if (diff <= 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff <= 6) return "week";
  return "later";
}

/** Cron expression (and one-shot run time) for the picker's current choice. */
export function pickerToSchedule(
  picker: PickerState,
  now = new Date(),
): { crons: string[]; runAt?: string } | { error: string } {
  if (picker.mode === "once") {
    const runAt = nextRunDate(picker, now);
    if (!runAt) return { error: "请选择有效的日期" };
    if (runAt.getTime() <= now.getTime()) return { error: "请选择一个将来的时间" };
    return { crons: ["@once"], runAt: runAt.toISOString() };
  }
  const [hour, minute] = parseTime(picker.time);
  if (picker.mode === "daily") return { crons: [`${minute} ${hour} * * *`] };
  if (picker.mode === "weekly") {
    const weekday = ((Math.round(picker.weekday) % 7) + 7) % 7;
    return { crons: [`${minute} ${hour} * * ${weekday}`] };
  }
  if (picker.mode === "monthly") {
    const monthday = Math.max(1, Math.min(31, Math.round(picker.monthday) || 1));
    return { crons: [`${minute} ${hour} ${monthday} * *`] };
  }
  return { crons: [`${minute} ${hour} * * 1-5`] };
}

const CHINA_WORKDAY = /^@cn-workday\s+(\d{1,2}):(\d{2})$/;

/**
 * Reads an existing schedule back into the picker. Intervals, idle triggers and cron shapes the
 * compact editor cannot express return null, so the caller keeps those read-only.
 */
export function pickerFromSchedule(
  schedule: RoutineOverviewSchedule,
  now = new Date(),
): PickerState | null {
  const base = defaultPicker(now);
  if (schedule.kind === "at") {
    const at = new Date(schedule.at);
    if (Number.isNaN(at.getTime())) return null;
    return {
      ...base,
      mode: "once",
      date: ymd(at),
      time: `${pad2(at.getHours())}:${pad2(at.getMinutes())}`,
    };
  }
  if (schedule.kind !== "cron") return null;
  const expr = schedule.expr.trim();
  const china = CHINA_WORKDAY.exec(expr);
  if (china) {
    return { ...base, mode: "weekday", time: `${pad2(Number(china[1]))}:${china[2]}` };
  }
  const fields = expr.split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  if (!/^\d{1,2}$/.test(minute) || !/^\d{1,2}$/.test(hour)) return null;
  if (month !== "*") return null;
  const time = `${pad2(Number(hour))}:${pad2(Number(minute))}`;
  if (dom === "*" && dow === "*") return { ...base, mode: "daily", time };
  if (dom === "*" && dow === "1-5") return { ...base, mode: "weekday", time };
  if (dom === "*" && /^[0-6]$/.test(dow)) {
    return { ...base, mode: "weekly", weekday: Number(dow), time };
  }
  if (dow === "*" && /^\d{1,2}$/.test(dom)) {
    const day = Number(dom);
    if (day < 1 || day > 31) return null;
    return { ...base, mode: "monthly", monthday: day, time };
  }
  return null;
}

export function pickerToChipLabel(picker: PickerState): string {
  if (picker.mode === "once") {
    const date = nextRunDate(picker);
    if (!date) return picker.time;
    const today = new Date();
    const diff = dayDiff(today, date);
    const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    if (diff <= 1) return hm;
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hm}`;
  }
  if (picker.mode === "daily") return picker.time;
  if (picker.mode === "weekly") {
    const [hour, minute] = parseTime(picker.time);
    return `周${weekdayLabel(picker.weekday)} ${pad2(hour)}:${pad2(minute)}`;
  }
  if (picker.mode === "monthly") {
    const [hour, minute] = parseTime(picker.time);
    return `${picker.monthday} 日 ${pad2(hour)}:${pad2(minute)}`;
  }
  return picker.time;
}

export function pickerToRepeatLabel(picker: PickerState): string {
  if (picker.mode === "once") return "仅一次";
  if (picker.mode === "daily") return "每天";
  if (picker.mode === "weekly") return "每周";
  if (picker.mode === "monthly") return "每月";
  return "工作日";
}

/** How one stored schedule reads on the timeline: a bold-ish time marker plus a cadence word. */
export function scheduleParts(
  schedule: RoutineOverviewSchedule,
  options: { nextRunAt?: number | null; now?: Date } = {},
): { timeLabel: string; repeat: string } {
  const now = options.now ?? new Date();
  if (schedule.kind === "idle") return { timeLabel: "空闲时", repeat: "自动" };
  if (schedule.kind === "every") {
    const minutes = Math.round(schedule.everyMs / 60_000);
    if (minutes < 60) return { timeLabel: `每 ${minutes} 分钟`, repeat: "" };
    const hours = minutes / 60;
    if (hours < 24 && Number.isInteger(hours)) return { timeLabel: `每 ${hours} 小时`, repeat: "" };
    return { timeLabel: `每 ${Math.round(hours)} 小时`, repeat: "" };
  }
  if (schedule.kind === "at") {
    const at = new Date(schedule.at);
    if (Number.isNaN(at.getTime())) return { timeLabel: "单次", repeat: "仅一次" };
    const hm = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
    const diff = dayDiff(now, at);
    if (diff <= 1) return { timeLabel: hm, repeat: "仅一次" };
    return {
      timeLabel: `${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ${hm}`,
      repeat: "仅一次",
    };
  }
  const expr = schedule.expr.trim();
  const china = CHINA_WORKDAY.exec(expr);
  if (china) return { timeLabel: `${pad2(Number(china[1]))}:${china[2]}`, repeat: "工作日" };
  const fields = expr.split(/\s+/);
  if (fields.length === 5) {
    const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
    if (/^\d{1,2}$/.test(minute) && /^\d{1,2}$/.test(hour) && month === "*") {
      const hm = `${pad2(Number(hour))}:${pad2(Number(minute))}`;
      if (dom === "*" && dow === "*") return { timeLabel: hm, repeat: "每天" };
      if (dom === "*" && dow === "1-5") return { timeLabel: hm, repeat: "工作日" };
      if (dom === "*" && /^[0-6]$/.test(dow)) {
        return { timeLabel: `周${weekdayLabel(Number(dow))} ${hm}`, repeat: "每周" };
      }
      if (dom === "*" && /^[0-6](,[0-6])*$/.test(dow)) {
        const days = dow
          .split(",")
          .map((value) => `周${weekdayLabel(Number(value))}`)
          .join("、");
        return { timeLabel: `${days} ${hm}`, repeat: "每周" };
      }
      if (dow === "*" && /^\d{1,2}$/.test(dom)) {
        return { timeLabel: `${dom} 日 ${hm}`, repeat: "每月" };
      }
    }
  }
  return { timeLabel: expr, repeat: "" };
}

/** Whether the compact editor can read this schedule back and round-trip it. */
export function isScheduleEditable(schedule: RoutineOverviewSchedule): boolean {
  return pickerFromSchedule(schedule) !== null;
}

export function bucketForEntry(
  entry: {
    enabled: boolean;
    kind: "routine" | "idle-review";
    schedule: RoutineOverviewSchedule;
    nextRunAt: number | null;
  },
  now = new Date(),
): ScheduleBucket {
  if (!entry.enabled) return "paused";
  if (entry.kind === "idle-review" || entry.schedule.kind === "idle") return "idle";
  if (entry.nextRunAt !== null && Number.isFinite(entry.nextRunAt)) {
    return bucketForDate(new Date(entry.nextRunAt), now);
  }
  return "later";
}

/** "今天 09:00" / "昨天 21:30" / "12-30 18:00" / "2025-12-30 18:00". */
export function formatRunWhen(when: number | string, now = new Date()): string {
  const date = new Date(when);
  if (Number.isNaN(date.getTime())) return "";
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const diff = dayDiff(now, date);
  if (diff === 0) return `今天 ${hm}`;
  if (diff === -1) return `昨天 ${hm}`;
  const day = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  if (date.getFullYear() === now.getFullYear()) return `${day} ${hm}`;
  return `${date.getFullYear()}-${day} ${hm}`;
}

export function relativeDayLabel(date: Date, now = new Date()): string {
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const diff = dayDiff(now, date);
  if (diff <= 0) return `今天 ${hm}`;
  if (diff === 1) return `明天 ${hm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${hm}`;
  }
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 ${hm}`;
}

export function pickerMatches(a: PickerState, b: PickerState): boolean {
  return (
    a.mode === b.mode &&
    a.time === b.time &&
    (a.mode !== "once" || a.date === b.date) &&
    (a.mode !== "weekly" || a.weekday === b.weekday) &&
    (a.mode !== "monthly" || a.monthday === b.monthday)
  );
}
