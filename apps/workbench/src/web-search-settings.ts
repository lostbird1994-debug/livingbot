/**
 * Settings for the kernel's built-in web_search tool.
 *
 * The kernel reads every provider from its own config (`plugins.entries.<plugin>.config.webSearch`),
 * tries the configured ones in its auto-detect order (minimax → grok → kimi → deepseek) and only
 * skips a provider once its credential is gone. Keys switched off here therefore wait in the
 * workbench store while they are out of the kernel config, and `tools.web.search.provider` pins a
 * single provider (the kernel then skips the automatic fallback).
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { KernelControl } from "../../../packages/workbench/src/service.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";

export type WebSearchProviderId = "minimax" | "grok" | "kimi" | "deepseek";
export type WebSearchRegion = "global" | "cn";
export type WebSearchMode = "auto" | "pinned";

export type WebSearchOAuthView = { signedIn: boolean; email?: string; displayName?: string };

export type WebSearchProviderView = {
  id: WebSearchProviderId;
  name: string;
  /** Position in the kernel's automatic fallback order (lower runs first). */
  order: number;
  /** The provider can answer right now: its credential is live in the kernel config. */
  enabled: boolean;
  /** A key is stored either live in the kernel config or in the switched-off stash. */
  hasKey: boolean;
  /** Last four characters of the stored key, for recognition. */
  keyHint?: string;
  region?: WebSearchRegion;
  /** deepseek/kimi ship as npm plugins and must be installed before they answer. */
  needsPlugin: boolean;
  pluginInstalled: boolean;
  /** grok also accepts an xAI account sign-in instead of an API key. */
  oauth?: WebSearchOAuthView;
};

export type XaiLoginView = {
  status: "idle" | "starting" | "waiting" | "complete" | "failed" | "cancelled";
  url?: string;
  code?: string;
  expiresInMinutes?: number;
  error?: string;
};

export type WebSearchSettingsView = {
  showInComposer: boolean;
  mode: WebSearchMode;
  pinnedProvider: WebSearchProviderId | null;
  providers: WebSearchProviderView[];
  /** At least one provider can answer right now. */
  configured: boolean;
  xaiLogin: XaiLoginView;
};

export type WebSearchProviderInput = {
  enabled?: boolean;
  /** New key to save; omitted or empty keeps the current one. */
  apiKey?: string;
  clearKey?: boolean;
  region?: WebSearchRegion;
};

export type WebSearchSettingsInput = {
  showInComposer?: boolean;
  mode?: WebSearchMode;
  pinnedProvider?: WebSearchProviderId | null;
  providers?: Partial<Record<WebSearchProviderId, WebSearchProviderInput>>;
};

type ProviderSpec = {
  id: WebSearchProviderId;
  name: string;
  /** Value written to `tools.web.search.provider` when pinned (not always the plugin id). */
  kernelId: string;
  pluginId: string;
  order: number;
  install?: { packageName: string; version: string };
};

/** Same order the bundled provider manifests declare through autoDetectOrder. */
const PROVIDERS: ProviderSpec[] = [
  { id: "minimax", name: "MiniMax", kernelId: "minimax", pluginId: "minimax", order: 15 },
  { id: "grok", name: "Grok", kernelId: "grok", pluginId: "xai", order: 30 },
  {
    id: "kimi",
    name: "Kimi",
    kernelId: "kimi",
    pluginId: "moonshot",
    order: 40,
    install: { packageName: "@openclaw/moonshot-provider", version: "2026.11.5" },
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    kernelId: "deepseek",
    pluginId: "deepseek",
    order: 80,
    install: { packageName: "@openclaw/deepseek-provider", version: "2026.11.5" },
  },
];

const KIMI_BASE_URLS: Record<WebSearchRegion, string> = {
  global: "https://api.moonshot.ai/v1",
  cn: "https://api.moonshot.cn/v1",
};

const RECORD_KIND = "webSearch";
const RECORD_ID = "web-search";
const XAI_LOGIN_TIMEOUT_MS = 10 * 60_000;

type StoredWebSearch = {
  id: string;
  showInComposer: boolean;
  /** Keys the owner switched off, kept out of the kernel config until re-enabled. */
  disabledKeys: Partial<Record<WebSearchProviderId, string>>;
  updatedAt: number;
};

type GatewayConfig = Record<string, any>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function specOf(id: string): ProviderSpec | undefined {
  return PROVIDERS.find((spec) => spec.id === id);
}

function webSearchConfig(config: GatewayConfig, pluginId: string): Record<string, any> {
  const section = config?.plugins?.entries?.[pluginId]?.config?.webSearch;
  return section && typeof section === "object" ? (section as Record<string, any>) : {};
}

/** A real string credential; empty when absent or redacted by the gateway snapshot. */
function liveStringKey(value: unknown): string {
  return typeof value === "string" && value && !value.includes("REDACTED") ? value : "";
}

function maskedHint(key: string): string | undefined {
  if (!key) return undefined;
  return key.length <= 4 ? "••••" : `••••${key.slice(-4)}`;
}

function extractUrl(message: unknown): string {
  const match = typeof message === "string" ? /https?:\/\/[^\s<>"')]+/.exec(message) : null;
  return match?.[0] ?? "";
}

/** Turns gateway sign-in failures into one short sentence a person can act on. */
function xaiLoginError(message: string): string {
  const text = message.trim();
  if (/timeout|timed out/i.test(text)) return "连接 xAI 登录服务超时，请检查网络后重试";
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ENETUNREACH|network|socket|terminated/i.test(text)) {
    return "无法连接 xAI 登录服务，请检查网络后重试";
  }
  if (/administrator connection|operator\.admin/i.test(text)) return "当前连接无权发起登录";
  if (/already exists/i.test(text)) return "登录会话已存在，请稍候重试";
  return text.length > 200 ? `${text.slice(0, 200)}…` : text || "xAI 登录失败";
}

export class WebSearchSettings {
  private readonly kernel: KernelControl;
  private readonly store: WorkbenchStore;
  private readonly kernelConfigPath?: string;
  private pending: Promise<unknown> = Promise.resolve();
  private xaiLogin: { sessionId: string; view: XaiLoginView; startedAt: number } | null = null;

  constructor(
    service: { kernel: KernelControl; store: WorkbenchStore },
    options?: { kernelConfigPath?: string },
  ) {
    this.kernel = service.kernel;
    this.store = service.store;
    this.kernelConfigPath = options?.kernelConfigPath;
  }

  // ---- Reads -------------------------------------------------------------------------------

  async read(): Promise<WebSearchSettingsView> {
    const snapshot = await this.kernel.request<{ config?: GatewayConfig }>("config.get", {}, { timeoutMs: 5000 });
    return this.view(snapshot?.config ?? {});
  }

  private record(): StoredWebSearch {
    const stored = this.store.get<StoredWebSearch>(RECORD_KIND, RECORD_ID);
    const disabledKeys: Partial<Record<WebSearchProviderId, string>> = {};
    for (const spec of PROVIDERS) {
      const value = stored?.disabledKeys?.[spec.id];
      if (typeof value === "string" && value) disabledKeys[spec.id] = value;
    }
    return {
      id: RECORD_ID,
      showInComposer: stored?.showInComposer === true,
      disabledKeys,
      updatedAt: typeof stored?.updatedAt === "number" ? stored.updatedAt : 0,
    };
  }

  private async readDiskConfig(): Promise<GatewayConfig> {
    if (!this.kernelConfigPath) return {};
    try {
      const parsed = JSON.parse(await readFile(this.kernelConfigPath, "utf8")) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as GatewayConfig) : {};
    } catch {
      return {};
    }
  }

  private async pluginsState(): Promise<{
    available: boolean;
    entries: Map<string, { installed: boolean; enabled: boolean }>;
  }> {
    try {
      const list = await this.kernel.request<{ plugins?: any[] }>("plugins.list", {}, { timeoutMs: 8000 });
      const entries = new Map<string, { installed: boolean; enabled: boolean }>();
      for (const plugin of list?.plugins ?? []) {
        if (!plugin || typeof plugin.id !== "string") continue;
        const installed = plugin.installed !== false;
        entries.set(plugin.id, {
          installed,
          enabled: installed && (plugin.enabled === true || plugin.state === "enabled"),
        });
      }
      return { available: true, entries };
    } catch {
      return { available: false, entries: new Map() };
    }
  }

  /** Agent whose auth profile store every Bot inherits (xAI OAuth sign-in lands there). */
  private authOwnerAgent(config: GatewayConfig): string {
    const defaults = config?.agents?.defaults ?? {};
    const candidate = defaults?.authInheritance?.agentId ?? defaults?.systemAgent?.agentId;
    return typeof candidate === "string" && candidate ? candidate : "system-super-admin";
  }

  private async xaiAuth(agentId: string): Promise<WebSearchOAuthView> {
    try {
      const status = await this.kernel.request<{ providers?: any[] }>(
        "models.authStatus",
        { agentId },
        { timeoutMs: 8000 },
      );
      const entry = (status?.providers ?? []).find(
        (item) => item?.provider === "xai" || item?.authProvider === "xai",
      );
      const profile = (entry?.profiles ?? []).find(
        (item: any) => item?.type === "oauth" && item?.status !== "missing",
      );
      if (!profile) return { signedIn: false };
      return {
        signedIn: true,
        ...(typeof profile.email === "string" ? { email: profile.email } : {}),
        ...(typeof profile.displayName === "string" ? { displayName: profile.displayName } : {}),
      };
    } catch {
      return { signedIn: false };
    }
  }

  private pluginReady(
    plugins: { available: boolean; entries: Map<string, { installed: boolean; enabled: boolean }> },
    disk: GatewayConfig,
    spec: ProviderSpec,
  ): boolean {
    const entry = plugins.entries.get(spec.pluginId);
    if (entry) return entry.enabled;
    if (spec.install) {
      // Without an inventory entry, an install record in the config is the best signal we have.
      if (!plugins.available) {
        const recorded = disk?.plugins?.entries?.[spec.pluginId];
        return Boolean(recorded) && recorded?.enabled !== false;
      }
      return false;
    }
    // Bundled providers are enabled unless explicitly disabled; a missing list keeps them usable.
    return true;
  }

  private async view(gatewayConfig: GatewayConfig): Promise<WebSearchSettingsView> {
    const [disk, plugins, record] = await Promise.all([
      this.readDiskConfig(),
      this.pluginsState(),
      Promise.resolve(this.record()),
    ]);
    const agentId = this.authOwnerAgent(disk && Object.keys(disk).length ? disk : gatewayConfig);
    const oauth = await this.xaiAuth(agentId);

    const selectedRaw = gatewayConfig?.tools?.web?.search?.provider;
    const pinned = PROVIDERS.find((spec) => spec.kernelId === selectedRaw) ?? null;

    const providers = PROVIDERS.map((spec): WebSearchProviderView => {
      const live = webSearchConfig(gatewayConfig, spec.pluginId);
      const liveKey = Boolean(liveKeyValue(live.apiKey));
      const diskSection = webSearchConfig(disk, spec.pluginId);
      const diskKey = liveStringKey(diskSection.apiKey);
      const stashed = record.disabledKeys[spec.id];
      const ready = this.pluginReady(plugins, disk, spec);
      const enabled =
        spec.id === "grok" ? ready && (liveKey || oauth.signedIn) : ready && liveKey;
      const hintKey = diskKey || stashed || "";
      return {
        id: spec.id,
        name: spec.name,
        order: spec.order,
        enabled,
        hasKey: liveKey || Boolean(stashed),
        ...(maskedHint(hintKey) ? { keyHint: maskedHint(hintKey) } : {}),
        ...(spec.id === "minimax" ? { region: diskSection.region === "cn" ? "cn" : "global" } : {}),
        ...(spec.id === "kimi"
          ? {
              region:
                typeof diskSection.baseUrl === "string" && diskSection.baseUrl.includes("moonshot.cn")
                  ? "cn"
                  : "global",
            }
          : {}),
        needsPlugin: Boolean(spec.install),
        pluginInstalled: ready,
        ...(spec.id === "grok" ? { oauth } : {}),
      } satisfies WebSearchProviderView;
    });

    return {
      showInComposer: record.showInComposer,
      mode: pinned ? "pinned" : "auto",
      pinnedProvider: pinned?.id ?? null,
      providers,
      configured: providers.some((provider) => provider.enabled),
      xaiLogin: this.xaiLogin?.view ?? { status: "idle" },
    };
  }

  // ---- Writes ------------------------------------------------------------------------------

  save(input: WebSearchSettingsInput): Promise<WebSearchSettingsView> {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("联网搜索设置无效");
    }
    const run = () => this.applySave(input);
    const next = this.pending.then(run, run);
    this.pending = next.catch(() => {});
    return next;
  }

  private async applySave(input: WebSearchSettingsInput): Promise<WebSearchSettingsView> {
    const snapshot = await this.kernel.request<{ hash?: string; config?: GatewayConfig }>(
      "config.get",
      {},
      { timeoutMs: 5000 },
    );
    const gatewayConfig = snapshot?.config ?? {};
    if (!snapshot?.hash) throw new Error("无法读取内核配置，请稍后再试");
    const disk = await this.readDiskConfig();
    const record = this.record();
    const plugins = await this.pluginsState();
    const agentId = this.authOwnerAgent(Object.keys(disk).length ? disk : gatewayConfig);
    const oauth = await this.xaiAuth(agentId);

    const disabledKeys = { ...record.disabledKeys };
    let showInComposer = record.showInComposer;
    if (input.showInComposer !== undefined) {
      if (typeof input.showInComposer !== "boolean") throw new Error("联网搜索设置无效");
      showInComposer = input.showInComposer;
    }

    /** Desired per-plugin `webSearch` fields (before diffing against the current config). */
    const webSearchChanges = new Map<string, Record<string, unknown>>();
    const changeOf = (pluginId: string): Record<string, unknown> => {
      let fields = webSearchChanges.get(pluginId);
      if (!fields) {
        fields = {};
        webSearchChanges.set(pluginId, fields);
      }
      return fields;
    };

    // Whether each provider can answer once these changes land.
    const activeAfter = new Map<WebSearchProviderId, boolean>();
    for (const spec of PROVIDERS) {
      const ready = this.pluginReady(plugins, disk, spec);
      const live = Boolean(liveKeyValue(webSearchConfig(gatewayConfig, spec.pluginId).apiKey));
      activeAfter.set(spec.id, spec.id === "grok" ? ready && (live || oauth.signedIn) : ready && live);
    }

    const providerInputs = input.providers ?? {};
    if (typeof providerInputs !== "object" || Array.isArray(providerInputs)) {
      throw new Error("联网搜索设置无效");
    }
    for (const [rawId, rawInput] of Object.entries(providerInputs)) {
      const spec = specOf(rawId);
      if (!spec) throw new Error("不支持的联网搜索服务商");
      if (!rawInput || typeof rawInput !== "object") throw new Error("联网搜索设置无效");
      const item = rawInput as WebSearchProviderInput;
      if (item.region !== undefined && spec.id !== "minimax" && spec.id !== "kimi") {
        throw new Error(`${spec.name} 不需要选择区域`);
      }
      if (item.region !== undefined && item.region !== "global" && item.region !== "cn") {
        throw new Error("区域选择无效");
      }
      const liveSection = webSearchConfig(gatewayConfig, spec.pluginId);
      const liveHasKey = Boolean(liveKeyValue(liveSection.apiKey));
      const diskKey = liveStringKey(webSearchConfig(disk, spec.pluginId).apiKey);
      const newKey = typeof item.apiKey === "string" ? item.apiKey.trim() : "";
      const wantsOn = item.enabled === true || newKey.length > 0;
      const wantsOff = item.enabled === false && !newKey;
      if (wantsOn) {
        const ready = await this.ensurePlugin(spec);
        // The other plugins in this snapshot stay as read before the install.
        plugins.entries.set(spec.pluginId, { installed: true, enabled: ready });
      }

      if (item.region !== undefined) {
        if (spec.id === "minimax") changeOf(spec.pluginId).region = item.region;
        if (spec.id === "kimi") changeOf(spec.pluginId).baseUrl = KIMI_BASE_URLS[item.region];
      }

      if (item.clearKey === true) {
        if (newKey) throw new Error("不能同时清除和填写密钥");
        if (liveHasKey || webSearchChanges.get(spec.pluginId)?.apiKey) changeOf(spec.pluginId).apiKey = null;
        delete disabledKeys[spec.id];
        const ready = this.pluginReady(plugins, disk, spec);
        activeAfter.set(spec.id, spec.id === "grok" ? ready && oauth.signedIn : false);
        continue;
      }

      if (newKey) {
        if (item.enabled === false) throw new Error("不能同时停用并填写密钥");
        if (newKey !== diskKey) changeOf(spec.pluginId).apiKey = newKey;
        delete disabledKeys[spec.id];
        activeAfter.set(spec.id, true);
        continue;
      }

      if (wantsOff) {
        if (spec.id === "grok" && oauth.signedIn) {
          throw new Error("Grok 正使用 xAI 账号登录，停用前请先退出登录");
        }
        const stash = diskKey || disabledKeys[spec.id];
        if (liveHasKey && !stash) throw new Error(`无法读取现有 ${spec.name} 密钥，请重新填写后再停用`);
        if (stash) disabledKeys[spec.id] = stash;
        if (liveHasKey) changeOf(spec.pluginId).apiKey = null;
        activeAfter.set(spec.id, false);
        continue;
      }

      if (wantsOn) {
        const restored = disabledKeys[spec.id] || diskKey;
        if (restored) {
          if (!diskKey) changeOf(spec.pluginId).apiKey = restored;
          delete disabledKeys[spec.id];
          activeAfter.set(spec.id, true);
          continue;
        }
        if (spec.id === "grok" && oauth.signedIn) {
          activeAfter.set(spec.id, true);
          continue;
        }
        throw new Error(`请先填写 ${spec.name} 的 API Key`);
      }
    }

    // Kimi talks to a regional endpoint; pick the international one when none was ever chosen.
    const kimiChange = webSearchChanges.get("moonshot");
    const kimiActive = activeAfter.get("kimi") === true;
    const kimiBase = kimiChange?.baseUrl ?? webSearchConfig(disk, "moonshot").baseUrl ?? webSearchConfig(gatewayConfig, "moonshot").baseUrl;
    if (kimiActive && !kimiBase) changeOf("moonshot").baseUrl = KIMI_BASE_URLS.global;

    // Provider pin: automatic fallback unless the owner pinned a single provider.
    const modeInput = input.mode;
    if (modeInput !== undefined && modeInput !== "auto" && modeInput !== "pinned") {
      throw new Error("联网搜索模式无效");
    }
    if (input.pinnedProvider !== undefined && input.pinnedProvider !== null && !specOf(input.pinnedProvider)) {
      throw new Error("不支持的联网搜索服务商");
    }
    let pinChange: string | null | undefined;
    const wantPinned =
      modeInput === "pinned" || (modeInput === undefined && input.pinnedProvider !== undefined && input.pinnedProvider !== null);
    if (modeInput === "auto" || (modeInput === undefined && input.pinnedProvider === null)) {
      pinChange = null;
    } else if (wantPinned) {
      const pinnedId = input.pinnedProvider ?? (pinViewId(gatewayConfig) as WebSearchProviderId | undefined);
      const spec = pinnedId ? specOf(pinnedId) : undefined;
      if (!spec) throw new Error("请选择要固定的服务商");
      if (!activeAfter.get(spec.id)) throw new Error(`请先启用 ${spec.name} 再固定使用`);
      pinChange = spec.kernelId;
    }

    // Build the minimal merge patch: null removes a key from the kernel config.
    const patch: Record<string, any> = {};
    const pluginEntries: Record<string, any> = {};
    for (const [pluginId, fields] of webSearchChanges) {
      const liveSection = webSearchConfig(gatewayConfig, pluginId);
      const diskSection = webSearchConfig(disk, pluginId);
      const minimal: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(fields)) {
        const live = liveSection[field];
        if (value === null) {
          if (live !== undefined && live !== null) minimal[field] = null;
          continue;
        }
        if (field === "apiKey") {
          if (liveStringKey(diskSection.apiKey) === value) continue;
        } else if (diskSection[field] === value || liveSection[field] === value) {
          continue;
        }
        minimal[field] = value;
      }
      if (Object.keys(minimal).length) pluginEntries[pluginId] = { config: { webSearch: minimal } };
    }
    if (Object.keys(pluginEntries).length) patch.plugins = { entries: pluginEntries };
    if (pinChange !== undefined) {
      const current = gatewayConfig?.tools?.web?.search?.provider;
      if (pinChange === null) {
        if (current !== undefined && current !== null) patch.tools = { web: { search: { provider: null } } };
      } else if (current !== pinChange) {
        patch.tools = { web: { search: { provider: pinChange } } };
      }
    }

    const recordChanged =
      showInComposer !== record.showInComposer ||
      PROVIDERS.some((spec) => (disabledKeys[spec.id] ?? "") !== (record.disabledKeys[spec.id] ?? ""));
    if (recordChanged) {
      // Save the stash before the key leaves the kernel config so a failed write never loses it.
      this.store.put(RECORD_KIND, { id: RECORD_ID, showInComposer, disabledKeys, updatedAt: Date.now() });
    }
    if (Object.keys(patch).length) {
      await this.applyPatch(patch);
      await this.verify(pluginEntries, pinChange);
    }
    return this.read();
  }

  private async applyPatch(patch: Record<string, any>, attempts = 4): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const snapshot = await this.kernel.request<{ hash?: string }>("config.get", {}, { timeoutMs: 5000 });
      if (!snapshot?.hash) throw new Error("无法读取内核配置，请稍后再试");
      try {
        await this.kernel.request(
          "config.patch",
          { baseHash: snapshot.hash, raw: JSON.stringify(patch), response: "summary" },
          { timeoutMs: 15_000 },
        );
        return;
      } catch (error) {
        lastError = error;
        const message = messageOf(error);
        const retryable =
          /config changed|baseHash|hash|revision|conflict|stale|superseded|timeout|timed out/i.test(message);
        if (!retryable || attempt === attempts - 1) throw error;
        await delay(300 * (attempt + 1));
      }
    }
    throw lastError instanceof Error ? lastError : new Error("写入联网搜索设置失败");
  }

  private async verify(pluginEntries: Record<string, any>, pinChange: string | null | undefined): Promise<void> {
    const confirmed = await this.kernel.request<{ config?: GatewayConfig }>("config.get", {}, { timeoutMs: 5000 });
    const config = confirmed?.config ?? {};
    for (const [pluginId, entry] of Object.entries(pluginEntries)) {
      const applied = webSearchConfig(config, pluginId);
      for (const [field, value] of Object.entries(entry.config.webSearch as Record<string, unknown>)) {
        const current = applied[field];
        if (value === null) {
          if (current !== undefined && current !== null) throw new Error("联网搜索设置尚未确认，请刷新后重试");
        } else if (field === "apiKey") {
          if (!current) throw new Error("联网搜索设置尚未确认，请刷新后重试");
        } else if (current !== value) {
          throw new Error("联网搜索设置尚未确认，请刷新后重试");
        }
      }
    }
    if (pinChange !== undefined) {
      const current = config?.tools?.web?.search?.provider;
      const expected = pinChange === null ? undefined : pinChange;
      if ((current ?? undefined) !== expected) throw new Error("联网搜索设置尚未确认，请刷新后重试");
    }
  }

  private async ensurePlugin(spec: ProviderSpec): Promise<boolean> {
    if (!spec.install) return true;
    let list: { plugins?: any[] } | undefined;
    try {
      list = await this.kernel.request<{ plugins?: any[] }>("plugins.list", {}, { timeoutMs: 20_000 });
    } catch {
      list = undefined;
    }
    const entry = (list?.plugins ?? []).find((plugin) => plugin?.id === spec.pluginId);
    if (entry && entry.installed !== false && (entry.enabled || entry.state === "enabled")) return true;
    if (entry && entry.installed !== false) {
      await this.kernel.request(
        "plugins.setEnabled",
        { pluginId: spec.pluginId, enabled: true },
        { timeoutMs: 25_000 },
      );
      return true;
    }
    try {
      const installed = await this.kernel.request<{ ok?: boolean }>(
        "plugins.install",
        { source: "npm", spec: `${spec.install.packageName}@${spec.install.version}`, enable: true },
        { timeoutMs: 240_000 },
      );
      if (installed && installed.ok === false) throw new Error("组件安装未完成");
      return true;
    } catch (error) {
      const message = messageOf(error);
      if (/already running|in progress|Another plugin/i.test(message)) {
        throw new Error(`正在安装 ${spec.name} 组件，请稍等几秒再试`);
      }
      throw new Error(`${spec.name} 组件安装失败：${message}`);
    }
  }

  // ---- xAI OAuth sign-in -------------------------------------------------------------------

  async startXaiLogin(): Promise<WebSearchSettingsView> {
    const current = this.xaiLogin;
    if (
      current &&
      (current.view.status === "starting" || current.view.status === "waiting") &&
      Date.now() - current.startedAt < XAI_LOGIN_TIMEOUT_MS
    ) {
      return this.read();
    }
    if (current?.sessionId) await this.cancelXaiSession(current.sessionId);
    const snapshot = await this.kernel.request<{ config?: GatewayConfig }>("config.get", {}, { timeoutMs: 5000 });
    const disk = await this.readDiskConfig();
    const agentId = this.authOwnerAgent(Object.keys(disk).length ? disk : (snapshot?.config ?? {}));
    const sessionId = randomUUID();
    this.xaiLogin = { sessionId, view: { status: "starting" }, startedAt: Date.now() };
    try {
      await this.kernel.request(
        "models.authLogin",
        { sessionId, authChoice: "xai/xai-oauth", agentId },
        { timeoutMs: 20_000 },
      );
      if (this.xaiLogin?.sessionId === sessionId) this.xaiLogin.view = { status: "waiting" };
    } catch (error) {
      if (this.xaiLogin?.sessionId === sessionId) {
        this.xaiLogin.view = { status: "failed", error: xaiLoginError(messageOf(error)) };
      }
      return this.read();
    }
    void this.pollXaiLogin(sessionId);
    return this.read();
  }

  async cancelXaiLogin(): Promise<void> {
    const current = this.xaiLogin;
    if (current?.sessionId) await this.cancelXaiSession(current.sessionId);
    this.xaiLogin = null;
  }

  private async cancelXaiSession(sessionId: string): Promise<void> {
    try {
      await this.kernel.request("wizard.cancel", { sessionId }, { timeoutMs: 5000 });
    } catch {
      // Already settled or gone.
    }
  }

  private async pollXaiLogin(sessionId: string): Promise<void> {
    const deadline = Date.now() + XAI_LOGIN_TIMEOUT_MS;
    const setView = (view: XaiLoginView) => {
      if (this.xaiLogin?.sessionId === sessionId) this.xaiLogin.view = view;
    };
    try {
      while (this.xaiLogin?.sessionId === sessionId && Date.now() < deadline) {
        let result: any;
        try {
          result = await this.kernel.request("wizard.next", { sessionId }, { timeoutMs: 60_000 });
        } catch (error) {
          const message = messageOf(error);
          if (/timeout|timed out/i.test(message)) continue;
          if (/wizard not found|no longer/i.test(message)) {
            const disk = await this.readDiskConfig();
            const auth = await this.xaiAuth(this.authOwnerAgent(disk));
            if (auth.signedIn) {
              setView({ status: "complete" });
              return;
            }
          }
          setView({ status: "failed", error: xaiLoginError(message) });
          return;
        }
        const step = result?.step;
        if (step && typeof step === "object") {
          const base = this.xaiLogin?.view ?? { status: "waiting" as const };
          const next: XaiLoginView = { ...base, status: "waiting" };
          const device = (step as any).deviceCode;
          if (device && typeof device === "object" && typeof device.code === "string" && device.code) {
            next.code = device.code;
            if (typeof device.expiresInMinutes === "number") next.expiresInMinutes = device.expiresInMinutes;
          }
          const url =
            typeof (step as any).externalUrl === "string" && (step as any).externalUrl
              ? (step as any).externalUrl
              : extractUrl((step as any).message);
          if (url) next.url = url;
          // Device-code sign-in only streams progress; anything else cannot be answered here.
          if (["select", "text", "confirm", "multiselect"].includes((step as any).type)) {
            await this.cancelXaiSession(sessionId);
            setView({ status: "failed", error: "xAI 登录需要额外确认，请稍后重试" });
            return;
          }
          setView(next);
        }
        if (result?.done) {
          if (result.status === "done") {
            setView({ status: "complete" });
          } else if (result.status === "cancelled") {
            setView({ status: "cancelled" });
          } else {
            setView({
              status: "failed",
              error: xaiLoginError(typeof result.error === "string" ? result.error : "xAI 登录失败"),
            });
          }
          return;
        }
      }
      if (this.xaiLogin?.sessionId === sessionId) {
        await this.cancelXaiSession(sessionId);
        setView({ status: "failed", error: "登录超时，请重新开始" });
      }
    } catch (error) {
      setView({ status: "failed", error: xaiLoginError(messageOf(error)) });
    }
  }

  async logoutXai(): Promise<WebSearchSettingsView> {
    const disk = await this.readDiskConfig();
    const snapshot = await this.kernel.request<{ config?: GatewayConfig }>("config.get", {}, { timeoutMs: 5000 });
    const agentId = this.authOwnerAgent(Object.keys(disk).length ? disk : (snapshot?.config ?? {}));
    try {
      await this.kernel.request("models.authLogout", { provider: "xai", agentId }, { timeoutMs: 15_000 });
    } catch (error) {
      throw new Error(xaiLoginError(messageOf(error)));
    }
    if (this.xaiLogin?.view.status === "complete") this.xaiLogin = null;
    return this.read();
  }
}

function liveKeyValue(value: unknown): boolean {
  if (typeof value === "string") return value.length > 0;
  if (value && typeof value === "object") return true;
  return false;
}

function pinViewId(config: GatewayConfig): string | undefined {
  const selected = config?.tools?.web?.search?.provider;
  return PROVIDERS.find((spec) => spec.kernelId === selected)?.id;
}
