import type {
  Me,
  ModelBackupChoice,
  ModelCatalogEntry,
  ModelConnectInput,
  ModelCredential,
  ModelRoleChoice,
  ModelRoleView,
} from "@livingbot/contracts";
import {
  DEFAULT_MODEL_CONTEXT_WINDOW,
  DEFAULT_MODEL_MAX_TOKENS,
  ModelBackupListSchema,
  ModelConnectInputSchema,
  ModelRoleUpdateSchema,
  OPENAI_COMPATIBLE_PROVIDER_ID,
} from "@livingbot/contracts";
import type {
  ModelSettings,
  ModelSettingsEntry,
} from "../../../../packages/kernel-runtime/src/model-settings";

export const LOCAL_MODEL_CONTEXT_WINDOW = DEFAULT_MODEL_CONTEXT_WINDOW;

export type LocalModelSettingsConnection = {
  origin: string;
  token: string;
};

export type LocalModelSettingsRequest = <T>(
  connection: LocalModelSettingsConnection,
  path: string,
  init?: RequestInit,
) => Promise<T>;

function unsupported(procedure: string): never {
  throw new Error(`本机模型服务暂不支持 ${procedure}`);
}

/** Ordered primary + fallbacks; tolerates older responses without `models`. */
function entriesOf(settings: ModelSettings): ModelSettingsEntry[] {
  if (Array.isArray(settings.models) && settings.models.length > 0) {
    return settings.models.map((entry) => ({
      ...entry,
      input: Array.isArray(entry.input) ? entry.input : ["text"],
    }));
  }
  return [
    {
      id: settings.id,
      model: settings.model,
      baseUrl: settings.baseUrl,
      api: settings.api,
      hasKey: settings.hasKey,
      input: settings.input ?? ["text"],
      headerNames: settings.headerNames,
      reasoning: settings.reasoning,
      thinkingLevel: settings.thinkingLevel,
      thinkingLevels: settings.thinkingLevels,
      contextWindow: settings.contextWindow,
      maxTokens: settings.maxTokens,
    },
  ];
}

function modelEntry(settings: ModelSettings): ModelCatalogEntry[] {
  return [
    {
      provider: OPENAI_COMPATIBLE_PROVIDER_ID,
      providerName: "OpenAI-compatible",
      id: settings.configured ? settings.model : "",
      label: settings.configured ? settings.model : "OpenAI-compatible",
      billing: "provider",
      auth: "api-key",
      images: settings.input?.includes("image") ?? false,
      ...(!settings.configured ? { placeholder: true } : {}),
    },
  ];
}

function credentialFrom(entry: ModelSettingsEntry, index: number): ModelCredential {
  const input = Array.isArray(entry.input) ? entry.input : ["text"];
  return {
    id: `local:${entry.id}`,
    provider: OPENAI_COMPATIBLE_PROVIDER_ID,
    label: entry.id,
    hasKey: Boolean(entry.hasKey),
    isDefault: index === 0,
    baseUrl: entry.baseUrl,
    apiProtocol:
      entry.api === "openai-responses"
        ? "responses"
        : entry.api === "anthropic-messages"
          ? "anthropic-messages"
          : "chat-completions",
    modelId: entry.model,
    contextWindow: entry.contextWindow ?? DEFAULT_MODEL_CONTEXT_WINDOW,
    maxTokens: entry.maxTokens ?? DEFAULT_MODEL_MAX_TOKENS,
    headerNames: entry.headerNames,
    reasoning: entry.reasoning,
    thinkingLevel: entry.thinkingLevel as ModelCredential["thinkingLevel"],
    thinkingLevels: entry.thinkingLevels as ModelCredential["thinkingLevels"],
    supportsImages: input.includes("image"),
    enabledModelIds: [entry.model],
    authKind: "openai_compatible",
  };
}

function credentialsOf(settings: ModelSettings): ModelCredential[] {
  if (!settings.configured) return [];
  return entriesOf(settings)
    .filter((entry) => entry.model)
    .map((entry, index) => credentialFrom(entry, index));
}

function roleChoice(entry: ModelSettingsEntry): ModelRoleChoice {
  return {
    provider: OPENAI_COMPATIBLE_PROVIDER_ID,
    modelId: entry.model,
    credentialId: `local:${entry.id}`,
    ...(entry.thinkingLevel != null
      ? { thinkingLevel: entry.thinkingLevel as ModelRoleChoice["thinkingLevel"] }
      : {}),
  };
}

function roleView(settings: ModelSettings): ModelRoleView {
  const entries = settings.configured ? entriesOf(settings).filter((entry) => entry.model) : [];
  return {
    primary: entries[0] ? roleChoice(entries[0]) : null,
    backups: entries.slice(1).map(roleChoice),
  };
}

function backupChoice(entry: ModelSettingsEntry): ModelBackupChoice {
  return { provider: OPENAI_COMPATIBLE_PROVIDER_ID, modelId: entry.model };
}

function resolveChoice(
  entries: ModelSettingsEntry[],
  choice: { provider: string; modelId: string; credentialId?: string | null },
): ModelSettingsEntry {
  if (choice.provider !== OPENAI_COMPATIBLE_PROVIDER_ID) {
    return unsupported("选择未保存的模型；请先编辑当前连接");
  }
  if (typeof choice.credentialId === "string") {
    if (!choice.credentialId.startsWith("local:")) {
      return unsupported("选择未保存的模型；请先编辑当前连接");
    }
    const id = choice.credentialId.slice("local:".length);
    const match = entries.find((entry) => entry.id === id && entry.model === choice.modelId);
    if (match) return match;
    return unsupported("选择未保存的模型；请先编辑当前连接");
  }
  const match = entries.find((entry) => entry.model === choice.modelId);
  if (match) return match;
  return unsupported("选择未保存的模型；请先编辑当前连接");
}

/** Merge into bootstrap.me AND the me RPC result; no cached config or secret reads in the browser. */
export async function readLocalModelDefaults(
  connection: LocalModelSettingsConnection,
  request: LocalModelSettingsRequest,
): Promise<Pick<Me, "needsModel" | "defaultProvider" | "defaultModel">> {
  const settings = await request<ModelSettings>(connection, "/api/model-settings");
  return {
    needsModel: !settings.configured,
    defaultProvider: settings.configured ? OPENAI_COMPATIBLE_PROVIDER_ID : null,
    defaultModel: settings.configured ? settings.model : null,
  };
}

function validateConnectOptions(input: ModelConnectInput): void {
  if (input.provider !== OPENAI_COMPATIBLE_PROVIDER_ID) {
    return unsupported("models.connect (only the native compatible provider is available)");
  }
  if (
    input.accountId !== undefined ||
    input.gatewayId !== undefined ||
    input.maxImagesPerPrompt != null ||
    input.enabledModelIds?.some((id) => id !== input.modelId)
  ) {
    return unsupported("models.connect options not represented by /api/model-settings");
  }
}

function endpointChecked(baseUrlInput: string | undefined, modelInput: string | undefined) {
  const baseUrl = baseUrlInput?.trim();
  const model = modelInput?.trim();
  if (!baseUrl || !model) throw new Error("服务地址和模型名称不能为空");
  const endpoint = new URL(baseUrl);
  if (
    !["http:", "https:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw new Error("请检查模型服务地址");
  return { baseUrl, model, endpoint };
}

function apiFromProtocol(input: ModelConnectInput): ModelSettingsEntry["api"] {
  return input.apiProtocol === "responses"
    ? "openai-responses"
    : input.apiProtocol === "anthropic-messages"
      ? "anthropic-messages"
      : "openai-completions";
}

function guardSecretReuse(
  current: { hasKey?: boolean; baseUrl?: string; headerNames?: string[] } | undefined,
  input: ModelConnectInput,
  endpoint: URL,
) {
  if (!current) return;
  const sameEndpoint =
    endpoint.href.replace(/\/$/, "") === (current.baseUrl ?? "").replace(/\/$/, "");
  // Unlike the legacy remote API, native save keeps paths exactly as entered.
  // Never reuse a stored secret on another endpoint without an explicit replacement.
  if (current.hasKey && !input.apiKey && !sameEndpoint) {
    throw new Error("更换服务地址时请重新输入密钥");
  }
  if (current.headerNames?.length && input.headers === undefined && !sameEndpoint) {
    throw new Error("更换服务地址时请重新输入或清除自定义请求头");
  }
}

function chainItem(
  id: string,
  input: ModelConnectInput,
  current: ModelSettingsEntry | undefined,
  keepThinkingLevel = true,
): Record<string, unknown> {
  const { baseUrl, model } = endpointChecked(input.baseUrl, input.modelId);
  const inputModalities =
    input.supportsImages === undefined
      ? (current?.input ?? ["text"])
      : input.supportsImages
        ? ["text", "image"]
        : ["text"];
  const item: Record<string, unknown> = {
    id,
    model,
    api: apiFromProtocol(input),
    baseUrl,
    input: inputModalities,
    discover: true,
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
    ...(keepThinkingLevel && input.thinkingLevel !== undefined
      ? { thinkingLevel: input.thinkingLevel }
      : {}),
    ...(input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {}),
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
  };
  return item;
}

function saveInput(
  input: ModelConnectInput,
  currentId: string,
  current: ModelSettings,
  entry: ModelSettingsEntry,
): Record<string, unknown> {
  const { baseUrl, model, endpoint } = endpointChecked(input.baseUrl, input.modelId);
  guardSecretReuse(entry, input, endpoint);
  const api = apiFromProtocol(input);
  return {
    discover: true,
    id: currentId,
    baseUrl,
    api,
    model,
    input:
      input.supportsImages === undefined
        ? entry.input
        : input.supportsImages
          ? ["text", "image"]
          : ["text"],
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
    ...(input.headers !== undefined ? { headers: input.headers } : {}),
    ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
    ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
    ...(input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {}),
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
  };
}

export type LocalModelSettingsResult = { handled: false } | { handled: true; value: unknown };

/**
 * Donors: original useModelSettings/modelConnectRequest and workbench-web/ModelSettings.
 * The native endpoint stores one ordered chain of connections (primary + fallbacks).
 * Dispatch before the parent's fallback; unsupported models.* procedures fail explicitly.
 */
export async function handleLocalModelSettings(
  procedure: string,
  input: unknown,
  connection: LocalModelSettingsConnection,
  request: LocalModelSettingsRequest,
): Promise<LocalModelSettingsResult> {
  const path = procedure.replace(/^\//, "").replaceAll("/", ".");
  if (!path.startsWith("models.")) return { handled: false };
  const payload = (input ?? {}) as Record<string, unknown>;
  if (
    (path === "models.role" || path === "models.forRole" || path === "models.setRole") &&
    payload.role !== "main"
  )
    return unsupported("审批模型");
  if (path === "models.list" || path === "models.forRole") {
    const settings = await request<ModelSettings>(connection, "/api/model-settings");
    return { handled: true, value: modelEntry(settings) };
  }
  if (path === "models.credentials") {
    const settings = await request<ModelSettings>(connection, "/api/model-settings");
    return { handled: true, value: credentialsOf(settings) };
  }
  if (path === "models.role") {
    const settings = await request<ModelSettings>(connection, "/api/model-settings");
    return { handled: true, value: roleView(settings) };
  }
  if (path === "models.backups") {
    const settings = await request<ModelSettings>(connection, "/api/model-settings");
    const entries = settings.configured ? entriesOf(settings).filter((entry) => entry.model) : [];
    return { handled: true, value: entries.slice(1).map(backupChoice) };
  }
  if (path === "models.setBackups") {
    const parsed = ModelBackupListSchema.safeParse(input);
    if (!parsed.success) throw new Error("请检查备用模型设置");
    const current = await request<ModelSettings>(connection, "/api/model-settings");
    const view = roleView(current);
    if (!view.primary) return unsupported("清除本机主模型");
    const entries = settingsEntries(current);
    const primary = resolveChoice(entries, view.primary);
    const chosen = parsed.data.map((choice) => resolveChoice(entries, choice));
    await request<ModelSettings>(connection, "/api/model-settings/chain", {
      method: "POST",
      body: JSON.stringify({
        models: chainPayload([primary, ...chosen]),
      }),
    });
    return { handled: true, value: { ok: true } };
  }
  if (path === "models.connect") {
    const parsed = ModelConnectInputSchema.safeParse(input);
    if (!parsed.success) throw new Error("请检查模型连接设置");
    const data = parsed.data;
    validateConnectOptions(data);
    const current = await request<ModelSettings>(connection, "/api/model-settings");
    const entries = current.configured ? settingsEntries(current) : [];
    const primary = entries[0];
    if (typeof data.credentialId === "string") {
      if (!data.credentialId.startsWith("local:")) {
        throw new Error("模型连接已变化，请重新打开设置");
      }
      const id = data.credentialId.slice("local:".length);
      const target = entries.find((entry) => entry.id === id);
      if (!target) throw new Error("模型连接已变化，请重新打开设置");
      if (primary && target.id === primary.id) {
        const saved = await request<ModelSettings>(connection, "/api/model-settings", {
          method: "POST",
          body: JSON.stringify(saveInput(data, target.id, current, target)),
        });
        const value = credentialFrom(entriesOf(saved)[0] ?? target, 0);
        return { handled: true, value };
      }
      const item = chainItem(target.id, data, target);
      const saved = await request<ModelSettings>(connection, "/api/model-settings/chain", {
        method: "POST",
        body: JSON.stringify({
          models: entries.map((entry) =>
            entry.id === target.id ? item : chainPayload([entry])[0],
          ),
        }),
      });
      const savedEntries = entriesOf(saved);
      const value =
        savedEntries.find((entry) => entry.id === target.id) ?? savedEntries[0] ?? target;
      return { handled: true, value: credentialFrom(value, savedEntries.indexOf(value)) };
    }
    if (data.credentialId === null && current.configured && primary) {
      const { model, endpoint } = endpointChecked(data.baseUrl, data.modelId);
      guardSecretReuse(undefined, data, endpoint);
      if (entries.some((entry) => entry.model === model)) {
        throw new Error("不能重复添加同一个模型");
      }
      const item = chainItem("", data, undefined);
      delete item.id;
      const ordered =
        data.makeDefault === false
          ? [...chainPayload(entries), item]
          : [item, ...chainPayload(entries)];
      const saved = await request<ModelSettings>(connection, "/api/model-settings/chain", {
        method: "POST",
        body: JSON.stringify({ models: ordered }),
      });
      const savedEntries = entriesOf(saved);
      const added =
        savedEntries.find(
          (entry) => entry.model === model && !entries.some((e) => e.id === entry.id),
        ) ?? savedEntries[savedEntries.length - 1];
      if (!added) throw new Error("本机服务未返回已保存的模型");
      return { handled: true, value: credentialFrom(added, savedEntries.indexOf(added)) };
    }
    if (data.makeDefault === false && !primary) return unsupported("保存连接但不切换默认模型");
    const targetId = primary?.id ?? "local";
    if (!primary && current.configured) {
      // Defensive fallback; configured without a resolvable entry cannot be edited.
      throw new Error("模型连接已变化，请重新打开设置");
    }
    const target = primary ?? {
      id: targetId,
      model: "",
      baseUrl: "",
      api: "openai-completions",
      hasKey: false,
      input: current.input ?? ["text"],
      headerNames: current.headerNames,
    };
    const saved = await request<ModelSettings>(connection, "/api/model-settings", {
      method: "POST",
      body: JSON.stringify(saveInput(data, targetId, current, target)),
    });
    const value = credentialFrom(entriesOf(saved)[0] ?? target, 0);
    return { handled: true, value };
  }
  if (path === "models.probeOpenAiCompatible") {
    const baseUrl = typeof payload.baseUrl === "string" ? payload.baseUrl.trim() : "";
    if (!baseUrl) throw new Error("请填写服务地址");
    const protocol = payload.apiProtocol;
    const api =
      protocol === "responses"
        ? "openai-responses"
        : protocol === "anthropic-messages"
          ? "anthropic-messages"
          : "openai-completions";
    let id: string | undefined;
    if (typeof payload.credentialId === "string") {
      if (!payload.credentialId.startsWith("local:")) {
        throw new Error("模型连接已变化，请重新打开设置");
      }
      id = payload.credentialId.slice("local:".length);
    } else if (payload.credentialId !== undefined) {
      throw new Error("模型连接已变化，请重新打开设置");
    }
    const apiKey = typeof payload.apiKey === "string" ? payload.apiKey.trim() : "";
    const result = await request<{ models?: string[] }>(
      connection,
      "/api/model-settings/list-models",
      {
        method: "POST",
        body: JSON.stringify({
          baseUrl,
          api,
          ...(apiKey ? { apiKey } : {}),
          ...(payload.headers !== undefined ? { headers: payload.headers } : {}),
          ...(id ? { id } : {}),
        }),
      },
    );
    return {
      handled: true,
      value: { models: Array.isArray(result?.models) ? result.models : [] },
    };
  }
  if (path === "models.setRole") {
    const patch = ModelRoleUpdateSchema.safeParse(payload);
    if (!patch.success) throw new Error("请检查主模型设置");
    if (patch.data.primary === null) return unsupported("清除本机主模型");
    const current = await request<ModelSettings>(connection, "/api/model-settings");
    const entries = current.configured ? settingsEntries(current) : [];
    if (!entries.length) return unsupported("选择未保存的模型；请先编辑当前连接");
    const primaryChoice = patch.data.primary;
    const primary = primaryChoice
      ? resolveChoice(entries, primaryChoice)
      : entries[0]!;
    const backupChoices = patch.data.backups;
    const backupEntries =
      backupChoices === undefined
        ? entries.slice(1)
        : backupChoices.map((choice) => resolveChoice(entries, choice));
    const ordered = [primary, ...backupEntries];
    const ids = ordered.map((entry) => entry.id);
    if (new Set(ids).size !== ids.length) throw new Error("不能重复添加同一个模型");
    const sameOrder =
      ids.length === entries.length && ids.every((id, index) => entries[index]?.id === id);
    const choices: Array<ModelRoleChoice | undefined> = [
      primaryChoice,
      ...(backupChoices ?? []),
    ];
    const levelsDiffer = ordered.some((entry, index) => {
      const level = choices[index]?.thinkingLevel;
      return level !== undefined && level !== entry.thinkingLevel;
    });
    if (sameOrder && !levelsDiffer) {
      return { handled: true, value: roleView(current) };
    }
    if (sameOrder && backupChoices === undefined) {
      // Primary thinking level only: keep the lighter single-connection save.
      const saved = await request<ModelSettings>(connection, "/api/model-settings", {
        method: "POST",
        body: JSON.stringify({
          id: primary.id,
          model: primary.model,
          api: primary.api,
          baseUrl: primary.baseUrl,
          ...(primaryChoice?.thinkingLevel !== undefined
            ? { thinkingLevel: primaryChoice.thinkingLevel }
            : {}),
        }),
      });
      return { handled: true, value: roleView(saved) };
    }
    const saved = await request<ModelSettings>(connection, "/api/model-settings/chain", {
      method: "POST",
      body: JSON.stringify({
        models: ordered.map((entry, index) => ({
          id: entry.id,
          model: entry.model,
          api: entry.api,
          baseUrl: entry.baseUrl,
          ...(choices[index]?.thinkingLevel !== undefined
            ? { thinkingLevel: choices[index]!.thinkingLevel }
            : {}),
        })),
      }),
    });
    return { handled: true, value: roleView(saved) };
  }
  if (path === "models.setDefault") {
    const current = await request<ModelSettings>(connection, "/api/model-settings");
    const view = roleView(current);
    const choice = payload as ModelRoleChoice | undefined;
    if (!view.primary) return unsupported("选择未保存的模型；请先编辑当前连接");
    const entries = settingsEntries(current);
    const target = choice ? resolveChoice(entries, choice) : entries[0]!;
    if (target.id !== entries[0]?.id) {
      const saved = await request<ModelSettings>(connection, "/api/model-settings/chain", {
        method: "POST",
        body: JSON.stringify({
          models: [
            target,
            ...entries.filter((entry) => entry.id !== target.id),
          ].map((entry) => ({
            id: entry.id,
            model: entry.model,
            api: entry.api,
            baseUrl: entry.baseUrl,
          })),
        }),
      });
      if (choice?.thinkingLevel !== undefined && choice.thinkingLevel !== saved.thinkingLevel) {
        await request<ModelSettings>(connection, "/api/model-settings", {
          method: "POST",
          body: JSON.stringify({
            id: saved.id,
            model: saved.model,
            api: saved.api,
            baseUrl: saved.baseUrl,
            thinkingLevel: choice.thinkingLevel,
          }),
        });
      }
      return { handled: true, value: { ok: true } };
    }
    if (
      choice &&
      choice.thinkingLevel !== undefined &&
      choice.thinkingLevel !== current.thinkingLevel
    ) {
      await request<ModelSettings>(connection, "/api/model-settings", {
        method: "POST",
        body: JSON.stringify({
          id: current.id,
          model: current.model,
          api: current.api,
          baseUrl: current.baseUrl,
          thinkingLevel: choice.thinkingLevel,
        }),
      });
    }
    // The native endpoint always saves the default. An unchanged selection is
    // already persisted; do not rewrite config and restart the gateway for it.
    return { handled: true, value: { ok: true } };
  }
  if (
    path === "models.probeCatalog" ||
    path === "models.disconnect" ||
    path === "models.rename" ||
    path === "models.beginOAuth"
  ) {
    return unsupported(path);
  }
  return unsupported(path);
}

function settingsEntries(settings: ModelSettings): ModelSettingsEntry[] {
  return entriesOf(settings).filter((entry) => entry.model);
}

function chainPayload(entries: ModelSettingsEntry[]): Record<string, unknown>[] {
  return entries.map((entry) => ({
    id: entry.id,
    model: entry.model,
    api: entry.api,
    baseUrl: entry.baseUrl,
  }));
}
