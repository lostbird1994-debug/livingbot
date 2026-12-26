import { ArrowDown, ArrowUp, ChevronRight, ThumbsDown, ThumbsUp } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type {
  InsightsBreakdownRow,
  InsightsFeedback,
  InsightsMetrics,
  InsightsPoint,
  InsightsRunRow,
  InsightsToolRow,
} from "../../../../../packages/workbench/src/contracts";
import {
  changeRatio,
  feedbackReasonLabel,
  formatCost,
  formatDateTime,
  formatDuration,
  formatInteger,
  formatPercent,
  formatSampleDuration,
  formatSignedPercent,
  formatTokens,
  MIN_SAMPLES,
  outcomeLabel,
  outcomeTone,
  shortDay,
  sourceLabel,
} from "../../lib/insights-format";
import { StackedRunChart, type StackKey, TrendLineChart, type TrendMetricKey } from "./charts";
import { readableError } from "../../lib/readable-error";

export function SectionCard({
  title,
  action,
  children,
  className = "",
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-xl border border-border bg-card p-4 ${className}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const TREND_METRICS: { key: TrendMetricKey; label: string }[] = [
  { key: "durationP50Ms", label: "典型耗时 P50" },
  { key: "durationP90Ms", label: "偏慢耗时 P90" },
  { key: "firstResponseP50Ms", label: "首响时间" },
  { key: "queueP50Ms", label: "排队等待" },
  { key: "toolCalls", label: "工具调用" },
];

export function TrendSection({
  series,
  previousSeries,
  compare,
  selectedDay,
  onSelectDay,
}: {
  series: InsightsPoint[];
  previousSeries: InsightsPoint[];
  compare: boolean;
  selectedDay: string | null;
  onSelectDay: (day: string | null) => void;
}) {
  const [hidden, setHidden] = useState<Set<StackKey>>(new Set());
  const [metric, setMetric] = useState<TrendMetricKey>("durationP50Ms");
  const metricLabel = TREND_METRICS.find((entry) => entry.key === metric)?.label ?? "";
  const toggle = (key: StackKey) =>
    setHidden((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <SectionCard title="运行与结果趋势">
        <StackedRunChart
          points={series}
          selectedDay={selectedDay}
          hidden={hidden}
          onToggle={toggle}
          onSelectDay={onSelectDay}
          label="每日运行与结果堆叠柱状图"
        />
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer select-none text-muted-foreground">
            查看每日数据
          </summary>
          <table className="mt-2 w-full table-fixed text-left text-[11px]">
            <thead>
              <tr className="text-muted-foreground">
                <th className="w-[52px] font-normal">日期</th>
                <th className="font-normal">运行</th>
                <th className="font-normal">完成</th>
                <th className="font-normal">失败</th>
                <th className="font-normal">取消/中断</th>
                <th className="font-normal">P50</th>
                <th className="font-normal">首响</th>
              </tr>
            </thead>
            <tbody>
              {series.map((point) => {
                const terminal =
                  point.completed + point.failed + point.cancelled + point.interrupted;
                return (
                  <tr key={point.day} className="border-t border-border/60">
                    <td className="py-1">{shortDay(point.day)}</td>
                    <td className="py-1 tabular-nums">{point.runs}</td>
                    <td className="py-1 tabular-nums">{point.completed}</td>
                    <td className="py-1 tabular-nums">{point.failed}</td>
                    <td className="py-1 tabular-nums">{point.cancelled + point.interrupted}</td>
                    <td className="py-1 tabular-nums">
                      {formatSampleDuration(terminal, point.durationP50Ms)}
                    </td>
                    <td className="py-1 tabular-nums">
                      {formatSampleDuration(point.runs, point.firstResponseP50Ms)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </details>
      </SectionCard>
      <SectionCard
        title="效率趋势"
        action={
          <fieldset aria-label="效率指标" className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
            {TREND_METRICS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                aria-pressed={metric === entry.key}
                onClick={() => setMetric(entry.key)}
                className={`rounded-full border px-2 py-0.5 text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  metric === entry.key
                    ? "border-foreground/30 bg-accent text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {entry.label}
              </button>
            ))}
          </fieldset>
        }
      >
        <TrendLineChart
          points={series}
          previous={previousSeries}
          metric={metric}
          compare={compare}
          label={`每日${metricLabel}折线图`}
        />
      </SectionCard>
    </div>
  );
}

type SortKey = "runs" | "failed" | "durationChange" | "successRate" | "durationP50";
type SortState = { key: SortKey; dir: "asc" | "desc" };

function durationChangeText(row: InsightsBreakdownRow): string {
  if (row.metrics.durationSamples < MIN_SAMPLES) return "—";
  if (!row.previous || row.previous.runs === 0) return "—";
  return formatSignedPercent(row.metrics.durationP50Ms, row.previous.durationP50Ms);
}

function sortValue(row: InsightsBreakdownRow, key: SortKey): number | null {
  if (key === "runs") return row.metrics.runs;
  if (key === "failed") return row.metrics.failed;
  if (key === "successRate") return row.metrics.successRate;
  if (key === "durationP50")
    return row.metrics.durationSamples >= MIN_SAMPLES ? (row.metrics.durationP50Ms ?? null) : null;
  return changeRatio(
    row.metrics.durationSamples >= MIN_SAMPLES ? row.metrics.durationP50Ms : null,
    row.previous && row.previous.runs >= MIN_SAMPLES ? row.previous.durationP50Ms : null,
  );
}

export function BreakdownTable({
  rows,
  onOpen,
  emptyText = "所选区间没有运行记录",
}: {
  rows: InsightsBreakdownRow[];
  onOpen: (row: InsightsBreakdownRow) => void;
  emptyText?: string;
}) {
  const [sort, setSort] = useState<SortState>({ key: "runs", dir: "desc" });
  const sorted = useMemo(() => {
    const sortedRows = [...rows].sort((a, b) => {
      const av = sortValue(a, sort.key);
      const bv = sortValue(b, sort.key);
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av === bv) return b.metrics.runs - a.metrics.runs || a.name.localeCompare(b.name);
      return sort.dir === "desc" ? bv - av : av - bv;
    });
    return sortedRows;
  }, [rows, sort]);

  function toggleSort(key: SortKey) {
    setSort((previous) =>
      previous.key === key
        ? { key, dir: previous.dir === "desc" ? "asc" : "desc" }
        : { key, dir: "desc" },
    );
  }

  if (!rows.length) {
    return <p className="py-4 text-sm text-muted-foreground">{emptyText}</p>;
  }

  const sortHeader = (label: string, key: SortKey) => {
    const active = sort.key === key;
    return (
      <th
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
        className="py-2 pe-3 text-end font-normal"
      >
        <button
          type="button"
          onClick={() => toggleSort(key)}
          className={`inline-flex items-center gap-0.5 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            active ? "text-foreground" : ""
          }`}
        >
          {label}
          {active ? (
            sort.dir === "asc" ? (
              <ArrowUp className="size-3" aria-hidden />
            ) : (
              <ArrowDown className="size-3" aria-hidden />
            )
          ) : null}
        </button>
      </th>
    );
  };

  return (
    <>
      <table className="hidden w-full text-sm md:table">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            <th className="py-2 pe-3 font-normal">Bot / 任务</th>
            <th className="py-2 pe-3 font-normal">类型</th>
            {sortHeader("运行次数", "runs")}
            {sortHeader("成功率", "successRate")}
            {sortHeader("典型耗时 P50", "durationP50")}
            <th className="py-2 pe-3 text-end font-normal">偏慢耗时 P90</th>
            <th className="py-2 pe-3 text-end font-normal">首响 P50</th>
            <th className="py-2 pe-3 text-end font-normal">工具调用</th>
            {sortHeader("失败", "failed")}
            {sortHeader("耗时变化", "durationChange")}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sorted.map((row) => (
            <tr
              key={`${row.kind}:${row.id}`}
              onClick={() => onOpen(row)}
              className="cursor-pointer hover:bg-accent/40"
            >
              <td className="py-2.5 pe-3">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpen(row);
                  }}
                  className="max-w-[220px] truncate text-left font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {row.name}
                </button>
                {row.kind === "routine" ? (
                  <span className="block max-w-[220px] truncate text-[11px] text-muted-foreground">
                    {row.botName}
                  </span>
                ) : null}
              </td>
              <td className="py-2.5 pe-3 text-xs text-muted-foreground">
                {row.type === "routine" ? "例行任务" : "普通对话"}
              </td>
              <td className="py-2.5 pe-3 text-end tabular-nums">
                {formatInteger(row.metrics.runs)}
              </td>
              <td className="py-2.5 pe-3 text-end tabular-nums">
                {formatPercent(row.metrics.successRate)}
              </td>
              <td className="py-2.5 pe-3 text-end tabular-nums">
                {formatSampleDuration(row.metrics.durationSamples, row.metrics.durationP50Ms)}
              </td>
              <td className="py-2.5 pe-3 text-end tabular-nums">
                {formatSampleDuration(row.metrics.durationSamples, row.metrics.durationP90Ms)}
              </td>
              <td className="py-2.5 pe-3 text-end tabular-nums">
                {formatSampleDuration(
                  row.metrics.firstResponseSamples,
                  row.metrics.firstResponseP50Ms,
                )}
              </td>
              <td className="py-2.5 pe-3 text-end tabular-nums">
                {formatInteger(row.metrics.toolCalls)}
              </td>
              <td
                className={`py-2.5 pe-3 text-end tabular-nums ${
                  row.metrics.failed > 0 ? "text-destructive" : ""
                }`}
              >
                {row.metrics.failed}
              </td>
              <td className="py-2.5 text-end tabular-nums">{durationChangeText(row)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="space-y-2 md:hidden">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>共 {rows.length} 项</span>
          <select
            aria-label="排序方式"
            value={sort.key}
            onChange={(event) => setSort({ key: event.target.value as SortKey, dir: "desc" })}
            className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
          >
            <option value="runs">按运行次数</option>
            <option value="failed">按失败数</option>
            <option value="durationChange">按耗时变化</option>
            <option value="successRate">按成功率</option>
            <option value="durationP50">按典型耗时</option>
          </select>
        </div>
        {sorted.map((row) => (
          <details
            key={`${row.kind}:${row.id}`}
            className="rounded-xl border border-border px-3 py-2"
          >
            <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate font-medium">{row.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {row.type === "routine" ? "例行任务" : "普通对话"} · {row.metrics.runs} 次
              </span>
            </summary>
            {row.kind === "routine" ? (
              <p className="mt-1 text-[11px] text-muted-foreground">所属 Bot：{row.botName}</p>
            ) : null}
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
              {[
                ["成功率", formatPercent(row.metrics.successRate)],
                [
                  "典型耗时 P50",
                  formatSampleDuration(row.metrics.durationSamples, row.metrics.durationP50Ms),
                ],
                [
                  "偏慢耗时 P90",
                  formatSampleDuration(row.metrics.durationSamples, row.metrics.durationP90Ms),
                ],
                [
                  "首响 P50",
                  formatSampleDuration(
                    row.metrics.firstResponseSamples,
                    row.metrics.firstResponseP50Ms,
                  ),
                ],
                ["工具调用", formatInteger(row.metrics.toolCalls)],
                ["失败", formatInteger(row.metrics.failed)],
                ["耗时变化", durationChangeText(row)],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            <button
              type="button"
              onClick={() => onOpen(row)}
              className="mt-2.5 text-xs underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              查看详情
            </button>
          </details>
        ))}
      </div>
    </>
  );
}

export function runHref(run: InsightsRunRow): string {
  return `/app/${run.botId}?m=${encodeURIComponent(`engine:${run.runId}`)}`;
}

export function RunList({
  runs,
  emptyText,
  showError = true,
}: {
  runs: InsightsRunRow[];
  emptyText: string;
  showError?: boolean;
}) {
  if (!runs.length) {
    return <p className="py-4 text-sm text-muted-foreground">{emptyText}</p>;
  }
  return (
    <ul className="divide-y divide-border">
      {runs.map((run) => (
        <li key={run.runId}>
          <Link
            to={runHref(run)}
            className="flex flex-wrap items-start gap-x-3 gap-y-1 rounded-lg px-1 py-2.5 text-sm hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-nowrap"
          >
            <span className={`mt-0.5 w-12 shrink-0 text-xs ${outcomeTone(run.outcome)}`}>
              {outcomeLabel(run.outcome)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{run.title}</span>
              <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                {run.routineName ? `${run.routineName} · ${run.botName}` : run.botName} ·{" "}
                {sourceLabel(run.source)} · {formatDateTime(run.createdAt)}
              </span>
              {showError && run.error ? (
                <span className="mt-0.5 line-clamp-2 block break-words text-[11px] text-destructive">
                  {readableError(run.error)}
                </span>
              ) : null}
            </span>
            <span className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
              <span>{formatDuration(run.durationMs)}</span>
              {run.toolCalls > 0 ? <span>工具 {run.toolCalls}</span> : null}
              <ChevronRight className="size-3.5" aria-hidden />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function ToolTable({ tools }: { tools: InsightsToolRow[] }) {
  const [sortBy, setSortBy] = useState<"calls" | "failed">("calls");
  const sorted = useMemo(
    () =>
      [...tools].sort((a, b) =>
        sortBy === "calls"
          ? b.calls - a.calls || a.name.localeCompare(b.name)
          : b.failed - a.failed || b.calls - a.calls || a.name.localeCompare(b.name),
      ),
    [tools, sortBy],
  );
  if (!tools.length) {
    return <p className="py-4 text-sm text-muted-foreground">所选区间没有工具调用记录</p>;
  }
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-border text-left text-xs text-muted-foreground">
          <th className="py-1.5 font-normal">工具</th>
          <th className="py-1.5 text-end font-normal">
            <button
              type="button"
              aria-pressed={sortBy === "calls"}
              onClick={() => setSortBy("calls")}
              className="rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              次数{sortBy === "calls" ? " ↓" : ""}
            </button>
          </th>
          <th className="py-1.5 ps-3 font-normal">占比</th>
          <th className="py-1.5 text-end font-normal">
            <button
              type="button"
              aria-pressed={sortBy === "failed"}
              onClick={() => setSortBy("failed")}
              className="rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              失败{sortBy === "failed" ? " ↓" : ""}
            </button>
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {sorted.map((tool) => (
          <tr key={tool.name}>
            <td className="max-w-[160px] truncate py-2 pe-2" title={tool.name}>
              {tool.name}
            </td>
            <td className="py-2 text-end tabular-nums">{formatInteger(tool.calls)}</td>
            <td className="py-2 ps-3">
              <div className="flex items-center gap-1.5">
                <span className="h-1.5 w-10 overflow-hidden rounded-full bg-border">
                  <span
                    className="block h-full rounded-full bg-foreground/60"
                    style={{ width: `${Math.min(100, Math.max(0, tool.share * 100))}%` }}
                  />
                </span>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {formatPercent(tool.share)}
                </span>
              </div>
            </td>
            <td
              className={`py-2 text-end tabular-nums ${tool.failed > 0 ? "text-destructive" : ""}`}
            >
              {formatInteger(tool.failed)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function FeedbackPanel({ feedback }: { feedback: InsightsFeedback }) {
  const total = feedback.up + feedback.down;
  return (
    <div className="space-y-3">
      {total === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">暂无反馈记录</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className="inline-flex items-center gap-1 text-success">
              <ThumbsUp className="size-4" aria-hidden />赞 {feedback.up}
            </span>
            <span className="inline-flex items-center gap-1 text-destructive">
              <ThumbsDown className="size-4" aria-hidden />踩 {feedback.down}
            </span>
            {total < MIN_SAMPLES ? (
              <span className="text-xs text-muted-foreground">反馈样本较少，仅供参考</span>
            ) : null}
          </div>
          <ul className="divide-y divide-border">
            {feedback.recent.map((entry, index) => (
              <li key={`${entry.createdAt}:${index}`} className="py-2 text-sm">
                <div className="flex items-center gap-2">
                  {entry.sentiment === "up" ? (
                    <ThumbsUp className="size-3.5 shrink-0 text-success" aria-hidden />
                  ) : (
                    <ThumbsDown className="size-3.5 shrink-0 text-destructive" aria-hidden />
                  )}
                  <span className="text-xs font-medium">
                    {entry.sentiment === "up" ? "赞" : "踩"}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {entry.botName ? `${entry.botName} · ` : ""}
                    {formatDateTime(entry.createdAt)}
                  </span>
                </div>
                {entry.reasons.length > 0 ? (
                  <p className="mt-1 break-words text-xs text-muted-foreground">
                    {entry.reasons.map(feedbackReasonLabel).join("、")}
                  </p>
                ) : null}
                {entry.note ? <p className="mt-1 break-words text-xs">{entry.note}</p> : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm tabular-nums">{value}</dd>
      {sub ? <dd className="text-[11px] text-muted-foreground">{sub}</dd> : null}
    </div>
  );
}

export function ModelUsageBody({ metrics }: { metrics: InsightsMetrics }) {
  const model = metrics.model;
  const tokens = metrics.tokens;
  const failureRate = model.calls > 0 ? model.failed / model.calls : null;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      <Stat label="模型调用" value={formatInteger(model.calls)} />
      <Stat
        label="调用失败率"
        value={failureRate === null ? "—" : formatPercent(failureRate)}
        {...(model.failed > 0 ? { sub: `失败 ${model.failed} 次` } : {})}
      />
      <Stat
        label="单次耗时 P50"
        value={model.calls > 0 ? formatDuration(model.durationP50Ms) : "—"}
      />
      <Stat label="首字节 P50" value={model.calls > 0 ? formatDuration(model.ttfbP50Ms) : "—"} />
      <Stat
        label="输入 / 输出 token"
        value={`${formatTokens(tokens.input)} / ${formatTokens(tokens.output)}`}
      />
      <Stat
        label="缓存读 + 写 / 费用"
        value={`${formatTokens(tokens.cacheRead)} + ${formatTokens(tokens.cacheWrite)} · ${formatCost(tokens)}`}
      />
    </dl>
  );
}

export function Notes({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <ul className="space-y-1 text-xs text-muted-foreground">
      {notes.map((note) => (
        <li key={note}>· {note}</li>
      ))}
    </ul>
  );
}
