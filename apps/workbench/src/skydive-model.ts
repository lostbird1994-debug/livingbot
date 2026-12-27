/**
 * Keeps MiniSkydive's model connection in step with LivingBot.
 *
 * MiniSkydive is a separate app with its own stores: the macOS app keeps the key in
 * `~/Library/Application Support/Skydive-Agent/credentials.json` and the base URL / model in its
 * user defaults, and the running brain reads them once at launch. In "follow" mode (the default)
 * LivingBot's current primary model is copied into all of those and pushed to a running brain
 * (`POST /v1/config`), so a model or key change never leaves MiniSkydive pointing at an old key.
 * In "custom" mode the values the user entered here win instead.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { ModelSettings, PrimaryModelConnection } from "../../../packages/kernel-runtime/src/model-settings.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { skydiveAppPath } from "./skydive.ts";

const run = promisify(execFile);
const RECORD_KIND = "skydiveModel";
const RECORD_ID = "skydive-model";
const BACKEND = "http://127.0.0.1:8790";
const DEFAULT_BUNDLE_ID = "ai.miniskydive.app";

export type SkydiveModelMode = "follow" | "custom";

export type SkydiveCustomModel = {
  baseUrl: string;
  model: string;
  apiKey: string;
};

type SkydiveSyncStatus = { ok: boolean; message?: string; syncedAt: number };

type StoredSkydiveModel = {
  id: string;
  mode: SkydiveModelMode;
  custom: SkydiveCustomModel | null;
  /** Hash of what was last written out, so unchanged settings do not touch files on every read. */
  appliedFingerprint?: string;
  status?: SkydiveSyncStatus;
  updatedAt: number;
};

export type SkydiveModelView = {
  available: boolean;
  backendAlive: boolean;
  mode: SkydiveModelMode;
  global: { configured: boolean; baseUrl: string; model: string; hasKey: boolean } | null;
  custom: { baseUrl: string; model: string; hasKey: boolean };
  active: { baseUrl: string; model: string; source: SkydiveModelMode } | null;
  backend: { baseUrl: string; model: string } | null;
  status: SkydiveSyncStatus | null;
  error?: string;
};

type Target = { baseUrl: string; model: string; apiKey: string };

type SyncOptions = {
  store: WorkbenchStore;
  /** The primary global model connection including its stored key. */
  primaryConnection?: () => Promise<PrimaryModelConnection | null>;
  /** The public global model view (no key), for showing what "follow" uses. */
  readGlobal?: () => Promise<ModelSettings>;
  home?: string;
  backendBase?: string;
  bundleId?: string;
  defaultsWriter?: (appPath: string | null, target: Target) => Promise<void>;
  /** Lists model identifiers from an OpenAI-compatible endpoint (for the probe button). */
  listModels?: (input: Record<string, unknown>) => Promise<{ models: string[] }>;
};

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function fingerprint(target: Target): string {
  return createHash("sha256")
    .update(`${target.baseUrl}\n${target.model}\n${target.apiKey}`)
    .digest("hex")
    .slice(0, 20);
}

function validBaseUrl(value: string): boolean {
  const parsed = URL.parse(value);
  return Boolean(
    parsed && ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password,
  );
}

export class SkydiveModelSync {
  private readonly store: WorkbenchStore;
  private readonly primaryConnection?: () => Promise<PrimaryModelConnection | null>;
  private readonly readGlobal?: () => Promise<ModelSettings>;
  private readonly home: string;
  private readonly backendBase: string;
  private readonly fixedBundleId?: string;
  private readonly defaultsWriter?: (appPath: string | null, target: Target) => Promise<void>;
  private readonly listModels?: (input: Record<string, unknown>) => Promise<{ models: string[] }>;

  constructor(options: SyncOptions) {
    this.store = options.store;
    this.primaryConnection = options.primaryConnection;
    this.readGlobal = options.readGlobal;
    this.home = options.home ?? homedir();
    this.backendBase = (options.backendBase ?? BACKEND).replace(/\/$/, "");
    this.fixedBundleId = options.bundleId;
    this.defaultsWriter = options.defaultsWriter;
    this.listModels = options.listModels;
  }

  private stored(): StoredSkydiveModel {
    return (
      this.store.get<StoredSkydiveModel>(RECORD_KIND, RECORD_ID) ?? {
        id: RECORD_ID,
        mode: "follow",
        custom: null,
        updatedAt: 0,
      }
    );
  }

  private save(record: StoredSkydiveModel): void {
    this.store.put(RECORD_KIND, record, "skydiveModel.changed");
  }

  private credentialsPath(): string {
    return join(
      this.home,
      "Library",
      "Application Support",
      "Skydive-Agent",
      "credentials.json",
    );
  }

  private async resolveTarget(record: StoredSkydiveModel): Promise<{ target?: Target; error?: string }> {
    if (record.mode === "custom") {
      const custom = record.custom;
      if (!custom?.baseUrl || !custom.model) {
        return { error: "请填写 Mini Skydive 的模型地址和模型名称" };
      }
      if (!validBaseUrl(custom.baseUrl)) return { error: "模型地址格式不正确" };
      if (!custom.apiKey) return { error: "请填写 Mini Skydive 的 API 密钥" };
      return { target: { baseUrl: custom.baseUrl, model: custom.model, apiKey: custom.apiKey } };
    }
    let connection: PrimaryModelConnection | null;
    try {
      connection = (await this.primaryConnection?.()) ?? null;
    } catch (cause) {
      return { error: `读取全局模型失败：${messageOf(cause)}` };
    }
    if (!connection || !connection.baseUrl || !connection.model) {
      return { error: "全局模型还没有配置" };
    }
    if (!connection.apiKey || connection.apiKey.includes("REDACTED")) {
      return { error: "全局模型缺少可用的 API 密钥" };
    }
    if (connection.api !== "openai-completions") {
      return { error: "Mini Skydive 只支持 Chat Completions 格式的全局模型" };
    }
    return { target: connection };
  }

  private async bundleId(appPath: string | null): Promise<string> {
    if (this.fixedBundleId) return this.fixedBundleId;
    if (!appPath) return DEFAULT_BUNDLE_ID;
    try {
      const { stdout } = await run("/usr/libexec/PlistBuddy", [
        "-c",
        "Print :CFBundleIdentifier",
        join(appPath, "Contents", "Info.plist"),
      ]);
      return stdout.trim() || DEFAULT_BUNDLE_ID;
    } catch {
      return DEFAULT_BUNDLE_ID;
    }
  }

  private async writeCredentials(apiKey: string): Promise<void> {
    const path = this.credentialsPath();
    let data: Record<string, string> = {};
    try {
      const parsed = JSON.parse(await readFile(path, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, string>;
      }
    } catch {
      // No credentials file yet, or unreadable: start a fresh one.
    }
    data.vision_llm_api_key = apiKey;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(data), { mode: 0o600 });
    await chmod(path, 0o600).catch(() => undefined);
  }

  private async writeAppDefaults(appPath: string | null, target: Target): Promise<void> {
    if (this.defaultsWriter) {
      await this.defaultsWriter(appPath, target);
      return;
    }
    if (process.platform !== "darwin") return;
    const bundleId = await this.bundleId(appPath);
    await run("/usr/bin/defaults", [
      "write",
      bundleId,
      "ms.saved.llmBaseURL",
      "-string",
      target.baseUrl,
    ]);
    await run("/usr/bin/defaults", [
      "write",
      bundleId,
      "ms.saved.llmModel",
      "-string",
      target.model,
    ]);
  }

  private async backendConfig(): Promise<{ baseUrl: string; model: string } | null> {
    try {
      const response = await fetch(`${this.backendBase}/v1/config`, {
        signal: AbortSignal.timeout(1200),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { url?: unknown; model?: unknown };
      return {
        baseUrl: typeof body.url === "string" ? body.url.replace(/\/$/, "") : "",
        model: typeof body.model === "string" ? body.model : "",
      };
    } catch {
      return null;
    }
  }

  private async pushConfig(target: Target): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${this.backendBase}/v1/config`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          llm: {
            base_url: target.baseUrl,
            model: target.model,
            api_key: target.apiKey,
          },
        }),
        signal: AbortSignal.timeout(3000),
      });
    } catch (cause) {
      throw new Error(`连接 Mini Skydive 失败：${messageOf(cause)}`);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Mini Skydive 拒绝了模型配置（${response.status}）`);
    }
    await response.body?.cancel().catch(() => undefined);
  }

  /** Applies the effective model to MiniSkydive's stores and its running brain, if any. */
  async sync(): Promise<void> {
    const record = this.stored();
    try {
      const appPath = await skydiveAppPath(this.home);
      if (!appPath) {
        this.recordStatus(record, { ok: true, message: "这台 Mac 上没有安装 Mini Skydive", syncedAt: Date.now() });
        return;
      }
      const { target, error } = await this.resolveTarget(record);
      if (!target) {
        this.recordStatus(record, { ok: false, message: error, syncedAt: Date.now() });
        return;
      }
      const nextFingerprint = fingerprint(target);
      const changed = record.appliedFingerprint !== nextFingerprint;
      if (changed) {
        await this.writeCredentials(target.apiKey);
        await this.writeAppDefaults(appPath, target);
      }
      const backend = await this.backendConfig();
      if (backend && (changed || backend.baseUrl !== target.baseUrl || backend.model !== target.model)) {
        await this.pushConfig(target);
      }
      const message = backend ? undefined : "已保存到 Mini Skydive，它启动后自动生效";
      const unchanged =
        !changed && record.appliedFingerprint === nextFingerprint &&
        record.status?.ok === true && record.status.message === message;
      if (unchanged) return;
      this.save({
        ...record,
        appliedFingerprint: nextFingerprint,
        status: { ok: true, ...(message ? { message } : {}), syncedAt: Date.now() },
        updatedAt: Date.now(),
      });
    } catch (cause) {
      this.recordStatus(record, { ok: false, message: messageOf(cause), syncedAt: Date.now() });
    }
  }

  private recordStatus(record: StoredSkydiveModel, status: SkydiveSyncStatus): void {
    if (record.status?.ok === status.ok && record.status?.message === status.message) {
      return;
    }
    this.save({ ...record, status, updatedAt: Date.now() });
  }

  /** Settings view for the global settings panel. Syncs first so status reflects reality. */
  async view(): Promise<SkydiveModelView> {
    await this.sync();
    return this.describe();
  }

  private async describe(): Promise<SkydiveModelView> {
    const record = this.stored();
    const available = Boolean(await skydiveAppPath(this.home));
    const backend = available ? await this.backendConfig() : null;
    let global: SkydiveModelView["global"] = null;
    try {
      const current = await this.readGlobal?.();
      if (current) {
        global = {
          configured: current.configured,
          baseUrl: current.baseUrl,
          model: current.model,
          hasKey: current.hasKey,
        };
      }
    } catch {
      global = null;
    }
    const custom = {
      baseUrl: record.custom?.baseUrl ?? "",
      model: record.custom?.model ?? "",
      hasKey: Boolean(record.custom?.apiKey),
    };
    const { target, error } = await this.resolveTarget(record);
    const active = target
      ? { baseUrl: target.baseUrl, model: target.model, source: record.mode }
      : null;
    return {
      available,
      backendAlive: Boolean(backend),
      mode: record.mode,
      global,
      custom,
      active,
      backend,
      status: record.status ?? null,
      ...(target ? {} : { error }),
    };
  }

  /** Saves the chosen mode/override, then applies it right away. */
  async update(input: unknown): Promise<SkydiveModelView> {
    const body =
      input && typeof input === "object" && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : {};
    const mode: SkydiveModelMode = body.mode === "custom" ? "custom" : "follow";
    const record = this.stored();
    let custom = record.custom;
    if (mode === "custom") {
      const baseUrl = clean(body.baseUrl ?? custom?.baseUrl);
      const model = clean(body.model ?? custom?.model);
      const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
      const apiKey = rawKey || custom?.apiKey || "";
      if (!baseUrl || !validBaseUrl(baseUrl)) {
        throw new Error("请填写有效的模型服务地址（http 或 https 开头）");
      }
      if (!model) throw new Error("请填写模型名称");
      if (!apiKey) throw new Error("请填写 API 密钥");
      if (apiKey.length > 8192 || /[\u0000-\u001f\u007f]/u.test(apiKey)) {
        throw new Error("API 密钥格式不正确");
      }
      custom = { baseUrl: baseUrl.replace(/\/$/, ""), model, apiKey };
    }
    this.save({ ...record, mode, custom, updatedAt: Date.now() });
    await this.sync();
    return this.describe();
  }

  /** Lists models exposed by the endpoint the user is editing, reusing the saved key when it matches. */
  async probeModels(input: unknown): Promise<{ models: string[] }> {
    const body =
      input && typeof input === "object" && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : {};
    const baseUrl = clean(body.baseUrl).replace(/\/$/, "");
    if (!validBaseUrl(baseUrl)) {
      throw new Error("请填写有效的模型服务地址（http 或 https 开头）");
    }
    const typedKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const record = this.stored();
    const savedMatches =
      record.custom && record.custom.baseUrl.replace(/\/$/, "") === baseUrl
        ? record.custom.apiKey
        : "";
    const apiKey = typedKey || savedMatches;
    if (!apiKey) throw new Error("请先填写 API 密钥");
    if (apiKey.length > 8192 || /[\u0000-\u001f\u007f]/u.test(apiKey)) {
      throw new Error("API 密钥格式不正确");
    }
    if (!this.listModels) throw new Error("模型探测不可用");
    return this.listModels({ baseUrl, api: "openai-completions", apiKey });
  }
}
