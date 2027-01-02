import type { Prompt } from "../../../../packages/workbench/src/prompts.ts";
import { localConnection } from "./local-workbench";

type RequestInitBody = { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown };

async function request<T>(path: string, init?: RequestInitBody): Promise<T> {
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

export const promptsApi = {
  list: () => request<{ prompts: Prompt[] }>("/api/prompts").then((data) => data.prompts),
  create: (input: { name?: string; body: string }) =>
    request<{ prompt: Prompt }>("/api/prompts", { method: "POST", body: input }).then(
      (data) => data.prompt,
    ),
  update: (
    id: string,
    patch: { name?: string; body?: string; pinned?: boolean },
  ) =>
    request<{ prompt: Prompt }>(`/api/prompts/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: patch,
    }).then((data) => data.prompt),
  remove: (id: string) =>
    request<{ ok: boolean }>(`/api/prompts/${encodeURIComponent(id)}`, { method: "DELETE" }),
  countUse: (id: string) =>
    request<{ prompt: Prompt }>(`/api/prompts/${encodeURIComponent(id)}/used`, {
      method: "POST",
    }).then((data) => data.prompt),
};
