import { parseModelHeaders } from "../../contracts/src/model-headers.ts";
import type { ModelConnection } from "./config.ts";
import { modelInputs, modelLimits, modelThinkingLevel } from "./config.ts";
import type { GatewayRequests } from "./contracts.ts";
import type { ModelCapabilities } from "./model-capabilities.ts";
import { discoverModelCapabilities, MODEL_EFFORTS } from "./model-capabilities.ts";

/** One ordered model in the main chain: the first runs, the rest take over in order. */
export type ModelSettingsEntry = {
  /** Provider identifier in the native configuration, e.g. "local" or "local-2". */
  id: string;
  baseUrl: string;
  api: ModelConnection["api"];
  model: string;
  hasKey: boolean;
  input: ("text" | "image")[];
  headerNames?: string[];
  reasoning?: boolean;
  thinkingLevel?: string | null;
  contextWindow?: number;
  maxTokens?: number;
  thinkingLevels?: string[];
};

export type ModelSettings = {
  configured: boolean;
  id: string;
  baseUrl: string;
  api: ModelConnection["api"];
  model: string;
  hasKey: boolean;
  input: ("text" | "image")[];
  headerNames?: string[];
  reasoning?: boolean;
  thinkingLevel?: string | null;
  contextWindow?: number;
  maxTokens?: number;
  thinkingLevels?: string[];
  /** Ordered primary + fallbacks. Optional for compatibility with older callers. */
  models?: ModelSettingsEntry[];
};

/** At most this many models in the main chain (one primary plus fallbacks). */
export const MAX_MODEL_CHAIN = 10;

type NativeModel = {
  id: string;
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  api?: ModelConnection["api"];
  baseUrl?: string;
  [field: string]: unknown;
};
type NativeProvider = {
  baseUrl?: string;
  api?: ModelConnection["api"];
  apiKey?: unknown;
  headers?: Record<string, unknown>;
  maxTokens?: number;
  models?: NativeModel[];
};
type NativeAgentEntry = {
  model?: string | { primary?: string; fallbacks?: string[] };
  models?: Record<string, { params?: Record<string, unknown> }>;
  [field: string]: unknown;
};
type NativeConfig = {
  agents?: {
    defaults?: {
      model?: string | { primary?: string; fallbacks?: string[] };
      models?: Record<string, { params?: Record<string, unknown> }>;
    };
    entries?: Record<string, NativeAgentEntry>;
  };
  models?: { providers?: Record<string, NativeProvider> };
};

function modelSelection(config: NativeConfig): { primary: string; fallbacks: string[] } {
  const selection = config.agents?.defaults?.model;
  const primary = typeof selection === "string" ? selection : (selection?.primary ?? "");
  const raw =
    selection && typeof selection === "object" && Array.isArray(selection.fallbacks)
      ? selection.fallbacks
      : [];
  const fallbacks: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed && trimmed !== primary && !fallbacks.includes(trimmed)) fallbacks.push(trimmed);
  }
  return { primary, fallbacks };
}

function modelRef(value: string): { id: string; model: string } | null {
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) return null;
  return { id: value.slice(0, slash), model: value.slice(slash + 1) };
}

/** Native config.patch rejects patches that drop existing array entries unless the path is replaced. */
function fallbacksReplacePath(previous: string[], next: string[]): string[] {
  const pool = [...next];
  for (const ref of previous) {
    const index = pool.indexOf(ref);
    if (index === -1) return ["agents.defaults.model.fallbacks"];
    pool.splice(index, 1);
  }
  return [];
}

function thinkingOf(config: NativeConfig, ref: string): unknown {
  return config.agents?.defaults?.models?.[ref]?.params?.thinking;
}

function readModelEntry(
  config: NativeConfig,
  ref: string,
  thinking: unknown,
): ModelSettingsEntry | null {
  const parsed = modelRef(ref);
  if (!parsed) return null;
  const provider = config.models?.providers?.[parsed.id];
  if (!provider) return null;
  const row = provider.models?.find((item) => item.id === parsed.model);
  return {
    id: parsed.id,
    model: parsed.model,
    baseUrl: row?.baseUrl ?? provider.baseUrl ?? "",
    api: row?.api ?? provider.api ?? "openai-completions",
    hasKey: Boolean(provider.apiKey),
    input: row?.input?.includes("image") ? ["text", "image"] : ["text"],
    headerNames: Object.keys(provider.headers ?? {}),
    reasoning: row?.reasoning ?? false,
    ...(supportedEfforts(row) ? { thinkingLevels: supportedEfforts(row) } : {}),
    thinkingLevel:
      thinking === false || thinking === "disabled"
        ? "off"
        : typeof thinking === "string"
          ? thinking
          : null,
    ...modelLimits(row?.contextWindow, row?.maxTokens ?? provider.maxTokens),
  };
}

/** The primary model connection including its credential, for local companions that reuse it. */
export type PrimaryModelConnection = {
  id: string;
  baseUrl: string;
  api: ModelConnection["api"];
  model: string;
  apiKey: string;
};

/** Credentials stay in the native configuration; read responses contain no key. */
export class OpenClawModelSettings {
  private readonly gateway: GatewayRequests;
  private readonly fetcher: typeof fetch;
  constructor(gateway: GatewayRequests, fetcher: typeof fetch = fetch) {
    this.gateway = gateway;
    this.fetcher = fetcher;
  }

  private snapshot() {
    return this.gateway.request<{
      hash: string;
      config: NativeConfig;
    }>("config.get", {});
  }

  /**
   * Point each listed agent at its explicit model (or the global default when `ref` is null),
   * and record its thinking level. Agents the kernel does not know yet are skipped; they pick
   * the override up on the next sync.
   */
  async syncAgentModels(
    overrides: Array<{ agentId: string; ref: string | null; thinking?: string | null }>,
  ): Promise<void> {
    if (overrides.length === 0) return;
    const snapshot = await this.snapshot();
    if (!snapshot.hash) return;
    const entries = snapshot.config.agents?.entries ?? {};
    const global = modelSelection(snapshot.config).primary;
    const patch: Record<string, Record<string, unknown>> = {};
    for (const item of overrides) {
      const current = entries[item.agentId];
      if (!current) continue;
      const ref = item.ref ?? global;
      if (!ref) continue;
      const thinking =
        item.thinking !== undefined && item.thinking !== null
          ? item.thinking
          : item.ref
            ? thinkingOf(snapshot.config, ref)
            : thinkingOf(snapshot.config, global);
      const desiredModel = ref;
      const currentModel =
        typeof current.model === "string"
          ? current.model
          : (current.model?.primary ?? undefined);
      const currentThinking = current.models?.[ref]?.params?.thinking;
      if (currentModel === desiredModel && (thinking === undefined || currentThinking === thinking))
        continue;
      patch[item.agentId] = {
        model: desiredModel,
        ...(thinking !== undefined && thinking !== null
          ? { models: { [ref]: { params: { thinking } } } }
          : {}),
      };
    }
    if (Object.keys(patch).length === 0) return;
    await this.gateway.request("config.patch", {
      baseHash: snapshot.hash,
      raw: JSON.stringify({ agents: { entries: patch } }),
      response: "summary",
    });
  }

  async read(): Promise<ModelSettings> {
    const { config } = await this.snapshot();
    const selection = modelSelection(config);
    const primary = selection.primary;
    const slash = primary.indexOf("/");
    const id = slash > 0 ? primary.slice(0, slash) : "local";
    const provider = config.models?.providers?.[id];
    const row = provider?.models?.find((item) => item.id === primary.slice(slash + 1));
    const thinking = thinkingOf(config, primary);
    const models = [primary, ...selection.fallbacks]
      .map((ref) => readModelEntry(config, ref, thinkingOf(config, ref)))
      .filter((entry): entry is ModelSettingsEntry => entry !== null);
    return {
      configured: Boolean(provider && slash > 0),
      id,
      baseUrl: row?.baseUrl ?? provider?.baseUrl ?? "",
      api: row?.api ?? provider?.api ?? "openai-completions",
      model: slash > 0 ? primary.slice(slash + 1) : "",
      hasKey: Boolean(provider?.apiKey),
      input: row?.input?.includes("image") ? ["text", "image"] : ["text"],
      headerNames: Object.keys(provider?.headers ?? {}),
      reasoning: row?.reasoning ?? false,
      ...(supportedEfforts(row) ? { thinkingLevels: supportedEfforts(row) } : {}),
      thinkingLevel:
        thinking === false || thinking === "disabled"
          ? "off"
          : typeof thinking === "string"
            ? thinking
            : null,
      ...modelLimits(row?.contextWindow, row?.maxTokens ?? provider?.maxTokens),
      models,
    };
  }

  /**
   * The primary model connection with its stored credential. Only for server-side reuse by
   * local companions; never return it to clients.
   */
  async primaryConnection(): Promise<PrimaryModelConnection | null> {
    const { config } = await this.snapshot();
    const parsed = modelRef(modelSelection(config).primary);
    if (!parsed) return null;
    const provider = config.models?.providers?.[parsed.id];
    if (!provider) return null;
    const row = provider.models?.find((item) => item.id === parsed.model);
    const baseUrl = (row?.baseUrl ?? provider.baseUrl ?? "").trim();
    if (!baseUrl) return null;
    return {
      id: parsed.id,
      baseUrl,
      api: row?.api ?? provider.api ?? "openai-completions",
      model: parsed.model,
      apiKey: typeof provider.apiKey === "string" ? provider.apiKey : "",
    };
  }

  async save(input: Record<string, unknown>): Promise<ModelSettings> {
    const id = input.id;
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) {
      throw new Error("请检查模型名称、接口格式和服务地址");
    }
    const snapshot = await this.snapshot();
    if (!snapshot.hash) throw new Error("无法获取配置版本，请重试");
    const current = snapshot.config.models?.providers?.[id];
    const prepared = await prepareModelEntry(
      snapshot.config,
      id,
      input,
      current,
      this.fetcher,
    );
    const { fallbacks } = modelSelection(snapshot.config);
    const ref = `${id}/${prepared.model}`;
    const nextFallbacks = fallbacks.filter((item) => item !== ref);
    try {
      await this.gateway.request("config.patch", {
        baseHash: snapshot.hash,
        raw: JSON.stringify({
          models: { providers: { [id]: prepared.provider } },
          agents: {
            defaults: {
              model: { primary: ref, fallbacks: nextFallbacks },
              ...(prepared.thinkingLevel !== undefined
                ? {
                    models: {
                      [ref]: { params: { thinking: prepared.thinkingLevel } },
                    },
                  }
                : {}),
            },
          },
        }),
        replacePaths: [
          `models.providers.${id}.models`,
          ...(prepared.headers !== undefined ? [`models.providers.${id}.headers`] : []),
          ...fallbacksReplacePath(fallbacks, nextFallbacks),
        ],
        response: "summary",
      });
      const saved = await this.read();
      if (
        !saved.configured ||
        saved.id !== id ||
        saved.model !== prepared.model ||
        saved.baseUrl !== prepared.baseUrl ||
        saved.api !== prepared.api ||
        saved.contextWindow !== prepared.limits.contextWindow ||
        saved.maxTokens !== prepared.limits.maxTokens ||
        saved.input.includes("image") !== prepared.modalities.includes("image") ||
        (input.reasoning !== undefined && saved.reasoning !== input.reasoning) ||
        (prepared.thinkingLevel !== undefined && saved.thinkingLevel !== prepared.thinkingLevel) ||
        (prepared.headers !== undefined &&
          JSON.stringify(saved.headerNames?.slice().sort()) !==
            JSON.stringify(Object.keys(prepared.headers).sort()))
      ) {
        throw new Error("Native readback mismatch");
      }
      return saved;
    } catch {
      throw new Error("模型配置尚未确认保存，请重新查看后重试");
    }
  }

  /**
   * Saves the ordered main-model chain (primary first, then fallbacks in order).
   * Each entry is a complete connection; existing provider identifiers stay stable.
   */
  async saveChain(input: Record<string, unknown>): Promise<ModelSettings> {
    const items = input.models;
    if (!Array.isArray(items) || items.length === 0) throw new Error("请至少保留一个模型");
    if (items.length > MAX_MODEL_CHAIN) throw new Error(`最多可以配置 ${MAX_MODEL_CHAIN} 个模型`);
    const snapshot = await this.snapshot();
    if (!snapshot.hash) throw new Error("无法获取配置版本，请重试");
    const providers = snapshot.config.models?.providers ?? {};
    const usedIds = new Set(Object.keys(providers));
    const suppliedIds = new Set<string>();
    const records = items.map((raw, index) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("请检查模型配置");
      }
      const item = raw as Record<string, unknown>;
      const id = item.id;
      if (id !== undefined) {
        if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) {
          throw new Error("请检查模型连接标识");
        }
        if (suppliedIds.has(id)) throw new Error("模型连接标识重复");
        suppliedIds.add(id);
      }
      return { item, index, id: typeof id === "string" ? id : undefined };
    });
    const allocateId = () => {
      if (!usedIds.has("local")) {
        usedIds.add("local");
        return "local";
      }
      for (let suffix = 2; ; suffix += 1) {
        const candidate = `local-${suffix}`;
        if (!usedIds.has(candidate)) {
          usedIds.add(candidate);
          return candidate;
        }
      }
    };
    const preparedEntries = [];
    for (const record of records) {
      const id = record.id ?? allocateId();
      usedIds.add(id);
      const current = providers[id];
      const prepared = await prepareModelEntry(
        snapshot.config,
        id,
        record.item,
        current,
        this.fetcher,
      );
      preparedEntries.push({ id, ...prepared });
    }
    const refs = preparedEntries.map((entry) => `${entry.id}/${entry.model}`);
    if (new Set(refs).size !== refs.length) throw new Error("不能重复添加同一个模型");
    const providersPatch: Record<string, NativeProvider> = {};
    const thinkingPatch: Record<string, { params: { thinking: string | null } }> = {};
    const replacePaths: string[] = [];
    for (const entry of preparedEntries) {
      providersPatch[entry.id] = entry.provider;
      replacePaths.push(`models.providers.${entry.id}.models`);
      if (entry.headers !== undefined) replacePaths.push(`models.providers.${entry.id}.headers`);
      const ref = `${entry.id}/${entry.model}`;
      if (entry.thinkingLevel !== undefined) {
        thinkingPatch[ref] = { params: { thinking: entry.thinkingLevel } };
      }
    }
    const primary = refs[0]!;
    const fallbacks = refs.slice(1);
    replacePaths.push(...fallbacksReplacePath(modelSelection(snapshot.config).fallbacks, fallbacks));
    try {
      await this.gateway.request("config.patch", {
        baseHash: snapshot.hash,
        raw: JSON.stringify({
          models: { providers: providersPatch },
          agents: {
            defaults: {
              model: { primary, fallbacks },
              ...(Object.keys(thinkingPatch).length ? { models: thinkingPatch } : {}),
            },
          },
        }),
        replacePaths,
        response: "summary",
      });
      const saved = await this.read();
      const savedModels = saved.models ?? [];
      if (
        !saved.configured ||
        savedModels.length !== preparedEntries.length ||
        preparedEntries.some((entry, index) => {
          const actual = savedModels[index];
          if (!actual) return true;
          return (
            actual.id !== entry.id ||
            actual.model !== entry.model ||
            actual.baseUrl !== entry.baseUrl ||
            actual.api !== entry.api ||
            actual.contextWindow !== entry.limits.contextWindow ||
            actual.maxTokens !== entry.limits.maxTokens ||
            actual.input.includes("image") !== entry.modalities.includes("image") ||
            (entry.reasoning !== undefined && actual.reasoning !== entry.reasoning) ||
            (entry.thinkingLevel !== undefined && actual.thinkingLevel !== entry.thinkingLevel) ||
            (entry.headers !== undefined &&
              JSON.stringify(actual.headerNames?.slice().sort()) !==
                JSON.stringify(Object.keys(entry.headers).sort()))
          );
        })
      ) {
        throw new Error("Native readback mismatch");
      }
      return saved;
    } catch {
      throw new Error("模型配置尚未确认保存，请重新查看后重试");
    }
  }

  /** Lists the model identifiers an endpoint exposes (`GET {baseUrl}/models`). */
  async listModels(input: Record<string, unknown>): Promise<{ models: string[] }> {
    const rawBaseUrl = typeof input.baseUrl === "string" ? input.baseUrl.trim() : "";
    const base = rawBaseUrl ? URL.parse(rawBaseUrl) : null;
    if (
      !base ||
      !["http:", "https:"].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    ) {
      throw new Error("请检查服务地址");
    }
    const api = input.api === undefined ? "openai-completions" : input.api;
    if (!["openai-completions", "openai-responses", "anthropic-messages"].includes(String(api))) {
      throw new Error("请检查接口格式");
    }
    if (
      input.apiKey !== undefined &&
      (typeof input.apiKey !== "string" ||
        input.apiKey.length > 8192 ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject controls in secrets.
        /[\u0000-\u001f\u007f]/u.test(input.apiKey))
    ) {
      throw new Error("密钥格式不正确");
    }
    const headerInput =
      input.headers === undefined ? undefined : parseModelHeaders(input.headers);
    const baseUrl = base.href.replace(/\/$/, "");
    let apiKey =
      typeof input.apiKey === "string" && input.apiKey.length > 0 ? input.apiKey : undefined;
    let headers: Record<string, string> | undefined = headerInput;
    const id = typeof input.id === "string" ? input.id : undefined;
    if (id && /^[a-z][a-z0-9-]{0,63}$/.test(id)) {
      // Only reuse a stored credential for the exact saved endpoint.
      const snapshot = await this.snapshot();
      const current = snapshot.config.models?.providers?.[id];
      if (current && (current.baseUrl ?? "").replace(/\/$/, "") === baseUrl) {
        if (!apiKey && typeof current.apiKey === "string" && current.apiKey.length > 0) {
          apiKey = current.apiKey;
        }
        if (headers === undefined && current.headers) {
          const stored: Record<string, string> = {};
          for (const [key, value] of Object.entries(current.headers)) {
            if (typeof value === "string") stored[key] = value;
          }
          if (Object.keys(stored).length) headers = stored;
        }
      }
    }
    const requestHeaders = new Headers();
    for (const [key, value] of Object.entries(headers ?? {})) requestHeaders.set(key, value);
    requestHeaders.set("accept", "application/json");
    if (api === "anthropic-messages") {
      if (!requestHeaders.has("anthropic-version"))
        requestHeaders.set("anthropic-version", "2023-06-01");
      if (apiKey) requestHeaders.set("x-api-key", apiKey);
    } else if (apiKey) {
      requestHeaders.set("authorization", `Bearer ${apiKey}`);
    }
    let url: URL;
    try {
      url = new URL("models", `${baseUrl}/`);
    } catch {
      throw new Error("请检查服务地址");
    }
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("请检查服务地址");
    let response: Response;
    try {
      response = await this.fetcher(url, {
        headers: requestHeaders,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
    } catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new Error("探测模型超时，请检查服务地址和网络");
      }
      throw new Error("无法连接模型服务，请检查服务地址和网络");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403) {
        throw new Error("API 密钥被拒绝，请检查密钥是否正确");
      }
      if (response.status === 404) {
        throw new Error("服务地址不支持模型列表探测，请手动填写模型名称");
      }
      if (response.status === 429) {
        throw new Error("模型服务请求过于频繁，请稍后再试");
      }
      throw new Error(`模型服务返回 ${response.status}，请检查服务地址和密钥`);
    }
    const body = await readBoundedJson(response);
    return { models: modelIdsFromList(body) };
  }

  async discover(): Promise<ModelSettings> {
    const current = await this.read();
    if (!current.configured) throw new Error("请先保存模型连接");
    return this.save({
      id: current.id,
      model: current.model,
      api: current.api,
      baseUrl: current.baseUrl,
      discover: true,
      requireDiscovery: true,
    });
  }
}

type PreparedModel = {
  provider: NativeProvider;
  model: string;
  api: ModelConnection["api"];
  baseUrl: string;
  thinkingLevel: string | null | undefined;
  reasoning: boolean | undefined;
  limits: { contextWindow: number; maxTokens: number };
  modalities: ("text" | "image")[];
  headers: Record<string, string> | undefined;
};

async function prepareModelEntry(
  config: NativeConfig,
  id: string,
  input: Record<string, unknown>,
  current: NativeProvider | undefined,
  fetcher: typeof fetch,
): Promise<PreparedModel> {
  const model = input.model;
  const api = input.api;
  const base = typeof input.baseUrl === "string" ? URL.parse(input.baseUrl) : null;
  if (
    typeof model !== "string" ||
    !model.trim() ||
    model !== model.trim() ||
    model.length > 256 ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject controls in identifiers.
    /[\u0000-\u001f\u007f]/u.test(model) ||
    !["openai-completions", "openai-responses", "anthropic-messages"].includes(String(api)) ||
    !base ||
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error("请检查模型名称、接口格式和服务地址");
  }
  if (
    input.apiKey !== undefined &&
    (typeof input.apiKey !== "string" ||
      input.apiKey.length > 8192 ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject controls in secrets.
      /[\u0000-\u001f\u007f]/u.test(input.apiKey))
  )
    throw new Error("密钥格式不正确");
  const currentRow = current?.models?.find((item) => item.id === model);
  const modalities: ("text" | "image")[] =
    input.input === undefined
      ? ((currentRow?.input as ("text" | "image")[] | undefined) ?? ["text"])
      : modelInputs(input.input);
  const limits = modelLimits(
    input.contextWindow === undefined ? currentRow?.contextWindow : input.contextWindow,
    input.maxTokens === undefined ? (currentRow?.maxTokens ?? current?.maxTokens) : input.maxTokens,
  );
  if (input.reasoning !== undefined && typeof input.reasoning !== "boolean") {
    throw new Error("请选择模型是否支持思考");
  }
  let thinkingLevel = modelThinkingLevel(input.thinkingLevel);
  const headers = input.headers === undefined ? undefined : parseModelHeaders(input.headers);
  const suppliedKey = typeof input.apiKey === "string" && input.apiKey.length > 0;
  const baseUrl = base.href.replace(/\/$/, "");
  if (current && baseUrl !== (currentRow?.baseUrl ?? current.baseUrl)?.replace(/\/$/, "")) {
    if (current.apiKey && !suppliedKey) throw new Error("更换服务地址时请重新输入密钥");
    if (Object.keys(current.headers ?? {}).length && headers === undefined) {
      throw new Error("更换服务地址时请重新输入或清除自定义请求头");
    }
  }
  const sameConnection =
    baseUrl === (currentRow?.baseUrl ?? current?.baseUrl)?.replace(/\/$/, "") &&
    api === (currentRow?.api ?? current?.api);
  // Compatibility is scoped to this endpoint, protocol and exact model, not its name.
  const retained = sameConnection ? currentRow : undefined;
  const discovered: ModelCapabilities =
    input.discover === true
      ? await discoverModelCapabilities(
          {
            baseUrl,
            model,
            api: api as ModelConnection["api"],
            apiKey: suppliedKey
              ? (input.apiKey as string)
              : typeof current?.apiKey === "string"
                ? current.apiKey
                : "",
            headers: headers ?? (current?.headers as Record<string, string> | undefined),
          },
          fetcher,
        ).catch(() => {
          if (input.requireDiscovery === true)
            throw new Error("暂时无法读取模型能力，请稍后重试");
          return {};
        })
      : {};
  const row: NativeModel = {
    ...currentRow,
    id: model,
    name: currentRow?.name ?? model,
    input: modalities,
    ...limits,
    ...(currentRow?.api !== undefined ? { api: api as ModelConnection["api"] } : {}),
    ...(currentRow?.baseUrl !== undefined ? { baseUrl } : {}),
    ...(discovered.reasoning !== undefined ? { reasoning: discovered.reasoning } : {}),
    ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
    ...(discovered.efforts
      ? {
          compat: {
            ...asRecord(retained?.compat),
            supportsReasoningEffort: true,
            supportedReasoningEfforts: discovered.efforts,
          },
        }
      : {}),
  };
  if (!sameConnection && !discovered.efforts) {
    delete row.compat;
    delete row.thinkingLevelMap;
  }
  const efforts = supportedEfforts(row);
  if (
    row.reasoning &&
    efforts &&
    thinkingLevel &&
    thinkingLevel !== "off" &&
    !efforts.includes(thinkingLevel)
  )
    throw new Error("服务不支持所选思考强度，请刷新后选择支持的等级");
  const ref = `${id}/${model}`;
  if (
    input.discover === true &&
    row.reasoning &&
    efforts === undefined &&
    asRecord(row.compat).supportsReasoningEffort === undefined
  ) {
    // With no declaration or explicit level, "default" means the server's default.
    // Native generic reasoning otherwise injects medium. Do not guess support.
    const requested =
      thinkingLevel === undefined
        ? config.agents?.defaults?.models?.[ref]?.params?.thinking
        : thinkingLevel;
    row.compat = {
      ...asRecord(row.compat),
      supportsReasoningEffort: typeof requested === "string" && requested !== "off",
    };
  }
  if (row.reasoning && efforts?.length) {
    const savedThinking = config.agents?.defaults?.models?.[ref]?.params?.thinking;
    if (
      thinkingLevel === null ||
      (thinkingLevel === undefined &&
        input.discover === true &&
        (typeof savedThinking !== "string" || !["off", ...efforts].includes(savedThinking)))
    )
      thinkingLevel =
        discovered.defaultEffort ??
        (efforts.includes("medium") ? "medium" : efforts.includes("high") ? "high" : efforts[0]);
    if (discovered.efforts)
      row.thinkingLevelMap = {
        ...asRecord(retained?.thinkingLevelMap),
        ...Object.fromEntries(
          MODEL_EFFORTS.map((level) => {
            const mapped = asRecord(retained?.thinkingLevelMap)[level];
            return [
              level,
              efforts.includes(level)
                ? level
                : typeof mapped === "string" && efforts.includes(mapped)
                  ? mapped
                  : null,
            ];
          }),
        ),
      };
  }
  if (
    (discovered.contextWindow !== undefined && limits.contextWindow > discovered.contextWindow) ||
    (discovered.maxTokens !== undefined && limits.maxTokens > discovered.maxTokens)
  )
    throw new Error("上下文或输出限制超过服务声明的模型上限");
  const rows = current?.models?.some((item) => item.id === model)
    ? current.models.map((item) => (item.id === model ? row : item))
    : [...(current?.models ?? []), row];
  const provider: NativeProvider = {
    baseUrl,
    api: api as ModelConnection["api"],
    ...(suppliedKey ? { apiKey: input.apiKey } : {}),
    ...(headers !== undefined ? { headers } : {}),
    models: rows,
  };
  return {
    provider,
    model,
    api: api as ModelConnection["api"],
    baseUrl,
    thinkingLevel,
    reasoning: typeof input.reasoning === "boolean" ? input.reasoning : undefined,
    limits,
    modalities,
    headers,
  };
}

async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("模型服务返回了空响应");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 1_048_576) throw new Error("模型列表响应过大");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("模型服务返回了无法识别的响应，请检查服务地址");
  }
}

function modelIdsFromList(body: unknown): string[] {
  const record =
    body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const source = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : Array.isArray(body)
        ? body
        : [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of source) {
    let id: unknown;
    if (typeof item === "string") id = item;
    else if (item && typeof item === "object") {
      const object = item as Record<string, unknown>;
      id = object.id ?? object.name ?? object.model;
    }
    if (typeof id !== "string") continue;
    const trimmed = id.trim();
    if (!trimmed || trimmed.length > 256 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    ids.push(trimmed);
  }
  return ids.sort((left, right) => left.localeCompare(right));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function supportedEfforts(row: NativeModel | undefined): string[] | undefined {
  const compat = asRecord(row?.compat);
  if (compat.supportsReasoningEffort === false) return [];
  const efforts = compat.supportedReasoningEfforts;
  return Array.isArray(efforts)
    ? MODEL_EFFORTS.filter((level) => efforts.includes(level))
    : undefined;
}
