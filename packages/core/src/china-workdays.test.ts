import { afterEach, describe, expect, it } from "vitest";
import {
  CHINA_WORKDAY_CALENDAR_SNAPSHOT,
  chinaWorkdayCalendar,
  chinaWorkdayCron,
  chinaWorkdayTimes,
  isChinaWorkday,
  isChinaWorkdayCron,
  mergeChinaHolidayCalendars,
  nextChinaWorkdayAt,
  nextChinaWorkdayRun,
  parseChinaHolidayIcs,
  parseChinaWorkdayCron,
  setChinaWorkdayCalendar,
} from "./china-workdays.js";
import { cronFromPreset, formatCron, nextCronDate, presetFromCron } from "./cron.js";

afterEach(() => setChinaWorkdayCalendar(undefined));

const SAMPLE_ICS = [
  "BEGIN:VCALENDAR",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20261001",
  "DTEND;VALUE=DATE:20261008",
  "SUMMARY:国庆节（休）",
  "X-APPLE-SPECIAL-DAY:WORK-HOLIDAY",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20261010",
  "SUMMARY:国庆节（班）",
  "X-APPLE-SPECIAL-DAY:ALTERNATE-WORKDAY",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20261221",
  "SUMMARY:冬至",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20270101",
  "SUMMARY:元旦（休）",
  "X-APPLE-SPECIAL-DAY:",
  " WORK-HOLIDAY",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("parseChinaHolidayIcs", () => {
  it("reads holiday ranges with an exclusive end, make-up workdays and ignores other events", () => {
    expect(parseChinaHolidayIcs(SAMPLE_ICS)).toEqual({
      holidays: [
        "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04",
        "2026-10-05", "2026-10-06", "2026-10-07", "2027-01-01",
      ],
      workdays: ["2026-10-10"],
    });
  });
});

describe("isChinaWorkday", () => {
  it("skips statutory holidays, includes make-up weekend workdays and treats ordinary weekdays as workdays", () => {
    expect(isChinaWorkday("2026-10-01", CHINA_WORKDAY_CALENDAR_SNAPSHOT)).toBe(false);
    expect(isChinaWorkday("2026-10-10", CHINA_WORKDAY_CALENDAR_SNAPSHOT)).toBe(true); // Saturday make-up day
    expect(isChinaWorkday("2026-10-11", CHINA_WORKDAY_CALENDAR_SNAPSHOT)).toBe(false); // ordinary Sunday
    expect(isChinaWorkday("2026-10-09", CHINA_WORKDAY_CALENDAR_SNAPSHOT)).toBe(true); // ordinary Friday
  });
});

describe("nextChinaWorkdayAt", () => {
  it("skips a holiday week and lands on the next workday at the wall-clock time", () => {
    const from = new Date("2026-09-30T02:00:00.000Z"); // 10:00 in Shanghai
    expect(nextChinaWorkdayAt("09:00", "Asia/Shanghai", CHINA_WORKDAY_CALENDAR_SNAPSHOT, from).toISOString())
      .toBe("2026-10-08T01:00:00.000Z");
  });

  it("runs on weekend make-up workdays", () => {
    const from = new Date("2026-10-09T02:00:00.000Z"); // Friday 10:00 in Shanghai
    expect(nextChinaWorkdayAt("09:00", "Asia/Shanghai", CHINA_WORKDAY_CALENDAR_SNAPSHOT, from).toISOString())
      .toBe("2026-10-10T01:00:00.000Z");
  });

  it("uses the same day when its time has not passed yet", () => {
    const from = new Date("2026-10-08T00:00:00.000Z"); // Thursday 08:00 in Shanghai
    expect(nextChinaWorkdayAt("09:00", "Asia/Shanghai", CHINA_WORKDAY_CALENDAR_SNAPSHOT, from).toISOString())
      .toBe("2026-10-08T01:00:00.000Z");
  });
});

describe("mergeChinaHolidayCalendars", () => {
  it("lets a refreshed calendar override snapshot entries and keep the rest", () => {
    const merged = mergeChinaHolidayCalendars(
      { holidays: ["2026-01-01", "2026-01-02"], workdays: ["2026-01-04"] },
      { holidays: ["2026-01-02", "2026-01-05"], workdays: ["2026-01-04", "2026-01-10"] },
    );
    expect(merged).toEqual({
      holidays: ["2026-01-01", "2026-01-02", "2026-01-05"],
      workdays: ["2026-01-04", "2026-01-10"],
    });
  });

  it("replaces a snapshot holiday when the refreshed calendar makes that day a workday", () => {
    const merged = mergeChinaHolidayCalendars(
      { holidays: ["2026-05-01"], workdays: [] },
      { holidays: [], workdays: ["2026-05-01"] },
    );
    expect(merged).toEqual({ holidays: [], workdays: ["2026-05-01"] });
  });
});

describe("China workday schedule", () => {
  it("round-trips through the cron preset helpers", () => {
    expect(chinaWorkdayCron(9, 0)).toBe("@cn-workday 09:00");
    expect(parseChinaWorkdayCron("@cn-workday 09:00")).toEqual({ hour: 9, minute: 0 });
    expect(parseChinaWorkdayCron("@cn-workday 24:00")).toBeNull();
    expect(parseChinaWorkdayCron("0 9 * * 1-5")).toBeNull();
    expect(cronFromPreset({ freq: "ChinaWorkdays", time: "9:00 AM" })).toBe("@cn-workday 09:00");
    expect(presetFromCron("@cn-workday 18:30")).toMatchObject({ freq: "ChinaWorkdays", time: "6:30 PM" });
    expect(formatCron("@cn-workday 09:00")).toBe("China workdays at 9:00 AM");
    expect(nextCronDate("@cn-workday 09:00", new Date("2026-09-30T02:00:00.000Z"), "Asia/Shanghai").toISOString())
      .toBe("2026-10-08T01:00:00.000Z");
  });

  it("uses the calendar installed at runtime", () => {
    setChinaWorkdayCalendar({ holidays: ["2026-10-08"], workdays: [] });
    expect(isChinaWorkday("2026-10-08")).toBe(false);
    expect(chinaWorkdayCalendar().holidays).toEqual(["2026-10-08"]);
  });

  it("expands a multi-time workday schedule and picks the next occurrence on a workday", () => {
    const times = chinaWorkdayTimes("@cn-workday 0,20,40 10-11,13-17");
    expect(times?.length).toBe(21);
    expect(times?.[0]).toEqual({ hour: 10, minute: 0 });
    expect(times?.at(-1)).toEqual({ hour: 17, minute: 40 });
    expect(chinaWorkdayTimes("@cn-workday 0,20 18")).toEqual([
      { hour: 18, minute: 0 },
      { hour: 18, minute: 20 },
    ]);
    expect(chinaWorkdayTimes("@cn-workday 0,20 25")).toBeNull();
    expect(isChinaWorkdayCron("@cn-workday 0,20,40 10-11,13-17")).toBe(true);
    expect(parseChinaWorkdayCron("@cn-workday 0,20,40 10-11,13-17")).toBeNull();
    // 10:30 on a Thursday in Shanghai is between 10:20 and 10:40.
    const from = new Date("2026-10-08T02:30:00.000Z");
    expect(nextChinaWorkdayRun("@cn-workday 0,20,40 10-11,13-17", "Asia/Shanghai", CHINA_WORKDAY_CALENDAR_SNAPSHOT, from).toISOString())
      .toBe("2026-10-08T02:40:00.000Z");
    // After the last run of the day it moves to the next workday's first time.
    const evening = new Date("2026-10-08T10:30:00.000Z"); // 18:30 in Shanghai, after 18:20
    expect(nextChinaWorkdayRun("@cn-workday 0,20 18", "Asia/Shanghai", CHINA_WORKDAY_CALENDAR_SNAPSHOT, evening).toISOString())
      .toBe("2026-10-09T10:00:00.000Z");
    expect(formatCron("@cn-workday 0,20,40 10-11,13-17")).toBe("China workdays 10:00–11:40, 13:00–17:40");
    expect(formatCron("@cn-workday 0,20 18")).toBe("China workdays 18:00, 18:20");
    expect(nextCronDate("@cn-workday 0,20 18", new Date("2026-10-09T09:30:00.000Z"), "Asia/Shanghai").toISOString())
      .toBe("2026-10-09T10:00:00.000Z");
  });
});
