import { localConnection } from "../../lib/local-workbench";

export type NativeModelApi = "openai-completions" | "openai-responses" | "anthropic-messages";

export type NativeModelEntry = {
  id: string;
  model: string;
  baseUrl: string;
  api: NativeModelApi;
  hasKey: boolean;
  input: ("text" | "image")[];
  headerNames?: string[];
  reasoning?: boolean;
  thinkingLevel?: string | null;
  thinkingLevels?: string[];
  contextWindow?: number;
  maxTokens?: number;
};

export type NativeModelSettings = {
  configured: boolean;
  id: string;
  model: string;
  baseUrl: string;
  api: NativeModelApi;
  hasKey: boolean;
  input: ("text" | "image")[];
  headerNames?: string[];
  reasoning?: boolean;
  thinkingLevel?: string | null;
  thinkingLevels?: string[];
  contextWindow?: number;
  maxTokens?: number;
  models?: NativeModelEntry[];
};

export type NativeModelChainItem = {
  id?: string;
  model: string;
  api: NativeModelApi;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  input?: ("text" | "image")[];
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  thinkingLevel?: string | null;
  discover?: boolean;
};

type RequestInitBody = { method?: "GET" | "POST"; body?: unknown };

export async function nativeModelRequest<T>(
  path: string,
  init?: RequestInitBody,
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

export function readNativeModelSettings(): Promise<NativeModelSettings> {
  return nativeModelRequest<NativeModelSettings>("/api/model-settings");
}

export function saveNativeModelChain(models: NativeModelChainItem[]): Promise<NativeModelSettings> {
  return nativeModelRequest<NativeModelSettings>("/api/model-settings/chain", {
    method: "POST",
    body: { models },
  });
}

export function probeNativeModels(input: {
  baseUrl: string;
  api: NativeModelApi;
  apiKey?: string;
  id?: string;
  headers?: Record<string, string>;
}): Promise<{ models: string[] }> {
  return nativeModelRequest<{ models: string[] }>("/api/model-settings/list-models", {
    method: "POST",
    body: input,
  });
}
