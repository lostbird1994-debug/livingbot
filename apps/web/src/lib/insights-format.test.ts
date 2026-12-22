import { describe, expect, it } from "vitest";
import {
  cacheHitRate,
  changeRatio,
  compositionShares,
  customRangeNotice,
  DAY_MS,
  dayWindow,
  deltaCaption,
  feedbackReasonLabel,
  formatCost,
  formatDayInput,
  formatDelta,
  formatDuration,
  formatExact,
  formatInteger,
  formatPercent,
  formatSampleDuration,
  formatSampleSpeed,
  formatSignedPercent,
  formatSpeed,
  formatSpeedNumber,
  formatTokens,
  outcomeLabel,
  outcomeTone,
  relativeTime,
  resolveInsightsRange,
  skillSourceLabel,
  sourceBucketLabel,
  sourceLabel,
  startOfLocalDay,
  toolCategoryLabel,
  weekdayOf,
} from "./insights-format";

const NOON = new Date(2026, 11, 21, 12, 0, 0).getTime();

describe("insights-format", () => {
  it("anchors quick ranges to local midnight and ends on the next day", () => {
    const today = resolveInsightsRange("today", "", "", NOON);
    expect(formatDayInput(today.from)).toBe("2026-12-21");
    expect(formatDayInput(today.to)).toBe("2026-12-22");

    const week = resolveInsightsRange("7d", "", "", NOON);
    expect(formatDayInput(week.from)).toBe("2026-12-15");
    expect(formatDayInput(week.to)).toBe("2026-12-22");
    expect((week.to - week.from) / DAY_MS).toBe(7);

    const month = resolveInsightsRange("30d", "", "", NOON);
    expect(formatDayInput(month.from)).toBe("2026-11-22");
    expect(formatDayInput(month.to)).toBe("2026-12-22");
    expect((month.to - month.from) / DAY_MS).toBe(30);

    expect(week.from).toBe(startOfLocalDay(week.from));
    expect(today.to - today.from).toBe(DAY_MS);
  });

  it("uses picked calendar days for custom ranges and falls back to 7 days when invalid", () => {
    const custom = resolveInsightsRange("custom", "2026-12-10", "2026-12-12", NOON);
    expect(formatDayInput(custom.from)).toBe("2026-12-10");
    expect(formatDayInput(custom.to)).toBe("2026-12-13");

    const backwards = resolveInsightsRange("custom", "2026-12-12", "2026-12-10", NOON);
    expect(formatDayInput(backwards.from)).toBe("2026-12-15");
    expect(formatDayInput(backwards.to)).toBe("2026-12-22");

    const malformed = resolveInsightsRange("custom", "2026-02-30", "2026-03-01", NOON);
    expect(formatDayInput(malformed.from)).toBe("2026-12-15");
  });

  it("formats durations, percents, integers, tokens and cost", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(-1)).toBe("—");
    expect(formatDuration(420)).toBe("420ms");
    expect(formatDuration(12_340)).toBe("12.3s");
    expect(formatDuration(90_000)).toBe("1分30秒");
    expect(formatDuration(3_720_000)).toBe("1小时2分");
    expect(formatPercent(0.5)).toBe("50%");
    expect(formatPercent(0.917)).toBe("91.7%");
    expect(formatPercent(null)).toBe("—");
    expect(formatInteger(1234)).toBe("1,234");
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(12_345)).toBe("1.2 万");
    expect(formatTokens(120_000_000)).toBe("1.2 亿");
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0 };
    expect(formatCost({ ...tokens, priced: false, cost: 0 })).toBe("—");
    expect(formatCost({ ...tokens, total: 100, calls: 2, priced: false, cost: 0 })).toBe("未计价");
    expect(formatCost({ ...tokens, total: 100, calls: 2, priced: true, cost: 1.5 })).toBe("¥1.50");
  });

  it("requires three samples before showing quantile durations", () => {
    expect(formatSampleDuration(0, null)).toBe("—");
    expect(formatSampleDuration(0, null, "暂无")).toBe("暂无");
    expect(formatSampleDuration(2, 1200)).toBe("样本不足");
    expect(formatSampleDuration(3, 1200)).toBe("1.2s");
  });

  it("computes local day windows and rejects malformed calendar days", () => {
    const window = dayWindow("2026-12-21");
    expect(window).not.toBeNull();
    expect(formatDayInput(window?.from ?? 0)).toBe("2026-12-21");
    expect(formatDayInput(window?.to ?? 0)).toBe("2026-12-22");
    expect(dayWindow("2026-02-30")).toBeNull();
    expect(dayWindow("21-12-2026")).toBeNull();
  });

  it("describes changes against the previous period", () => {
    expect(deltaCaption(120, 100)).toBe("较上期 ↑ 20%");
    expect(deltaCaption(80, 100)).toBe("较上期 ↓ 20%");
    expect(deltaCaption(0, 0)).toBe("较上期持平");
    expect(deltaCaption(5, 0)).toBe("较上期新增");
    expect(deltaCaption(null, 10)).toBe("较上期 —");
    expect(deltaCaption(0.9, 0.8, "ratio")).toBe("较上期 ↑ 10.0pp");
    expect(formatSignedPercent(5, 0)).toBe("新增");
    expect(formatSignedPercent(100, 100)).toBe("持平");
    expect(changeRatio(150, 100)).toBe(0.5);
    expect(changeRatio(10, 0)).toBeNull();
    expect(changeRatio(null, 10)).toBeNull();
  });

  it("labels outcomes and sources", () => {
    expect(outcomeLabel("completed")).toBe("完成");
    expect(outcomeLabel("failed")).toBe("失败");
    expect(outcomeLabel("cancelled")).toBe("已取消");
    expect(outcomeLabel("interrupted")).toBe("中断");
    expect(outcomeLabel("active")).toBe("运行中");
    expect(sourceLabel("chat")).toBe("普通对话");
    expect(sourceLabel("routine")).toBe("例行任务");
    expect(sourceLabel("delegation")).toBe("委派");
    expect(sourceLabel("all")).toBe("全部来源");
    expect(outcomeTone("completed")).toBe("text-success");
    expect(outcomeTone("failed")).toBe("text-destructive");
  });

  it("falls back to 7d and explains custom ranges the API would reject", () => {
    const now = new Date(2026, 11, 21, 12).getTime();
    const fallback = resolveInsightsRange("custom", "2026-12-21", "2030-01-02", now);
    const week = resolveInsightsRange("7d", "", "", now);
    expect(fallback).toEqual(week);
    expect(customRangeNotice("2030-01-01", "2026-12-21")).toContain("不能晚于");
    expect(customRangeNotice("2026-12-21", "2030-01-02")).toContain("最长 366 天");
    expect(customRangeNotice("2026-12-15", "2026-12-21")).toBeNull();
    expect(customRangeNotice("", "")).toBeNull();
  });
});

describe("insights-format v2", () => {
  it("formats exact integers and throughput with a one-decimal floor", () => {
    expect(formatExact(1234567)).toBe("1,234,567");
    expect(formatExact(null)).toBe("—");
    expect(formatSpeedNumber(0)).toBe("—");
    expect(formatSpeedNumber(-5)).toBe("—");
    expect(formatSpeedNumber(12.34)).toBe("12.3");
    expect(formatSpeedNumber(99.96)).toBe("100.0");
    expect(formatSpeedNumber(100.2)).toBe("100");
    expect(formatSpeedNumber(1234.6)).toBe("1,235");
    expect(formatSpeed(42.25)).toBe("42.3 Tok/S");
    expect(formatSpeed(null)).toBe("—");
    expect(formatSampleSpeed(0, null)).toBe("—");
    expect(formatSampleSpeed(0, null, "暂无")).toBe("暂无");
    expect(formatSampleSpeed(2, 40)).toBe("样本不足");
    expect(formatSampleSpeed(3, 40)).toBe("40.0 Tok/S");
  });

  it("grades deltas by direction and higherIsBetter", () => {
    expect(formatDelta(120, 100, { higherIsBetter: true })).toEqual({
      text: "较上期 ↑ 20%",
      direction: "up",
      tone: "good",
    });
    expect(formatDelta(80, 100, { higherIsBetter: true })).toEqual({
      text: "较上期 ↓ 20%",
      direction: "down",
      tone: "bad",
    });
    expect(formatDelta(120, 100, { higherIsBetter: false })?.tone).toBe("bad");
    expect(formatDelta(80, 100, { higherIsBetter: false })?.tone).toBe("good");
    expect(formatDelta(120, 100)?.tone).toBe("neutral");
    expect(formatDelta(100, 100)).toEqual({
      text: "较上期持平",
      direction: "flat",
      tone: "neutral",
    });
    expect(formatDelta(100.3, 100)).toEqual({
      text: "较上期持平",
      direction: "flat",
      tone: "neutral",
    });
    expect(formatDelta(5, 0)).toEqual({ text: "较上期新增", direction: "up", tone: "neutral" });
    expect(formatDelta(0, 0)).toEqual({ text: "较上期持平", direction: "flat", tone: "neutral" });
    expect(formatDelta(null, 10)).toBeNull();
    expect(formatDelta(10, null)).toBeNull();
    expect(formatDelta(0.9, 0.8, { unit: "ratio", higherIsBetter: true })).toEqual({
      text: "较上期 ↑ 10.0pp",
      direction: "up",
      tone: "good",
    });
    expect(formatDelta(0.8, 0.8, { unit: "ratio" })).toEqual({
      text: "较上期持平",
      direction: "flat",
      tone: "neutral",
    });
  });

  it("renders relative times and weekdays", () => {
    const now = new Date(2026, 11, 21, 12, 0, 0).getTime();
    expect(relativeTime(null, now)).toBe("—");
    expect(relativeTime(now - 20_000, now)).toBe("刚刚");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5 分钟前");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 小时前");
    expect(relativeTime(now - 4 * 86_400_000, now)).toBe("4 天前");
    expect(relativeTime(now - 40 * 86_400_000, now)).toMatch(/^\d{2}-\d{2}$/);
    expect(weekdayOf("2026-12-21")).toBe("周一");
    expect(weekdayOf("2026-12-27")).toBe("周日");
    expect(weekdayOf("bad")).toBe("");
  });

  it("maps board labels and token composition", () => {
    expect(sourceBucketLabel("chat")).toBe("普通对话");
    expect(sourceBucketLabel("other")).toBe("其他内核调用");
    expect(sourceBucketLabel("unassigned")).toBe("未归属 Bot");
    expect(sourceBucketLabel("all")).toBe("全部来源");
    expect(toolCategoryLabel("builtin")).toBe("内置工具");
    expect(toolCategoryLabel("connector")).toBe("应用连接");
    expect(toolCategoryLabel("skill")).toBe("技能");
    expect(toolCategoryLabel("action")).toBe("LivingBot 动作");
    expect(skillSourceLabel("openclaw-bundled")).toBe("系统内置");
    expect(skillSourceLabel("openclaw-workspace")).toBe("工作区");
    expect(skillSourceLabel("")).toBe("未知来源");
    expect(feedbackReasonLabel("too_slow")).toBe("速度太慢");
    expect(feedbackReasonLabel("forgot")).toBe("忘记之前说过的话");
    expect(feedbackReasonLabel("code_error")).toBe("代码有错误");
    expect(feedbackReasonLabel("unknown_code")).toBe("unknown_code");
    const shares = compositionShares(25, 50, 25);
    expect(shares.input).toBeCloseTo(0.25);
    expect(shares.cacheRead).toBeCloseTo(0.5);
    expect(shares.output).toBeCloseTo(0.25);
    expect(compositionShares(0, 0, 0)).toEqual({ input: 0, cacheRead: 0, output: 0 });
    expect(cacheHitRate(25, 75)).toBeCloseTo(0.75);
    expect(cacheHitRate(0, 0)).toBeNull();
  });
});
