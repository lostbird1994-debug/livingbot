import { describe, expect, it } from "vitest";
import {
  bucketForEntry,
  defaultPicker,
  formatRunWhen,
  nextRunDate,
  type PickerState,
  pickerFromSchedule,
  pickerMatches,
  pickerToSchedule,
  relativeDayLabel,
  scheduleParts,
} from "./schedule-model";

const base: PickerState = {
  mode: "once",
  date: "2027-01-05",
  time: "09:30",
  weekday: 1,
  monthday: 15,
};

describe("pickerToSchedule", () => {
  const now = new Date(2027, 0, 2, 12, 0, 0);

  it("turns a one-off pick into a one-shot run time", () => {
    const result = pickerToSchedule(base, now);
    expect(result).toEqual({
      crons: ["@once"],
      runAt: new Date(2027, 0, 5, 9, 30, 0).toISOString(),
    });
  });

  it("refuses a one-off time that already passed", () => {
    const result = pickerToSchedule({ ...base, date: "2027-01-01" }, now);
    expect("error" in result && result.error).toBe("请选择一个将来的时间");
  });

  it("builds cron expressions for daily, weekly, monthly and workdays", () => {
    expect(pickerToSchedule({ ...base, mode: "daily" }, now)).toEqual({ crons: ["30 9 * * *"] });
    expect(pickerToSchedule({ ...base, mode: "weekly", weekday: 0 }, now)).toEqual({
      crons: ["30 9 * * 0"],
    });
    expect(pickerToSchedule({ ...base, mode: "weekly", weekday: 5 }, now)).toEqual({
      crons: ["30 9 * * 5"],
    });
    expect(pickerToSchedule({ ...base, mode: "monthly", monthday: 31 }, now)).toEqual({
      crons: ["30 9 31 * *"],
    });
    expect(pickerToSchedule({ ...base, mode: "weekday" }, now)).toEqual({
      crons: ["30 9 * * 1-5"],
    });
  });

  it("reads schedules back into the picker and rejects shapes it cannot express", () => {
    expect(
      pickerFromSchedule({ kind: "cron", expr: "30 9 * * 1-5", tz: "Asia/Shanghai" }, now),
    ).toMatchObject({ mode: "weekday", time: "09:30" });
    expect(pickerFromSchedule({ kind: "cron", expr: "0 8 15 * *", tz: "UTC" }, now)).toMatchObject({
      mode: "monthly",
      monthday: 15,
      time: "08:00",
    });
    expect(pickerFromSchedule({ kind: "cron", expr: "0 8 * * 3", tz: "UTC" }, now)).toMatchObject({
      mode: "weekly",
      weekday: 3,
      time: "08:00",
    });
    expect(
      pickerFromSchedule({ kind: "cron", expr: "@cn-workday 09:15", tz: "Asia/Shanghai" }, now),
    ).toMatchObject({ mode: "weekday", time: "09:15" });
    expect(pickerFromSchedule({ kind: "cron", expr: "0 8 * * 1,3", tz: "UTC" }, now)).toBeNull();
    expect(pickerFromSchedule({ kind: "cron", expr: "0 8 1 6 *", tz: "UTC" }, now)).toBeNull();
    expect(pickerFromSchedule({ kind: "every", everyMs: 60_000 }, now)).toBeNull();
    expect(
      pickerFromSchedule({ kind: "idle", idleThresholdMinutes: 10, minGapHours: 4 }, now),
    ).toBeNull();
  });
});

describe("nextRunDate", () => {
  it("keeps today's time for a daily pick only while it is still ahead", () => {
    const morning = new Date(2027, 0, 2, 8, 0, 0);
    const evening = new Date(2027, 0, 2, 10, 0, 0);
    expect(nextRunDate({ ...base, mode: "daily" }, morning)).toEqual(new Date(2027, 0, 2, 9, 30));
    expect(nextRunDate({ ...base, mode: "daily" }, evening)).toEqual(new Date(2027, 0, 3, 9, 30));
  });

  it("finds the next matching weekday and skips the weekend for workdays", () => {
    // 2027-01-02 is a Saturday.
    const saturday = new Date(2027, 0, 2, 10, 0, 0);
    expect(nextRunDate({ ...base, mode: "weekly", weekday: 1 }, saturday)).toEqual(
      new Date(2027, 0, 4, 9, 30),
    );
    expect(nextRunDate({ ...base, mode: "weekday" }, saturday)).toEqual(
      new Date(2027, 0, 4, 9, 30),
    );
  });

  it("clamps monthly days to the length of short months", () => {
    const feb = new Date(2027, 1, 10, 10, 0, 0);
    expect(nextRunDate({ ...base, mode: "monthly", monthday: 31 }, feb)).toEqual(
      new Date(2027, 1, 28, 9, 30),
    );
  });
});

describe("scheduleParts", () => {
  const now = new Date(2027, 0, 2, 10, 0, 0);

  it("describes cron, one-off, interval and idle schedules", () => {
    expect(scheduleParts({ kind: "cron", expr: "0 9 * * *", tz: "UTC" }, { now })).toEqual({
      timeLabel: "09:00",
      repeat: "每天",
    });
    expect(scheduleParts({ kind: "cron", expr: "30 8 * * 5", tz: "UTC" }, { now })).toEqual({
      timeLabel: "周五 08:30",
      repeat: "每周",
    });
    expect(scheduleParts({ kind: "cron", expr: "0 8 15 * *", tz: "UTC" }, { now })).toEqual({
      timeLabel: "15 日 08:00",
      repeat: "每月",
    });
    expect(scheduleParts({ kind: "cron", expr: "0 8 * * 1-5", tz: "UTC" }, { now })).toEqual({
      timeLabel: "08:00",
      repeat: "工作日",
    });
    expect(
      scheduleParts({ kind: "at", at: new Date(2027, 0, 3, 18, 0, 0).toISOString() }, { now }),
    ).toEqual({ timeLabel: "18:00", repeat: "仅一次" });
    expect(
      scheduleParts({ kind: "at", at: new Date(2027, 0, 9, 18, 0, 0).toISOString() }, { now }),
    ).toEqual({ timeLabel: "01-09 18:00", repeat: "仅一次" });
    expect(scheduleParts({ kind: "every", everyMs: 30 * 60_000 }, { now })).toEqual({
      timeLabel: "每 30 分钟",
      repeat: "",
    });
    expect(scheduleParts({ kind: "every", everyMs: 2 * 3_600_000 }, { now })).toEqual({
      timeLabel: "每 2 小时",
      repeat: "",
    });
    expect(
      scheduleParts({ kind: "idle", idleThresholdMinutes: 10, minGapHours: 4 }, { now }),
    ).toEqual({ timeLabel: "空闲时", repeat: "自动" });
  });
});

describe("bucketing and labels", () => {
  const now = new Date(2027, 0, 2, 10, 0, 0);

  it("buckets entries by their next run and keeps paused and idle apart", () => {
    const entry = (patch: Partial<Parameters<typeof bucketForEntry>[0]>) => ({
      enabled: true,
      kind: "routine" as const,
      schedule: { kind: "cron" as const, expr: "0 9 * * *", tz: "UTC" },
      nextRunAt: new Date(2027, 0, 2, 12, 0, 0).getTime(),
      ...patch,
    });
    expect(bucketForEntry(entry({}), now)).toBe("today");
    expect(bucketForEntry(entry({ nextRunAt: new Date(2027, 0, 3, 9, 0).getTime() }), now)).toBe(
      "tomorrow",
    );
    expect(bucketForEntry(entry({ nextRunAt: new Date(2027, 0, 5, 9, 0).getTime() }), now)).toBe(
      "week",
    );
    expect(bucketForEntry(entry({ nextRunAt: new Date(2027, 0, 20, 9, 0).getTime() }), now)).toBe(
      "later",
    );
    expect(bucketForEntry(entry({ enabled: false }), now)).toBe("paused");
    expect(
      bucketForEntry(
        entry({
          kind: "idle-review",
          schedule: { kind: "idle", idleThresholdMinutes: 10, minGapHours: 4 },
          nextRunAt: null,
        }),
        now,
      ),
    ).toBe("idle");
  });

  it("formats recent run times and relative days", () => {
    expect(formatRunWhen(new Date(2027, 0, 2, 9, 5).getTime(), now)).toBe("今天 09:05");
    expect(formatRunWhen(new Date(2027, 0, 1, 21, 30).getTime(), now)).toBe("昨天 21:30");
    expect(formatRunWhen(new Date(2026, 11, 30, 18, 0).getTime(), now)).toBe("2026-12-30 18:00");
    expect(relativeDayLabel(new Date(2027, 0, 2, 23, 0), now)).toBe("今天 23:00");
    expect(relativeDayLabel(new Date(2027, 0, 3, 9, 0), now)).toBe("明天 09:00");
    expect(relativeDayLabel(new Date(2027, 0, 8, 9, 0), now)).toBe("1 月 8 日 09:00");
  });

  it("compares pickers only on the fields their mode uses", () => {
    expect(pickerMatches(base, { ...base, weekday: 5, monthday: 3 })).toBe(true);
    expect(pickerMatches(base, { ...base, date: "2027-01-06" })).toBe(false);
    expect(
      pickerMatches({ ...base, mode: "weekly" }, { ...base, mode: "weekly", weekday: 4 }),
    ).toBe(false);
    expect(
      pickerMatches(
        { ...base, mode: "weekly" },
        { ...base, mode: "weekly", weekday: 1, date: "x" },
      ),
    ).toBe(true);
  });

  it("defaults to tomorrow morning", () => {
    expect(defaultPicker(now)).toMatchObject({ mode: "once", date: "2027-01-03", time: "09:00" });
  });
});
