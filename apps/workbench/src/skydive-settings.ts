/**
 * Reads and writes MiniSkydive's own settings (speech recognition, voice wake, general behaviour,
 * control target) so LivingBot's global settings can offer the same entries as MiniSkydive's
 * settings window without maintaining a second, diverging copy.
 *
 * MiniSkydive keeps these values in its macOS user defaults (`ms.saved.*`, `ms.*`) and keeps API
 * keys in `~/Library/Application Support/Skydive-Agent/credentials.json`; a running brain accepts
 * live changes through `POST http://127.0.0.1:8790/v1/config` and `/v1/device`.
 */
import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { skydiveAppPath } from "./skydive.ts";

const run = promisify(execFile);
const BACKEND = "http://127.0.0.1:8790";
const DEFAULT_BUNDLE_ID = "ai.miniskydive.app";
const DEFAULT_ASR_ENDPOINT = "https://api.siliconflow.cn/v1/audio/transcriptions";
const DEFAULT_ASR_MODEL = "FunAudioLLM/SenseVoiceSmall";
const DEFAULT_BRAIN_WS = "ws://127.0.0.1:8790/v1/session";
const DEFAULT_WAKE_WORD = "Sky";
const DEFAULT_WAKE_TIMEOUT = 30;
const BAILIAN_DEFAULT_ENDPOINT = "https://dashscope.aliyuncs.com";

const PREF_ASR_MODE = "ms.saved.asrMode";
const PREF_ASR_ENDPOINT = "ms.saved.asrEndpoint";
const PREF_ASR_MODEL = "ms.saved.asrModel";
const PREF_WAKE_ENABLED = "ms.saved.wakeEnabled";
const PREF_WAKE_WORD = "ms.saved.wakeWord";
const PREF_WAKE_TIMEOUT = "ms.saved.wakeIdleTimeout";
const PREF_BRAIN_WS = "ms.brainWSURL";
const PREF_DRIVE_MODE = "ms.driveMode";
const PREF_ROUTE_CAPTIONS = "ms.routeCaptions";
const PREF_SEE_OWN_WINDOW = "ms.seeOwnWindow";

export type SkydiveAsrMode = "local" | "http" | "bailian";

export type SkydiveAsrSettings = {
  mode: SkydiveAsrMode;
  endpoint: string;
  model: string;
  hasKey: boolean;
};

export type SkydiveWakeSettings = {
  enabled: boolean;
  word: string;
  idleTimeoutS: number;
};

export type SkydiveGeneralSettings = {
  brainWsUrl: string;
  driveMode: boolean;
  routeCaptions: boolean;
  seeOwnWindow: boolean;
};

export type SkydiveDeviceSettings = {
  target: "auto" | "android";
  adbSerial: string;
  adbDevices: string[];
};

export type SkydiveSettingsView = {
  available: boolean;
  backendAlive: boolean;
  asr: SkydiveAsrSettings;
  wake: SkydiveWakeSettings;
  general: SkydiveGeneralSettings;
  device: SkydiveDeviceSettings | null;
};

/** Minimal user-defaults surface, injectable so tests never touch the real macOS preferences. */
export type SkydivePrefs = {
  get(domain: string, key: string): Promise<string | undefined>;
  set(domain: string, key: string, value: string | number | boolean): Promise<void>;
};

export const MAC_PREFS: SkydivePrefs = {
  async get(domain, key) {
    try {
      const { stdout } = await run("/usr/bin/defaults", ["read", domain, key]);
      return stdout.trim();
    } catch {
      return undefined;
    }
  },
  async set(domain, key, value) {
    const args =
      typeof value === "boolean"
        ? ["write", domain, key, "-bool", value ? "true" : "false"]
        : typeof value === "number"
          ? ["write", domain, key, "-float", String(value)]
          : ["write", domain, key, "-string", value];
    await run("/usr/bin/defaults", args);
  },
};

type MemoryPrefs = SkydivePrefs & { values: Map<string, string> };

export function memoryPrefs(initial: Record<string, string | number | boolean> = {}): MemoryPrefs {
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(initial)) {
    values.set(key, typeof value === "boolean" ? (value ? "1" : "0") : String(value));
  }
  return {
    values,
    async get(_domain, key) {
      return values.get(key);
    },
    async set(_domain, key, value) {
      values.set(key, typeof value === "boolean" ? (value ? "1" : "0") : String(value));
    },
  };
}

type SettingsOptions = {
  home?: string;
  platform?: NodeJS.Platform;
  backendBase?: string;
  prefs?: SkydivePrefs;
  /** Fixed bundle id; otherwise read from the installed app's Info.plist. */
  bundleId?: string;
  /** Fixed app path (`null` = not installed); otherwise looked up like the rest of the app does. */
  appPath?: string | null;
};

type PrefsState = {
  asr: SkydiveAsrSettings;
  wake: SkydiveWakeSettings;
  general: SkydiveGeneralSettings;
};

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const value = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return fallback;
}

function parseNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : fallback;
}

function validHttpUrl(value: string): boolean {
  const parsed = URL.parse(value);
  return Boolean(
    parsed && ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password,
  );
}

function validWsUrl(value: string): boolean {
  const parsed = URL.parse(value);
  return Boolean(
    parsed && ["ws:", "wss:"].includes(parsed.protocol) && Boolean(parsed.host),
  );
}

function normalizeMode(raw: string | undefined): SkydiveAsrMode {
  const value = (raw ?? "").trim().toLowerCase();
  return value === "http" || value === "bailian" ? value : "local";
}

function normalizeWakeTimeout(raw: number): number {
  return Math.max(5, Math.min(600, Math.round(raw)));
}

function sanitizeToken(value: string): string {
  if (value.length > 8192 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error("API 密钥格式不正确");
  }
  return value;
}

/** Where the OpenAI-compatible `/models` list lives for a given ASR address. */
export function asrModelsUrl(mode: SkydiveAsrMode, endpoint: string): string {
  const parsed = URL.parse(endpoint || (mode === "bailian" ? BAILIAN_DEFAULT_ENDPOINT : ""));
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("请填写有效的识别地址（http 或 https 开头）");
  }
  let path = parsed.pathname.replace(/\/+$/, "");
  if (mode === "bailian") {
    const compatible = path.match(/^(.*\/compatible-mode\/v1)(?:\/|$)/);
    if (compatible) {
      path = compatible[1] ?? "";
    } else {
      path = path.replace(/\/api\/v1(?:\/.*)?$/, "");
      path = `${path}/compatible-mode/v1`;
    }
    return `${parsed.origin}${path}/models`;
  }
  if (/\/audio\/transcriptions$/.test(path)) {
    path = path.replace(/\/audio\/transcriptions$/, "/models");
  } else if (/\/v1$/.test(path)) {
    path = `${path}/models`;
  } else {
    path = `${path}/v1/models`;
  }
  return `${parsed.origin}${path}`;
}

export class SkydiveSettings {
  private readonly home: string;
  private readonly platform: NodeJS.Platform;
  private readonly backendBase: string;
  private readonly prefs: SkydivePrefs;
  private readonly fixedBundleId?: string;
  private readonly fixedAppPath?: string | null;

  constructor(options: SettingsOptions = {}) {
    this.home = options.home ?? homedir();
    this.platform = options.platform ?? process.platform;
    this.backendBase = (options.backendBase ?? BACKEND).replace(/\/$/, "");
    this.prefs = options.prefs ?? MAC_PREFS;
    this.fixedBundleId = options.bundleId;
    this.fixedAppPath = options.appPath;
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

  private async readCredentials(): Promise<Record<string, string>> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.credentialsPath(), "utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  }

  private async writeCredential(account: string, secret: string | null): Promise<void> {
    const data = await this.readCredentials();
    if (secret === null) {
      delete data[account];
    } else {
      data[account] = secret;
    }
    const path = this.credentialsPath();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(data), { mode: 0o600 });
    await chmod(path, 0o600).catch(() => undefined);
  }

  private async resolveAppPath(): Promise<string | null> {
    if (this.fixedAppPath !== undefined) return this.fixedAppPath;
    return skydiveAppPath(this.home);
  }

  private async resolveBundleId(appPath: string | null): Promise<string> {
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

  private async readPrefs(bundleId: string): Promise<PrefsState> {
    const [modeRaw, endpointRaw, modelRaw] = await Promise.all([
      this.prefs.get(bundleId, PREF_ASR_MODE),
      this.prefs.get(bundleId, PREF_ASR_ENDPOINT),
      this.prefs.get(bundleId, PREF_ASR_MODEL),
    ]);
    const [wakeEnabled, wakeWord, wakeTimeout] = await Promise.all([
      this.prefs.get(bundleId, PREF_WAKE_ENABLED),
      this.prefs.get(bundleId, PREF_WAKE_WORD),
      this.prefs.get(bundleId, PREF_WAKE_TIMEOUT),
    ]);
    const [brainWsUrl, driveMode, routeCaptions, seeOwnWindow] = await Promise.all([
      this.prefs.get(bundleId, PREF_BRAIN_WS),
      this.prefs.get(bundleId, PREF_DRIVE_MODE),
      this.prefs.get(bundleId, PREF_ROUTE_CAPTIONS),
      this.prefs.get(bundleId, PREF_SEE_OWN_WINDOW),
    ]);
    const credentials = await this.readCredentials();
    return {
      asr: {
        mode: normalizeMode(modeRaw),
        endpoint: endpointRaw?.trim() || DEFAULT_ASR_ENDPOINT,
        model: modelRaw?.trim() || DEFAULT_ASR_MODEL,
        hasKey: Boolean(credentials.remote_asr_api_key?.trim()),
      },
      wake: {
        enabled: parseBool(wakeEnabled, false),
        word: (wakeWord?.trim() || DEFAULT_WAKE_WORD).slice(0, 60),
        idleTimeoutS: normalizeWakeTimeout(parseNumber(wakeTimeout, DEFAULT_WAKE_TIMEOUT)),
      },
      general: {
        brainWsUrl: brainWsUrl?.trim() || DEFAULT_BRAIN_WS,
        driveMode: parseBool(driveMode, true),
        routeCaptions: parseBool(routeCaptions, false),
        seeOwnWindow: parseBool(seeOwnWindow, false),
      },
    };
  }

  /**
   * A running brain holds the effective values (it may have been launched with env overrides),
   * so its config wins over stale defaults; defaults still cover keys the brain omits.
   */
  private mergeBackend(state: PrefsState, backend: Record<string, unknown> | null): PrefsState {
    if (!backend) return state;
    const asr = record(backend.asr);
    const wake = record(backend.wake);
    const backendHasKey =
      asr?.has_api_key === true || backend.asr_has_token === true;
    const next: PrefsState = {
      asr: {
        mode: asr && typeof asr.mode === "string" ? normalizeMode(asr.mode) : state.asr.mode,
        endpoint:
          asr && typeof asr.endpoint === "string" && asr.endpoint.trim()
            ? asr.endpoint.trim()
            : state.asr.endpoint,
        model:
          asr && typeof asr.model === "string" && asr.model.trim()
            ? asr.model.trim()
            : state.asr.model,
        hasKey: state.asr.hasKey || backendHasKey,
      },
      wake: {
        enabled: wake && typeof wake.enabled === "boolean" ? wake.enabled : state.wake.enabled,
        word:
          wake && typeof wake.word === "string" && wake.word.trim()
            ? wake.word.trim().slice(0, 60)
            : state.wake.word,
        idleTimeoutS:
          wake && typeof wake.idle_timeout_s === "number" && Number.isFinite(wake.idle_timeout_s)
            ? normalizeWakeTimeout(wake.idle_timeout_s)
            : state.wake.idleTimeoutS,
      },
      general: state.general,
    };
    return next;
  }

  private async backendConfig(): Promise<Record<string, unknown> | null> {
    try {
      const response = await fetch(`${this.backendBase}/v1/config`, {
        signal: AbortSignal.timeout(1000),
      });
      if (!response.ok) return null;
      const body: unknown = await response.json();
      return body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  private async readDevice(scanAdb: boolean): Promise<SkydiveDeviceSettings | null> {
    try {
      const response = await fetch(
        `${this.backendBase}/v1/device${scanAdb ? "?scan_adb=1" : ""}`,
        { signal: AbortSignal.timeout(scanAdb ? 5000 : 1500) },
      );
      if (!response.ok) return null;
      const body = (await response.json()) as {
        configured_target?: unknown;
        adb_serial?: unknown;
        adb_devices?: unknown;
      };
      const target = typeof body.configured_target === "string" ? body.configured_target : "auto";
      return {
        target: target.trim().toLowerCase() === "android" ? "android" : "auto",
        adbSerial: typeof body.adb_serial === "string" ? body.adb_serial : "",
        adbDevices: deviceSerials(body.adb_devices),
      };
    } catch {
      return null;
    }
  }

  async view(options: { scanAdb?: boolean } = {}): Promise<SkydiveSettingsView> {
    const appPath = await this.resolveAppPath();
    const bundleId = await this.resolveBundleId(appPath);
    const backend = this.platform === "darwin" ? await this.backendConfig() : null;
    const state = this.mergeBackend(await this.readPrefs(bundleId), backend);
    const device = backend ? await this.readDevice(Boolean(options.scanAdb)) : null;
    return {
      available: Boolean(appPath),
      backendAlive: Boolean(backend),
      asr: state.asr,
      wake: state.wake,
      general: state.general,
      device,
    };
  }

  private async postBackend(path: string, payload: unknown, message: string): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${this.backendBase}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
    } catch (cause) {
      throw new Error(`${message}：${messageOf(cause)}`);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`${message}（${response.status}）`);
    }
    await response.body?.cancel().catch(() => undefined);
  }

  async update(input: unknown): Promise<SkydiveSettingsView> {
    const body = record(input) ?? {};
    const asrIn = record(body.asr);
    const wakeIn = record(body.wake);
    const generalIn = record(body.general);
    const deviceIn = record(body.device);
    if (!asrIn && !wakeIn && !generalIn && !deviceIn) {
      throw new Error("没有可保存的设置");
    }

    const appPath = await this.resolveAppPath();
    const bundleId = await this.resolveBundleId(appPath);
    const backend = this.platform === "darwin" ? await this.backendConfig() : null;
    const current = this.mergeBackend(await this.readPrefs(bundleId), backend);

    if (asrIn) {
      const rawMode = asrIn.mode === undefined ? current.asr.mode : clean(asrIn.mode).toLowerCase();
      if (!["local", "http", "bailian"].includes(rawMode)) {
        throw new Error("不支持的识别引擎");
      }
      const mode = rawMode as SkydiveAsrMode;
      const endpoint =
        asrIn.endpoint === undefined ? current.asr.endpoint : clean(asrIn.endpoint);
      const model = asrIn.model === undefined ? current.asr.model : clean(asrIn.model);
      if (mode !== "local") {
        if (!model) throw new Error("请填写识别模型名称");
        if (endpoint && !validHttpUrl(endpoint)) {
          throw new Error("识别地址格式不正确（需以 http 或 https 开头）");
        }
        if (mode === "http" && !endpoint) throw new Error("请填写识别接口地址");
      }
      const clearKey = asrIn.clearKey === true;
      const typedKey = typeof asrIn.apiKey === "string" ? asrIn.apiKey.trim() : "";
      const keyChange = clearKey || Boolean(typedKey);
      if (typedKey) sanitizeToken(typedKey);

      await Promise.all([
        this.prefs.set(bundleId, PREF_ASR_MODE, mode),
        this.prefs.set(bundleId, PREF_ASR_ENDPOINT, endpoint),
        this.prefs.set(bundleId, PREF_ASR_MODEL, model),
      ]);
      if (clearKey) {
        await this.writeCredential("remote_asr_api_key", null);
      } else if (typedKey) {
        await this.writeCredential("remote_asr_api_key", typedKey);
      }
      if (backend) {
        await this.postBackend(
          "/v1/config",
          {
            asr: {
              mode,
              endpoint,
              model,
              ...(keyChange ? { api_key: clearKey ? "" : typedKey } : {}),
            },
          },
          "Mini Skydive 拒绝了识别设置",
        );
      }
    }

    if (wakeIn) {
      const enabled =
        typeof wakeIn.enabled === "boolean" ? wakeIn.enabled : current.wake.enabled;
      const wordRaw = typeof wakeIn.word === "string" ? wakeIn.word.trim() : current.wake.word;
      const word = (wordRaw || DEFAULT_WAKE_WORD).slice(0, 60);
      const timeoutRaw =
        typeof wakeIn.idleTimeoutS === "number" && Number.isFinite(wakeIn.idleTimeoutS)
          ? wakeIn.idleTimeoutS
          : current.wake.idleTimeoutS;
      const idleTimeoutS = normalizeWakeTimeout(timeoutRaw);
      await Promise.all([
        this.prefs.set(bundleId, PREF_WAKE_ENABLED, enabled),
        this.prefs.set(bundleId, PREF_WAKE_WORD, word),
        this.prefs.set(bundleId, PREF_WAKE_TIMEOUT, idleTimeoutS),
      ]);
      if (backend) {
        await this.postBackend(
          "/v1/config",
          { wake: { enabled, word, idle_timeout_s: idleTimeoutS } },
          "Mini Skydive 拒绝了语音唤醒设置",
        );
      }
    }

    if (generalIn) {
      const brainWsUrl =
        typeof generalIn.brainWsUrl === "string"
          ? clean(generalIn.brainWsUrl)
          : current.general.brainWsUrl;
      if (!validWsUrl(brainWsUrl)) {
        throw new Error("后台地址格式不正确（需以 ws:// 或 wss:// 开头）");
      }
      const driveMode =
        typeof generalIn.driveMode === "boolean" ? generalIn.driveMode : current.general.driveMode;
      const routeCaptions =
        typeof generalIn.routeCaptions === "boolean"
          ? generalIn.routeCaptions
          : current.general.routeCaptions;
      const seeOwnWindow =
        typeof generalIn.seeOwnWindow === "boolean"
          ? generalIn.seeOwnWindow
          : current.general.seeOwnWindow;
      await Promise.all([
        this.prefs.set(bundleId, PREF_BRAIN_WS, brainWsUrl),
        this.prefs.set(bundleId, PREF_DRIVE_MODE, driveMode),
        this.prefs.set(bundleId, PREF_ROUTE_CAPTIONS, routeCaptions),
        this.prefs.set(bundleId, PREF_SEE_OWN_WINDOW, seeOwnWindow),
      ]);
    }

    if (deviceIn) {
      if (!backend) throw new Error("Mini Skydive 未运行，启动后才能修改控制目标");
      const currentDevice = (await this.readDevice(false)) ?? {
        target: "auto" as const,
        adbSerial: "",
        adbDevices: [],
      };
      const rawTarget =
        typeof deviceIn.target === "string"
          ? deviceIn.target.trim().toLowerCase()
          : currentDevice.target;
      const target = rawTarget === "android" ? "android" : "auto";
      const adbSerial =
        typeof deviceIn.adbSerial === "string"
          ? deviceIn.adbSerial.trim().replace(/[\u0000-\u001f\u007f]/gu, "")
          : currentDevice.adbSerial;
      await this.postBackend(
        "/v1/device",
        { device_target: target, adb_serial: adbSerial },
        "Mini Skydive 拒绝了控制目标设置",
      );
    }

    return this.view({ scanAdb: Boolean(deviceIn) });
  }

  /** Lists upstream model identifiers for the speech recognition engine being edited. */
  async probeAsrModels(input: unknown): Promise<{ models: string[] }> {
    const body = record(input) ?? {};
    const mode = normalizeMode(clean(body.mode));
    if (mode === "local") throw new Error("本地引擎没有上游模型列表");
    const endpoint = clean(body.endpoint) || (mode === "bailian" ? BAILIAN_DEFAULT_ENDPOINT : "");
    const url = asrModelsUrl(mode, endpoint);
    const typedKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    const credentials = await this.readCredentials();
    const apiKey = typedKey || credentials.remote_asr_api_key?.trim() || "";
    if (!apiKey) throw new Error("请先填写 API 密钥");
    sanitizeToken(apiKey);
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(8000),
      });
    } catch (cause) {
      throw new Error(`模型探测失败：${messageOf(cause)}`);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`模型探测失败（HTTP ${response.status}）`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error("模型探测失败：上游返回的不是 JSON");
    }
    const ids: string[] = [];
    const recordBody = record(payload);
    const rows = Array.isArray(recordBody?.data)
      ? recordBody.data
      : Array.isArray(recordBody?.models)
        ? recordBody.models
        : [];
    for (const row of rows) {
      if (typeof row === "string") ids.push(row);
      else {
        const item = record(row);
        const id = clean(item?.id) || clean(item?.name);
        if (id) ids.push(id);
      }
    }
    return { models: [...new Set(ids)].sort() };
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The brain lists ADB devices as `{serial, state, detail}` objects; plain serials are tolerated too. */
function deviceSerials(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const serials: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim()) {
      serials.push(entry.trim());
      continue;
    }
    const item = record(entry);
    const serial = clean(item?.serial);
    if (serial) serials.push(serial);
  }
  return serials;
}
