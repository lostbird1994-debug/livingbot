import { Trans, useLingui } from "@lingui/react/macro";
import { formatClock, localizedClock } from "@livingbot/core";
import {
  Button,
  NativeSelect,
  NativeSelectOption,
  SectionHeading,
  Spinner,
  Switch,
} from "@livingbot/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useSyncExternalStore } from "react";
import {
  clearBotMaintenanceOverride,
  dailyMaintenanceRevision,
  resolveBotMaintenance,
  resolveGroupMaintenance,
  setBotMaintenanceOverride,
  subscribeDailyMaintenance,
} from "../lib/daily-maintenance-pref";
import { useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

const KINDS = ["daily-review", "memory-organization", "workspace-organization"] as const;
type MaintenanceKind = (typeof KINDS)[number];

/** Each item keeps its own built-in routine; the shared time only spaces them apart. */
const OFFSETS: Record<MaintenanceKind, number> = {
  "daily-review": 0,
  "memory-organization": 10,
  "workspace-organization": 20,
};

const FALLBACK_MINUTES = 18 * 60;
const HALF_HOURS = Array.from({ length: 48 }, (_, index) => index * 30);

function dailyMinutes(cron: string | undefined): number | null {
  const match = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/.exec(cron?.trim() ?? "");
  if (!match) return null;
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function wrapMinutes(minutes: number): number {
  return ((minutes % 1440) + 1440) % 1440;
}

function dailyCron(minutes: number): string {
  const time = wrapMinutes(minutes);
  return `${time % 60} ${Math.floor(time / 60)} * * *`;
}

/**
 * One switch and one time for the three daily maintenance routines of a Bot. Each stays a
 * separate built-in routine in the background, ten minutes apart so they never overlap.
 */
export function DailyMaintenanceSettings({ botId }: { botId: string }) {
  const { t, i18n } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const cache = useQueryClient();
  const list = useQuery(queries.routines.list.queryOptions({ input: { botId } }));
  const [error, setError] = useState<string | null>(null);
  const revision = useSyncExternalStore(
    subscribeDailyMaintenance,
    dailyMaintenanceRevision,
    () => 0,
  );
  const resolved = resolveBotMaintenance(botId);
  const groupDefaults = resolveGroupMaintenance(resolved.groupId);
  const overrides = resolved.botOverrides;
  const groupOverrides = resolved.groupOverrides;
  // Where a Bot switch lands when it stops overriding: its group when the group set it, else global.
  const followKind = (field: "minutes" | MaintenanceKind) => {
    const groupOwns =
      field === "minutes"
        ? groupOverrides.minutes !== undefined
        : groupOverrides.items?.[field] !== undefined;
    return groupOwns ? "分组" : "全局";
  };
  void revision;

  const items = [
    {
      kind: "daily-review" as const,
      title: t`Review conversations`,
      description: t`Write down memories and skills`,
    },
    {
      kind: "memory-organization" as const,
      title: t`Tidy memory`,
      description: t`Merge duplicates and compress summaries`,
    },
    {
      kind: "workspace-organization" as const,
      title: t`Tidy workspace`,
      description: t`Clear duplicate documents and old scripts`,
    },
  ];
  const routineOf = (kind: MaintenanceKind) =>
    list.data?.find((item) => item.builtinKind === kind);
  const present = KINDS.flatMap((kind) => {
    const routine = routineOf(kind);
    return routine ? [{ kind, routine }] : [];
  });
  const enabled = present.some(({ routine }) => routine.active);
  const itemsLabel =
    present.length === 1 ? t`Includes 1 item` : t`Includes ${present.length} items`;
  const baseMinutes =
    resolved.value.minutes ?? dailyMinutes(routineOf("daily-review")?.crons[0]) ?? FALLBACK_MINUTES;
  const slots = HALF_HOURS.includes(baseMinutes)
    ? HALF_HOURS
    : [...HALF_HOURS, baseMinutes].sort((a, b) => a - b);

  const refresh = () =>
    cache.invalidateQueries({
      queryKey: queries.routines.list.queryKey({ input: { botId } }),
    });
  const save = useMutation({
    mutationFn: async (updates: { routineId: string; active?: boolean; crons?: string[] }[]) => {
      await Promise.all(
        updates.map(({ routineId, active, crons }) =>
          rpc.routines.update({
            routineId,
            ...(active === undefined ? {} : { active }),
            ...(crons === undefined ? {} : { crons }),
          }),
        ),
      );
    },
    onSuccess: () => setError(null),
    onError: (cause) => setError(errorText(cause, t`Could not save daily maintenance settings`)),
    onSettled: refresh,
  });

  function setAll(active: boolean) {
    setError(null);
    for (const kind of KINDS) {
      if (routineOf(kind)) setBotMaintenanceOverride(botId, { items: { [kind]: active } });
    }
    save.mutate(present.map(({ routine }) => ({ routineId: routine.id, active })));
  }
  function setOne(kind: MaintenanceKind, active: boolean) {
    const routine = routineOf(kind);
    if (!routine) return;
    setError(null);
    setBotMaintenanceOverride(botId, { items: { [kind]: active } });
    save.mutate([{ routineId: routine.id, active }]);
  }
  function setBase(minutes: number) {
    setError(null);
    setBotMaintenanceOverride(botId, { minutes });
    save.mutate(
      present.map(({ kind, routine }) => ({
        routineId: routine.id,
        crons: [dailyCron(minutes + OFFSETS[kind])],
      })),
    );
  }
  function followGlobalTime() {
    setError(null);
    const minutes = groupDefaults.minutes;
    clearBotMaintenanceOverride(botId, "minutes");
    save.mutate(
      present.map(({ kind, routine }) => ({
        routineId: routine.id,
        crons: [dailyCron(minutes + OFFSETS[kind])],
      })),
    );
  }
  function followGlobalItem(kind: MaintenanceKind) {
    const routine = routineOf(kind);
    if (!routine) return;
    setError(null);
    clearBotMaintenanceOverride(botId, kind);
    save.mutate([{ routineId: routine.id, active: groupDefaults.items[kind] }]);
  }

  return (
    <section className="space-y-4 text-sm" data-testid="daily-maintenance-settings">
      <SectionHeading>
        <Trans>Daily maintenance</Trans>
      </SectionHeading>
      <p className="text-muted-foreground">
        {present.length === KINDS.length ? (
          <Trans>
            Once a day: review the day's conversations, tidy memory, and tidy the workspace.
          </Trans>
        ) : (
          <Trans>Once a day, these run on their own.</Trans>
        )}
      </p>
      <p className="text-caption text-muted-foreground">
        默认跟随{groupOverrides.minutes !== undefined || groupOverrides.items ? "分组" : "全局"}设置（每天{" "}
        {localizedClock(
          formatClock(Math.floor(groupDefaults.minutes / 60), groupDefaults.minutes % 60),
          i18n.locale,
        )}
        ）；单独改动只对这个 Bot 生效。
      </p>
      {list.isPending ? (
        <Spinner aria-label={t`Loading…`} />
      ) : list.isError ? (
        <p role="alert" className="text-destructive">
          <Trans>Could not load daily maintenance settings</Trans>
          <Button variant="text" onClick={() => void list.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </p>
      ) : present.length === 0 ? (
        <p className="text-muted-foreground">
          <Trans>No daily maintenance for this Bot yet.</Trans>
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <span>{t`Enabled`}</span>
            <Switch
              aria-label={t`Enabled`}
              checked={resolved.value.items ? Object.values(resolved.value.items).some(Boolean) : enabled}
              disabled={save.isPending}
              onCheckedChange={setAll}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{t`Every day`}</span>
            <NativeSelect
              size="sm"
              value={String(baseMinutes)}
              aria-label={t`Time of day`}
              disabled={save.isPending}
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
          {overrides.minutes !== undefined ? (
            <div className="flex items-center justify-between gap-2 text-caption text-muted-foreground">
              <span>这个 Bot 的时间是单独设置的</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={save.isPending}
                onClick={followGlobalTime}
              >
                {`恢复跟随${followKind("minutes")}`}
              </Button>
            </div>
          ) : null}
          <div className="rounded-xl border border-border">
            <p className="border-b border-border px-3 py-2 text-muted-foreground">{itemsLabel}</p>
            <ul className="divide-y divide-border">
              {items
                .filter((item) => routineOf(item.kind))
                .map((item) => (
                  <li
                    key={item.kind}
                    className="flex items-center justify-between gap-4 px-3 py-2.5"
                  >
                    <div>
                      <p className="text-foreground">{item.title}</p>
                      <p className="text-caption text-muted-foreground">{item.description}</p>
                      {overrides.items?.[item.kind] !== undefined ? (
                        <button
                          type="button"
                          className="text-caption text-muted-foreground underline underline-offset-2"
                          disabled={save.isPending}
                          onClick={() => followGlobalItem(item.kind)}
                        >
                          {`单独设置 · 恢复跟随${followKind(item.kind)}`}
                        </button>
                      ) : null}
                    </div>
                    <Switch
                      aria-label={item.title}
                      checked={routineOf(item.kind)?.active ?? false}
                      disabled={save.isPending}
                      onCheckedChange={(value) => setOne(item.kind, value)}
                    />
                  </li>
                ))}
            </ul>
          </div>
          {present.length > 1 ? (
            <p className="text-caption text-muted-foreground">
              <Trans>The items run about ten minutes apart, starting at this time.</Trans>
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-caption text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
