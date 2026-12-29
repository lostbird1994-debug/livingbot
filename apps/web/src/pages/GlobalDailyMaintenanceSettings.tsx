import { Trans, useLingui } from "@lingui/react/macro";
import { formatClock, localizedClock } from "@livingbot/core";
import {
  NativeSelect,
  NativeSelectOption,
  SectionHeading,
  Spinner,
  Switch,
} from "@livingbot/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";
import {
  DEFAULT_MAINTENANCE_MINUTES,
  MAINTENANCE_KINDS,
  MAINTENANCE_OFFSETS,
  MAINTENANCE_TIME_SLOTS,
  type MaintenanceKind,
  clearGroupMaintenanceOverride,
  dailyMaintenanceRevision,
  maintenanceCron,
  readBotMaintenanceOverrides,
  readDailyMaintenanceDefaults,
  readGroupMaintenanceOverrides,
  resolveGroupMaintenance,
  subscribeDailyMaintenance,
  writeDailyMaintenanceDefaults,
  writeGroupMaintenanceOverride,
} from "../lib/daily-maintenance-pref";
import { spaceIdForBot } from "../lib/layered-settings";
import { Button } from "@livingbot/ui-web";
import { useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

function isMaintenanceKind(value: string | null | undefined): value is MaintenanceKind {
  return (MAINTENANCE_KINDS as readonly (string | null | undefined)[]).includes(value);
}

const ITEMS: Array<{ kind: MaintenanceKind; title: string; description: string }> = [
  { kind: "daily-review", title: "复盘对话", description: "写下记忆和技能" },
  { kind: "memory-organization", title: "整理记忆", description: "合并重复内容、压缩摘要" },
  { kind: "workspace-organization", title: "整理工作区", description: "清理重复文档和旧脚本" },
];

/**
 * Global defaults for the daily maintenance routines. Saving a value applies it to every Bot
 * that has not set its own; a Bot's own page can still override the time or an item.
 */
export function GlobalDailyMaintenanceSettings({ spaceId }: { spaceId?: string } = {}) {
  const { t, i18n } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const cache = useQueryClient();
  const botsQuery = useQuery(queries.spaces.list.queryOptions());
  const revision = useSyncExternalStore(
    subscribeDailyMaintenance,
    dailyMaintenanceRevision,
    () => 0,
  );
  void revision;
  const groupScope = spaceId !== undefined;
  const globalDefaults = readDailyMaintenanceDefaults();
  const groupOverrides = readGroupMaintenanceOverrides(spaceId);
  const defaults = groupScope ? resolveGroupMaintenance(spaceId) : globalDefaults;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseMinutes = defaults.minutes ?? DEFAULT_MAINTENANCE_MINUTES;
  const slots = MAINTENANCE_TIME_SLOTS.includes(baseMinutes)
    ? MAINTENANCE_TIME_SLOTS
    : [...MAINTENANCE_TIME_SLOTS, baseMinutes].sort((a, b) => a - b);

  /** In global scope a Bot is skipped when it or its group set the field on its own. */
  function inheritedSkip(botId: string, change: { minutes?: number; kind?: MaintenanceKind }) {
    const botOverrides = readBotMaintenanceOverrides(botId);
    if (change.minutes !== undefined) {
      if (botOverrides.minutes !== undefined) return true;
      if (groupScope) return false;
      return readGroupMaintenanceOverrides(spaceIdForBot(botId)).minutes !== undefined;
    }
    if (change.kind !== undefined) {
      if (botOverrides.items?.[change.kind] !== undefined) return true;
      if (groupScope) return false;
      return (
        readGroupMaintenanceOverrides(spaceIdForBot(botId)).items?.[change.kind] !== undefined
      );
    }
    return false;
  }

  async function applyChanges(
    write: () => void,
    skip: (botId: string, change: { minutes?: number; kind?: MaintenanceKind }) => boolean,
    changes: Array<{ minutes?: number; kind?: MaintenanceKind; active?: boolean }>,
  ) {
    setPending(true);
    setError(null);
    write();
    try {
      const bots = (botsQuery.data?.spaces ?? []).flatMap((space) =>
        space.bots
          .map((bot) => ({ id: bot.id, spaceId: bot.spaceId ?? space.id }))
          .filter((bot) => !groupScope || bot.spaceId === spaceId),
      );
      const routineLists = await Promise.all(
        bots.map(async (bot) => ({
          botId: bot.id,
          routines: await rpc.routines.list({ botId: bot.id }),
        })),
      );
      await Promise.all(
        routineLists.flatMap(({ botId, routines }) => {
          const updates = routines.flatMap((routine) => {
            if (!isMaintenanceKind(routine.builtinKind)) return [];
            const kind = routine.builtinKind;
            return changes.flatMap((change) => {
              if (skip(botId, change)) return [];
              if (change.minutes !== undefined)
                return [
                  rpc.routines.update({
                    routineId: routine.id,
                    crons: [maintenanceCron(change.minutes + MAINTENANCE_OFFSETS[kind])],
                  }),
                ];
              if (change.kind === kind)
                return [rpc.routines.update({ routineId: routine.id, active: change.active })];
              return [];
            });
          });
          return [
            ...updates,
            cache.invalidateQueries({
              queryKey: queries.routines.list.queryKey({ input: { botId } }),
            }),
          ];
        }),
      );
    } catch (cause) {
      setError(errorText(cause, t`Could not save daily maintenance settings`));
    } finally {
      setPending(false);
    }
  }

  function setBase(minutes: number) {
    void applyChanges(
      () =>
        groupScope
          ? writeGroupMaintenanceOverride(spaceId, { minutes })
          : writeDailyMaintenanceDefaults({ minutes }),
      inheritedSkip,
      [{ minutes }],
    );
  }

  function setOne(kind: MaintenanceKind, active: boolean) {
    void applyChanges(
      () =>
        groupScope
          ? writeGroupMaintenanceOverride(spaceId, { items: { [kind]: active } })
          : writeDailyMaintenanceDefaults({ items: { [kind]: active } }),
      inheritedSkip,
      [{ kind, active }],
    );
  }

  function setAll(active: boolean) {
    const items = Object.fromEntries(MAINTENANCE_KINDS.map((kind) => [kind, active])) as Record<
      MaintenanceKind,
      boolean
    >;
    void applyChanges(
      () =>
        groupScope
          ? writeGroupMaintenanceOverride(spaceId, { items })
          : writeDailyMaintenanceDefaults({ items }),
      inheritedSkip,
      MAINTENANCE_KINDS.map((kind) => ({ kind, active })),
    );
  }

  /** Group scope: stop overriding the time and hand the global time back to group Bots. */
  function followGlobalTime() {
    if (spaceId === undefined) return;
    const minutes = readDailyMaintenanceDefaults().minutes;
    clearGroupMaintenanceOverride(spaceId, "minutes");
    void applyChanges(
      () => undefined,
      (botId) => readBotMaintenanceOverrides(botId).minutes !== undefined,
      [{ minutes }],
    );
  }

  function followGlobalItem(kind: MaintenanceKind) {
    if (spaceId === undefined) return;
    const active = readDailyMaintenanceDefaults().items[kind];
    clearGroupMaintenanceOverride(spaceId, kind);
    void applyChanges(
      () => undefined,
      (botId) => readBotMaintenanceOverrides(botId).items?.[kind] !== undefined,
      [{ kind, active }],
    );
  }

  const enabled = MAINTENANCE_KINDS.some((kind) => defaults.items[kind]);

  if (botsQuery.isPending) {
    return <Spinner aria-label={t`Loading…`} />;
  }

  return (
    <section className="space-y-4 text-sm" data-testid={groupScope ? "group-daily-maintenance" : "global-daily-maintenance"}>
      <SectionHeading>
        <Trans>Daily maintenance</Trans>
      </SectionHeading>
      <p className="text-muted-foreground">
        {groupScope
          ? "这个分组里没单独设置过的 Bot 跟随这里；分组没改的项跟随全局设置。"
          : "这里是所有 Bot 的默认设置。改过分组或单独改过的 Bot 会保留自己的设置，其余 Bot 都跟随这里。"}
      </p>
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <span>{t`Enabled`}</span>
          <Switch
            aria-label={t`Enabled`}
            checked={enabled}
            disabled={pending}
            onCheckedChange={setAll}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>{t`Every day`}</span>
          <NativeSelect
            size="sm"
            value={String(baseMinutes)}
            aria-label={t`Time of day`}
            disabled={pending}
            onChange={(event) => setBase(Number(event.target.value))}
          >
            {slots.map((minutes) => (
              <NativeSelectOption key={minutes} value={String(minutes)}>
                {localizedClock(
                  formatClock(Math.floor(minutes / 60), minutes % 60),
                  i18n.locale,
                )}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        {groupScope && groupOverrides.minutes !== undefined ? (
          <div className="flex items-center justify-between gap-2 text-caption text-muted-foreground">
            <span>这个分组的时间是单独设置的</span>
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={followGlobalTime}>
              恢复跟随全局
            </Button>
          </div>
        ) : null}
        <div className="rounded-xl border border-border">
          <p className="border-b border-border px-3 py-2 text-muted-foreground">
            {t`Includes ${ITEMS.length} items`}
          </p>
          <ul className="divide-y divide-border">
            {ITEMS.map((item) => (
              <li key={item.kind} className="flex items-center justify-between gap-4 px-3 py-2.5">
                <div>
                  <p className="text-foreground">{item.title}</p>
                  <p className="text-caption text-muted-foreground">{item.description}</p>
                  {groupScope && groupOverrides.items?.[item.kind] !== undefined ? (
                    <button
                      type="button"
                      className="text-caption text-muted-foreground underline underline-offset-2"
                      disabled={pending}
                      onClick={() => followGlobalItem(item.kind)}
                    >
                      单独设置 · 恢复跟随全局
                    </button>
                  ) : null}
                </div>
                <Switch
                  aria-label={item.title}
                  checked={defaults.items[item.kind]}
                  disabled={pending}
                  onCheckedChange={(value) => setOne(item.kind, value)}
                />
              </li>
            ))}
          </ul>
        </div>
        <p className="text-caption text-muted-foreground">
          <Trans>The items run about ten minutes apart, starting at this time.</Trans>
        </p>
        {error ? (
          <p role="alert" className="text-caption text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
