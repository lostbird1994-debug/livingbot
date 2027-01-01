import { useLingui } from "@lingui/react/macro";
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

const STATE_COLOR: Record<InsightsAbilityConnectorRow["state"], string> = {
  connected: "var(--board-success)",
  configured: "var(--board-info)",
  disabled: "var(--board-cancel)",
  unknown: "var(--board-warn)",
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
  const { t } = useLingui();
  const summary = abilities.summary;
  const installedSub = t`Skills ${formatInteger(summary.installed.skills)} · Connectors ${formatInteger(
    summary.installed.connectors,
  )} · Tools ${formatInteger(summary.installed.tools)}`;
  const usedSub = t`Skills ${formatInteger(summary.used.skills)} · Connectors ${formatInteger(
    summary.used.connectors,
  )} · Tools ${formatInteger(summary.used.tools)}`;
  const stats: StatItem[] = [
    {
      key: "installed",
      label: t`Installed shared abilities`,
      value: formatInteger(summary.installed.total),
      sub: installedSub,
    },
    {
      key: "used",
      label: t`Used this period`,
      value: formatInteger(summary.used.total),
      sub: usedSub,
    },
    {
      key: "coverage",
      label: t`Coverage`,
      value: formatPercent(summary.coverage),
      sub: t`Used ÷ installed`,
    },
    {
      key: "zeroUsed",
      label: t`Never used`,
      value: formatInteger(summary.zeroUsed),
      sub: t`Not used at all this period`,
    },
    {
      key: "uses",
      label: t`Uses this period`,
      value: formatInteger(summary.uses),
      sub: t`Skill reads + connector calls`,
    },
    {
      key: "bots",
      label: t`Bots covered`,
      value: formatInteger(summary.bots),
      sub: t`Used a shared ability this period`,
    },
  ];
  const { used, unused, installed, usedCount } = abilities.skills;
  return (
    <div className="space-y-4">
      <StatStrip items={stats} deltaTitle={ctx.compareLabel} />
      <ConnectorsSection connectors={abilities.connectors} ctx={ctx} />
      <SkillsSection
        used={used}
        unused={unused}
        installed={installed}
        usedCount={usedCount}
        now={ctx.now}
      />
      <BoardCard
        title={t`Tools`}
        subtitle={t`Tool details, durations and rarely used tools live on the Tool usage tab`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2 text-xs">
              <span className="font-medium tabular-nums">
                {formatInteger(abilities.tools.used)} / {formatInteger(abilities.tools.installed)}
              </span>
              <span className="text-muted-foreground">{t`tools used this period`}</span>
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
            {t`View all tools`}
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
  const { t } = useLingui();
  if (!connectors.length) {
    return (
      <BoardCard title={t`Connected apps (MCP)`}>
        <EmptyState title={t`No connected apps configured`} compact />
      </BoardCard>
    );
  }
  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-2 px-1">
        <h2 className="text-sm font-medium">{t`Connected apps (MCP)`}</h2>
        <span className="text-[11px] text-muted-foreground">
          {t`${formatInteger(connectors.length)} connectors in total`}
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
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const stateColor = STATE_COLOR[row.state];
  const stateLabel =
    row.state === "connected"
      ? t`Connected`
      : row.state === "configured"
        ? t`Enabled`
        : row.state === "disabled"
          ? t`Disabled`
          : t`Unknown`;
  return (
    <article className="board-card min-w-0 p-4 md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <span className="truncate">{row.name}</span>
            <Badge color={stateColor} title={row.reason}>
              {stateLabel}
            </Badge>
          </h3>
          {row.reason ? (
            <p className="mt-0.5 text-[11px] text-muted-foreground">{row.reason}</p>
          ) : null}
        </div>
        <span className="text-[11px] text-muted-foreground">
          {t`Last used ${relativeTime(row.lastAt, ctx.now)}`}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2.5 text-xs sm:grid-cols-4">
        <MetricCell label={t`Calls`} value={formatInteger(row.calls)} />
        <MetricCell
          label={t`Failure rate`}
          value={
            <span className={row.failed > 0 ? "text-destructive" : undefined}>
              {formatPercent(row.failureRate)}
            </span>
          }
        />
        <MetricCell
          label={t`Avg duration`}
          value={
            row.durationSamples > 0 && row.avgDurationMs !== null
              ? formatDuration(row.avgDurationMs)
              : "—"
          }
        />
        <MetricCell label={t`Bots using it`} value={formatInteger(row.botCount)} />
      </div>
      {row.calls === 0 ? (
        <p className="mt-3 text-[11px] text-muted-foreground">
          {row.connected
            ? t`No calls in this range (never used, or not in this period)`
            : t`Connector not ready; no calls in this range`}
        </p>
      ) : null}
      {row.topTools.length > 0 && !expanded ? (
        <div className="mt-3">
          <div className="mb-1 text-[11px] text-muted-foreground">{t`Most called tools`}</div>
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
                    {t`${formatInteger(tool.calls)} calls`}
                    {tool.failed > 0 ? ` · ${t`${formatInteger(tool.failed)} failures`}` : ""}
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
            {expanded
              ? t`Hide per-tool calls`
              : t`Show all ${formatInteger(row.tools.length)} tools`}
          </button>
          {expanded ? (
            <div className="mt-2 max-h-64 overflow-y-auto board-scroll rounded-lg border border-border">
              <p className="px-2 pt-1.5 text-[11px] text-muted-foreground">
                {t`Click a tool name to filter it on the Tool usage tab`}
              </p>
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="border-b border-border text-left text-muted-foreground">
                    <th className="px-2 py-1.5 font-normal">{t`Tool`}</th>
                    <th className="px-2 py-1.5 text-right font-normal">{t`Calls`}</th>
                    <th className="px-2 py-1.5 text-right font-normal">{t`Failed`}</th>
                    <th className="px-2 py-1.5 text-right font-normal">{t`Avg duration`}</th>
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
                          <span className="block truncate text-muted-foreground">{tool.tool}</span>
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
  const { t, i18n } = useLingui();
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const keyword = search.trim().toLowerCase();
  const maxCalls = Math.max(1, ...used.map((row) => row.calls));
  const collator = i18n.locale || "en";

  const filteredUnused = useMemo(() => {
    if (!keyword) return unused;
    return unused.filter(
      (item) =>
        (item.alias || "").toLowerCase().includes(keyword) ||
        item.name.toLowerCase().includes(keyword) ||
        skillSourceLabel(item.source).toLowerCase().includes(keyword),
    );
  }, [unused, keyword, collator]);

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
          (a.alias || a.name).localeCompare(b.alias || b.name, collator),
        ),
      }))
      .sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
  }, [filteredUnused, collator]);

  const preview = filteredUnused.slice(0, 10);

  return (
    <BoardCard
      title={t`Skills`}
      subtitle={t`${formatInteger(installed)} installed · ${formatInteger(usedCount)} used this period; counted when the model reads the skill's instructions (skills_read)`}
    >
      <div className="grid gap-5 lg:grid-cols-[1.15fr_1fr]">
        <div className="min-w-0">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium">{t`Most used`}</h3>
            <span className="text-[11px] text-muted-foreground">
              {t`${formatInteger(used.length)} skills used`}
            </span>
          </div>
          {used.length === 0 ? (
            <EmptyState title={t`No skill reads in this range`} compact />
          ) : (
            <ul className="divide-y divide-border/60">
              {used.map((row) => {
                const width = row.calls > 0 ? row.calls / maxCalls : 0;
                const meta = [
                  t`${formatInteger(row.botCount)} bots`,
                  t`last ${relativeTime(row.lastAt, now)}`,
                  row.durationSamples > 0 && row.avgDurationMs !== null
                    ? t`avg ${formatDuration(row.avgDurationMs)}`
                    : t`avg —`,
                  row.failed > 0 ? t`failure rate ${formatPercent(row.failureRate)}` : "",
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
                            title={t`Not in the currently installed skills list; excluded from coverage`}
                          >
                            {t`Unlisted`}
                          </Badge>
                        ) : null}
                      </span>
                      <span className="shrink-0 tabular-nums">{t`${formatInteger(row.calls)} calls`}</span>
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
            <h3 className="text-xs font-medium">{t`Unused skills`}</h3>
            <span className="text-[11px] text-muted-foreground">
              {t`${formatInteger(unused.length)} unused · ${formatInteger(installed)} installed`}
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
              placeholder={t`Search unused skills by name or source`}
              aria-label={t`Search unused skills`}
              className="board-input w-full pl-7 text-xs"
            />
          </label>
          {unused.length === 0 ? (
            <EmptyState title={t`All installed skills were used this period`} compact />
          ) : filteredUnused.length === 0 ? (
            <EmptyState title={t`No matching unused skills`} hint={t`Try another keyword`} compact />
          ) : expanded || keyword ? (
            <div className="board-scroll max-h-80 space-y-3 overflow-y-auto pr-1">
              {groups.map((group) => (
                <div key={group.label}>
                  <div className="mb-1 flex items-baseline justify-between text-[11px] text-muted-foreground">
                    <span>{group.label}</span>
                    <span className="tabular-nums">{formatInteger(group.items.length)}</span>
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
                ? t`Show less`
                : t`Show all ${formatInteger(filteredUnused.length)} (grouped by source)`}
            </button>
          ) : null}
        </div>
      </div>
      <div className="mt-4 space-y-1 text-[11px] leading-relaxed text-muted-foreground">
        <p>
          {t`· Skills are counted when the model reads the skill's instructions (skills_read); any read counts as used.`}
        </p>
        <p>
          {t`· Skill counts are parsed from kernel session records, so history can be backfilled; durations and pass/fail come from after_tool_call instrumentation and only accumulate from launch onward — earlier periods show "—".`}
        </p>
        <p>
          {t`· Fine-grained durations and rarely used tools live on the Tool usage tab; instrumentation failures never affect normal chats.`}
        </p>
      </div>
    </BoardCard>
  );
}
