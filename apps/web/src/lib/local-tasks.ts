import type { RoutinesOverviewOutput } from "@livingbot/contracts";
import { RoutinesOverviewOutputSchema } from "@livingbot/contracts";
import type { LocalAbilityRequest } from "./local-abilities";
import { localAbilityRequest } from "./local-abilities";
import { localConnection } from "./local-workbench";

type NativeRoutine = { id: string; revision?: string; enabled: boolean };

export type RoutineRunNowResult = { started: boolean; deferred: boolean };

export type RoutineBulkResult = {
  changed: string[];
  skipped: Array<{ id: string; reason: string }>;
  failed: Array<{ id: string; reason: string }>;
};

/**
 * The task board's local endpoints: the routine overview plus in-place controls
 * (toggle, run now, retry a failed run). Each call resolves the current connection.
 */
export function createLocalTaskBoardClient(request: LocalAbilityRequest) {
  const get = <T>(path: string) => request<T>(path);
  const post = <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: "POST",
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const routinePath = (id: string) => `/api/routines/${encodeURIComponent(id)}`;
  async function refreshed(id: string): Promise<NativeRoutine> {
    const native = await post<NativeRoutine>(`${routinePath(id)}/refresh`);
    if (!native.revision) throw new Error("这个定时任务还没有准备好，请稍后再试");
    return native;
  }
  return {
    overview: async (): Promise<RoutinesOverviewOutput> =>
      RoutinesOverviewOutputSchema.parse(await get<unknown>("/api/tasks/routines")),
    setRoutineEnabled: async (id: string, enabled: boolean) => {
      const native = await refreshed(id);
      return post<NativeRoutine>(`${routinePath(id)}/access`, {
        revision: native.revision,
        enabled,
      });
    },
    /** Pauses or resumes a batch in one request; the server refreshes each routine before writing. */
    setRoutinesEnabled: (ids: string[], enabled: boolean) =>
      post<RoutineBulkResult>("/api/routines/bulk-access", { ids, enabled }),
    runRoutineNow: async (id: string): Promise<RoutineRunNowResult> => {
      const native = await refreshed(id);
      const result = await post<{ runId?: string | null; deferred?: boolean }>(
        `${routinePath(id)}/run`,
        { revision: native.revision },
      );
      return { started: Boolean(result.runId) && result.deferred !== true, deferred: result.deferred === true };
    },
    setIdleReviewEnabled: (enabled: boolean) =>
      post<{ enabled: boolean }>("/api/system/idle-review", { enabled }),
    runIdleReviewNow: () =>
      post<{ result: "triggered" | "running" | "empty" }>("/api/system/idle-review/run", {}),
    /**
     * Creates a routine straight through the native schedule endpoint. Used for one-shots:
     * the typed routine contract has no `runAt` on create, so a "once" schedule can only be
     * armed through this route.
     */
    createRoutine: async (input: {
      botId: string;
      name: string;
      message: string;
      schedule:
        | { kind: "cron"; expr: string; tz: string }
        | { kind: "at"; at: string }
        | { kind: "every"; everyMs: number };
      runInBackground?: boolean;
    }) => {
      const conversation = await post<{ id: string }>(
        `/api/bots/${encodeURIComponent(input.botId)}/private-conversation`,
      );
      const execution = input.runInBackground ? await post<{ id: string }>(
        `/api/conversations/${encodeURIComponent(conversation.id)}/background-session`,
        { title: `定时：${input.name}` },
      ) : undefined;
      return post<{ id: string }>("/api/routines", {
        id: crypto.randomUUID(),
        botId: input.botId,
        conversationId: conversation.id,
        ...(execution ? { executionConversationId: execution.id } : {}),
        name: input.name,
        message: input.message,
        schedule: input.schedule,
      });
    },
    retryRun: (runId: string) =>
      post<{ runId: string; messageId: string; seq: number }>(
        `/api/runs/${encodeURIComponent(runId)}/retry`,
        {},
      ),
  };
}

export type LocalTaskBoardClient = ReturnType<typeof createLocalTaskBoardClient>;

/** Resolves the current connection for every call so reconnect/sign-out cannot keep a stale token. */
export async function localTaskBoard(): Promise<LocalTaskBoardClient> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  return createLocalTaskBoardClient(localAbilityRequest(connection));
}
