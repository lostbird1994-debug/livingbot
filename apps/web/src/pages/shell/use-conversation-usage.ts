import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { SpaceQueries } from "../../lib/query";
import type { RpcClient } from "../../lib/rpc";

/**
 * Reuse the 1.0 scoped query cache for private, group and task conversations.
 * Never borrow the previous conversation's usage as placeholder data.
 *
 * Usage is recomputed once when a run finishes; idle conversations never poll.
 */
export function useConversationUsage({
  queries,
  target,
  enabled,
  running,
  revision,
}: {
  queries: SpaceQueries;
  target: Parameters<RpcClient["usage"]["thread"]>[0];
  enabled: boolean;
  running: boolean;
  revision?: string;
}) {
  const query = useQuery({
    ...queries.usage.thread.queryOptions({ input: target }),
    enabled,
    // Token totals sit beside the composer and never block the chat; switching back to a
    // recently read conversation reuses its numbers instead of starting a fresh scan.
    refetchOnMount: false,
  });
  const previous = useRef({ running, revision });
  useEffect(() => {
    const before = previous.current;
    previous.current = { running, revision };
    if (!enabled) return;
    const finished = before.running && !running;
    const revised = !running && before.revision !== revision;
    if (finished || revised) void query.refetch();
  }, [enabled, running, revision, query.refetch]);
  return query;
}
