import { Trans, useLingui } from "@lingui/react/macro";
import type { CronPreset } from "@livingbot/core";
import { cronFromPreset, presetFromCron } from "@livingbot/core";
import { Button, SectionHeading, Spinner, Switch } from "@livingbot/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";
import { RoutineSchedule } from "./RoutineSchedule";

const DEFAULT_PRESET: CronPreset = presetFromCron("0 18 * * *");

/**
 * Settings for the system Daily review routine. The native cron owns the timer; this
 * only changes whether it runs and when, through the same routine channel as any other
 * schedule.
 */
export function DailyReviewSettings({ botId }: { botId: string }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const cache = useQueryClient();
  const list = useQuery(queries.routines.list.queryOptions({ input: { botId } }));
  const routine = list.data?.find((item) => item.builtinKind === "daily-review");
  const [active, setActive] = useState(false);
  const [preset, setPreset] = useState<CronPreset>(DEFAULT_PRESET);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!routine) return;
    setActive(routine.active);
    setPreset(routine.crons[0] ? presetFromCron(routine.crons[0]) : DEFAULT_PRESET);
  }, [routine?.id, routine?.active, routine?.crons[0] ?? ""]);
  const save = useMutation({
    mutationFn: async (next: { active: boolean; preset: CronPreset }) => {
      if (!routine) return;
      await rpc.routines.update({
        routineId: routine.id,
        active: next.active,
        crons: [cronFromPreset(next.preset)],
        timezone: routine.timezone,
      });
    },
    onSuccess: async () => {
      setError(null);
      await cache.invalidateQueries({
        queryKey: queries.routines.list.queryKey({ input: { botId } }),
      });
    },
    onError: (cause) => setError(errorText(cause, t`Could not save daily review settings`)),
  });
  return (
    <section className="space-y-4 text-sm" data-testid="daily-review-settings">
      <SectionHeading>
        <Trans>Daily review</Trans>
      </SectionHeading>
      {list.isPending ? (
        <Spinner aria-label={t`Loading…`} />
      ) : list.isError ? (
        <p role="alert" className="text-destructive">
          <Trans>Could not load daily review settings</Trans>
          <Button variant="text" onClick={() => void list.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </p>
      ) : !routine ? (
        <p className="text-muted-foreground">
          <Trans>No daily review for this Bot yet.</Trans>
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <span>{t`Enabled`}</span>
            <Switch
              aria-label={t`Enabled`}
              checked={active}
              disabled={save.isPending}
              onCheckedChange={(value) => {
                setActive(value);
                save.mutate({ active: value, preset });
              }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{t`Schedule`}</span>
            <RoutineSchedule
              value={preset}
              onChange={(next) => {
                setPreset(next);
                save.mutate({ active, preset: next });
              }}
            />
          </div>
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
