import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ChevronDown, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  InsightsRareTool,
  InsightsToolBoardRow,
  InsightsToolCategory,
  InsightsToolsResponse,
} from "../../../../../../packages/workbench/src/contracts";
import {
  formatDayInput,
  formatDelta,
  formatDuration,
  formatExact,
  formatInteger,
  formatPercent,
  relativeTime,
  shortDay,
  toolCategoryLabel,
} from "../../../lib/insights-format";
import type { StatItem } from "../board";
import {
  Badge,
  BoardCard,
  BoardNotes,
  DonutChart,
  EmptyAction,
  EmptyState,
  Segmented,
  Sparkline,
  StackedBars,
  StatStrip,
  seriesColor,
  toolCategoryColor,
  toolCategoryMeta,
  TooltipRow,
  TooltipTitle,
} from "../board";
import { useStickyState } from "../../../lib/insights-sticky";
import type { TabContext } from "./shared";
import { insightsParams, MetricCell, selectSort, TabState, trendParams, useInsightsData } from "./shared";

type ToolSort = "calls" | "failureRate" | "duration" | "recent";

const RARE_PREVIEW = 8;

export function ToolsTab({ ctx }: { ctx: TabContext }) {
  const query = useInsightsData<InsightsToolsResponse>(
    ["insights", "tools", ctx.from, ctx.to, ctx.botId ?? "", ctx.source, ctx.trendFrom ?? 0],
    `/api/insights/tools?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source, trendParams(ctx.trendFrom))}`,
  );
  const tools = query.data;
  return (
    <TabState query={query}>{tools ? <ToolsContent tools={tools} ctx={ctx} /> : null}</TabState>
  );
}

function ToolsContent({ tools, ctx }: { tools: InsightsToolsResponse; ctx: TabContext }) {
  const { t } = useLingui();
  const [category, setCategory] = useStickyState<InsightsToolCategory | null>(
    "tools.category",
    null,
  );
  const [trendMode, setTrendMode] = useStickyState<"tools" | "categories">(
    "tools.trendMode",
    "tools",
  );
  const [search, setSearch] = useState(ctx.toolQuery ?? "");
  const [sort, setSort] = useStickyState<ToolSort>("tools.sort", "calls");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useStickyState<boolean>("tools.showAll", false);

  useEffect(() => {
    if (ctx.toolQuery !== null) {
      setSearch(ctx.toolQuery);
      setShowAll(true);
    }
  }, [ctx.toolQuery]);

  const summary = tools.summary;
  const previous = tools.previous;
  const delta = (
    current: number | null | undefined,
    prev: number | null | undefined,
    options: { unit?: "value" | "ratio"; higherIsBetter?: boolean | null } = {},
  ) => (ctx.compare ? formatDelta(current, prev, options) : null);

  const sortOptions: { key: ToolSort; label: string }[] = [
    { key: "calls", label: t`Calls` },
    { key: "failureRate", label: t`Failure rate` },
    { key: "duration", label: t`Avg duration` },
    { key: "recent", label: t`Last used` },
  ];

  const trendModes: { key: "tools" | "categories"; label: string }[] = [
    { key: "tools", label: t`By tool` },
    { key: "categories", label: t`By category` },
  ];

  const categoryMeta = toolCategoryMeta();

  const stats: StatItem[] = [
    {
      key: "calls",
      label: t`Tool calls`,
      value: formatInteger(summary.calls),
      valueTitle: t`${formatExact(summary.calls)} calls`,
      sub: t`Deduplicated by toolCallId`,
      delta: delta(summary.calls, previous.calls),
    },
    {
      key: "failed",
      label: t`Failures`,
      value: formatInteger(summary.failed),
      sub: t`Failure rate ${formatPercent(summary.failureRate)}`,
      delta: delta(summary.failureRate, previous.failureRate, {
        unit: "ratio",
        higherIsBetter: false,
      }),
    },
    {
      key: "toolCount",
      label: t`Tools involved`,
      value: formatInteger(summary.toolCount),
      sub: t`${formatInteger(tools.catalog.tools)} tools installed`,
      delta: delta(summary.toolCount, previous.toolCount),
    },
    {
      key: "avgPerRun",
      label: t`Avg tools per run`,
      value: summary.avgToolsPerRun.toFixed(1),
      sub: t`Tool calls ÷ all runs`,
      delta: delta(summary.avgToolsPerRun, previous.avgToolsPerRun),
    },
    {
      key: "runsWithTools",
      label: t`Runs that called tools`,
      value: formatPercent(summary.runsWithToolsShare),
      sub: t`Share of runs with tool use`,
      delta: delta(summary.runsWithToolsShare, previous.runsWithToolsShare, {
        unit: "ratio",
      }),
    },
    {
      key: "duration",
      label: t`Avg duration per call`,
      value:
        summary.durationSamples > 0 && summary.avgDurationMs !== null
          ? formatDuration(summary.avgDurationMs)
          : "—",
      sub:
        summary.durationSamples > 0
          ? t`${formatInteger(summary.durationSamples)} duration samples`
          : t`Duration collected since 12-21`,
    },
  ];

  const visibleTools = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const filtered = tools.tools.filter((row) => {
      if (category && row.category !== category) return false;
      if (!keyword) return true;
      return (
        row.alias.toLowerCase().includes(keyword) ||
        row.tool.toLowerCase().includes(keyword) ||
        row.target.toLowerCase().includes(keyword) ||
        (row.connector ?? "").toLowerCase().includes(keyword)
      );
    });
    const sortValue = (row: InsightsToolBoardRow): number => {
      if (sort === "calls") return row.calls;
      if (sort === "failureRate") return row.failureRate;
      if (sort === "duration") return row.avgDurationMs ?? -1;
      return row.lastAt ?? -1;
    };
    return [...filtered].sort(
      (a, b) => sortValue(b) - sortValue(a) || b.calls - a.calls || a.tool.localeCompare(b.tool),
    );
  }, [tools.tools, category, search, sort]);

  const shown = showAll || search.trim() ? visibleTools : visibleTools.slice(0, 12);

  function toggleExpanded(tool: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(tool)) next.delete(tool);
      else next.add(tool);
      return next;
    });
  }

  return (
    <div className="space-y-4">
      <StatStrip items={stats} deltaTitle={ctx.compareLabel} />

      <BoardCard
        title={t`Tool categories`}
        subtitle={
          category
            ? t`Filtered by “${toolCategoryLabel(category)}” below; click again to clear`
            : t`Click a category to filter the tool ranking below`
        }
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="flex justify-center sm:w-[196px] sm:shrink-0">
            <DonutChart
              slices={categoryMeta.map((meta) => ({
                key: meta.key,
                label: meta.label,
                value: tools.byCategory.find((entry) => entry.category === meta.key)?.calls ?? 0,
                color: meta.color,
              }))}
              ariaLabel={t`Tool calls by category, ${formatInteger(summary.calls)} calls in total`}
              centerValue={formatInteger(summary.calls)}
              centerLabel={category ? toolCategoryLabel(category) : t`calls`}
              formatValue={(value) => t`${formatInteger(value)} calls`}
              selectedKey={category}
              onSelect={(key) =>
                setCategory((current) => (current === key ? null : (key as InsightsToolCategory)))
              }
              emptyText={t`No tool calls in this range`}
            />
          </div>
          <div className="min-w-0 flex-1">
            <button
              type="button"
              aria-pressed={category === null}
              onClick={() => setCategory(null)}
              className={`board-focusable block w-full rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)] ${
                category === null ? "bg-[var(--board-active-bg)]" : ""
              }`}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="font-medium">{t`All categories`}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  <span className="text-foreground">
                    {t`${formatInteger(summary.calls)} calls`}
                  </span>
                </span>
              </span>
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                {t`${formatInteger(summary.toolCount)} tools · Failure rate ${formatPercent(summary.failureRate)}`}
              </span>
            </button>
            <ul className="mt-0.5 space-y-0.5">
              {categoryMeta.map((meta) => {
                const row = tools.byCategory.find((entry) => entry.category === meta.key);
                const calls = row?.calls ?? 0;
                const active = category === meta.key;
                return (
                  <li key={meta.key}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => setCategory(active ? null : meta.key)}
                      className={`board-focusable block w-full rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)] ${
                        active ? "bg-[var(--board-active-bg)]" : ""
                      }`}
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="size-2 shrink-0 rounded-[2px]"
                            style={{ background: meta.color }}
                            aria-hidden="true"
                          />
                          <span className="truncate font-medium">{meta.label}</span>
                        </span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          <span className="text-foreground">
                            {t`${formatInteger(calls)} calls`}
                          </span>{" "}
                          · {formatPercent(row?.share ?? 0)}
                        </span>
                      </span>
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        {t`Failed ${formatInteger(row?.failed ?? 0)}`}
                        {calls > 0
                          ? t` · Failure rate ${formatPercent((row?.failed ?? 0) / calls)}`
                          : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </BoardCard>

      <TrendCard
        tools={tools}
        mode={trendMode}
        onModeChange={setTrendMode}
        firstDay={formatDayInput(ctx.from)}
        lastDay={formatDayInput(ctx.to - 1)}
      />

      <BoardCard
        title={t`Tool ranking`}
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            <label className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t`Search tool name / alias`}
                aria-label={t`Search tools`}
                className="board-input w-40 pl-7 text-xs sm:w-48"
              />
            </label>
            {selectSort(t`Sort tools`, sort, sortOptions, setSort)}
          </div>
        }
      >
        {tools.tools.length === 0 ? (
          <EmptyState
            title={t`No tool calls in this range`}
            compact
            action={
              <EmptyAction onClick={() => ctx.setRange("30d")}>{t`Switch to last 30 days`}</EmptyAction>
            }
          />
        ) : visibleTools.length === 0 ? (
          <EmptyState
            title={t`No matching tools`}
            hint={t`Try another keyword, or clear the category filter`}
            compact
          />
        ) : (
          <>
            <div className="hidden grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_repeat(4,minmax(0,0.7fr))_72px] gap-x-3 px-1 pb-1 text-[11px] text-muted-foreground lg:grid">
              <span>{t`Tool`}</span>
              <span>{t`Calls & share`}</span>
              <span>{t`Failure rate`}</span>
              <span>{t`Avg duration`}</span>
              <span>{t`Bots using it`}</span>
              <span>{t`Last used`}</span>
              <span>{t`Trend`}</span>
            </div>
            <ul className="divide-y divide-border/60">
              {shown.map((row) => {
                const open = expanded.has(row.tool);
                const trendValues = row.trend.map((entry) => entry.calls);
                return (
                  <li key={row.tool}>
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => toggleExpanded(row.tool)}
                      className="board-focusable grid w-full grid-cols-2 gap-x-3 gap-y-2 rounded-lg px-1 py-2.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)] lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_repeat(4,minmax(0,0.7fr))_72px] lg:items-center"
                    >
                      <span className="col-span-2 min-w-0 lg:col-span-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-medium">{row.alias || row.tool}</span>
                          <Badge color={toolCategoryColor(row.category)}>
                            {toolCategoryLabel(row.category)}
                          </Badge>
                          <ChevronDown
                            className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${
                              open ? "rotate-180" : ""
                            }`}
                            aria-hidden="true"
                          />
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                          {row.tool}
                          {row.connector ? ` · ${row.connector}` : ""}
                          {row.target && row.target !== row.tool ? ` · ${row.target}` : ""}
                        </span>
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[11px] text-muted-foreground lg:hidden">
                          {t`Calls & share`}
                        </span>
                        <span className="block truncate tabular-nums">
                          <span className="font-medium">{formatInteger(row.calls)}</span>{" "}
                          <span className="text-[11px] text-muted-foreground">
                            {formatPercent(row.share)}
                          </span>
                        </span>
                        <span
                          className="mt-1 block h-1.5 w-full overflow-hidden rounded-full"
                          style={{ background: "var(--board-track)" }}
                          aria-hidden="true"
                        >
                          <span
                            className="block h-full rounded-full"
                            style={{
                              width: `${Math.min(100, Math.max(0, row.share * 100)).toFixed(1)}%`,
                              background: toolCategoryColor(row.category),
                            }}
                          />
                        </span>
                      </span>
                      <MetricCell
                        label={t`Failure rate`}
                        value={
                          <span
                            className={row.failed > 0 ? "text-destructive" : undefined}
                            title={t`${formatInteger(row.failed)} failures`}
                          >
                            {formatPercent(row.failureRate)}
                          </span>
                        }
                      />
                      <MetricCell
                        label={t`Avg duration`}
                        value={
                          row.avgDurationMs !== null && row.durationSamples > 0
                            ? formatDuration(row.avgDurationMs)
                            : "—"
                        }
                      />
                      <MetricCell label={t`Bots using it`} value={formatInteger(row.botCount)} />
                      <MetricCell label={t`Last used`} value={relativeTime(row.lastAt, ctx.now)} />
                      <span className="hidden justify-self-end lg:block">
                        <Sparkline
                          values={trendValues}
                          ariaLabel={t`Daily call trend for ${row.alias || row.tool}`}
                        />
                      </span>
                    </button>
                    {open ? (
                      <div className="mb-2 rounded-xl border border-border p-2.5 text-[11px]">
                        <div className="mb-1.5 flex flex-wrap justify-between gap-2 text-muted-foreground">
                          <span>
                            {t`Bot breakdown (${formatInteger(row.botCount)} bots)`}
                          </span>
                          <span>
                            {row.durationSamples > 0
                              ? t`${formatInteger(row.durationSamples)} duration samples · Avg ${formatDuration(row.avgDurationMs)}`
                              : t`No duration samples yet`}
                          </span>
                        </div>
                        {row.bots.length === 0 ? (
                          <p className="text-muted-foreground">{t`No bot breakdown data`}</p>
                        ) : (
                          <ul className="space-y-1.5">
                            {row.bots.map((bot) => {
                              const share = row.calls > 0 ? bot.calls / row.calls : 0;
                              return (
                                <li
                                  key={bot.botId}
                                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2"
                                >
                                  <span className="min-w-0">
                                    <span className="flex items-baseline justify-between gap-2">
                                      <span className="truncate">{bot.botName}</span>
                                      <span className="shrink-0 tabular-nums">
                                        {t`${formatInteger(bot.calls)} calls`}
                                        {bot.failed > 0
                                          ? t` · ${formatInteger(bot.failed)} failed`
                                          : ""}
                                      </span>
                                    </span>
                                    <span
                                      className="mt-1 block h-1 w-full overflow-hidden rounded-full"
                                      style={{ background: "var(--board-track)" }}
                                      aria-hidden="true"
                                    >
                                      <span
                                        className="block h-full rounded-full"
                                        style={{
                                          width: `${(share * 100).toFixed(1)}%`,
                                          background: "var(--board-series-1)",
                                        }}
                                      />
                                    </span>
                                  </span>
                                  <span className="tabular-nums text-muted-foreground">
                                    {formatPercent(share)}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {!showAll && !search.trim() && visibleTools.length > shown.length ? (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="board-focusable mt-3 w-full rounded-lg border border-border py-2 text-xs text-muted-foreground hover:bg-[var(--board-hover)] hover:text-foreground"
              >
                {t`Show all ${formatInteger(visibleTools.length)} tools`}
              </button>
            ) : null}
            {showAll && visibleTools.length > 12 && !search.trim() ? (
              <button
                type="button"
                onClick={() => setShowAll(false)}
                className="board-focusable mt-3 w-full rounded-lg border border-border py-2 text-xs text-muted-foreground hover:bg-[var(--board-hover)] hover:text-foreground"
              >
                {t`Collapse to the first 12`}
              </button>
            ) : null}
          </>
        )}
      </BoardCard>

      <RareTools rare={tools.rare} catalog={tools.catalog} now={ctx.now} />

      <BoardNotes notes={tools.notes} />
    </div>
  );
}

function aliasFor(tools: InsightsToolsResponse, tool: string): string {
  return tools.tools.find((row) => row.tool === tool)?.alias || tool;
}

function TrendCard({
  tools,
  mode,
  onModeChange,
  firstDay,
  lastDay,
}: {
  tools: InsightsToolsResponse;
  mode: "tools" | "categories";
  onModeChange: (mode: "tools" | "categories") => void;
  firstDay: string;
  lastDay: string;
}) {
  const { t } = useLingui();
  const trendModes: { key: "tools" | "categories"; label: string }[] = [
    { key: "tools", label: t`By tool` },
    { key: "categories", label: t`By category` },
  ];
  const categoryMeta = toolCategoryMeta();
  const buckets = tools.series.map((point) => ({ key: point.day, label: shortDay(point.day) }));
  const values: Record<string, Record<string, number>> = {};
  const series =
    mode === "tools"
      ? [
          ...tools.trendTools.map((tool, index) => ({
            key: tool,
            label: aliasFor(tools, tool),
            color: seriesColor(index),
          })),
          ...(tools.series.some((point) => point.other > 0)
            ? [{ key: "__other__", label: t`Other`, color: "var(--board-series-3)" }]
            : []),
        ]
      : categoryMeta.map((meta) => ({
          key: meta.key,
          label: meta.label,
          color: meta.color,
        }));
  for (const point of tools.series) {
    if (mode === "tools") {
      const row: Record<string, number> = {};
      for (const tool of tools.trendTools) row[tool] = point.top[tool] ?? 0;
      row.__other__ = point.other;
      values[point.day] = row;
    } else {
      const row: Record<string, number> = {};
      for (const meta of categoryMeta) row[meta.key] = point.categories?.[meta.key] ?? 0;
      values[point.day] = row;
    }
  }
  const totalCalls = tools.summary.calls;
  return (
    <BoardCard
      title={t`Daily tool call trend`}
      subtitle={
        mode === "tools"
          ? t`Stacked: top 5 tools + Other; faded bars sit outside the selected range and are for context only`
          : t`Stacked by the four tool categories; faded bars sit outside the selected range and are for context only`
      }
      action={
        <Segmented
          label={t`Trend split`}
          options={trendModes}
          value={mode}
          onChange={onModeChange}
          variant="text"
        />
      }
    >
      <StackedBars
        buckets={buckets}
        series={series}
        values={values}
        formatValue={(value) => t`${formatInteger(value)} calls`}
        formatAxis={(value) => formatInteger(value)}
        ariaLabel={t`Daily tool calls, stacked`}
        emptyText={t`No tool calls in this range`}
        dimmed={(key) => key < firstDay || key > lastDay}
        tooltip={(bucket) => {
          const point = tools.series.find((entry) => entry.day === bucket.key);
          if (!point) return bucket.label;
          return (
            <>
              <TooltipTitle>{point.day}</TooltipTitle>
              {series.map((entry) => (
                <TooltipRow
                  key={entry.key}
                  label={entry.label}
                  swatch={entry.color}
                  value={formatInteger(values[point.day]?.[entry.key] ?? 0)}
                />
              ))}
              <TooltipRow label={t`Total`} value={t`${formatInteger(point.calls)} calls`} />
              <TooltipRow label={t`Failed`} value={t`${formatInteger(point.failed)} calls`} />
            </>
          );
        }}
      />
      <p className="mt-2 text-[11px] text-muted-foreground">
        {t`${formatInteger(totalCalls)} calls in this range; deduplicated by toolCallId, the dispatch shell \`dispatch_action\` is not counted separately.`}
      </p>
    </BoardCard>
  );
}

function RareGroup({
  title,
  subtitle,
  items,
  emptyText,
  renderMeta,
}: {
  title: string;
  subtitle: string;
  items: InsightsRareTool[];
  emptyText: string;
  renderMeta: (item: InsightsRareTool) => string;
}) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? items : items.slice(0, RARE_PREVIEW);
  return (
    <div className="min-w-0 rounded-xl border border-border p-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-medium">{title}</h3>
        <span className="text-[11px] text-muted-foreground">{subtitle}</span>
      </div>
      {items.length === 0 ? (
        <p className="py-3 text-xs text-muted-foreground">{emptyText}</p>
      ) : (
        <>
          <ul className="mt-2 space-y-1.5">
            {shown.map((item) => (
              <li key={`${item.category}:${item.tool}`} className="text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="size-1.5 shrink-0 rounded-sm"
                      style={{ background: toolCategoryColor(item.category) }}
                      aria-hidden="true"
                    />
                    <span className="truncate">{item.alias || item.tool}</span>
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                    {renderMeta(item)}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 pl-3 text-[11px] text-muted-foreground">
                  <span className="truncate">{item.tool}</span>
                  <Badge>{toolCategoryLabel(item.category)}</Badge>
                  {item.source ? (
                    <span className="truncate" title={item.source}>
                      {item.source}
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          {items.length > RARE_PREVIEW ? (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className="board-focusable mt-2 w-full rounded-lg py-1 text-[11px] text-muted-foreground hover:bg-[var(--board-hover)] hover:text-foreground"
            >
              {expanded ? t`Show less` : t`Show all ${formatInteger(items.length)}`}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}

function RareTools({
  rare,
  catalog,
  now,
}: {
  rare: InsightsToolsResponse["rare"];
  catalog: InsightsToolsResponse["catalog"];
  now: number;
}) {
  const { t } = useLingui();
  const [neverSearch, setNeverSearch] = useState("");
  const [neverExpanded, setNeverExpanded] = useState(false);
  const keyword = neverSearch.trim().toLowerCase();
  const neverMatched = keyword
    ? rare.never.filter(
        (item) =>
          (item.alias || "").toLowerCase().includes(keyword) ||
          item.tool.toLowerCase().includes(keyword) ||
          (item.connector ?? "").toLowerCase().includes(keyword) ||
          (item.source ?? "").toLowerCase().includes(keyword),
      )
    : rare.never;
  const neverShown = neverExpanded ? neverMatched : neverMatched.slice(0, RARE_PREVIEW);

  return (
    <BoardCard
      title={t`Rarely used tools`}
      subtitle={t`Installed: ${formatInteger(catalog.tools)} tools · ${formatInteger(
        catalog.connectors,
      )} connectors · ${formatInteger(catalog.skills)} skills (skills are counted on the Shared abilities tab)`}
    >
      <div className="grid gap-3 lg:grid-cols-3">
        <div className="min-w-0 rounded-xl border border-border p-3">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">{t`Never used`}</h3>
            <span className="text-[11px] text-muted-foreground">
              {t`${formatInteger(rare.never.length)} tools · 0 calls in this range`}
            </span>
          </div>
          {rare.never.length > 0 ? (
            <label className="relative mt-2 block">
              <Search
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <input
                type="search"
                value={neverSearch}
                onChange={(event) => setNeverSearch(event.target.value)}
                placeholder={t`Search unused tools`}
                aria-label={t`Search never-used tools`}
                className="board-input w-full pl-7 text-[11px]"
              />
            </label>
          ) : null}
          {neverMatched.length === 0 ? (
            <p className="py-3 text-xs text-muted-foreground">
              {rare.never.length === 0
                ? t`Every installed tool was used in this period`
                : t`No matching tools`}
            </p>
          ) : (
            <>
              <ul className="mt-2 space-y-1.5">
                {neverShown.map((item) => (
                  <li key={`${item.category}:${item.tool}`} className="text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="size-1.5 shrink-0 rounded-sm"
                          style={{ background: toolCategoryColor(item.category) }}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.alias || item.tool}</span>
                      </span>
                      <Badge>{toolCategoryLabel(item.category)}</Badge>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 pl-3 text-[11px] text-muted-foreground">
                      <span className="truncate">{item.tool}</span>
                      {item.connector ? <span className="truncate">· {item.connector}</span> : null}
                      {item.source ? (
                        <span className="truncate" title={item.source}>
                          · {item.source}
                        </span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
              {neverMatched.length > RARE_PREVIEW ? (
                <button
                  type="button"
                  onClick={() => setNeverExpanded((value) => !value)}
                  className="board-focusable mt-2 w-full rounded-lg py-1 text-[11px] text-muted-foreground hover:bg-[var(--board-hover)] hover:text-foreground"
                >
                  {neverExpanded
                    ? t`Show less`
                    : t`Show all ${formatInteger(neverMatched.length)}`}
                </button>
              ) : null}
            </>
          )}
        </div>
        <RareGroup
          title={t`Used occasionally`}
          subtitle={t`${formatInteger(rare.seldom.length)} tools · 1–5 calls`}
          items={rare.seldom}
          emptyText={t`No occasionally used tools`}
          renderMeta={(item) => t`${formatInteger(item.calls)} calls`}
        />
        <RareGroup
          title={t`Long unused`}
          subtitle={t`${formatInteger(rare.stale.length)} tools · not used for 30+ days`}
          items={rare.stale}
          emptyText={t`No long-unused tools`}
          renderMeta={(item) =>
            item.daysSince !== null
              ? t`${formatInteger(item.daysSince)} days ago`
              : relativeTime(item.lastAt, now)
          }
        />
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        {t`“Never used” counts the selected range; “Long unused” looks at the last use across all history (over 30 days); “Used occasionally” means 1–5 calls this period.`}
      </p>
    </BoardCard>
  );
}
