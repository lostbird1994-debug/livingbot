import type {
  WebSearchSettingsInput,
  WebSearchSettingsView,
} from "../../../../apps/workbench/src/web-search-settings.ts";
import { localConnection } from "./local-workbench";

type RequestInitBody = { method?: "GET" | "POST"; body?: unknown };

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

export const webSearchApi = {
  settings: () => request<WebSearchSettingsView>("/api/web-search-settings"),
  save: (body: WebSearchSettingsInput) =>
    request<WebSearchSettingsView>("/api/web-search-settings", { method: "POST", body }),
  startXaiLogin: () =>
    request<WebSearchSettingsView>("/api/web-search-settings/xai-login", { method: "POST" }),
  cancelXaiLogin: () =>
    request<WebSearchSettingsView>("/api/web-search-settings/xai-login/cancel", {
      method: "POST",
    }),
  logoutXai: () =>
    request<WebSearchSettingsView>("/api/web-search-settings/xai-logout", { method: "POST" }),
  conversation: (id: string) =>
    request<{ enabled: boolean }>(`/api/conversations/${encodeURIComponent(id)}/web-search`),
  setConversation: (id: string, enabled: boolean) =>
    request<{ webSearch?: boolean }>(`/api/conversations/${encodeURIComponent(id)}/web-search`, {
      method: "POST",
      body: { enabled },
    }),
};

/** Lets a mounted composer show or hide its pill as soon as the settings page saves. */
export const WEB_SEARCH_SETTINGS_EVENT = "livingbot:web-search-settings";

export function publishWebSearchSettings(view: WebSearchSettingsView): void {
  window.dispatchEvent(new CustomEvent(WEB_SEARCH_SETTINGS_EVENT, { detail: view }));
}
