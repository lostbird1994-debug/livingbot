/**
 * China statutory workday calendar (public holidays and make-up workdays).
 *
 * Data comes from the public iCloud holiday calendar Apple publishes for mainland China
 * (https://p10-calendars.icloud.com/holidays/cn_zh.ics). Each event carries an
 * `X-APPLE-SPECIAL-DAY` marker: `WORK-HOLIDAY` for days off and `ALTERNATE-WORKDAY` for
 * weekend days that are worked to make up for a holiday. Apple updates it when the State
 * Council publishes the next year's arrangement, so the stored calendar is refreshed
 * periodically and this bundled snapshot only serves as the offline fallback.
 *
 * Kept dependency-free (Intl only) so the Electron runtime can copy this single file.
 */

export type ChinaHolidayCalendar = {
  /** Days off, `YYYY-MM-DD`. */
  holidays: readonly string[];
  /** Make-up workdays that fall on a weekend, `YYYY-MM-DD`. */
  workdays: readonly string[];
};

export const CHINA_HOLIDAY_CALENDAR_URL = "https://p10-calendars.icloud.com/holidays/cn_zh.ics";

/** The logical schedule stored for a "China workdays" routine, e.g. `@cn-workday 09:00`. */
export const CHINA_WORKDAY_CRON_PREFIX = "@cn-workday";

let activeCalendar: ChinaHolidayCalendar | undefined;

/** The calendar schedule calculations use: the refreshed one when one was loaded, else the bundled snapshot. */
export function chinaWorkdayCalendar(): ChinaHolidayCalendar {
  return activeCalendar ?? CHINA_WORKDAY_CALENDAR_SNAPSHOT;
}

/** Replaces the calendar used for future calculations; `undefined` restores the bundled snapshot. */
export function setChinaWorkdayCalendar(calendar: ChinaHolidayCalendar | undefined): void {
  activeCalendar = calendar;
}

/**
 * Combines a refreshed calendar with the bundled snapshot. Dates the refreshed copy mentions
 * win (a make-up workday beats a holiday and vice versa); dates it does not cover keep the snapshot,
 * and its make-up workdays win over a stale holiday range from the snapshot.
 */
export function mergeChinaHolidayCalendars(
  base: ChinaHolidayCalendar,
  update: ChinaHolidayCalendar,
): ChinaHolidayCalendar {
  const holidays = new Set(base.holidays);
  const workdays = new Set(base.workdays);
  // A date the refreshed calendar names replaces whatever the snapshot said about it.
  for (const day of [...update.holidays, ...update.workdays]) {
    holidays.delete(day);
    workdays.delete(day);
  }
  for (const day of update.holidays) {
    if (!update.workdays.includes(day)) holidays.add(day);
  }
  for (const day of update.workdays) workdays.add(day);
  return { holidays: [...holidays].sort(), workdays: [...workdays].sort() };
}

/** `@cn-workday HH:MM` for a wall-clock hour and minute. */
export function chinaWorkdayCron(hour: number, minute: number): string {
  return `${CHINA_WORKDAY_CRON_PREFIX} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export type ChinaWorkdayClock = { hour: number; minute: number };

/** Reads a stored `@cn-workday HH:MM` schedule; null for anything else. */
export function parseChinaWorkdayCron(cron: string): ChinaWorkdayClock | null {
  const match = /^@cn-workday (\d{2}):(\d{2})$/.exec(cron.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

export function isChinaWorkdayCron(cron: string): boolean {
  return chinaWorkdayTimes(cron) !== null;
}

/**
 * The daily run times of a stored China-workday schedule. Accepts both the single
 * `@cn-workday HH:MM` form and the multi-time `@cn-workday <minute> <hour>` form whose two
 * cron fields (e.g. `0,20,40 10-11,13-17`) are read the way a crontab reads them.
 */
export function chinaWorkdayTimes(cron: string): ChinaWorkdayClock[] | null {
  const trimmed = cron.trim();
  const prefix = `${CHINA_WORKDAY_CRON_PREFIX} `;
  if (!trimmed.startsWith(prefix)) return null;
  return parseChinaWorkdayExpr(trimmed.slice(prefix.length));
}

/** Reads the part after `@cn-workday`: either `HH:MM` or a minute field and an hour field. */
export function parseChinaWorkdayExpr(expr: string): ChinaWorkdayClock[] | null {
  const trimmed = expr.trim();
  const single = WORKDAY_TIME.exec(trimmed);
  if (single) {
    return [{ hour: Number(single[1]), minute: Number(single[2]) }];
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 2) return null;
  const minutes = cronFieldNumbers(fields[0] ?? "", 0, 59);
  const hours = cronFieldNumbers(fields[1] ?? "", 0, 23);
  if (!minutes || !hours) return null;
  const times: ChinaWorkdayClock[] = [];
  for (const hour of hours) for (const minute of minutes) times.push({ hour, minute });
  return times;
}

/** Numbers a single cron field names: `*`, single values, ranges, steps and comma lists. */
function cronFieldNumbers(field: string, min: number, max: number): number[] | null {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const [base = "", stepText, ...extra] = part.split("/");
    if (extra.length > 0 || !base) return null;
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText)) return null;
      step = Number(stepText);
      if (step < 1) return null;
    }
    let from: number;
    let to: number;
    if (base === "*") {
      from = min;
      to = max;
    } else {
      const range = /^(\d+)(?:-(\d+))?$/.exec(base);
      if (!range) return null;
      from = Number(range[1]);
      to = range[2] !== undefined ? Number(range[2]) : stepText !== undefined ? max : from;
    }
    if (from < min || to > max || from > to) return null;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values.size > 0 ? [...values].sort((a, b) => a - b) : null;
}

/** Public holidays and make-up workdays for 2025–2027, taken from Apple's calendar on 2027-01-01. */
export const CHINA_WORKDAY_CALENDAR_SNAPSHOT: ChinaHolidayCalendar = {
  holidays: [
    "2025-01-01", "2025-01-28", "2025-01-29", "2025-01-30", "2025-01-31", "2025-02-01", "2025-02-02",
    "2025-02-03", "2025-02-04", "2025-04-04", "2025-04-05", "2025-04-06", "2025-05-01", "2025-05-02",
    "2025-05-03", "2025-05-04", "2025-05-05", "2025-05-31", "2025-06-01", "2025-06-02", "2025-10-01",
    "2025-10-02", "2025-10-03", "2025-10-04", "2025-10-05", "2025-10-06", "2025-10-07", "2025-10-08",
    "2026-01-01", "2026-01-02", "2026-01-03", "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18",
    "2026-02-19", "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23", "2026-04-04", "2026-04-05",
    "2026-04-06", "2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05", "2026-06-19",
    "2026-06-20", "2026-06-21", "2026-09-25", "2026-09-26", "2026-09-27", "2026-10-01", "2026-10-02",
    "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07", "2027-01-01", "2027-01-02",
    "2027-01-03", "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09", "2027-02-10",
    "2027-02-11", "2027-02-12", "2027-02-13", "2027-04-03", "2027-04-04", "2027-04-05", "2027-05-01",
    "2027-05-02", "2027-05-03", "2027-05-04", "2027-05-05", "2027-06-09", "2027-09-15", "2027-10-01",
    "2027-10-02", "2027-10-03", "2027-10-04", "2027-10-05", "2027-10-06", "2027-10-07",
  ],
  workdays: [
    "2025-01-26", "2025-02-08", "2025-04-27", "2025-09-28", "2025-10-11", "2026-01-04", "2026-02-14",
    "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10", "2027-01-31", "2027-02-14", "2027-05-08",
    "2027-09-26", "2027-10-09",
  ],
};

function icsDate(value: string): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(value.trim());
  return match ? `${match[1]}-${match[2]}-${match[3]}` : undefined;
}

/**
 * Reads Apple's holiday calendar into holiday and make-up workday date lists.
 * Events without an `X-APPLE-SPECIAL-DAY` marker (solar terms and other notes) are ignored.
 */
export function parseChinaHolidayIcs(ics: string): ChinaHolidayCalendar {
  const lines = ics
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
  const holidays = new Set<string>();
  const workdays = new Set<string>();
  let event: { kind?: "holiday" | "workday"; start?: string; end?: string } | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    if (line === "BEGIN:VEVENT") {
      event = {};
      continue;
    }
    if (line === "END:VEVENT") {
      if (event?.kind && event.start) {
        const target = event.kind === "workday" ? workdays : holidays;
        const start = Date.parse(`${event.start}T00:00:00Z`);
        const end = event.end ? Date.parse(`${event.end}T00:00:00Z`) : start + 86_400_000;
        const last = Math.max(end, start + 86_400_000);
        for (let day = start; day < last && day <= start + 370 * 86_400_000; day += 86_400_000) {
          target.add(new Date(day).toISOString().slice(0, 10));
        }
      }
      event = undefined;
      continue;
    }
    if (!event) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const name = line.slice(0, colon).split(";")[0];
    const value = line.slice(colon + 1).trim();
    if (name === "X-APPLE-SPECIAL-DAY") {
      event.kind =
        value === "WORK-HOLIDAY" ? "holiday" : value === "ALTERNATE-WORKDAY" ? "workday" : undefined;
    } else if (name === "DTSTART") event.start = icsDate(value);
    else if (name === "DTEND") event.end = icsDate(value);
  }
  return { holidays: [...holidays].sort(), workdays: [...workdays].sort() };
}

type CalendarIndex = { holidays: Set<string>; workdays: Set<string> };
const indexCache = new WeakMap<ChinaHolidayCalendar, CalendarIndex>();

function calendarIndex(calendar: ChinaHolidayCalendar): CalendarIndex {
  let index = indexCache.get(calendar);
  if (!index) {
    index = { holidays: new Set(calendar.holidays), workdays: new Set(calendar.workdays) };
    indexCache.set(calendar, index);
  }
  return index;
}

/** Whether `dateKey` (`YYYY-MM-DD`) is a working day in mainland China. */
export function isChinaWorkday(
  dateKey: string,
  calendar: ChinaHolidayCalendar = chinaWorkdayCalendar(),
): boolean {
  const { holidays, workdays } = calendarIndex(calendar);
  // A make-up workday lands on a weekend; it wins over any holiday range it overlaps.
  if (workdays.has(dateKey)) return true;
  if (holidays.has(dateKey)) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return false;
  const weekday = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
  return weekday >= 1 && weekday <= 5;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    } catch {
      formatter = zoneFormatter("UTC");
      formatters.set(timezone, formatter);
      return formatter;
    }
    formatters.set(timezone, formatter);
  }
  return formatter;
}

function zonedParts(at: Date, timezone: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = zoneFormatter(timezone).formatToParts(at);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: read("year"), month: read("month"), day: read("day"),
    hour: read("hour") % 24, minute: read("minute"), second: read("second"),
  };
}

function offsetMs(at: Date, timezone: string): number {
  const parts = zonedParts(at, timezone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The calendar date (`YYYY-MM-DD`) `at` falls on in `timezone`. */
export function chinaWorkdayDateKey(at: Date, timezone: string): string {
  const parts = zonedParts(at, timezone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

/** The instant whose wall clock in `timezone` is `dateKey` at `hour:minute`. */
function instantOf(dateKey: string, hour: number, minute: number, timezone: string): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  const wall = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1, hour, minute, 0);
  const guess = wall - offsetMs(new Date(wall), timezone);
  return new Date(wall - offsetMs(new Date(guess), timezone));
}

const WORKDAY_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * The next instant strictly after `from` whose wall-clock date is a China workday and whose
 * wall-clock time in `timezone` is `time` (`HH:MM`). Weekends, statutory holidays and the
 * following days off are skipped; weekend make-up workdays run as usual.
 */
export function nextChinaWorkdayAt(
  time: string,
  timezone: string,
  calendar: ChinaHolidayCalendar = chinaWorkdayCalendar(),
  from: Date = new Date(),
): Date {
  const match = WORKDAY_TIME.exec(time);
  if (!match) throw new RangeError(`Workday time must be HH:MM: ${time}`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const pad = (value: number) => String(value).padStart(2, "0");
  const local = zonedParts(from, timezone);
  const today = Date.UTC(local.year, local.month - 1, local.day);
  for (let offset = 0; offset <= 400; offset += 1) {
    const day = new Date(today + offset * 86_400_000);
    const key = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
    if (!isChinaWorkday(key, calendar)) continue;
    const candidate = instantOf(key, hour, minute, timezone);
    if (candidate.getTime() > from.getTime()) return candidate;
  }
  throw new RangeError(`No China workday found within a year of ${from.toISOString()}`);
}

/**
 * The next instant strictly after `from` when any daily time of a `@cn-workday` schedule
 * (single `HH:MM` or multiple times) falls on a China workday in `timezone`.
 */
export function nextChinaWorkdayRun(
  cron: string,
  timezone: string,
  calendar: ChinaHolidayCalendar = chinaWorkdayCalendar(),
  from: Date = new Date(),
): Date {
  const times = chinaWorkdayTimes(cron);
  if (!times) throw new RangeError(`Not a China workday schedule: ${cron}`);
  const ordered = [...times].sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
  const pad = (value: number) => String(value).padStart(2, "0");
  const local = zonedParts(from, timezone);
  const today = Date.UTC(local.year, local.month - 1, local.day);
  for (let offset = 0; offset <= 400; offset += 1) {
    const day = new Date(today + offset * 86_400_000);
    const key = `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
    if (!isChinaWorkday(key, calendar)) continue;
    for (const time of ordered) {
      const candidate = instantOf(key, time.hour, time.minute, timezone);
      if (candidate.getTime() > from.getTime()) return candidate;
    }
  }
  throw new RangeError(`No China workday found within a year of ${from.toISOString()}`);
}
