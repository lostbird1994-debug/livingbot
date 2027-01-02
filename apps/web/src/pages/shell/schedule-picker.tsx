import { cn } from "@livingbot/ui-web";
import type { ReactNode } from "react";
import {
  nextRunDate,
  type PickerState,
  relativeDayLabel,
  type ScheduleMode,
  WEEKDAYS,
} from "./schedule-model";

const MODES: Array<{ mode: ScheduleMode; label: string }> = [
  { mode: "once", label: "仅一次" },
  { mode: "daily", label: "每天" },
  { mode: "weekly", label: "每周" },
  { mode: "monthly", label: "每月" },
  { mode: "weekday", label: "工作日" },
];

const MONTHDAYS = Array.from({ length: 31 }, (_, index) => index + 1);

/**
 * The compact time picker: repeat mode segments, the controls that mode needs, and the
 * next-run preview. Shared by the new-item composer and the inline editor.
 */
export function SchedulePickerFields({
  picker,
  onChange,
  now,
  action,
}: {
  picker: PickerState;
  onChange: (next: PickerState) => void;
  now: Date;
  /** Optional trailing control on the preview row (the composer's "添加" button). */
  action?: ReactNode;
}) {
  const set = (patch: Partial<PickerState>) => onChange({ ...picker, ...patch });
  const next = nextRunDate(picker, now);
  const past = picker.mode === "once" && (next === null || next.getTime() <= now.getTime());
  const preview = past ? "这个时间已经过去" : next ? `下次：${relativeDayLabel(next, now)}` : "";
  const timeInput = (
    <input
      type="time"
      value={picker.time || "09:00"}
      aria-label="时间"
      onChange={(event) => set({ time: event.target.value || "09:00" })}
    />
  );

  return (
    <>
      <div className="picker-modes" role="tablist" aria-label="重复方式">
        {MODES.map((mode) => (
          <button
            key={mode.mode}
            type="button"
            role="tab"
            aria-selected={picker.mode === mode.mode}
            className={cn(picker.mode === mode.mode && "on")}
            onClick={() => set({ mode: mode.mode })}
          >
            {mode.label}
          </button>
        ))}
      </div>
      <div className="picker-ctx">
        {picker.mode === "once" ? (
          <>
            <input
              type="date"
              value={picker.date}
              aria-label="日期"
              onChange={(event) => set({ date: event.target.value })}
            />
            {timeInput}
          </>
        ) : null}
        {picker.mode === "daily" ? (
          <>
            {timeInput}
            <span className="picker-label">每天这个时间运行</span>
          </>
        ) : null}
        {picker.mode === "weekly" ? (
          <>
            <span className="wd-row">
              {WEEKDAYS.map((day) => (
                <button
                  key={day.value}
                  type="button"
                  className={cn("wd", picker.weekday === day.value && "on")}
                  aria-label={`周${day.label}`}
                  aria-pressed={picker.weekday === day.value}
                  onClick={() => set({ weekday: day.value })}
                >
                  {day.label}
                </button>
              ))}
            </span>
            {timeInput}
          </>
        ) : null}
        {picker.mode === "monthly" ? (
          <>
            <span className="picker-label">每月</span>
            <select
              aria-label="每月几号"
              value={picker.monthday}
              onChange={(event) => set({ monthday: Number(event.target.value) || 1 })}
            >
              {MONTHDAYS.map((day) => (
                <option key={day} value={day}>
                  {day}
                </option>
              ))}
            </select>
            <span className="picker-label">号</span>
            {timeInput}
          </>
        ) : null}
        {picker.mode === "weekday" ? (
          <>
            {timeInput}
            <span className="picker-label">周一至周五运行</span>
          </>
        ) : null}
      </div>
      <div className="picker-foot">
        <span className={cn("picker-next", past && "picker-next-bad")}>{preview}</span>
        {action}
      </div>
    </>
  );
}
