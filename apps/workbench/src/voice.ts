import { DEFAULT_NOTIFICATION_TEMPLATE, notificationTemplate, notificationLine } from "../../../packages/workbench/src/voice-notification.ts";
// Local persistence/HTTP adaptation of 1.0 apps/api/src/voice.ts.
// Providers, validation, speech formatting and the entire call UI are reused.
//
// Three independent capabilities live here, each with its own settings:
// - 朗读与通知 (speaking / voice notifications): the `voiceCredentials` connection.
// - 语音转录 (dictation in the composer): its own `voiceDictation` connection + ASR model.
// - 实时通话 (full-duplex calls): its own `voiceCallConfig` connection + realtime model + voice.
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import type { Bot } from "../../../packages/workbench/src/contracts.ts";
import {
  parseVoiceConnection,
  serializeVoiceConnection,
  normalizeVoiceBaseUrl,
} from "../../../packages/adapters/src/voice-secret.ts";

const DICTATION_ID = "voice-dictation:default";
const CALL_ID = "voice-call:default";

/** Provider default service addresses, shown as placeholders and used when left empty. */
const DEFAULT_BASE_URLS: Record<string, string> = {
  dashscope: "https://dashscope.aliyuncs.com",
  openai: "https://api.openai.com/v1",
  elevenlabs: "https://api.elevenlabs.io/v1",
  cartesia: "https://api.cartesia.ai",
  "fish-audio": "https://api.fish.audio",
  "openai-compatible": "",
};

const DEFAULT_REALTIME_MODEL = "qwen-audio-3.1-realtime-plus";
const DEFAULT_REALTIME_BASE_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/realtime";

type VoiceOption = { id: string; label: string; description?: string };
type RealtimeModel = { id: string; label: string; defaultVoice: string; voices: VoiceOption[] };

/** System voices the DashScope Qwen Audio 3.0 realtime models accept. */
const REALTIME_VOICES_30: VoiceOption[] = [
  { id: "longanqian", label: "longanqian", description: "女 · 默认" },
  { id: "longanlingxin", label: "longanlingxin", description: "女" },
  { id: "longanlingxi", label: "longanlingxi", description: "女" },
  { id: "longanxiaoxin", label: "longanxiaoxin", description: "女" },
  { id: "longanlufeng", label: "longanlufeng", description: "男" },
];

/**
 * Voices the 3.1 realtime models accept: longanqian_v3.1 plus the 3.1 TTS voice list.
 * Kept here (not imported from the bundled adapter) so the settings page can list them.
 */
const REALTIME_VOICES_31: VoiceOption[] = [
  { id: "longanqian_v3.1", label: "龙安茜（默认）", description: "女" },
  { id: "longanhuan_v3.1", label: "龙安欢", description: "女 · 会方言" },
  { id: "longanlingxin_v3.1", label: "龙安灵心", description: "女 · 温柔" },
  { id: "longanfengyue_v3.1", label: "龙安风悦", description: "女 · 自然" },
  { id: "qiaoxiaojiao_v3.1", label: "乔小娇", description: "女 · 俏丽" },
  { id: "yezhiqing_v3.1", label: "叶芷晴", description: "女 · 轻快" },
  { id: "anruorou_v3.1", label: "安若柔", description: "女 · 气声知性" },
  { id: "yuxiaoyun_v3.1", label: "于小云", description: "女 · 元气" },
  { id: "anxiaolan_v3.1", label: "安小岚", description: "女 · 甜润" },
  { id: "xuyuyuan_v3.1", label: "许语媛", description: "女 · 知性" },
  { id: "xunanchuan_v3.1", label: "许南川", description: "男" },
  { id: "amingyuan_v3.1", label: "安明远", description: "男" },
];

/**
 * Voices qwen-audio-3.0 TTS models accept. The 3.1 voice ids (longanhuan_v3.1 and
 * friends) are rejected by the 3.0 engine with error 411, so the voice list has to
 * follow the chosen synthesis model.
 */
const TTS_VOICES_30: VoiceOption[] = [
  { id: "longanqian", label: "longanqian", description: "女 · 默认" },
  { id: "longanlingxin", label: "longanlingxin", description: "女" },
  { id: "longanlingxi", label: "longanlingxi", description: "女" },
  { id: "longanlufeng", label: "longanlufeng", description: "男" },
];

/** The synthesis voices that belong to a DashScope TTS model, or the provider's list. */
function dashscopeTtsVoices(
  provider: string,
  ttsModel: string | undefined,
  fallback: VoiceOption[],
): VoiceOption[] {
  return provider === "dashscope" && /^qwen-audio-3\.0-tts/i.test((ttsModel ?? "").trim())
    ? TTS_VOICES_30
    : fallback;
}

/** A readable reason for a failed synthesis, so raw engine text never reaches the screen. */
export function voiceSynthesisError(
  model: string | undefined,
  voiceId: string,
  error: unknown,
): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const label = model || "默认";
  if (/model not exist/i.test(message)) {
    return `当前服务地址不支持朗读模型「${label}」，请更换朗读模型或检查 Base URL。`;
  }
  if (/engine error \[411\]|tts speak operation failed|invalidparameter/i.test(message)) {
    return `朗读模型「${label}」不支持音色「${voiceId}」，请换一个音色（或换回与该音色匹配的朗读模型）。`;
  }
  const trimmed = message.trim();
  return trimmed && !/^[[{]/.test(trimmed)
    ? trimmed
    : "朗读服务调用失败，请检查朗读模型、音色与服务地址后重试。";
}

const REALTIME_MODELS: RealtimeModel[] = [
  {
    id: "qwen-audio-3.1-realtime-plus",
    label: "Qwen Audio 3.1 Realtime Plus（默认）",
    defaultVoice: "longanqian_v3.1",
    voices: REALTIME_VOICES_31,
  },
  {
    id: "qwen-audio-3.1-realtime-flash",
    label: "Qwen Audio 3.1 Realtime Flash",
    defaultVoice: "longanqian_v3.1",
    voices: REALTIME_VOICES_31,
  },
  {
    id: "qwen-audio-3.0-realtime-plus",
    label: "Qwen Audio 3.0 Realtime Plus",
    defaultVoice: "longanqian",
    voices: REALTIME_VOICES_30,
  },
  {
    id: "qwen-audio-3.0-realtime-flash",
    label: "Qwen Audio 3.0 Realtime Flash",
    defaultVoice: "longanqian",
    voices: REALTIME_VOICES_30,
  },
];

function realtimeModel(id: string) {
  return REALTIME_MODELS.find((model) => model.id === id) ?? REALTIME_MODELS[0]!;
}

type DictationRow = {
  id: string;
  provider: string;
  secret: string;
  baseUrl: string;
  model: string;
};

type CallRow = {
  id: string;
  provider: string;
  secret: string;
  baseUrl: string;
  model: string;
  voice: string;
};

type CallTarget = {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  voice?: string;
};

function compatFields(secret: string): { baseUrl: string; sttModel: string } {
  try {
    const value = JSON.parse(secret) as Record<string, unknown>;
    return {
      baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : "",
      sttModel: typeof value.sttModel === "string" ? value.sttModel : "",
    };
  } catch {
    return { baseUrl: "", sttModel: "" };
  }
}

function validateModelName(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || !value.trim() || value.length > 200 || !/^[\w.:/@+-]+$/.test(value.trim())) {
    throw new Error("请输入有效模型名称");
  }
  return value.trim();
}

export function localVoice(store: WorkbenchStore) {
  const adapters = () => import("./voice-adapters.mjs");
  const context = () => ({ operationId: "voice", traceId: "voice", spaceId: "local",
    userId: "local", signal: AbortSignal.timeout(70000) });
  const entries = () => store.list<any>("voiceCredentials", -1).filter((row) => !row.disconnected);
  // Donor: 1.0 resolveVoiceTarget/loadDefaultVoiceCredential. Connections belong
  // to the account; workspace preferences override the account's chosen voice.
  const preferenceId = (input: any) => {
    const workspace = `voice-preference:space:${input.spaceId ?? "local"}`;
    return input.scope === "space" || (input.scope === undefined && store.get("settings", workspace))
      ? workspace : "voice-preference:account";
  };
  const preference = (input: any) => store.get<any>("settings", preferenceId(input)) ??
    (input.scope === undefined ? store.get<any>("settings", `voice-preference:space:${input.spaceId ?? "local"}`) : undefined);
  const selected = (input: any = {}) => {
    const local = input.scope === undefined
      ? store.get<any>("settings", `voice-preference:space:${input.spaceId ?? "local"}`) : undefined;
    const preferred = local ?? preference(input) ??
      (input.scope === "space" ? store.get<any>("settings", "voice-preference:account") : undefined);
    const row = entries().find((row) => row.provider === preferred?.provider) ??
      (preferred ? undefined : entries().find((row) => row.isDefault) ?? entries()[0]);
    if (!row) return row;
    const merged = { ...row, ...(preferred ?? {}), id: row.id };
    const voices = dashscopeTtsVoices(merged.provider, merged.ttsModel, []);
    if (voices.length && !voices.some((voice) => voice.id === merged.voiceId)) {
      return { ...merged, voiceId: voices[0]!.id };
    }
    return merged;
  };
  const savePreference = (input: any, row: any) => store.put("settings", {
    id: preferenceId(input), provider: row.provider, voiceId: row.voiceId, speechModel: row.speechModel, ttsModel: row.ttsModel, sttModel: row.sttModel,
  });
  const dto = (row: any) => ({ id: row.id, provider: row.provider, hasKey: Boolean(row.secret),
    isDefault: Boolean(row.isDefault), voiceId: row.voiceId ?? "", speechModel: row.speechModel ?? "",
    transcribe: Boolean(row.transcribe), endpoint: row.baseUrl ?? "", ttsModel: row.ttsModel ?? "", sttModel: row.sttModel ?? "" });

  // --- 语音转录 (dictation) -------------------------------------------------
  const dictationRow = () => store.get<DictationRow>("voiceDictation", DICTATION_ID);

  /**
   * First use after upgrading: carry over the voice connection the user already had
   * for transcription (its key, address and recognition model). Once saved here, this
   * connection is independent of the speaking connection.
   */
  function seedDictation(): DictationRow | undefined {
    const existing = dictationRow();
    if (existing) return existing;
    const preferred = selected({});
    const source = (preferred?.transcribe ? preferred : undefined) ??
      entries().find((row) => row.transcribe);
    if (!source?.provider || !source.secret) return undefined;
    let baseUrl = source.baseUrl ?? "";
    let model = source.sttModel ?? "";
    if (source.provider === "openai-compatible") {
      const compat = compatFields(source.secret);
      baseUrl = baseUrl || compat.baseUrl;
      model = model || compat.sttModel;
    }
    const row: DictationRow = { id: DICTATION_ID, provider: source.provider, secret: source.secret,
      baseUrl, model };
    store.put("voiceDictation", row);
    return row;
  }

  function dictationProviders(lib: any) {
    return lib.listVoiceCatalog({ allowPrivateEndpoint: true })
      .filter((entry: any) => entry.transcribe && !entry.keyless)
      .map((entry: any) => {
        const defaults = lib.voiceModelDefaults(entry.id, "");
        return { id: entry.id, name: entry.name, defaultBaseUrl: DEFAULT_BASE_URLS[entry.id] ?? "",
          defaultModel: defaults.sttModel ?? "" };
      });
  }

  function dictationDto(lib: any, row: DictationRow | undefined) {
    const providers = dictationProviders(lib);
    if (!row) {
      return { configured: false, provider: "", endpoint: "", hasKey: false, model: "",
        defaultBaseUrl: "", defaultModel: "", providers };
    }
    let baseUrl = row.baseUrl ?? "";
    if (row.provider === "openai-compatible" && !baseUrl) baseUrl = compatFields(row.secret).baseUrl;
    const defaults = lib.voiceModelDefaults(row.provider, row.secret);
    return {
      configured: Boolean(row.secret),
      provider: row.provider,
      endpoint: baseUrl,
      hasKey: Boolean(row.secret),
      model: row.model || "",
      defaultBaseUrl: DEFAULT_BASE_URLS[row.provider] ?? "",
      defaultModel: defaults.sttModel ?? "",
      providers,
    };
  }

  // --- 实时通话 (full-duplex call) ------------------------------------------
  const callRow = () => store.get<CallRow>("voiceCallConfig", CALL_ID);

  /** First use after upgrading: carry over the DashScope connection the call already used. */
  function seedCall(): CallRow | undefined {
    const existing = callRow();
    if (existing) return existing;
    const source = entries().find((row) => row.provider === "dashscope" && row.secret);
    if (!source) return undefined;
    const connection = parseVoiceConnection(source.secret);
    if (!connection.apiKey) return undefined;
    const baseUrl = source.baseUrl || connection.baseUrl || "";
    const row: CallRow = { id: CALL_ID, provider: "dashscope",
      secret: serializeVoiceConnection(connection.apiKey, baseUrl, { webSocket: true }),
      baseUrl, model: "", voice: "" };
    store.put("voiceCallConfig", row);
    return row;
  }

  function callDto(row: CallRow | undefined) {
    const model = row?.model || "";
    const chosen = realtimeModel(model || DEFAULT_REALTIME_MODEL);
    const voice = row?.voice || "";
    const voices = voice && !chosen.voices.some((entry) => entry.id === voice)
      ? [...chosen.voices, { id: voice, label: voice, description: "自定义音色" }]
      : chosen.voices;
    return {
      configured: Boolean(row?.secret),
      provider: "dashscope",
      providerName: "阿里百炼 · Qwen Audio 实时",
      endpoint: row?.baseUrl ?? "",
      hasKey: Boolean(row?.secret),
      model,
      voice,
      defaultModel: DEFAULT_REALTIME_MODEL,
      defaultVoice: chosen.defaultVoice,
      defaultBaseUrl: DEFAULT_REALTIME_BASE_URL,
      models: REALTIME_MODELS.map(({ id, label, defaultVoice, voices: options }) => ({
        id,
        label,
        defaultVoice,
        voices: options,
      })),
      voices,
    };
  }

  async function status(input: any = {}) {
    const row = selected(input);
    const dictation = dictationRow();
    return { configured: Boolean(row), ready: Boolean(row?.voiceId),
      transcribe: dictation ? Boolean(dictation.provider) : Boolean(row?.transcribe),
      provider: row?.provider ?? null, voiceId: row?.voiceId ?? "" };
  }
  async function rpc(operation: string, input: any = {}) {
    if (operation === "status") return status(input);
    if (operation === "credentials") return entries().map((row) => dto({
      ...row, isDefault: selected(input)?.provider === row.provider,
      ...(selected(input)?.provider === row.provider ? selected(input) : {}),
    }));
    if (operation === "notificationSettings" || operation === "saveNotificationSettings") {
      const id = input.scope === "space" ? `voice-notification:space:${input.spaceId ?? "local"}` : "voice-notification:account";
      if (operation === "saveNotificationSettings") store.put("settings", {id, template: notificationTemplate(input.template)});
      return {template: store.get<any>("settings", id)?.template ?? store.get<any>("settings", "voice-notification:account")?.template ?? DEFAULT_NOTIFICATION_TEMPLATE};
    }
    const lib = await adapters();
    if (operation === "catalog") return lib.listVoiceCatalog({ allowPrivateEndpoint: true });

    // --- 语音转录 (dictation) settings ---
    if (operation === "dictationConfig") return dictationDto(lib, seedDictation());
    if (operation === "saveDictationConfig") {
      const provider = typeof input.provider === "string" ? input.provider : "";
      const entry = lib.listVoiceCatalog({ allowPrivateEndpoint: true })
        .find((candidate: any) => candidate.id === provider);
      if (!entry || !entry.transcribe || entry.keyless) throw new Error("请选择支持语音转录的服务");
      const existing = dictationRow();
      const reusable = existing?.provider === provider ? existing : undefined;
      const baseUrl = normalizeVoiceBaseUrl(input.baseUrl ?? "");
      const model = validateModelName(input.model ?? "");
      const keyInput = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      let secret: string;
      if (provider === "openai-compatible") {
        if (!baseUrl) throw new Error("自建服务需要填写 Base URL");
        secret = lib.serializeOpenAiCompatibleVoiceSecret({
          baseUrl,
          apiKey: keyInput,
          sttModel: model || undefined,
        }, reusable?.secret, { allowPrivate: true });
      } else {
        if (!keyInput && !reusable) throw new Error("请填写 API 密钥");
        const previous = reusable?.secret ?? "";
        secret = serializeVoiceConnection(keyInput || previousKey(previous), baseUrl);
        if (!parseVoiceConnection(secret).apiKey) throw new Error("请填写 API 密钥");
      }
      const verified = await lib.createVoiceProvider(provider, { allowPrivateEndpoint: true })
        .verify(secret, context());
      if (!verified.ok) throw new Error(verified.message || "语音转录连接验证失败");
      const saved: DictationRow = { id: DICTATION_ID, provider, secret, baseUrl, model };
      store.put("voiceDictation", saved);
      return dictationDto(lib, saved);
    }
    if (operation === "disconnectDictation") {
      if (dictationRow()) store.put("voiceDictation", { id: DICTATION_ID, provider: "", secret: "", baseUrl: "", model: "" });
      return dictationDto(lib, undefined);
    }
    if (operation === "discoverDictationModels") {
      const provider = typeof input.provider === "string" ? input.provider : "";
      const entry = lib.listVoiceCatalog({ allowPrivateEndpoint: true })
        .find((candidate: any) => candidate.id === provider);
      if (!entry || !entry.transcribe || entry.keyless) throw new Error("请选择支持语音转录的服务");
      const row = dictationRow();
      const reusable = row?.provider === provider ? row : undefined;
      const baseUrl = normalizeVoiceBaseUrl(input.baseUrl ?? reusable?.baseUrl ?? "");
      const keyInput = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      let secret: string;
      if (provider === "openai-compatible") {
        if (!baseUrl) throw new Error("自建服务需要填写 Base URL");
        secret = lib.serializeOpenAiCompatibleVoiceSecret({
          baseUrl,
          apiKey: keyInput,
          sttModel: validateModelName(input.model ?? "") || undefined,
        }, reusable?.secret, { allowPrivate: true });
      } else {
        const key = keyInput || previousKey(reusable?.secret ?? "");
        if (!key) throw new Error("请先填写 API 密钥");
        secret = serializeVoiceConnection(key, baseUrl);
      }
      return lib.discoverVoiceModels(provider, secret, context().signal);
    }

    // --- 实时通话 (call) settings ---
    if (operation === "callConfig") return callDto(seedCall());
    if (operation === "saveCallConfig") {
      const existing = seedCall();
      const keyInput = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      const previous = existing ? parseVoiceConnection(existing.secret).apiKey : "";
      const apiKey = keyInput || previous;
      if (!apiKey) throw new Error("请填写实时通话的 API 密钥");
      const baseUrl = normalizeVoiceBaseUrl(input.baseUrl ?? "", { webSocket: true });
      const requestedModel = typeof input.model === "string" ? input.model.trim() : "";
      // Probed upstream models are welcome too; the preset list only feeds the voice presets.
      const model = validateModelName(requestedModel);
      const chosen = realtimeModel(model || DEFAULT_REALTIME_MODEL);
      const requestedVoice = typeof input.voice === "string" ? input.voice.trim() : "";
      if (requestedVoice && (requestedVoice.length > 100 || !/^[\w.:-]+$/.test(requestedVoice))) {
        throw new Error("请输入有效音色");
      }
      if (requestedVoice && !chosen.voices.some((voice) => voice.id === requestedVoice)) {
        throw new Error("请选择该实时模型支持的音色");
      }
      // Check the key against the service address when it is an HTTP(S) address; a
      // ws(s) endpoint has no models list to query, so it is saved as given.
      if (!/^wss?:\/\//i.test(baseUrl)) {
        const probeSecret = serializeVoiceConnection(apiKey, baseUrl);
        const verified = await lib.createVoiceProvider("dashscope", { allowPrivateEndpoint: true })
          .verify(probeSecret, context());
        if (!verified.ok) throw new Error(verified.message || "实时通话连接验证失败");
      }
      const saved: CallRow = { id: CALL_ID, provider: "dashscope",
        secret: serializeVoiceConnection(apiKey, baseUrl, { webSocket: true }),
        baseUrl, model, voice: requestedVoice };
      store.put("voiceCallConfig", saved);
      return callDto(saved);
    }
    if (operation === "discoverCallModels") {
      const existing = seedCall();
      const baseUrl = normalizeVoiceBaseUrl(input.baseUrl ?? existing?.baseUrl ?? "", { webSocket: true });
      if (/^wss?:\/\//i.test(baseUrl)) {
        throw new Error("WebSocket 地址无法列出模型；请填写 HTTP(S) 兼容地址探测（如 https://…/compatible-mode/v1）");
      }
      const keyInput = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
      const key = keyInput || previousKey(existing?.secret ?? "");
      if (!key) throw new Error("请先填写 API 密钥");
      return lib.discoverVoiceModels("dashscope", serializeVoiceConnection(key, baseUrl), context().signal);
    }

    const current = selected(input);
    const row = input.provider
      ? current?.provider === input.provider ? current : entries().find((row) => row.provider === input.provider)
      : current;
    if (["modelSettings", "discoverModels", "saveModels"].includes(operation)) {
      if (!row) throw new Error("请先连接语音服务");
      const defaults = lib.voiceModelDefaults(row.provider, row.secret);
      if (operation === "discoverModels") return lib.discoverVoiceModels(row.provider, row.secret, context().signal);
      if (operation === "saveModels") {
        if (!defaults.selectable) throw new Error("当前服务不支持指定模型");
        const validate = (value: unknown) => { if (typeof value !== "string" || !value.trim() || value.length > 200 || !/^[\w.:/@+-]+$/.test(value)) throw new Error("请输入有效模型名称"); return value.trim(); };
        const ttsModel = validate(input.ttsModel);
        const sttModel = row.transcribe ? validate(input.sttModel) : "";
        const voices = dashscopeTtsVoices(row.provider, ttsModel, []);
        const voiceId = voices.length && !voices.some((voice) => voice.id === row.voiceId)
          ? voices[0]!.id : row.voiceId;
        savePreference(input, {...row, ttsModel, sttModel, voiceId});
        return {provider:row.provider,ttsModel,sttModel,selectable:defaults.selectable,transcribe:Boolean(row.transcribe),voiceId};
      }
      return {provider:row.provider,ttsModel:row.ttsModel || row.speechModel || defaults.ttsModel,sttModel:row.sttModel || defaults.sttModel,selectable:defaults.selectable,transcribe:Boolean(row.transcribe)};
    }
    if (operation === "prepare") {
      if (!row?.voiceId) return { ready: false, utterances: [] };
      if (input.purpose === "notification") {
        const short = lib.speakable(input.text ?? "");
        const message = Array.from(short).length <= 20 ? short : "有新消息，请查看";
        const botName = input.botId ? store.get<Bot>("bots", input.botId)?.name ?? "Bot" : "Bot";
        const id = `voice-notification:space:${input.spaceId ?? "local"}`;
        const template = store.get<any>("settings", id)?.template ?? store.get<any>("settings", "voice-notification:account")?.template ?? DEFAULT_NOTIFICATION_TEMPLATE;
        return {ready:true,utterances:short ? [message] : [],announcement:short ? notificationLine(template,botName,message) : ""};
      }
      return { ready: true, utterances: lib.toUtterances(lib.speakable(input.text ?? ""), { maxChars: 2000 }) };
    }
    if (operation === "disconnect") {
      if (row) store.put("voiceCredentials", { id: row.id, disconnected: true });
      return { ok: true };
    }
    if (operation === "connect") {
      const provider = lib.createVoiceProvider(input.provider, { allowPrivateEndpoint: true });
      const keyless = lib.listVoiceCatalog({ allowPrivateEndpoint: true }).find((p: any) => p.id === input.provider)?.keyless;
      const baseUrl = input.baseUrl !== undefined
        ? normalizeVoiceBaseUrl(input.baseUrl)
        : normalizeVoiceBaseUrl(row?.baseUrl ?? "");
      let secret: string;
      if (input.provider === "openai-compatible") {
        secret = lib.serializeOpenAiCompatibleVoiceSecret({ baseUrl: input.baseUrl, apiKey: input.apiKey ?? "",
            ttsModel: input.ttsModel, sttModel: input.sttModel }, row?.secret, { allowPrivate: true });
      } else if (keyless) {
        secret = input.provider;
      } else {
        const previous = parseVoiceConnection(row?.secret ?? "").apiKey;
        const apiKey = String(input.apiKey ?? "").trim() || previous;
        if (!apiKey) throw new Error("请填写 API 密钥");
        secret = serializeVoiceConnection(apiKey, baseUrl);
      }
      const verified = await provider.verify(secret, context());
      if (!verified.ok) throw new Error(verified.message || "语音连接验证失败");
      const listed = await provider.listVoices(secret, context());
      const voices = dashscopeTtsVoices(input.provider, input.ttsModel ?? row?.ttsModel, listed);
      const voiceId = input.voiceId || row?.voiceId || voices[0]?.id || "";
      if (voiceId && !voices.some((v: any) => v.id === voiceId)) throw new Error("请选择可用的声音");
      const saved = { id: `voice-credential:${input.provider}`, provider: input.provider, secret,
        voiceId, speechModel: input.speechModel ?? row?.speechModel ?? "", baseUrl: input.baseUrl !== undefined ? baseUrl : (row?.baseUrl ?? ""),
        ttsModel: input.ttsModel ?? row?.ttsModel ?? "",
        sttModel: input.sttModel ?? row?.sttModel ?? "", transcribe: provider.describe().capabilities.transcribe, isDefault: true };
      store.put("voiceCredentials", saved);
      savePreference(input, saved);
      return dto(saved);
    }
    if (!row) {
      if (operation === "voices") return [];
      throw new Error("请先连接语音服务");
    }
    const provider = lib.createVoiceProvider(row.provider, { allowPrivateEndpoint: true });
    if (operation === "voices") return dashscopeTtsVoices(row.provider, row.ttsModel, await provider.listVoices(row.secret, context()));
    if (operation === "setVoice") {
      const voices = dashscopeTtsVoices(row.provider, row.ttsModel, await provider.listVoices(row.secret, context()));
      if (!voices.some((v: any) => v.id === input.voiceId)) throw new Error("请选择可用的声音");
      savePreference(input, { ...row, voiceId: input.voiceId });
      return status(input);
    }
    if (operation === "setSpeechModel") {
      const updated = { ...row, speechModel: input.speechModel };
      savePreference(input, updated);
      return dto(updated);
    }
    throw new Error("Unknown voice operation");
  }
  function previousKey(secret: string): string {
    if (!secret) return "";
    try {
      return parseVoiceConnection(secret).apiKey;
    } catch {
      return "";
    }
  }
  async function synthesize(input: any) {
    const row = selected(input);
    if (!row?.voiceId) throw new Error("请先选择声音");
    const lib = await adapters();
    const voiceId = input.voiceId ||
      (input.botId ? store.get<Bot>("bots", input.botId)?.voiceId : undefined) || row.voiceId;
    const model = row.ttsModel || row.speechModel || undefined;
    try {
      return await lib.createVoiceProvider(row.provider, { allowPrivateEndpoint: true }).synthesize({
        text: lib.speakable(input.text), voiceId, apiKey: row.secret, model,
      }, context());
    } catch (error) {
      throw new Error(voiceSynthesisError(model, voiceId, error));
    }
  }
  async function transcribe(input: any) {
    if (typeof input.audioBase64 !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.audioBase64))
      throw new Error("Invalid audio recording");
    const audio = Buffer.from(input.audioBase64, "base64");
    if (!audio.length || audio.length > 8 * 1024 * 1024) throw new Error("That recording is empty or too large");
    const lib = await adapters();
    const row = dictationRow() ?? seedDictation();
    if (!row?.provider) throw new Error("请先在 设置 → 语音 → 语音转录 中配置语音转录服务");
    const provider = lib.createVoiceProvider(row.provider, { allowPrivateEndpoint: true });
    if (!provider.transcribe) throw new Error("当前语音转录服务不支持转写");
    const result = await provider.transcribe({ audio, mimeType: input.mimeType || "audio/webm",
      model: row.model || undefined, language: input.language, apiKey: row.secret }, context());
    return { text: result.text };
  }
  /**
   * Credentials for the live recognizer, from the dictation settings. Realtime
   * dictation streams only on DashScope's socket; a connection that cannot stream
   * returns null and the page keeps uploading one finished clip instead.
   */
  function liveTarget(_input: any = {}) {
    const row = dictationRow();
    if (!row?.secret || row.provider !== "dashscope") return null;
    const connection = parseVoiceConnection(row.secret);
    if (!connection.apiKey) return null;
    return {
      provider: row.provider,
      apiKey: connection.apiKey,
      baseUrl: connection.baseUrl ?? "",
      model: row.model || "",
    };
  }
  /** Settings for the realtime call gateway, read each time a call starts. */
  function callTarget(): CallTarget | null {
    const row = callRow();
    if (row?.secret) {
      const connection = parseVoiceConnection(row.secret);
      if (!connection.apiKey) return null;
      return {
        apiKey: connection.apiKey,
        baseUrl: row.baseUrl || connection.baseUrl || undefined,
        model: row.model || undefined,
        voice: row.voice || undefined,
      };
    }
    // Before the call settings are first saved: keep using the DashScope voice
    // connection the app already had, exactly as calls did before the split.
    const source = entries().find((candidate) => candidate.provider === "dashscope" && candidate.secret);
    if (!source) return null;
    const connection = parseVoiceConnection(source.secret);
    if (!connection.apiKey) return null;
    return {
      apiKey: connection.apiKey,
      baseUrl: connection.baseUrl || source.baseUrl || undefined,
    };
  }
  return { rpc, synthesize, transcribe, liveTarget, callTarget };
}
