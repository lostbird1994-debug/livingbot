import { existsSync } from "node:fs";
import { readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import QRCode from "qrcode";
import type { Bot } from "../../../packages/workbench/src/contracts.ts";
import type { KernelControl, WorkbenchService } from "../../../packages/workbench/src/service.ts";
import type { ChannelOwners } from "./channel-owners.ts";

export const CHANNEL_IDS = ["feishu", "wecom", "openclaw-weixin", "qqbot"] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];
export type ChannelStatus = "disconnected" | "connected" | "error";

export type ChannelCard = {
  channel: ChannelId;
  status: ChannelStatus;
  /** From channels.status; absent when the runtime snapshot could not be read. */
  running?: boolean;
  /** Most recent inbound or outbound message time, when the kernel reports one. */
  lastActivityAt?: number;
  /** One line a person can act on. */
  error?: string;
  /** Whether this Bot already recognises its owner on this channel. */
  owner?: { confirmed: boolean; how?: "scan" | "code" | "config"; senderName?: string };
};

export type ChannelLoginStart = {
  /** QR image as a data URL, ready for an <img>. */
  qrDataUrl: string;
  expiresAt: number;
};

export type ChannelLoginWait = {
  status: "pending" | "done" | "expired" | "error";
  error?: string;
  /** A fresh QR image when the provider rotated the code while waiting (QQ). */
  qrDataUrl?: string;
};

export type ChannelFields = Record<string, string>;

type PluginSpec = { packageName: string; version: string; pluginId: string };

/**
 * Channel plugins are not bundled with the kernel. Versions are pinned to the ones verified
 * against the bundled OpenClaw release (2026.11.5): newer npm releases can require a newer kernel.
 */
const PLUGINS: Record<ChannelId, PluginSpec> = {
  feishu: { packageName: "@openclaw/feishu", version: "2026.10.35", pluginId: "feishu" },
  wecom: {
    packageName: "@wecom/wecom-openclaw-plugin",
    version: "2026.12.14",
    pluginId: "wecom-openclaw-plugin",
  },
  "openclaw-weixin": {
    packageName: "@tencent-weixin/openclaw-weixin",
    version: "2.4.10",
    pluginId: "openclaw-weixin",
  },
  qqbot: {
    packageName: "@tencent-connect/openclaw-qqbot",
    version: "2.0.5",
    pluginId: "openclaw-qqbot",
  },
};

type LoginSession = {
  key: string;
  bot: Bot;
  channel: ChannelId;
  kind: "feishu" | "openclaw-weixin" | "qqbot";
  status: "pending" | "done" | "expired" | "error";
  error?: string;
  expiresAt: number;
  /** Account id we write for this Bot (chosen by us, except WeChat which assigns its own). */
  accountId?: string;
  // Feishu device-code flow
  deviceCode?: string;
  domain?: "feishu" | "lark";
  domainSwitched?: boolean;
  // WeChat gateway login session
  sessionKey?: string;
  // QQ connector handle
  qrUrl?: string;
  qrDataUrl?: string;
  stop?: () => void;
  credentials?: { appId: string; appSecret: string };
};

type RawConfig = Record<string, any>;

type QqConnectorModule = {
  startQrConnect: (callbacks: Record<string, unknown>, options?: Record<string, unknown>) => () => void;
};

const FEISHU_ACCOUNTS: Record<"feishu" | "lark", string> = {
  feishu: "https://accounts.feishu.cn",
  lark: "https://accounts.larksuite.com",
};

const WEIXIN_STATE_DIR = "openclaw-weixin";

/** Installed but never configured: ensurePlugin re-enables these on login or manual setup. */
export function deferUnusedChannels(config: RawConfig, stateDir: string): void {
  for (const channel of CHANNEL_IDS) {
    if (channel === "feishu" || config.channels?.[channel] ||
        bindingsOf(config).some((binding) => binding.match?.channel === channel)) continue;
    const entry = config.plugins?.entries?.[PLUGINS[channel].pluginId];
    if (entry?.enabled !== true || Object.keys(entry).length !== 1) continue;
    // WeChat also stores credentials outside the channel section.
    if (channel === "openclaw-weixin" && existsSync(join(stateDir, WEIXIN_STATE_DIR))) continue;
    entry.enabled = false;
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Turns kernel or provider errors into one short sentence a person can act on. */
export function humanizeChannelError(raw: string): string {
  const text = raw.trim();
  if (!text) return "连接异常";
  if (/invalid app\s*id|app\s*id.*(invalid|not found|does not exist)|appId/i.test(text) && !/secret/i.test(text))
    return "App ID 不正确";
  if (/invalid app\s*secret|app\s*secret|appSecret/i.test(text)) return "App Secret 不正确";
  if (/invalid bot|botId/i.test(text)) return "机器人 ID 不正确";
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|network/i.test(text))
    return "无法连接到渠道服务器，请检查网络";
  if (/401|unauthorized|token (expired|invalid)|invalid token/i.test(text))
    return "凭证已失效，请重新连接";
  if (/websocket.*(close|error)|connection closed/i.test(text)) return "与渠道服务器的连接已断开";
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

const REDACTED = "REDACTED";

/**
 * Whether a written patch is already reflected in the latest config snapshot. `config.get`
 * redacts secrets, so any non-empty expected string paired with a redacted actual value counts
 * as applied; `null` in a patch means the key should be gone.
 */
function patchMatches(actual: unknown, expected: unknown): boolean {
  if (expected === null) return actual === undefined || actual === null;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((item, index) => patchMatches(actual[index], item));
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false;
    const record = actual as Record<string, unknown>;
    return Object.entries(expected as Record<string, unknown>).every(([key, value]) =>
      patchMatches(record[key], value),
    );
  }
  if (
    typeof expected === "string" &&
    expected.length > 0 &&
    typeof actual === "string" &&
    actual.includes(REDACTED)
  ) {
    return true;
  }
  return actual === expected;
}

function snapshotError(snapshot: any): string | undefined {
  if (!snapshot) return undefined;
  const raw = snapshot.lastError;
  if (!raw) return undefined;
  const text =
    typeof raw === "string"
      ? raw
      : typeof raw === "object" && typeof raw.message === "string"
        ? raw.message
        : "";
  return humanizeChannelError(text || "连接异常");
}

function bindingsOf(config: RawConfig): any[] {
  return Array.isArray(config?.bindings) ? config.bindings : [];
}

/** The account id a Bot's own account uses; stable and readable in the kernel config. */
export function botAccountId(botId: string): string {
  return `bot-${botId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 10).toLowerCase()}`;
}

function channelSection(config: RawConfig, channel: ChannelId): RawConfig {
  const section = config?.channels?.[channel];
  return section && typeof section === "object" ? section : {};
}

/** Whether the channel carries a top-level (default account) credential. */
function hasDefaultAccount(channel: ChannelId, section: RawConfig): boolean {
  if (channel === "feishu") return typeof section.appId === "string" && section.appId.length > 0;
  if (channel === "wecom")
    return Boolean(section.botId || section.agent?.corpId || section.appId);
  if (channel === "qqbot") return typeof section.appId === "string" && section.appId.length > 0;
  return false;
}

export class BotChannels {
  private readonly service: WorkbenchService;
  private readonly kernel: KernelControl;
  private readonly stateDir: string;
  private readonly channelOwners: Pick<ChannelOwners, "recordOwner" | "ownerInfo"> | undefined;
  private readonly logins = new Map<string, LoginSession>();
  private qqModule?: QqConnectorModule;

  constructor(
    service: WorkbenchService,
    options: {
      stateDir?: string;
      channelOwners?: Pick<ChannelOwners, "recordOwner" | "ownerInfo">;
    },
  ) {
    this.service = service;
    this.kernel = service.kernel;
    this.stateDir = options.stateDir ?? "";
    this.channelOwners = options.channelOwners;
  }

  private bot(botId: string): Bot {
    const bot = this.service.store.get<Bot>("bots", botId);
    if (!bot) throw new Error("Bot 不存在");
    return bot;
  }

  private assertChannel(channel: unknown): ChannelId {
    if (typeof channel !== "string" || !(CHANNEL_IDS as readonly string[]).includes(channel))
      throw new Error("不支持的渠道");
    return channel as ChannelId;
  }

  private async getConfig(): Promise<{ hash: string; config: RawConfig }> {
    return this.kernel.request<{ hash: string; config: RawConfig }>("config.get", {});
  }

  /**
   * Applies a config.patch built from the latest config snapshot. Retries when another writer
   * (a channel plugin, the kernel itself) changed the config between our read and write.
   */
  private async patchConfig(
    build: (config: RawConfig) => { raw: RawConfig; replacePaths?: string[] },
    attempts = 4,
  ): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const snapshot = await this.getConfig();
      const { raw, replacePaths } = build(snapshot.config ?? {});
      const params: Record<string, unknown> = {
        baseHash: snapshot.hash,
        raw: JSON.stringify(raw),
        response: "summary",
      };
      if (replacePaths?.length) params.replacePaths = replacePaths;
      try {
        await this.kernel.request("config.patch", params, { timeoutMs: 10_000 });
        return;
      } catch (error) {
        lastError = error;
        const message = messageOf(error);
        if (/timeout|timed out/i.test(message)) {
          // The kernel persists the write first and only then waits for the channel reload.
          // A reload is deferred while an agent run or other operation is active, so the RPC
          // can time out long after the change landed. Trust the config, not the timeout.
          try {
            const latest = await this.getConfig();
            if (patchMatches(latest.config ?? {}, raw)) return;
          } catch {
            // fall through to the regular retry path
          }
        }
        const retryable =
          /config changed|baseHash|hash|revision|conflict|stale|superseded|timeout|timed out/i.test(
            message,
          );
        if (!retryable || attempt === attempts - 1) throw error;
        await delay(350 * (attempt + 1));
      }
    }
    throw lastError ?? new Error("写入渠道配置失败");
  }

  // ---- WeChat account state lives in the plugin's state directory -------------------------

  private weixinRoot(): string {
    return join(this.stateDir, WEIXIN_STATE_DIR);
  }

  private async weixinAccountIds(): Promise<Set<string>> {
    const ids = new Set<string>();
    if (!this.stateDir) return ids;
    try {
      const raw = await readFile(join(this.weixinRoot(), "accounts.json"), "utf8");
      const list = JSON.parse(raw) as unknown;
      if (Array.isArray(list)) for (const id of list) if (typeof id === "string" && id) ids.add(id);
    } catch {
      // no index yet
    }
    try {
      for (const name of await readdir(join(this.weixinRoot(), "accounts"))) {
        if (name.endsWith(".json")) ids.add(name.slice(0, -".json".length));
      }
    } catch {
      // no accounts folder yet
    }
    return ids;
  }

  private async removeWeixinStateAccount(accountId: string): Promise<void> {
    if (!this.stateDir || !accountId) return;
    const root = this.weixinRoot();
    try {
      await unlink(join(root, "accounts", `${accountId}.json`));
    } catch {
      // already gone
    }
    try {
      const file = join(root, "accounts.json");
      const list = JSON.parse(await readFile(file, "utf8")) as unknown;
      if (Array.isArray(list)) {
        const next = list.filter((id) => id !== accountId);
        await writeFile(file, JSON.stringify(next, null, 2), { mode: 0o600 });
      }
    } catch {
      // no index
    }
  }

  // ---- Channel plugins --------------------------------------------------------------------

  private async ensurePlugin(channel: ChannelId): Promise<void> {
    const spec = PLUGINS[channel];
    let list: { plugins?: any[] } | undefined;
    try {
      list = await this.kernel.request<{ plugins?: any[] }>("plugins.list", {}, { timeoutMs: 20_000 });
    } catch {
      list = undefined;
    }
    const entry = (list?.plugins ?? []).find((plugin) => plugin?.id === spec.pluginId);
    if (entry && entry.installed !== false && (entry.enabled || entry.state === "enabled")) return;
    if (entry && entry.installed !== false) {
      await this.kernel.request(
        "plugins.setEnabled",
        { pluginId: spec.pluginId, enabled: true },
        { timeoutMs: 25_000 },
      );
      return;
    }
    try {
      const installed = await this.kernel.request<{ ok?: boolean; plugin?: any }>(
        "plugins.install",
        {
          source: "npm",
          spec: `${spec.packageName}@${spec.version}`,
          enable: true,
        },
        { timeoutMs: 240_000 },
      );
      if (installed && installed.ok === false)
        throw new Error("渠道组件安装未完成");
    } catch (error) {
      const message = messageOf(error);
      if (/already running|in progress|Another plugin/i.test(message))
        throw new Error("正在安装渠道组件，请稍等几秒再试");
      throw new Error(`渠道组件安装失败：${humanizeChannelError(message)}`);
    }
  }

  // ---- Card state -------------------------------------------------------------------------

  /** Account ids configured on a channel, used for duplicate-app checks and ownership. */
  private accountIdsOf(config: RawConfig, channel: ChannelId, weixinIds: Set<string>): Set<string> {
    const ids = new Set<string>();
    const section = channelSection(config, channel);
    const accounts = section.accounts;
    if (accounts && typeof accounts === "object")
      for (const id of Object.keys(accounts)) ids.add(id);
    if (channel === "openclaw-weixin") for (const id of weixinIds) ids.add(id);
    if (hasDefaultAccount(channel, section)) ids.add("default");
    return ids;
  }

  private appIdOf(config: RawConfig, channel: ChannelId, accountId: string): string | undefined {
    const section = channelSection(config, channel);
    if (accountId === "default") {
      if (channel === "feishu" || channel === "qqbot") return section.appId;
      if (channel === "wecom") return section.botId;
      return undefined;
    }
    const account = section.accounts?.[accountId];
    if (!account || typeof account !== "object") return undefined;
    if (channel === "feishu" || channel === "qqbot") return account.appId;
    if (channel === "wecom") return account.botId;
    return undefined;
  }

  private assertNotClaimed(
    config: RawConfig,
    channel: ChannelId,
    appId: string | undefined,
    bot: Bot,
    targetAccountId: string,
  ): void {
    if (!appId) return;
    if (channel !== "feishu" && channel !== "qqbot" && channel !== "wecom") return;
    const section = channelSection(config, channel);
    const accounts = section.accounts && typeof section.accounts === "object" ? section.accounts : {};
    for (const accountId of [...new Set(["default", ...Object.keys(accounts)])]) {
      if (accountId === targetAccountId) continue;
      if (this.appIdOf(config, channel, accountId) !== appId) continue;
      const configured =
        accountId === "default" ? hasDefaultAccount(channel, section) : Boolean(accounts[accountId]);
      if (!configured) continue;
      // A configured account with the same app id that is not this Bot's own account:
      // either bound to another Bot or left unclaimed. One app can only drive one Bot.
      void bot;
      throw new Error("该应用已被其他 Bot 连接，请换一个应用或先在那边断开");
    }
  }

  async cards(botId: string): Promise<ChannelCard[]> {
    const bot = this.bot(botId);
    const { config } = await this.getConfig();
    const status = await this.kernel
      .request<any>("channels.status", {}, { timeoutMs: 12_000 })
      .catch(() => undefined);
    const runtimeAccounts = status?.channelAccounts ?? {};
    const runtimeChannels = status?.channels ?? {};
    const weixinIds = await this.weixinAccountIds();
    return Promise.all(
      CHANNEL_IDS.map(async (channel) => {
        const card = this.cardFor(bot, channel, config, runtimeAccounts, runtimeChannels, weixinIds);
        if (card.status === "disconnected" || typeof this.channelOwners?.ownerInfo !== "function")
          return card;
        const owner = await this.channelOwners.ownerInfo(channel).catch(() => undefined);
        return {
          ...card,
          owner: owner
            ? {
                confirmed: true,
                how: owner.how,
                ...(owner.senderName ? { senderName: owner.senderName } : {}),
              }
            : { confirmed: false },
        };
      }),
    );
  }

  private cardFor(
    bot: Bot,
    channel: ChannelId,
    config: RawConfig,
    runtimeAccounts: Record<string, any>,
    runtimeChannels: Record<string, any>,
    weixinIds: Set<string>,
  ): ChannelCard {
    const accountIds = this.accountIdsOf(config, channel, weixinIds);
    const bindings = bindingsOf(config).filter(
      (binding) => binding?.agentId === bot.agentId && binding?.match?.channel === channel,
    );
    const explicit = bindings.find(
      (binding) => typeof binding.match?.accountId === "string" && binding.match.accountId !== "*",
    );
    const wildcard = bindings.some((binding) => binding.match?.accountId === "*");
    let accountId: string | undefined = explicit?.match?.accountId;
    if (!accountId && bindings.length > 0 && !wildcard) accountId = "default";
    if (!accountId && wildcard) {
      const first = [...accountIds].find((id) => id !== "default") ?? [...accountIds][0];
      accountId = first;
    }
    if (!bindings.length) {
      // An account created for this Bot whose binding never landed (interrupted login).
      const ownId = botAccountId(bot.id);
      if (accountIds.has(ownId))
        return { channel, status: "error", error: "缺少绑定，请点重试或在卡片上重新连接" };
      return { channel, status: "disconnected" };
    }
    if (!accountId || !accountIds.has(accountId))
      return { channel, status: "error", error: "账号配置缺失，请断开后重新连接" };

    const snapshot =
      (Array.isArray(runtimeAccounts[channel])
        ? runtimeAccounts[channel].find((entry: any) => entry?.accountId === accountId)
        : undefined) ??
      (runtimeChannels[channel]?.accountId === accountId || accountId === "default"
        ? runtimeChannels[channel]
        : undefined);

    const card: ChannelCard = { channel, status: "connected" };
    if (snapshot) {
      const error = snapshotError(snapshot);
      if (error) {
        card.status = "error";
        card.error = error;
      }
      if (typeof snapshot.running === "boolean") card.running = snapshot.running;
      const lastInbound = Number(snapshot.lastInboundAt);
      const lastOutbound = Number(snapshot.lastOutboundAt);
      const latest = Math.max(
        Number.isFinite(lastInbound) ? lastInbound : 0,
        Number.isFinite(lastOutbound) ? lastOutbound : 0,
      );
      if (latest > 0) card.lastActivityAt = latest;
    }
    return card;
  }

  // ---- Connecting ---------------------------------------------------------------------------

  private async applyConnection(
    bot: Bot,
    channel: ChannelId,
    accountId: string,
    accountFields: Record<string, unknown> | null,
  ): Promise<void> {
    await this.patchConfig((config) => {
      const bindings = bindingsOf(config).filter(
        (binding) =>
          !(binding?.agentId === bot.agentId && binding?.match?.channel === channel),
      );
      bindings.push({ type: "route", agentId: bot.agentId, match: { channel, accountId } });
      const raw: RawConfig = { bindings };
      if (accountFields && channel !== "openclaw-weixin") {
        const account = { ...accountFields, enabled: true };
        if (channel === "feishu") {
          raw.channels = {
            feishu: {
              enabled: true,
              dmPolicy: "open",
              allowFrom: ["*"],
              groupPolicy: "open",
              requireMention: true,
              accounts: { [accountId]: account },
            },
          };
        } else if (channel === "qqbot") {
          raw.channels = {
            qqbot: {
              enabled: true,
              dmPolicy: "open",
              groupPolicy: "open",
              accounts: { [accountId]: account },
            },
          };
        } else if (channel === "wecom") {
          raw.channels = {
            wecom: { enabled: true, accounts: { [accountId]: account } },
          };
        }
      } else if (channel === "openclaw-weixin") {
        raw.channels = { "openclaw-weixin": { channelConfigUpdatedAt: Date.now() } };
      }
      return { raw, replacePaths: ["bindings"] };
    });
  }

  private validateFields(channel: ChannelId, fields: ChannelFields): Record<string, unknown> {
    const get = (name: string) => (typeof fields?.[name] === "string" ? fields[name].trim() : "");
    if (channel === "feishu") {
      const appId = get("appId");
      const appSecret = get("appSecret");
      if (!appId || !appSecret) throw new Error("请填写 App ID 和 App Secret");
      return { appId, appSecret };
    }
    if (channel === "wecom") {
      const botId = get("botId");
      const secret = get("secret");
      if (!botId || !secret) throw new Error("请填写机器人 ID 和 Secret");
      return { botId, secret };
    }
    if (channel === "qqbot") {
      const appId = get("appId");
      const appSecret = get("appSecret");
      if (!appId || !appSecret) throw new Error("请填写 AppID 和 AppSecret");
      return { appId, clientSecret: appSecret };
    }
    throw new Error("个人微信仅支持扫码连接");
  }

  private async verifyFeishu(appId: string, appSecret: string): Promise<void> {
    let response: Response;
    try {
      response = await fetch("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      // Offline or blocked: let the kernel judge the credentials.
      return;
    }
    let data: any;
    try {
      data = await response.json();
    } catch {
      return;
    }
    if (data?.code === 0 || data?.tenant_access_token) return;
    const code = Number(data?.code ?? 0);
    const message = String(data?.msg ?? "");
    if (code === 10003 || code === 10014 || /app.*(id|secret)|invalid|not found/i.test(message))
      throw new Error("App ID 或 App Secret 不正确，请检查后重试");
  }

  async connectManual(botId: string, channelInput: unknown, fieldsInput: unknown): Promise<{ ok: true }> {
    const bot = this.bot(botId);
    const channel = this.assertChannel(channelInput);
    if (channel === "openclaw-weixin") throw new Error("个人微信仅支持扫码连接");
    const fields = (fieldsInput && typeof fieldsInput === "object" ? fieldsInput : {}) as ChannelFields;
    const accountFields = this.validateFields(channel, fields);
    if (channel === "feishu")
      await this.verifyFeishu(String(accountFields.appId), String(accountFields.appSecret));
    await this.ensurePlugin(channel);
    const accountId = botAccountId(bot.id);
    const snapshot = await this.getConfig();
    const appId =
      channel === "feishu" || channel === "qqbot"
        ? String(accountFields.appId)
        : String(accountFields.botId);
    this.assertNotClaimed(snapshot.config ?? {}, channel, appId, bot, accountId);
    await this.applyConnection(bot, channel, accountId, accountFields);
    return { ok: true };
  }

  // ---- QR login -----------------------------------------------------------------------------

  async loginStart(botId: string, channelInput: unknown): Promise<ChannelLoginStart> {
    const bot = this.bot(botId);
    const channel = this.assertChannel(channelInput);
    if (channel === "wecom") throw new Error("企业微信不支持扫码，请填写机器人凭证");
    const key = `${bot.id}:${channel}`;
    this.closeSession(key);
    await this.ensurePlugin(channel);
    if (channel === "feishu") return this.startFeishu(bot, key);
    if (channel === "openclaw-weixin") return this.startWeixin(bot, key);
    return this.startQq(bot, key);
  }

  private closeSession(key: string): void {
    const previous = this.logins.get(key);
    if (!previous) return;
    try {
      previous.stop?.();
    } catch {
      // ignore
    }
    if (previous.status === "pending") previous.status = "expired";
    this.logins.delete(key);
  }

  private async renderQr(url: string): Promise<string> {
    return QRCode.toDataURL(url, { width: 280, margin: 1, errorCorrectionLevel: "M" });
  }

  private async startFeishu(bot: Bot, key: string): Promise<ChannelLoginStart> {
    const data = await this.feishuPost("feishu", {
      action: "begin",
      archetype: "PersonalAgent",
      auth_method: "client_secret",
      request_user_info: "open_id",
    });
    if (!data.device_code || !data.verification_uri_complete)
      throw new Error(
        data.error_description || data.error
          ? `无法创建飞书扫码登录：${data.error_description ?? data.error}`
          : "无法创建飞书扫码登录，请稍后重试",
      );
    const qrUrl = new URL(String(data.verification_uri_complete));
    qrUrl.searchParams.set("from", "oc_onboard");
    qrUrl.searchParams.set("tp", "ob_cli_app");
    const expiresIn = Math.min(Number(data.expires_in) || 600, 900);
    const session: LoginSession = {
      key,
      bot,
      channel: "feishu",
      kind: "feishu",
      status: "pending",
      expiresAt: Date.now() + expiresIn * 1000,
      accountId: botAccountId(bot.id),
      deviceCode: String(data.device_code),
      domain: "feishu",
    };
    this.logins.set(key, session);
    const qrDataUrl = await this.renderQr(qrUrl.toString());
    return { qrDataUrl, expiresAt: session.expiresAt };
  }

  private async feishuPost(domain: "feishu" | "lark", body: Record<string, string>): Promise<any> {
    let response: Response;
    try {
      response = await fetch(`${FEISHU_ACCOUNTS[domain]}/oauth/v1/app/registration`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
        signal: AbortSignal.timeout(12_000),
      });
    } catch {
      throw new Error("无法连接飞书服务器，请检查网络后重试");
    }
    const text = await response.text();
    let data: any = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new Error("飞书返回了无法识别的内容，请稍后重试");
    }
    if (!response.ok && !data.error && !data.client_id && !data.device_code)
      throw new Error(`飞书服务暂时不可用（${response.status}）`);
    return data;
  }

  private async startWeixin(bot: Bot, key: string): Promise<ChannelLoginStart> {
    let started: { qrDataUrl?: string; sessionKey?: string; message?: string };
    try {
      started = await this.kernel.request<{
        qrDataUrl?: string;
        sessionKey?: string;
        message?: string;
      }>(
        "web.login.start",
        { channel: "openclaw-weixin", force: true },
        { timeoutMs: 25_000 },
      );
    } catch (error) {
      throw new Error(`无法生成微信登录二维码：${humanizeChannelError(messageOf(error))}`);
    }
    if (!started?.qrDataUrl || !started?.sessionKey)
      throw new Error(started?.message || "无法生成微信登录二维码，请稍后重试");
    const session: LoginSession = {
      key,
      bot,
      channel: "openclaw-weixin",
      kind: "openclaw-weixin",
      status: "pending",
      expiresAt: Date.now() + 5 * 60_000,
      sessionKey: started.sessionKey,
    };
    this.logins.set(key, session);
    const qrDataUrl = await this.renderQr(started.qrDataUrl);
    this.watchWeixin(key, session);
    return { qrDataUrl, expiresAt: session.expiresAt };
  }

  /** The WeChat plugin's wait is a long poll; keep it in the background so HTTP polls stay fast. */
  private watchWeixin(key: string, session: LoginSession): void {
    const sessionKey = session.sessionKey;
    if (!sessionKey) return;
    void this.kernel
      .request<{ connected?: boolean; accountId?: string; message?: string }>(
        "web.login.wait",
        { channel: "openclaw-weixin", sessionKey, timeoutMs: 300_000 },
        { timeoutMs: 330_000 },
      )
      .then(async (result) => {
        if (this.logins.get(key) !== session || session.status !== "pending") return;
        if (result?.connected && result.accountId) {
          try {
            const accountId = String(result.accountId);
            await this.applyConnection(session.bot, "openclaw-weixin", accountId, null);
            session.accountId = accountId;
            session.status = "done";
          } catch (error) {
            session.status = "error";
            session.error = `微信已确认，但保存绑定失败：${humanizeChannelError(messageOf(error))}`;
          }
          return;
        }
        const message = String(result?.message ?? "");
        if (/无需重复|已连接过/.test(message)) {
          session.status = "error";
          session.error = "这个微信已经连接过本机，无需重复连接";
          return;
        }
        if (/过期|失效|超时/.test(message)) {
          session.status = "expired";
          session.error = "二维码已过期，请刷新后重试";
          return;
        }
        session.status = "error";
        session.error = humanizeChannelError(message || "微信登录失败，请重试");
      })
      .catch((error: unknown) => {
        if (this.logins.get(key) !== session || session.status !== "pending") return;
        const message = messageOf(error);
        if (/timeout|aborted|cancel/i.test(message)) {
          session.status = "expired";
          session.error = "登录超时，请重新获取二维码";
        } else {
          session.status = "error";
          session.error = humanizeChannelError(message);
        }
      });
  }

  private async qqConnector(): Promise<QqConnectorModule> {
    if (this.qqModule) return this.qqModule;
    if (!this.stateDir) throw new Error("QQ 机器人组件未就绪，请稍后重试");
    const projects = join(this.stateDir, "npm", "projects");
    let dirs: string[] = [];
    try {
      dirs = (await readdir(projects)).filter((name) =>
        name.startsWith("tencent-connect-openclaw-qqbot-"),
      );
    } catch {
      dirs = [];
    }
    for (const dir of dirs) {
      const file = join(
        projects,
        dir,
        "node_modules",
        "@tencent-connect",
        "qqbot-connector",
        "dist",
        "esm",
        "index.js",
      );
      try {
        const loaded = (await import(pathToFileURL(file).href)) as {
          startQrConnect?: QqConnectorModule["startQrConnect"];
        };
        if (typeof loaded.startQrConnect === "function") {
          this.qqModule = { startQrConnect: loaded.startQrConnect };
          return this.qqModule;
        }
      } catch {
        // try the next installed copy
      }
    }
    throw new Error("QQ 机器人组件未就绪，请稍后重试");
  }

  private async startQq(bot: Bot, key: string): Promise<ChannelLoginStart> {
    const connector = await this.qqConnector();
    const session: LoginSession = {
      key,
      bot,
      channel: "qqbot",
      kind: "qqbot",
      status: "pending",
      expiresAt: Date.now() + 5 * 60_000,
      accountId: botAccountId(bot.id),
    };
    const abort = new AbortController();
    let resolveQr: ((url: string) => void) | undefined;
    const qrReady = new Promise<string>((resolve) => {
      resolveQr = resolve;
    });
    let settled = false;
    const showQr = (url: string) => {
      session.qrUrl = url;
      void this.renderQr(url)
        .then((png) => {
          if (this.logins.get(key) === session) session.qrDataUrl = png;
        })
        .catch(() => undefined);
      if (!settled) {
        settled = true;
        resolveQr?.(url);
      }
    };
    const stop = connector.startQrConnect(
      {
        onQrDisplayed: (url: string) => showQr(String(url)),
        onQrExpired: () => {},
        onSuccess: (creds: any) => {
          const first = Array.isArray(creds) ? creds[0] : undefined;
          if (!first?.appId || !first?.appSecret) {
            session.status = "error";
            session.error = "QQ 授权未返回应用凭证，请重试";
            return;
          }
          session.credentials = { appId: String(first.appId), appSecret: String(first.appSecret) };
        },
        onFailure: (error: unknown) => {
          if (abort.signal.aborted) return;
          if (session.status === "pending") {
            session.status = "error";
            const message = messageOf(error);
            session.error = /取消/.test(message) ? "已取消连接" : humanizeChannelError(message);
          }
        },
      },
      { displayQrCodeToConsole: false, signal: abort.signal, source: "openclaw" },
    );
    session.stop = () => {
      try {
        stop();
      } catch {
        // ignore
      }
      abort.abort();
    };
    this.logins.set(key, session);
    const url = await Promise.race([
      qrReady,
      delay(15_000).then(() => ""),
    ]);
    if (!url) {
      this.closeSession(key);
      throw new Error("无法获取 QQ 二维码，请稍后重试");
    }
    const qrDataUrl = session.qrDataUrl ?? (await this.renderQr(url));
    return { qrDataUrl, expiresAt: session.expiresAt };
  }

  async loginWait(
    botId: string,
    channelInput: unknown,
    sessionKey?: string,
  ): Promise<ChannelLoginWait> {
    const bot = this.bot(botId);
    const channel = this.assertChannel(channelInput);
    const key = `${bot.id}:${channel}`;
    const session = this.logins.get(key);
    if (!session) return { status: "expired" };
    if (sessionKey && session.sessionKey && sessionKey !== session.sessionKey)
      return { status: "expired" };
    if (session.status === "done") return { status: "done" };
    if (session.status === "error") return { status: "error", error: session.error ?? "连接失败" };
    if (session.status === "expired") return { status: "expired", error: session.error };
    if (Date.now() > session.expiresAt) {
      session.status = "expired";
      session.error = "二维码已过期，请刷新后重试";
      try {
        session.stop?.();
      } catch {
        // ignore
      }
      return { status: "expired", error: session.error };
    }
    if (session.kind === "feishu") return this.waitFeishu(session);
    if (session.kind === "qqbot") return this.waitQq(session);
    return {
      status: "pending",
      ...(session.qrDataUrl ? { qrDataUrl: session.qrDataUrl } : {}),
    };
  }

  private async waitFeishu(session: LoginSession): Promise<ChannelLoginWait> {
    const domain = session.domain ?? "feishu";
    let res: any;
    try {
      res = await this.feishuPost(domain, {
        action: "poll",
        device_code: String(session.deviceCode ?? ""),
        tp: "ob_cli_app",
      });
    } catch {
      return { status: "pending" };
    }
    if (!session.domainSwitched && res?.user_info?.tenant_brand === "lark") {
      session.domain = "lark";
      session.domainSwitched = true;
      return this.waitFeishu(session);
    }
    if (res?.client_id && res?.client_secret) {
      try {
        await this.writeFeishuFromLogin(session, String(res.client_id), String(res.client_secret));
        // The QR scanner's own account id is returned for the app just created: that person is
        // the owner. Failures here never undo a finished connection.
        const openId =
          typeof res?.user_info?.open_id === "string" ? res.user_info.open_id.trim() : "";
        if (openId) {
          await this.channelOwners?.recordOwner("feishu", openId, undefined, "scan").catch(() => false);
        }
        session.status = "done";
        session.deviceCode = undefined;
        return { status: "done" };
      } catch (error) {
        session.status = "error";
        session.error = humanizeChannelError(messageOf(error));
        return { status: "error", error: session.error };
      }
    }
    if (!res?.error || res.error === "authorization_pending" || res.error === "slow_down")
      return { status: "pending" };
    if (res.error === "access_denied") {
      session.status = "error";
      session.error = "已取消授权";
      return { status: "error", error: session.error };
    }
    if (res.error === "expired_token") {
      session.status = "expired";
      session.error = "二维码已过期，请刷新后重试";
      return { status: "expired", error: session.error };
    }
    session.status = "error";
    session.error = humanizeChannelError(
      `${String(res.error)}${res.error_description ? `：${String(res.error_description)}` : ""}`,
    );
    return { status: "error", error: session.error };
  }

  private async writeFeishuFromLogin(session: LoginSession, appId: string, appSecret: string) {
    const accountId = session.accountId ?? botAccountId(session.bot.id);
    const snapshot = await this.getConfig();
    this.assertNotClaimed(snapshot.config ?? {}, "feishu", appId, session.bot, accountId);
    await this.applyConnection(session.bot, "feishu", accountId, { appId, appSecret });
  }

  private async waitQq(session: LoginSession): Promise<ChannelLoginWait> {
    if (session.credentials) {
      const creds = session.credentials;
      try {
        const accountId = session.accountId ?? botAccountId(session.bot.id);
        const snapshot = await this.getConfig();
        this.assertNotClaimed(snapshot.config ?? {}, "qqbot", creds.appId, session.bot, accountId);
        await this.applyConnection(session.bot, "qqbot", accountId, {
          appId: creds.appId,
          clientSecret: creds.appSecret,
        });
        session.credentials = undefined;
        session.status = "done";
        try {
          session.stop?.();
        } catch {
          // ignore
        }
        return { status: "done" };
      } catch (error) {
        session.credentials = undefined;
        session.status = "error";
        session.error = humanizeChannelError(messageOf(error));
        return { status: "error", error: session.error };
      }
    }
    return {
      status: "pending",
      ...(session.qrDataUrl ? { qrDataUrl: session.qrDataUrl } : {}),
    };
  }

  // ---- Disconnecting ------------------------------------------------------------------------

  /** Removes the Bot's accounts and bindings for one channel, or every channel when omitted. */
  async disconnect(botId: string, channelInput?: unknown): Promise<{ ok: true }> {
    const bot = this.bot(botId);
    const channels = channelInput === undefined ? [...CHANNEL_IDS] : [this.assertChannel(channelInput)];
    const { config } = await this.getConfig();
    const weixinIds = await this.weixinAccountIds();
    const removals: { channel: ChannelId; accountIds: string[] }[] = [];
    for (const channel of channels) {
      const bindings = bindingsOf(config).filter(
        (binding) => binding?.agentId === bot.agentId && binding?.match?.channel === channel,
      );
      if (!bindings.length) continue;
      const ids = new Set<string>();
      for (const binding of bindings) {
        const matchId = binding.match?.accountId;
        if (typeof matchId === "string" && matchId && matchId !== "*") ids.add(matchId);
        else {
          if (!matchId || matchId === "default") {
            const known = this.accountIdsOf(config, channel, weixinIds);
            if (known.has("default")) ids.add("default");
          }
          if (matchId === "*") {
            for (const id of this.accountIdsOf(config, channel, weixinIds))
              if (id !== "default") ids.add(id);
          }
        }
      }
      removals.push({ channel, accountIds: [...ids] });
    }
    if (!removals.length) return { ok: true };

    const droppedChannels = new Set<ChannelId>(removals.map((item) => item.channel));

    await this.patchConfig((latest) => {
      const bindings = bindingsOf(latest).filter(
        (binding) =>
          !(
            binding?.agentId === bot.agentId &&
            droppedChannels.has(binding?.match?.channel as ChannelId)
          ),
      );
      const raw: RawConfig = { bindings };
      const removedChannels: RawConfig = {};
      for (const entry of removals) {
        const section = channelSection(latest, entry.channel);
        const accountPatch: RawConfig = {};
        for (const accountId of entry.accountIds) {
          if (accountId === "default") {
            // Top-level credentials belong to the default account; clear its secret fields.
            if (entry.channel === "feishu" || entry.channel === "qqbot") {
              accountPatch.appId = null;
              accountPatch[entry.channel === "feishu" ? "appSecret" : "clientSecret"] = null;
            } else if (entry.channel === "wecom") {
              accountPatch.botId = null;
              accountPatch.secret = null;
            }
            continue;
          }
          if (section.accounts && typeof section.accounts === "object" && section.accounts[accountId] !== undefined)
            accountPatch.accounts = { ...(accountPatch.accounts ?? {}), [accountId]: null };
        }
        if (entry.channel === "openclaw-weixin")
          accountPatch.channelConfigUpdatedAt = Date.now();
        if (Object.keys(accountPatch).length)
          removedChannels[entry.channel] = { ...(removedChannels[entry.channel] ?? {}), ...accountPatch };
      }
      if (Object.keys(removedChannels).length) raw.channels = removedChannels;
      return { raw, replacePaths: ["bindings"] };
    });

    for (const entry of removals) {
      if (entry.channel !== "openclaw-weixin") continue;
      for (const accountId of entry.accountIds) {
        await this.removeWeixinStateAccount(accountId);
      }
    }
    return { ok: true };
  }

  // ---- Repair -----------------------------------------------------------------------------

  /** Best-effort repair for an error card: restores a missing binding or restarts the account. */
  async retry(botId: string, channelInput: unknown): Promise<{ ok: true }> {
    const bot = this.bot(botId);
    const channel = this.assertChannel(channelInput);
    const { config } = await this.getConfig();
    const weixinIds = await this.weixinAccountIds();
    const accountIds = this.accountIdsOf(config, channel, weixinIds);
    const bindings = bindingsOf(config).filter(
      (binding) => binding?.agentId === bot.agentId && binding?.match?.channel === channel,
    );
    const target = bindings.find((binding) => typeof binding?.match?.accountId === "string")?.match
      ?.accountId as string | undefined;
    if (bindings.length && target && accountIds.has(target)) {
      await this.kernel
        .request("channels.start", { channel, accountId: target }, { timeoutMs: 15_000 })
        .catch(() => undefined);
      return { ok: true };
    }
    const ownId = botAccountId(bot.id);
    if (!bindings.length && accountIds.has(ownId)) {
      await this.applyConnection(bot, channel, ownId, null);
      return { ok: true };
    }
    throw new Error("账号配置缺失，请断开后重新连接");
  }
}
