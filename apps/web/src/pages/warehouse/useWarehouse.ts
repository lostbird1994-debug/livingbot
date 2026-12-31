import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listSources, readIntegrations, readWarehouseSettings, sourceMap } from "./api";

export const WAREHOUSE_KEY = ["warehouse"] as const;

function busy(
  list:
    | {
        status: string;
        runtime?: { state?: string };
        organize?: {
          status?: string;
          explore?: { status?: string; pendingQuestion?: unknown };
        };
      }[]
    | undefined,
): boolean {
  return Boolean(
    list?.some(
      (source) =>
        source.status === "scanning" ||
        source.runtime?.state === "starting" ||
        source.organize?.status === "organizing" ||
        source.organize?.explore?.status === "running" ||
        source.organize?.explore?.status === "waiting" ||
        Boolean(source.organize?.explore?.pendingQuestion),
    ),
  );
}

/** Sources list; polls every 1.2s only while something is scanning, starting or being curated. */
export function useWarehouseSources() {
  return useQuery({
    queryKey: [...WAREHOUSE_KEY, "sources"],
    queryFn: listSources,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => (busy(query.state.data) ? 1200 : false),
  });
}

export function useSourceMap(
  sourceId: string,
  options: { depth?: number; enabled?: boolean; scannedAt?: string } = {},
) {
  const { depth, enabled = true, scannedAt = "" } = options;
  return useQuery({
    queryKey: [...WAREHOUSE_KEY, "map", sourceId, String(depth ?? "all"), scannedAt],
    queryFn: () => sourceMap(sourceId, depth !== undefined ? { depth } : {}),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useWarehouseIntegrations(enabled = true) {
  return useQuery({
    queryKey: [...WAREHOUSE_KEY, "integrations"],
    queryFn: readIntegrations,
    enabled,
    staleTime: 0,
  });
}

export function useWarehouseSettings(enabled = true) {
  return useQuery({
    queryKey: [...WAREHOUSE_KEY, "settings"],
    queryFn: readWarehouseSettings,
    enabled,
    staleTime: 0,
  });
}

/** Invalidate every warehouse query after a write so cards and maps stay truthful. */
export function useRefreshWarehouse(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: WAREHOUSE_KEY }).then(() => undefined);
}
