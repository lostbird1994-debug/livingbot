import { ChevronDown, ChevronRight, ChevronUp, Search } from "lucide-react";
import { useMemo, useState } from "react";
import type {
  InsightsAbilitiesResponse,
  InsightsAbilityConnectorRow,
} from "../../../../../../packages/workbench/src/contracts";
import {
  formatDuration,
  formatInteger,
  formatPercent,
  relativeTime,
  skillSourceLabel,
} from "../../../lib/insights-format";
import type { StatItem } from "../board";
import { Badge, BoardCard, BoardNotes, EmptyState, StatStrip } from "../board";
import type { TabContext } from "./shared";
import { insightsParams, MetricCell, TabState, useInsightsData } from "./shared";

const STATE_META: Record<InsightsAbilityConnectorRow["state"], { label: string; color: string }> = {
  connected: { label: "已连接", color: "var(--board-success)" },
  configured: { label: "已启用", color: "var(--board-info)" },
  disabled: { label: "已停用", color: "var(--board-cancel)" },
  unknown: { label: "未知", color: "var(--board-warn)" },
};

export function AbilitiesTab({ ctx }: { ctx: TabContext }) {
  const query = useInsightsData<InsightsAbilitiesResponse>(
    ["insights", "abilities", ctx.from, ctx.to, ctx.botId ?? "", ctx.source],
    `/api/insights/abilities?${insightsParams(ctx.from, ctx.to, ctx.botId, ctx.source)}`,
  );
  const abilities = query.data;
  return (
    <TabState query={query}>
      {abilities ? <AbilitiesContent abilities={abilities} ctx={ctx} /> : null}
    </TabState>
  );
}

function AbilitiesContent({
  abilities,
  ctx,
}: {
  abilities: InsightsAbilitiesResponse;
  ctx: TabContext;
}) {
  const summary = abilities.summary;
  const stats: StatItem[] = [
    {
      key: "installed",
      label: "已安装共享能力",
      value: formatInteger(summary.installed.total),
      sub: `技能 ${formatInteger(summary.installed.skills)} · 连接 ${formatInteger(
        summary.installed.connectors,
      )} · 工具 ${formatInteger(summary.installed.tools)}`,
    },
    {
      key: "used",
      label: "本期被使用数",
      value: formatInteger(summary.used.total),
      sub: `技能 ${formatInteger(summary.used.skills)} · 连接 ${formatInteger(
        summary.used.connectors,
      )} · 工具 ${formatInteger(summary.used.tools)}`,
    },
    {
      key: "coverage",
      label: "覆盖率",
      value: formatPercent(summary.coverage),
      sub: "被使用 ÷ 已安装",
    },
    {
      key: "zeroUsed",
      label: "零使用数",
      value: formatInteger(summary.zeroUsed),
      sub: "本期一次都没用到",
    },
    {
      key: "uses",
      label: "本期使用次数",
      value: formatInteger(summary.uses),
      sub: "技能读取 + 连接调用",
    },
    {
      key: "bots",
      label: "覆盖 Bot 数",
      value: formatInteger(summary.bots),
      sub: "本期使用过共享能力",
    },
  ];
  const { used, unused, installed, usedCount } = abilities.skills;
  return (
    <div className="space-y-4">
      <StatStrip items={stats} />
      <ConnectorsSection connectors={abilities.connectors} ctx={ctx} />
      <SkillsSection
        used={used}
        unused={unused}
        installed={installed}
        usedCount={usedCount}
        now={ctx.now}
      />
      <BoardCard title="工具" subtitle="工具明细、耗时与冷门工具都在「工具使用」页">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2 text-xs">
              <span className="font-medium tabular-nums">
                {formatInteger(abilities.tools.used)} / {formatInteger(abilities.tools.installed)}
              </span>
              <span className="text-muted-foreground">个工具本期被使用</span>
            </div>
            <span
              className="mt-1.5 block h-1.5 max-w-md overflow-hidden rounded-full"
              style={{ background: "var(--board-track)" }}
              aria-hidden="true"
            >
              <span
                className="block h-full rounded-full"
                style={{
                  width: `${
                    abilities.tools.installed > 0
                      ? Math.min(
                          100,
                          (abilities.tools.used / abilities.tools.installed) * 100,
                        ).toFixed(1)
                      : 0
                  }%`,
                  background: "var(--board-series-1)",
                }}
              />
            </span>
          </div>
          <button
            type="button"
            onClick={() => ctx.openTab("tools")}
            className="board-focusable inline-flex h-8 items-center gap-1 rounded-lg border border-border px-3 text-xs hover:bg-[var(--board-hover)]"
          >
            查看全部工具
            <ChevronRight className="size-3.5" aria-hidden />
          </button>
        </div>
      </BoardCard>
      <BoardNotes notes={abilities.notes} />
    </div>
  );
}

function ConnectorsSection({
  connectors,
  ctx,
}: {
  connectors: InsightsAbilityConnectorRow[];
  ctx: TabContext;
}) {
  if (!connectors.length) {
    return (
      <BoardCard title="应用连接（MCP）">
        <EmptyState title="没有配置应用连接" compact />
      </BoardCard>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-2 px-1">
        <h2 className="text-sm font-medium">应用连接（MCP）</h2>
        <span className="text-[11px] text-muted-foreground">
          共 {formatInteger(connectors.length)} 个连接
        </span>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {connectors.map((row) => (
          <ConnectorCard key={row.id} row={row} ctx={ctx} />
        ))}
      </div>
    </div>
  );
}

function ConnectorCard({ row, ctx }: { row: InsightsAbilityConnectorRow; ctx: TabContext }) {
  const [expanded, setExpanded] = useState(false);
  const state = STATE_META[row.state];
  return (
    <article className="board-card min-w-0 p-4 md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span className="truncate">{row.name}</span>
            <Badge color={state.color} title={row.reason}>
              {state.label}
            </Badge>
          </h3>
          {row.reason ? (
            <p className="mt-0.5 text-[11px] text-muted-foreground">{row.reason}</p>
          ) : null}
        </div>
        <span className="text-[11px] text-muted-foreground">
          最近使用 {relativeTime(row.lastAt, ctx.now)}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs sm:grid-cols-4">
        <MetricCell label="调用次数" value={formatInteger(row.calls)} />
        <MetricCell
          label="失败率"
          value={
            <span className={row.failed > 0 ? "text-destructive" : undefined}>
              {formatPercent(row.failureRate)}
            </span>
          }
        />
        <MetricCell
          label="平均耗时"
          value={
            row.durationSamples > 0 && row.avgDurationMs !== null
              ? formatDuration(row.avgDurationMs)
              : "—"
          }
        />
        <MetricCell label="使用 Bot" value={formatInteger(row.botCount)} />
      </div>
      {row.calls === 0 ? (
        <p className="mt-3 text-[11px] text-muted-foreground">
          {row.connected
            ? "所选区间没有调用记录（从未使用或不在本期）"
            : "连接未就绪，所选区间没有调用记录"}
        </p>
      ) : null}
      {row.topTools.length > 0 && !expanded ? (
        <div className="mt-3">
          <div className="mb-1 text-[11px] text-muted-foreground">被调用最多的工具</div>
          <ul className="space-y-1.5">
            {row.topTools.slice(0, 3).map((tool) => (
              <li key={tool.tool} className="text-xs">
                <button
                  type="button"
                  onClick={() => ctx.updateParams({ tab: "tools", day: null, toolq: tool.tool })}
                  className="board-focusable flex w-full items-baseline justify-between gap-2 rounded-md px-1 py-0.5 text-left hover:bg-[var(--board-hover)]"
                >
                  <span className="truncate">{tool.alias || tool.tool}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                    {formatInteger(tool.calls)} 次
                    {tool.failed > 0 ? ` · 失败 ${formatInteger(tool.failed)}` : ""}
                    {tool.avgDurationMs !== null ? ` · ${formatDuration(tool.avgDurationMs)}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {row.tools.length > 0 ? (
        <div className="mt-3">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="board-focusable inline-flex items-center gap-1 rounded-md py-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            {expanded ? (
              <ChevronUp className="size-3.5" aria-hidden />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden />
            )}
            {expanded ? "收起逐工具调用" : `展开全部 ${formatInteger(row.tools.length)} 个工具`}
            <span className="text-faint-foreground">（点击工具可跳到工具页筛选）</span>
          </button>
          {expanded ? (
            <div className="mt-2 max-h-64 overflow-y-auto board-scroll rounded-lg border border-border">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b border-border text-left text-muted-foreground">
                    <th className="px-2 py-1.5 font-normal">工具</th>
                    <th className="px-2 py-1.5 text-right font-normal">调用</th>
                    <th className="px-2 py-1.5 text-right font-normal">失败</th>
                    <th className="px-2 py-1.5 text-right font-normal">平均耗时</th>
                  </tr>
                </thead>
                <tbody>
                  {row.tools.map((tool) => (
                    <tr key={tool.tool} className="border-b border-border/60 last:border-0">
                      <td className="max-w-[180px] truncate px-2 py-1.5">
                        <button
                          type="button"
                          title={tool.tool}
                          onClick={() =>
                            ctx.updateParams({ tab: "tools", day: null, toolq: tool.tool })
                          }
                          className="board-focusable block max-w-full truncate text-left hover:underline"
                        >
                          <span className="font-medium">{tool.alias || tool.tool}</span>
                          <span className="block truncate text-faint-foreground">{tool.tool}</span>
                        </button>
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {formatInteger(tool.calls)}
                      </td>
                      <td
                        className={`px-2 py-1.5 text-right tabular-nums ${
                          tool.failed > 0 ? "text-destructive" : ""
                        }`}
                      >
                        {formatInteger(tool.failed)}
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {tool.avgDurationMs === null ? "—" : formatDuration(tool.avgDurationMs)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function SkillsSection({
  used,
  unused,
  installed,
  usedCount,
  now,
}: {
  used: InsightsAbilitiesResponse["skills"]["used"];
  unused: InsightsAbilitiesResponse["skills"]["unused"];
  installed: number;
  usedCount: number;
  now: number;
}) {
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const keyword = search.trim().toLowerCase();
  const maxCalls = Math.max(1, ...used.map((row) => row.calls));

  const filteredUnused = useMemo(() => {
    if (!keyword) return unused;
    return unused.filter(
      (item) =>
        (item.alias || "").toLowerCase().includes(keyword) ||
        item.name.toLowerCase().includes(keyword) ||
        skillSourceLabel(item.source).toLowerCase().includes(keyword),
    );
  }, [unused, keyword]);

  const groups = useMemo(() => {
    const map = new Map<string, typeof unused>();
    for (const item of filteredUnused) {
      const label = skillSourceLabel(item.source);
      const list = map.get(label) ?? [];
      list.push(item);
      map.set(label, list);
    }
    return [...map.entries()]
      .map(([label, items]) => ({
        label,
        items: [...items].sort((a, b) =>
          (a.alias || a.name).localeCompare(b.alias || b.name, "zh-CN"),
        ),
      }))
      .sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
  }, [filteredUnused]);

  const preview = filteredUnused.slice(0, 10);

  return (
    <BoardCard
      title="技能"
      subtitle={`已安装 ${formatInteger(installed)} 个 · 本期使用 ${formatInteger(
        usedCount,
      )} 个；技能按模型读取技能说明（skills_read）计次`}
    >
      <div className="grid gap-5 lg:grid-cols-[1.15fr_1fr]">
        <div className="min-w-0">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">使用榜</h3>
            <span className="text-[11px] text-muted-foreground">
              {formatInteger(used.length)} 个技能被使用
            </span>
          </div>
          {used.length === 0 ? (
            <EmptyState title="所选区间没有技能读取记录" compact />
          ) : (
            <ul className="divide-y divide-border/60">
              {used.map((row) => {
                const width = row.calls > 0 ? row.calls / maxCalls : 0;
                const meta = [
                  `Bot ${formatInteger(row.botCount)} 个`,
                  `最近 ${relativeTime(row.lastAt, now)}`,
                  row.durationSamples > 0 && row.avgDurationMs !== null
                    ? `平均耗时 ${formatDuration(row.avgDurationMs)}`
                    : "平均耗时 —",
                  row.failed > 0 ? `失败率 ${formatPercent(row.failureRate)}` : "",
                ].filter(Boolean);
                return (
                  <li key={row.name} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="truncate font-medium">{row.alias || row.name}</span>
                        {row.source ? (
                          <Badge title={row.source}>{skillSourceLabel(row.source)}</Badge>
                        ) : null}
                        {!row.installed ? (
                          <Badge
                            color="var(--board-warn)"
                            title="不在当前已安装技能清单中，不计入覆盖率"
                          >
                            未登记
                          </Badge>
                        ) : null}
                      </span>
                      <span className="shrink-0 tabular-nums">{formatInteger(row.calls)} 次</span>
                    </div>
                    {row.alias && row.alias !== row.name ? (
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {row.name}
                      </p>
                    ) : null}
                    <span
                      className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full"
                      style={{ background: "var(--board-track)" }}
                      aria-hidden="true"
                    >
                      <span
                        className="block h-full rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(0, width * 100)).toFixed(1)}%`,
                          background: "var(--board-series-4)",
                        }}
                      />
                    </span>
                    <p className="mt-1 text-[11px] text-muted-foreground">{meta.join(" · ")}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">未使用技能</h3>
            <span className="text-[11px] text-muted-foreground">
              未用 {formatInteger(unused.length)} 个 · 已安装 {formatInteger(installed)} 个
            </span>
          </div>
          <label className="relative mb-2 block">
            <Search
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索未使用技能名称或来源"
              aria-label="搜索未使用技能"
              className="board-input w-full pl-7 text-xs"
            />
          </label>
          {unused.length === 0 ? (
            <EmptyState title="所有已安装技能都在本期被使用过" compact />
          ) : filteredUnused.length === 0 ? (
            <EmptyState title="没有匹配的未使用技能" hint="换个关键词试试" compact />
          ) : expanded || keyword ? (
            <div className="board-scroll max-h-80 space-y-3 overflow-y-auto pr-1">
              {groups.map((group) => (
                <div key={group.label}>
                  <div className="mb-1 flex items-baseline justify-between text-[11px] text-muted-foreground">
                    <span>{group.label}</span>
                    <span className="tabular-nums">{formatInteger(group.items.length)} 个</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {group.items.map((item) => (
                      <span
                        key={item.name}
                        title={item.name}
                        className="max-w-full truncate rounded-md px-1.5 py-0.5 text-[11px]"
                        style={{ background: "var(--board-track)" }}
                      >
                        {item.alias || item.name}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1">
              {preview.map((item) => (
                <span
                  key={item.name}
                  title={`${item.alias || item.name} · ${skillSourceLabel(item.source)}`}
                  className="max-w-full truncate rounded-md px-1.5 py-0.5 text-[11px]"
                  style={{ background: "var(--board-track)" }}
                >
                  {item.alias || item.name}
                </span>
              ))}
            </div>
          )}
          {filteredUnused.length > preview.length || keyword ? (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className="board-focusable mt-2 w-full rounded-lg border border-border py-1.5 text-[11px] text-muted-foreground hover:bg-[var(--board-hover)] hover:text-foreground"
            >
              {expanded
                ? "收起"
                : `展开全部 ${formatInteger(filteredUnused.length)} 个（按来源分组）`}
            </button>
          ) : null}
        </div>
      </div>
      <div className="mt-4 space-y-1 text-[11px] leading-relaxed text-muted-foreground">
        <p>· 技能按模型读取技能说明（skills_read）计次，技能被读取即认为被使用。</p>
        <p>
          · 技能次数来自内核会话记录解析，历史可回填；耗时与精确成败来自 after_tool_call
          埋点，上线后才开始累积，之前显示「—」。
        </p>
        <p>· 细粒度耗时与冷门工具明细在「工具使用」页；埋点失败不会影响正常对话。</p>
      </div>
    </BoardCard>
  );
}
