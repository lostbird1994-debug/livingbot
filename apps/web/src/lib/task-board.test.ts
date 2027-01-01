import type { RoutineOverviewEntry, RunActivityRow, RunUsage } from "@livingbot/contracts";
import { ENGLISH_CRON_LABELS, formatCron } from "@livingbot/core";
import { describe, expect, it } from "vitest";
import {
  formatClock,
  formatClockSeconds,
  formatDuration,
  formatElapsed,
  formatMoment,
  formatTokens,
  groupRoutinesByNextRun,
  groupRunsByDay,
  isActiveRun,
  outcomeDuration,
  runBoardStatus,
  runDayKey,
  runDayLabel,
  runDurationText,
  runElapsedMs,
  runEndClock,
  runTimeHint,
  scheduleText,
} from "./task-board";

function iso(...parts: [number, number, number, number, number]): string {
  return new Date(...parts).toISOString();
}

function usage(total: number, overrides: Partial<RunUsage> = {}): RunUsage {
  return {
    input: total,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    total,
    calls: 1,
    toolCalls: 0,
    ...overrides,
  };
}

function run(overrides: Partial<RunActivityRow> = {}): RunActivityRow {
  return {
    runId: "run_1",
    botId: "bot_1",
    botName: "Atlas",
    groupId: null,
    groupName: null,
    threadId: "thread_1",
    status: "completed",
    trigger: "user",
    notificationsEnabled: true,
    promptSnippet: "整理月报",
    agentMessage: null,
    updatedAt: iso(2026, 2, 15, 10, 5),
    startedAt: iso(2026, 2, 15, 10, 0),
    completedAt: iso(2026, 2, 15, 10, 2),
    ...overrides,
  };
}

describe("runBoardStatus", () => {
  it("maps running states to the working bucket", () => {
    for (const status of ["queued", "leased", "running"] as const) {
      const result = runBoardStatus(status);
      expect(result.bucket).toBe("running");
      expect(result.tone).toBe("text-status-working");
      expect(result.bar).toBe("bg-status-working");
      expect(isActiveRun(status)).toBe(true);
    }
    expect(runBoardStatus("queued").label).toBe("排队中");
    expect(runBoardStatus("running").label).toBe("运行中");
  });

  it("puts input and takeover waits together", () => {
    for (const status of ["waiting_input", "waiting_takeover"] as const) {
      const result = runBoardStatus(status);
      expect(result.bucket).toBe("waiting");
      expect(result.label).toBe("等待你处理");
      expect(result.tone).toBe("text-warning");
      expect(isActiveRun(status)).toBe(false);
    }
  });

  it("labels failures, completions and cancellations", () => {
    expect(runBoardStatus("failed")).toMatchObject({
      bucket: "failed",
      label: "失败",
      tone: "text-destructive",
      bar: "bg-destructive",
    });
    expect(runBoardStatus("completed")).toMatchObject({
      bucket: "done",
      label: "完成",
      tone: "text-success",
      bar: "bg-success",
    });
    expect(runBoardStatus("cancelled")).toMatchObject({
      bucket: "done",
      label: "已取消",
      tone: "text-muted-foreground",
      bar: "bg-border",
    });
  });
});

describe("formatters", () => {
  it("formats elapsed and total durations", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(65_000)).toBe("1:05");
    expect(formatElapsed(3_725_000)).toBe("1:02:05");
    expect(formatElapsed(-500)).toBe("0:00");
    expect(formatDuration(38_000)).toBe("38s");
    expect(formatDuration(125_000)).toBe("2m05s");
    expect(formatDuration(3_720_000)).toBe("1h02m");
    expect(formatDuration(-1)).toBe("0s");
  });

  it("formats token counts compactly", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(Number.NaN)).toBe("0");
    expect(formatTokens(540)).toBe("540");
    expect(formatTokens(12_400)).toBe("12.4k");
    expect(formatTokens(12_000)).toBe("12k");
    expect(formatTokens(1_200_000)).toBe("1.2M");
    expect(formatTokens(2_000_000)).toBe("2M");
  });

  it("formats local clock times and rejects empty input", () => {
    expect(formatClock(new Date(2026, 2, 15, 9, 7).getTime())).toBe("09:07");
    expect(formatClock(new Date(2026, 2, 15, 18, 30).toISOString())).toBe("18:30");
    expect(formatClock(undefined)).toBe("");
    expect(formatClock("not-a-date")).toBe("");
  });

  it("formats local clock times with seconds for the refresh stamp", () => {
    expect(formatClockSeconds(new Date(2026, 2, 15, 9, 7, 4).getTime())).toBe("09:07:04");
    expect(formatClockSeconds(null)).toBe("");
    expect(formatClockSeconds(Number.NaN)).toBe("");
  });

  it("formats moments relative to today", () => {
    const now = new Date(2026, 2, 15, 12, 0);
    expect(formatMoment(new Date(2026, 2, 15, 9, 30).getTime(), now)).toBe("今天 09:30");
    expect(formatMoment(new Date(2026, 2, 14, 9, 30).getTime(), now)).toBe("昨天 09:30");
    expect(formatMoment(new Date(2026, 2, 16, 9, 30).getTime(), now)).toBe("明天 09:30");
    expect(formatMoment(new Date(2026, 2, 8, 9, 30).getTime(), now)).toBe("3月8日 09:30");
    expect(formatMoment(new Date(2025, 11, 31, 23, 59).getTime(), now)).toBe(
      "2025年12月31日 23:59",
    );
    expect(formatMoment(null, now)).toBe("");
    expect(formatMoment(Number.NaN, now)).toBe("");
  });
});

describe("runEndClock", () => {
  it("shows only the finishing time for a finished run", () => {
    expect(runEndClock(run())).toBe("10:02");
    expect(runEndClock(run({ status: "failed", completedAt: iso(2026, 2, 15, 10, 7) }))).toBe("10:07");
    expect(runEndClock(run({ status: "cancelled", completedAt: iso(2026, 2, 15, 10, 9) }))).toBe("10:09");
  });

  it("falls back to the start time while a run is still going", () => {
    expect(runEndClock(run({ status: "running", completedAt: null }))).toBe("10:00");
    expect(runEndClock(run({ status: "queued", startedAt: null, completedAt: null }))).toBe("");
  });
});

describe("runDurationText", () => {
  it("summarises how long a finished run took", () => {
    expect(runDurationText(run())).toBe("2m00s");
    expect(
      runDurationText(
        run({
          status: "failed",
          startedAt: iso(2026, 2, 15, 10, 0),
          completedAt: new Date(2026, 2, 15, 10, 0, 38).toISOString(),
        }),
      ),
    ).toBe("38s");
  });

  it("stays empty while the run is active or its bounds are missing", () => {
    expect(runDurationText(run({ status: "running", completedAt: null }))).toBe("");
    expect(runDurationText(run({ completedAt: null }))).toBe("");
    expect(runDurationText(run({ startedAt: null, completedAt: null }))).toBe("");
    expect(runDurationText(run({ completedAt: iso(2026, 2, 15, 9, 59) }))).toBe("");
  });
});

describe("runTimeHint", () => {
  it("explains the run span and the token breakdown including cache reads", () => {
    const usageWithCache: RunUsage = {
      input: 5013,
      output: 110,
      cacheRead: 402_176,
      cacheWrite: 0,
      reasoning: 24,
      total: 407_299,
      calls: 4,
      toolCalls: 2,
    };
    const hint = runTimeHint(run({ usage: usageWithCache }));
    expect(hint).toContain("10:00 开始 · 10:02 结束 · 用时 2m00s");
    expect(hint).toContain("输入 5k + 缓存读取 402.2k + 输出 110 = 合计 407.3k tok");
  });

  it("mentions cache writes and leaves out zero cache buckets", () => {
    const hint = runTimeHint(
      run({
        usage: usage(5000, { input: 4000, output: 1000, cacheWrite: 2500, cacheRead: 0 }),
      }),
    );
    expect(hint).toContain("输入 4k + 缓存写入 2.5k + 输出 1k = 合计 5k tok");
    expect(hint).not.toContain("缓存读取");
    expect(runTimeHint(run({ status: "running", completedAt: null, usage: usage(800) }))).toContain(
      "10:00 开始，进行中",
    );
    expect(runTimeHint(run({ status: "queued", startedAt: null, completedAt: null }))).toBe("");
  });
});

describe("day grouping", () => {
  it("keys and labels days in local time", () => {
    const now = new Date(2026, 2, 15, 12, 0);
    expect(runDayKey(new Date(2026, 2, 15, 0, 1).toISOString())).toBe("2026-03-15");
    expect(runDayLabel("2026-03-15", now)).toBe("今天");
    expect(runDayLabel("2026-03-14", now)).toBe("昨天");
    expect(runDayLabel("2026-03-08", now)).toBe("3月8日");
    expect(runDayLabel("2025-12-31", now)).toBe("2025年12月31日");
  });

  it("groups newest day first and puts active or waiting runs on top", () => {
    const now = new Date(2026, 2, 15, 12, 0);
    const runs = [
      run({
        runId: "old",
        startedAt: iso(2026, 2, 14, 9, 0),
        completedAt: iso(2026, 2, 14, 9, 1),
        updatedAt: iso(2026, 2, 14, 9, 1),
      }),
      run({
        runId: "done-late",
        startedAt: iso(2026, 2, 15, 10, 30),
        completedAt: iso(2026, 2, 15, 10, 31),
        updatedAt: iso(2026, 2, 15, 10, 31),
      }),
      run({
        runId: "done-early",
        startedAt: iso(2026, 2, 15, 9, 0),
        completedAt: iso(2026, 2, 15, 9, 1),
        updatedAt: iso(2026, 2, 15, 9, 1),
      }),
      run({
        runId: "running",
        status: "running",
        startedAt: iso(2026, 2, 15, 8, 0),
        completedAt: null,
        updatedAt: iso(2026, 2, 15, 8, 0),
      }),
      run({
        runId: "waiting",
        status: "waiting_input",
        startedAt: iso(2026, 2, 15, 7, 0),
        completedAt: null,
        updatedAt: iso(2026, 2, 15, 7, 0),
      }),
    ];
    const groups = groupRunsByDay(runs, now);
    expect(groups.map((group) => group.label)).toEqual(["今天", "昨天"]);
    expect(groups[0]?.runs.map((entry) => entry.runId)).toEqual([
      "running",
      "waiting",
      "done-late",
      "done-early",
    ]);
    expect(groups[1]?.runs.map((entry) => entry.runId)).toEqual(["old"]);
  });

  it("measures elapsed time from the start", () => {
    const startedAt = iso(2026, 2, 15, 10, 0);
    expect(runElapsedMs({ startedAt }, Date.parse(startedAt) + 65_000)).toBe(65_000);
    expect(runElapsedMs({ startedAt }, Date.parse(startedAt) - 5000)).toBe(0);
    expect(runElapsedMs({ startedAt: null }, Date.now())).toBeNull();
  });
});

describe("routine schedules", () => {
  it("describes cron, one-shot, interval and idle schedules", () => {
    const now = new Date(2026, 2, 15, 12, 0);
    expect(
      scheduleText({ kind: "cron", expr: "*/5 * * * *", tz: "UTC" }, ENGLISH_CRON_LABELS, now),
    ).toBe(formatCron("*/5 * * * *", ENGLISH_CRON_LABELS));
    expect(
      scheduleText({ kind: "at", at: new Date(2026, 2, 16, 9, 0).toISOString() }, ENGLISH_CRON_LABELS, now),
    ).toBe("单次 · 明天 09:00");
    expect(scheduleText({ kind: "at", at: "bad" }, ENGLISH_CRON_LABELS, now)).toBe("单次");
    expect(scheduleText({ kind: "every", everyMs: 30_000 }, ENGLISH_CRON_LABELS, now)).toBe(
      "每 30 秒",
    );
    expect(scheduleText({ kind: "every", everyMs: 15 * 60_000 }, ENGLISH_CRON_LABELS, now)).toBe(
      "每 15 分钟",
    );
    expect(scheduleText({ kind: "every", everyMs: 2 * 3_600_000 }, ENGLISH_CRON_LABELS, now)).toBe(
      "每 2 小时",
    );
    expect(scheduleText({ kind: "every", everyMs: 24 * 3_600_000 }, ENGLISH_CRON_LABELS, now)).toBe(
      "每 1 天",
    );
    expect(
      scheduleText(
        { kind: "idle", idleThresholdMinutes: 15, minGapHours: 4 },
        ENGLISH_CRON_LABELS,
        now,
      ),
    ).toBe("空闲 15 分钟后 · 间隔至少 4 小时");
  });

  it("formats outcome durations and refuses impossible ranges", () => {
    expect(outcomeDuration(1_000, 39_000)).toBe("38s");
    expect(outcomeDuration(0, 125_000)).toBe("2m05s");
    expect(outcomeDuration(1_000, 1_000)).toBe("0s");
    expect(outcomeDuration(null, 39_000)).toBe("");
    expect(outcomeDuration(1_000, null)).toBe("");
    expect(outcomeDuration(39_000, 1_000)).toBe("");
    expect(outcomeDuration(Number.NaN, 1_000)).toBe("");
  });
});

function routine(overrides: Partial<RoutineOverviewEntry> = {}): RoutineOverviewEntry {
  return {
    id: "routine_1",
    kind: "routine",
    botId: "bot_1",
    botName: "Atlas",
    name: "早报",
    source: "user",
    builtinKind: null,
    enabled: true,
    running: false,
    toggleable: true,
    schedule: { kind: "cron", expr: "0 9 * * *", tz: "Asia/Shanghai" },
    nextRunAt: new Date(2026, 2, 16, 9, 0).getTime(),
    lastRunAt: null,
    last: null,
    disabledReason: null,
    ...overrides,
  };
}

describe("routine timeline", () => {
  it("groups enabled routines by next run day, earliest first", () => {
    const now = new Date(2026, 2, 15, 12, 0);
    const result = groupRoutinesByNextRun(
      [
        routine({
          id: "tomorrow-late",
          name: "晚报",
          nextRunAt: new Date(2026, 2, 16, 18, 0).getTime(),
        }),
        routine({
          id: "today-late",
          name: "午间整理",
          nextRunAt: new Date(2026, 2, 15, 15, 0).getTime(),
        }),
        routine({
          id: "tomorrow-early",
          name: "早报",
          nextRunAt: new Date(2026, 2, 16, 9, 0).getTime(),
        }),
        routine({
          id: "today-early",
          name: "晨间复盘",
          nextRunAt: new Date(2026, 2, 15, 13, 0).getTime(),
        }),
      ],
      now,
    );
    expect(result.unscheduled).toEqual([]);
    expect(result.scheduled.map((group) => group.label)).toEqual(["今天", "3月16日"]);
    expect(result.scheduled[0]?.entries.map((entry) => entry.id)).toEqual([
      "today-early",
      "today-late",
    ]);
    expect(result.scheduled[1]?.entries.map((entry) => entry.id)).toEqual([
      "tomorrow-early",
      "tomorrow-late",
    ]);
  });

  it("sorts same-minute routines by bot then name", () => {
    const now = new Date(2026, 2, 15, 12, 0);
    const at = new Date(2026, 2, 16, 9, 0).getTime();
    const result = groupRoutinesByNextRun(
      [
        routine({ id: "z-bot", botName: "Zed", name: "A", nextRunAt: at }),
        routine({ id: "a-bot", botName: "Atlas", name: "B", nextRunAt: at }),
        routine({ id: "a-bot-a", botName: "Atlas", name: "A", nextRunAt: at }),
      ],
      now,
    );
    expect(result.scheduled[0]?.entries.map((entry) => entry.id)).toEqual([
      "a-bot-a",
      "a-bot",
      "z-bot",
    ]);
  });

  it("puts idle reviews and disabled routines outside the timeline, running first", () => {
    const now = new Date(2026, 2, 15, 12, 0);
    const result = groupRoutinesByNextRun(
      [
        routine({ id: "paused", enabled: false, nextRunAt: null }),
        routine({
          id: "idle-review",
          kind: "idle-review",
          name: "空闲复盘",
          enabled: true,
          running: true,
          schedule: { kind: "idle", idleThresholdMinutes: 15, minGapHours: 4 },
          nextRunAt: null,
        }),
        routine({
          id: "paused-earlier",
          botName: "Aster",
          enabled: false,
          nextRunAt: new Date(2026, 2, 16, 9, 0).getTime(),
        }),
      ],
      now,
    );
    expect(result.scheduled).toEqual([]);
    expect(result.unscheduled.map((entry) => entry.id)).toEqual([
      "idle-review",
      "paused-earlier",
      "paused",
    ]);
  });
});
