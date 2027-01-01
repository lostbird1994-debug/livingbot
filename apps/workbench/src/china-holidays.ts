import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CHINA_HOLIDAY_CALENDAR_URL,
  CHINA_WORKDAY_CALENDAR_SNAPSHOT,
  type ChinaHolidayCalendar,
  chinaWorkdayCalendar,
  mergeChinaHolidayCalendars,
  parseChinaHolidayIcs,
  setChinaWorkdayCalendar,
} from "../../../packages/core/src/china-workdays.ts";

const CACHE_FILE = "china-holidays.json";
/** Apple republishes the next year's arrangement once a year; twice a day notices it quickly. */
const REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;

type CacheFile = { fetchedAt?: number; calendar: ChinaHolidayCalendar };

function isCalendar(value: unknown): value is ChinaHolidayCalendar {
  const candidate = value as { holidays?: unknown; workdays?: unknown } | null;
  return Boolean(
    candidate &&
      Array.isArray(candidate.holidays) &&
      Array.isArray(candidate.workdays) &&
      candidate.holidays.every((day) => typeof day === "string") &&
      candidate.workdays.every((day) => typeof day === "string"),
  );
}

/** Applies the last fetched calendar kept on disk; the bundled snapshot covers a cold start. */
export async function loadChinaHolidayCache(root: string): Promise<void> {
  try {
    const cache = JSON.parse(await readFile(join(root, CACHE_FILE), "utf8")) as Partial<CacheFile>;
    if (!isCalendar(cache.calendar)) return;
    setChinaWorkdayCalendar(mergeChinaHolidayCalendars(CHINA_WORKDAY_CALENDAR_SNAPSHOT, cache.calendar));
  } catch {
    // No cache yet: the bundled snapshot stays in use.
  }
}

async function fetchChinaHolidayCalendar(): Promise<ChinaHolidayCalendar> {
  const response = await fetch(CHINA_HOLIDAY_CALENDAR_URL, {
    headers: { accept: "text/calendar" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > 4 * 1024 * 1024) throw new Error("calendar is too large");
  const calendar = parseChinaHolidayIcs(text);
  if (!calendar.holidays.length && !calendar.workdays.length) throw new Error("calendar has no special days");
  return calendar;
}

/** Fetches Apple's mainland China holiday calendar; true when the statutory dates changed. */
export async function refreshChinaHolidays(root: string): Promise<boolean> {
  const fetched = await fetchChinaHolidayCalendar();
  const merged = mergeChinaHolidayCalendars(CHINA_WORKDAY_CALENDAR_SNAPSHOT, fetched);
  const changed = JSON.stringify(merged) !== JSON.stringify(chinaWorkdayCalendar());
  setChinaWorkdayCalendar(merged);
  const cache: CacheFile = { fetchedAt: Date.now(), calendar: fetched };
  await writeFile(join(root, CACHE_FILE), `${JSON.stringify(cache)}\n`).catch(() => undefined);
  return changed;
}

/** Refreshes on launch and twice a day; caller stops it with the returned function. */
export function startChinaHolidayRefresh(
  root: string,
  onChange: () => void | Promise<void>,
  log: (message: string) => void,
): () => void {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    void refreshChinaHolidays(root)
      .then(async (changed) => {
        if (!changed) return;
        log("china workday calendar updated");
        await onChange();
      })
      .catch((error: unknown) => log(`china workday calendar: ${String(error)}`))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(run, REFRESH_INTERVAL_MS);
  timer.unref?.();
  run();
  return () => clearInterval(timer);
}
