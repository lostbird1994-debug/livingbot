import { localConnection } from "./local-workbench";

export type FileFenceSettings = {
  enabled: boolean;
  autoAddToWarehouse: boolean;
  askedAutoScan: boolean;
  /** Per-Bot switches keyed by Bot id; a missing key follows its group and then the global switch. */
  botOverrides: Record<string, boolean>;
  /** Per-group switches keyed by space id; a missing key follows the global switch. */
  groupOverrides?: Record<string, boolean>;
};

export type FileFenceTarget = {
  raw?: string;
  path: string;
  kind: "dir" | "file";
  access?: "read" | "write" | "exec";
};

export type FileFenceIntent = {
  sessionKey: string;
  agentId?: string;
  toolName: string;
  targets: FileFenceTarget[];
  createdAt: number;
};

async function fileFenceRequest<T>(
  path: string,
  init?: { method?: "GET" | "POST"; body?: unknown },
): Promise<T> {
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

export function readFileFenceSettings(): Promise<FileFenceSettings> {
  return fileFenceRequest<FileFenceSettings>("/api/file-fence/settings");
}

export function saveFileFenceSettings(
  patch: Partial<Omit<FileFenceSettings, "botOverrides" | "groupOverrides">>,
): Promise<FileFenceSettings> {
  return fileFenceRequest<FileFenceSettings>("/api/file-fence/settings", {
    method: "POST",
    body: patch,
  });
}

/** Override one Bot's fence, or pass null to follow the global switch again. */
export function saveBotFileFence(
  botId: string,
  enabled: boolean | null,
): Promise<FileFenceSettings> {
  return fileFenceRequest<FileFenceSettings>("/api/file-fence/bots", {
    method: "POST",
    body: { botId, enabled },
  });
}

/** Override one group's fence, or pass null to follow the global switch again. */
export function saveGroupFileFence(
  spaceId: string,
  enabled: boolean | null,
): Promise<FileFenceSettings> {
  return fileFenceRequest<FileFenceSettings>("/api/file-fence/groups", {
    method: "POST",
    body: { spaceId, enabled },
  });
}

/** Hand the pending fence approval intent for this session to the approval dialog (consumed). */
export async function takeFileFenceIntent(sessionKey: string): Promise<FileFenceIntent | null> {
  const result = await fileFenceRequest<{ intent: FileFenceIntent | null }>(
    "/api/file-fence/pending",
    { method: "POST", body: { sessionKey } },
  );
  return result.intent ?? null;
}

export function addFileFencePathToWarehouse(input: {
  agentId: string;
  path: string;
}): Promise<{ source: unknown; created: boolean }> {
  return fileFenceRequest<{ source: unknown; created: boolean }>("/api/file-fence/warehouse", {
    method: "POST",
    body: input,
  });
}
