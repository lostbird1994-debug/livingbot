import { localConnection } from "../../lib/local-workbench";
import type {
  ActionName,
  AddSourceInput,
  MapSlice,
  RuntimeView,
  WarehouseFeishuIntegration,
  WarehouseSettings,
  WarehouseSource,
} from "./types";

export type WarehouseRequestInit = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
};

export async function warehouseRequest<T>(path: string, init?: WarehouseRequestInit): Promise<T> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  const response = await fetch(`${connection.origin}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await response.text();
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : undefined;
  } catch {
    value = undefined;
  }
  if (!response.ok) {
    const message =
      value && typeof value === "object" && typeof (value as { error?: unknown }).error === "string"
        ? (value as { error: string }).error
        : `请求失败（${response.status}）`;
    throw new Error(message);
  }
  return value as T;
}

export async function listSources(): Promise<WarehouseSource[]> {
  const result = await warehouseRequest<{ sources: WarehouseSource[] }>("/api/warehouse/sources");
  return result.sources ?? [];
}

export async function addSource(input: AddSourceInput): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>("/api/warehouse/sources", {
    method: "POST",
    body: input,
  });
  return result.source;
}

export async function updateSource(
  id: string,
  patch: { name?: string; botIds?: string[] },
): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}`,
    { method: "PATCH", body: patch },
  );
  return result.source;
}

export function removeSource(id: string): Promise<{ ok: boolean }> {
  return warehouseRequest<{ ok: boolean }>(`/api/warehouse/sources/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function refreshSource(id: string): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/refresh`,
    { method: "POST" },
  );
  return result.source;
}

export async function relocateSource(id: string, locator: string): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/relocate`,
    { method: "POST", body: { locator } },
  );
  return result.source;
}

export function sourceAction(
  id: string,
  action: ActionName,
  ref?: string,
): Promise<{ opened?: boolean; url?: string }> {
  return warehouseRequest<{ opened?: boolean; url?: string }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/action`,
    { method: "POST", body: { action, ...(ref ? { ref } : {}) } },
  );
}

export function sourceMap(
  id: string,
  query: { path?: string; q?: string; depth?: number } = {},
): Promise<MapSlice> {
  const params = new URLSearchParams();
  if (query.path) params.set("path", query.path);
  if (query.q) params.set("q", query.q);
  if (query.depth !== undefined) params.set("depth", String(query.depth));
  const suffix = params.size ? `?${params.toString()}` : "";
  return warehouseRequest<MapSlice>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/map${suffix}`,
  );
}

export async function runSource(id: string): Promise<RuntimeView> {
  const result = await warehouseRequest<{ runtime: RuntimeView }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/run`,
    { method: "POST" },
  );
  return result.runtime;
}

export async function stopSource(id: string): Promise<RuntimeView> {
  const result = await warehouseRequest<{ runtime: RuntimeView }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/stop`,
    { method: "POST" },
  );
  return result.runtime;
}

export function inspectFolder(path: string): Promise<{ project: boolean; markers: string[] }> {
  return warehouseRequest<{ project: boolean; markers: string[] }>("/api/warehouse/inspect", {
    method: "POST",
    body: { path },
  });
}

export async function organizeSource(id: string, feedback?: string): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/organize`,
    { method: "POST", body: feedback ? { feedback } : {} },
  );
  return result.source;
}

export async function confirmOrganize(
  id: string,
  patch: {
    title?: string;
    tags?: string[];
    pitch?: string;
    guide?: string;
    botIds?: string[];
    guideOnly?: boolean;
  } = {},
): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/organize/confirm`,
    { method: "POST", body: patch },
  );
  return result.source;
}

export async function editOrganize(
  id: string,
  patch: {
    title?: string;
    tags?: string[];
    pitch?: string;
    guide?: string;
    guideOnly?: boolean;
    baseUpdatedAt?: string;
  },
): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/organize`,
    { method: "PUT", body: patch },
  );
  return result.source;
}

/** 写备注（就是这份资料的说明书）；baseUpdatedAt 不符时后端会报冲突。 */
export async function saveNote(
  id: string,
  note: string,
  baseUpdatedAt?: string,
): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/note`,
    { method: "PUT", body: { note, ...(baseUpdatedAt ? { baseUpdatedAt } : {}) } },
  );
  return result.source;
}

/** 让超级管理员在后台把这一份资料读透；可选要对比的资料 ids。 */
export async function exploreSource(
  id: string,
  compareSourceIds?: string[],
): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/explore`,
    {
      method: "POST",
      body: compareSourceIds && compareSourceIds.length ? { compareSourceIds } : {},
    },
  );
  return result.source;
}

export async function cancelExplore(id: string): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/explore/cancel`,
    { method: "POST" },
  );
  return result.source;
}

export async function retryExplore(id: string): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/explore/retry`,
    { method: "POST" },
  );
  return result.source;
}

export async function adoptExplore(
  id: string,
  patch: { title?: string; tags?: string[]; pitch?: string; guide?: string } = {},
): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/explore/adopt`,
    { method: "POST", body: patch },
  );
  return result.source;
}

export async function discardExplore(id: string): Promise<WarehouseSource> {
  const result = await warehouseRequest<{ source: WarehouseSource }>(
    `/api/warehouse/sources/${encodeURIComponent(id)}/explore/discard`,
    { method: "POST" },
  );
  return result.source;
}

/** Answer (or skip) the pending explore question on its task interaction. */
export function resolveExploreQuestion(
  taskId: string,
  interactionId: string,
  body: { resolutionId: string } & (
    | { cancel: true }
    | { answers: Record<string, string[]> }
  ),
): Promise<unknown> {
  return warehouseRequest<unknown>(
    `/api/tasks/${encodeURIComponent(taskId)}/interactions/${encodeURIComponent(interactionId)}/resolve`,
    { method: "POST", body },
  );
}

/** 资料仓库来源 ids pinned as a private conversation's context in the composer. */
export async function readConversationContext(conversationId: string): Promise<string[]> {
  const result = await warehouseRequest<{ sourceIds: string[] }>(
    `/api/warehouse/conversations/${encodeURIComponent(conversationId)}/context`,
  );
  return result.sourceIds ?? [];
}

export async function saveConversationContext(
  conversationId: string,
  sourceIds: string[],
): Promise<string[]> {
  const result = await warehouseRequest<{ sourceIds: string[] }>(
    `/api/warehouse/conversations/${encodeURIComponent(conversationId)}/context`,
    { method: "PUT", body: { sourceIds } },
  );
  return result.sourceIds ?? [];
}

export function readWarehouseSettings(): Promise<WarehouseSettings> {
  return warehouseRequest<WarehouseSettings>("/api/warehouse/settings");
}

export function saveWarehouseSettings(patch: {
  curatorBotId?: string;
  autoScanOnAdd?: boolean;
}): Promise<WarehouseSettings> {
  return warehouseRequest<WarehouseSettings>("/api/warehouse/settings", {
    method: "PUT",
    body: patch,
  });
}

export function readIntegrations(): Promise<{ feishu: WarehouseFeishuIntegration }> {
  return warehouseRequest<{ feishu: WarehouseFeishuIntegration }>("/api/warehouse/integrations");
}

export function saveFeishuCredentials(
  appId: string,
  appSecret: string,
): Promise<{ feishu: WarehouseFeishuIntegration }> {
  return warehouseRequest<{ feishu: WarehouseFeishuIntegration }>(
    "/api/warehouse/integrations/feishu",
    { method: "PUT", body: { appId, appSecret } },
  );
}

/** Borrow the Feishu app of a Bot already connected in Bot settings → 渠道. */
export function selectFeishuBot(botId: string): Promise<{ feishu: WarehouseFeishuIntegration }> {
  return warehouseRequest<{ feishu: WarehouseFeishuIntegration }>(
    "/api/warehouse/integrations/feishu",
    { method: "PUT", body: { botId } },
  );
}

/** Start "connect my Feishu" and return the Feishu page to open in the browser. */
export function startFeishuOAuth(): Promise<{ authorizeUrl: string }> {
  return warehouseRequest<{ authorizeUrl: string }>("/api/warehouse/feishu/oauth/start", {
    method: "POST",
  });
}

export function disconnectFeishu(): Promise<{ feishu: WarehouseFeishuIntegration }> {
  return warehouseRequest<{ feishu: WarehouseFeishuIntegration }>("/api/warehouse/feishu/oauth", {
    method: "DELETE",
  });
}
