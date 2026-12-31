import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  InsightsRareTool,
  InsightsToolBoardRow,
  InsightsToolCategory,
  InsightsToolsResponse,
} from "../../../../../../packages/workbench/src/contracts";
import {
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
  EmptyState,
  Segmented,
  Sparkline,
  StackedBars,
  StatStrip,
  seriesColor,
  TOOL_CATEGORY_META,
  TooltipRow,
  TooltipTitle,
  toolCategoryColor,
} from "../board";
import type { TabContext } from "./shared";
import { insightsParams, MetricCell, selectSort, TabState, useInsightsData } from "./shared";

type ToolSort = "calls" | "failureRate" | "duration" | "recent";

const TOOL_SORT_OPTIONS: { key: ToolSort; label: string }[] = [
  { key: "calls", label: "调用次数" },
  { key: "failureRate", label: "失败率" },
  { key: "duration", label: "平均耗时" },
  { key: "recent", label: "最近使用" },
];

const TREND_MODES: { key: "tools" | "categories"; label: string }[] = [
  { key: "tools", label: "按工具" },
  { key: "categories", label: "按类别" },
];

const RARE_PREVIEW = 8;

export function ToolsTab({ ctx }: { ctx: TabContext }) {
  const query = useInsightsData<InsightsToolsResponse>(
    ["insights", "tools", ctx.from, ctx.to, ctx.botId ?? "", ctx.source],
    `/api/insights/tools?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source)}`,
  );
  const tools = query.data;
  return (
    <TabState query={query}>{tools ? <ToolsContent tools={tools} ctx={ctx} /> : null}</TabState>
  );
}

function ToolsContent({ tools, ctx }: { tools: InsightsToolsResponse; ctx: TabContext }) {
  const [category, setCategory] = useState<InsightsToolCategory | null>(null);
  const [trendMode, setTrendMode] = useState<"tools" | "categories">("tools");
  const [search, setSearch] = useState(ctx.toolQuery ?? "");
  const [sort, setSort] = useState<ToolSort>("calls");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);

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

  const stats: StatItem[] = [
    {
      key: "calls",
      label: "工具调用次数",
      value: formatInteger(summary.calls),
      valueTitle: `${formatExact(summary.calls)} 次`,
      sub: "按 toolCallId 去重",
      delta: delta(summary.calls, previous.calls),
    },
    {
      key: "failed",
      label: "失败次数",
      value: formatInteger(summary.failed),
      sub: `失败率 ${formatPercent(summary.failureRate)}`,
      delta: delta(summary.failureRate, previous.failureRate, {
        unit: "ratio",
        higherIsBetter: false,
      }),
    },
    {
      key: "toolCount",
      label: "涉及工具数",
      value: formatInteger(summary.toolCount),
      sub: `库存 ${formatInteger(tools.catalog.tools)} 个工具`,
      delta: delta(summary.toolCount, previous.toolCount),
    },
    {
      key: "avgPerRun",
      label: "平均每次运行工具数",
      value: summary.avgToolsPerRun.toFixed(1),
      sub: "工具调用 ÷ 全部运行",
      delta: delta(summary.avgToolsPerRun, previous.avgToolsPerRun),
    },
    {
      key: "runsWithTools",
      label: "有工具调用的运行占比",
      value: formatPercent(summary.runsWithToolsShare),
      sub: `有工具运行的占比`,
      delta: delta(summary.runsWithToolsShare, previous.runsWithToolsShare, {
        unit: "ratio",
      }),
    },
    {
      key: "duration",
      label: "平均每次调用耗时",
      value:
        summary.durationSamples > 0 && summary.avgDurationMs !== null
          ? formatDuration(summary.avgDurationMs)
          : "—",
      sub:
        summary.durationSamples > 0
          ? `${formatInteger(summary.durationSamples)} 个耗时样本`
          : "耗时自 12-21 起采集",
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
      <StatStrip items={stats} />

      <BoardCard
        title="工具类别构成"
        subtitle={
          category
            ? `已按「${toolCategoryLabel(category)}」筛选排行，再点一次取消`
            : "点击类别筛选下方工具排行"
        }
      >
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
          <button
            type="button"
            aria-pressed={category === null}
            onClick={() => setCategory(null)}
            className={`board-focusable rounded-xl border border-border px-3 py-2.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)] ${
              category === null ? "bg-[var(--board-active-bg)]" : ""
            }`}
          >
            <span className="block text-[11px] text-muted-foreground">全部类别</span>
            <span className="mt-1 block text-lg leading-6 font-semibold tabular-nums">
              {formatInteger(summary.calls)}
            </span>
            <span className="mt-0.5 block text-[11px] text-muted-foreground">
              {formatInteger(summary.toolCount)} 个工具 · 失败率{" "}
              {formatPercent(summary.failureRate)}
            </span>
          </button>
          {TOOL_CATEGORY_META.map((meta) => {
            const row = tools.byCategory.find((entry) => entry.category === meta.key);
            const calls = row?.calls ?? 0;
            const active = category === meta.key;
            return (
              <button
                key={meta.key}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(active ? null : meta.key)}
                className={`board-focusable rounded-xl border border-border px-3 py-2.5 text-left text-xs transition-colors hover:bg-[var(--board-hover)] ${
                  active ? "bg-[var(--board-active-bg)] ring-1 ring-[var(--board-series-1)]" : ""
                }`}
              >
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span
                    className="size-2 shrink-0 rounded-sm"
                    style={{ background: meta.color }}
                    aria-hidden="true"
                  />
                  {meta.label}
                </span>
                <span className="mt-1 block text-lg leading-6 font-semibold tabular-nums">
                  {formatInteger(calls)}
                </span>
                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                  占比 {formatPercent(row?.share ?? 0)} · 失败 {formatInteger(row?.failed ?? 0)}
                </span>
              </button>
            );
          })}
        </div>
      </BoardCard>

      <TrendCard tools={tools} mode={trendMode} onModeChange={setTrendMode} />

      <BoardCard
        title="工具排行榜"
        subtitle="点击任一行展开该工具的 Bot 分布"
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
                placeholder="搜索工具名 / 别名"
                aria-label="搜索工具"
                className="board-input w-40 pl-7 text-xs sm:w-48"
              />
            </label>
            {selectSort("工具排序", sort, TOOL_SORT_OPTIONS, setSort)}
          </div>
        }
      >
        {tools.tools.length === 0 ? (
          <EmptyState title="所选区间没有工具调用" compact />
        ) : visibleTools.length === 0 ? (
          <EmptyState title="没有匹配的工具" hint="换个关键词，或清除类别筛选再试试" compact />
        ) : (
          <>
            <div className="hidden grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_repeat(4,minmax(0,0.7fr))_72px] gap-x-3 px-1 pb-1 text-[10px] text-faint-foreground lg:grid">
              <span>工具</span>
              <span>调用次数与占比</span>
              <span>失败率</span>
              <span>平均耗时</span>
              <span>使用 Bot</span>
              <span>最近使用</span>
              <span>趋势</span>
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
                        </span>
                        <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                          {row.tool}
                          {row.connector ? ` · ${row.connector}` : ""}
                          {row.target && row.target !== row.tool ? ` · ${row.target}` : ""}
                        </span>
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[11px] text-muted-foreground lg:hidden">
                          调用次数与占比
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
                        label="失败率"
                        value={
                          <span
                            className={row.failed > 0 ? "text-destructive" : undefined}
                            title={`失败 ${formatInteger(row.failed)} 次`}
                          >
                            {formatPercent(row.failureRate)}
                          </span>
                        }
                      />
                      <MetricCell
                        label="平均耗时"
                        value={
                          row.avgDurationMs !== null && row.durationSamples > 0
                            ? formatDuration(row.avgDurationMs)
                            : "—"
                        }
                      />
                      <MetricCell label="使用 Bot" value={formatInteger(row.botCount)} />
                      <MetricCell label="最近使用" value={relativeTime(row.lastAt, ctx.now)} />
                      <span className="hidden justify-self-end lg:block">
                        <Sparkline
                          values={trendValues}
                          ariaLabel={`${row.alias || row.tool} 每日调用趋势`}
                        />
                      </span>
                    </button>
                    {open ? (
                      <div className="mb-2 rounded-xl border border-border p-2.5 text-[11px]">
                        <div className="mb-1.5 flex flex-wrap justify-between gap-2 text-muted-foreground">
                          <span>Bot 分布（共 {formatInteger(row.botCount)} 个）</span>
                          <span>
                            {row.durationSamples > 0
                              ? `耗时样本 ${formatInteger(row.durationSamples)} 次 · 平均 ${formatDuration(row.avgDurationMs)}`
                              : "暂无耗时埋点样本"}
                          </span>
                        </div>
                        {row.bots.length === 0 ? (
                          <p className="text-muted-foreground">暂无 Bot 分布数据</p>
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
                                        {formatInteger(bot.calls)} 次
                                        {bot.failed > 0
                                          ? ` · 失败 ${formatInteger(bot.failed)}`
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
                展开全部 {formatInteger(visibleTools.length)} 个工具
              </button>
            ) : null}
            {showAll && visibleTools.length > 12 && !search.trim() ? (
              <button
                type="button"
                onClick={() => setShowAll(false)}
                className="board-focusable mt-3 w-full rounded-lg border border-border py-2 text-xs text-muted-foreground hover:bg-[var(--board-hover)] hover:text-foreground"
              >
                收起，只看前 12 个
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
}: {
  tools: InsightsToolsResponse;
  mode: "tools" | "categories";
  onModeChange: (mode: "tools" | "categories") => void;
}) {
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
            ? [{ key: "__other__", label: "其他", color: "var(--board-series-3)" }]
            : []),
        ]
      : TOOL_CATEGORY_META.map((meta) => ({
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
      for (const meta of TOOL_CATEGORY_META) row[meta.key] = point.categories?.[meta.key] ?? 0;
      values[point.day] = row;
    }
  }
  const totalCalls = tools.summary.calls;
  return (
    <BoardCard
      title="每日工具调用趋势"
      subtitle={`${mode === "tools" ? "Top 5 工具 + 其他" : "按四类工具"}堆叠；悬浮查看当日明细`}
      action={
        <Segmented
          label="趋势拆分"
          options={TREND_MODES}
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
        formatValue={(value) => `${formatInteger(value)} 次`}
        formatAxis={(value) => formatInteger(value)}
        ariaLabel="每日工具调用趋势堆叠图"
        emptyText="所选区间没有工具调用"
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
              <TooltipRow label="合计" value={`${formatInteger(point.calls)} 次`} />
              <TooltipRow label="失败" value={`${formatInteger(point.failed)} 次`} />
            </>
          );
        }}
      />
      <p className="mt-2 text-[11px] text-muted-foreground">
        所选区间共 {formatInteger(totalCalls)} 次调用；按 toolCallId 去重，分发壳 `dispatch_action`
        不单独计数。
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
              {expanded ? "收起" : `展开全部 ${formatInteger(items.length)} 个`}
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
      title="冷门工具专区"
      subtitle={`库存：工具 ${formatInteger(catalog.tools)} · 连接器 ${formatInteger(
        catalog.connectors,
      )} · 技能 ${formatInteger(catalog.skills)}（技能在「共享能力」页统计）`}
    >
      <div className="grid gap-3 lg:grid-cols-3">
        <div className="min-w-0 rounded-xl border border-border p-3">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">从未使用</h3>
            <span className="text-[11px] text-muted-foreground">
              {formatInteger(rare.never.length)} 个 · 所选区间 0 次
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
                placeholder="搜索未用工具"
                aria-label="搜索从未使用的工具"
                className="board-input w-full pl-7 text-[11px]"
              />
            </label>
          ) : null}
          {neverMatched.length === 0 ? (
            <p className="py-3 text-xs text-muted-foreground">
              {rare.never.length === 0 ? "所有已安装工具都在本期被使用过" : "没有匹配的工具"}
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
                  {neverExpanded ? "收起" : `展开全部 ${formatInteger(neverMatched.length)} 个`}
                </button>
              ) : null}
            </>
          )}
        </div>
        <RareGroup
          title="偶尔使用"
          subtitle={`${formatInteger(rare.seldom.length)} 个 · 1–5 次`}
          items={rare.seldom}
          emptyText="没有偶尔使用的工具"
          renderMeta={(item) => `${formatInteger(item.calls)} 次`}
        />
        <RareGroup
          title="长期未用"
          subtitle={`${formatInteger(rare.stale.length)} 个 · 超过 30 天未使用`}
          items={rare.stale}
          emptyText="没有长期未用的工具"
          renderMeta={(item) =>
            item.daysSince !== null
              ? `${formatInteger(item.daysSince)} 天前`
              : relativeTime(item.lastAt, now)
          }
        />
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        「从未使用」按所选时间范围统计；「长期未用」按全历史最后一次使用时间计算（超过 30
        天）；「偶尔使用」为本期 1–5 次。
      </p>
    </BoardCard>
  );
}
