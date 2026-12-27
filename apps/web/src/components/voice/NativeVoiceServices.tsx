import { Button, Field, FieldLabel, Input, NativeSelect, NativeSelectOption, SectionHeading } from "@livingbot/ui-web";
import { useEffect, useId, useState } from "react";
import type { VoiceModelEntry } from "../../../../../packages/contracts/src/voice-models";
import { voiceRequest } from "./NativeVoiceModels";
import { VoiceModelField } from "./VoiceModelField";

type VoiceOption = { id: string; label: string; description?: string };

type DictationProvider = {
  id: string;
  name: string;
  defaultBaseUrl: string;
  defaultModel: string;
};

type DictationConfig = {
  configured: boolean;
  provider: string;
  endpoint: string;
  hasKey: boolean;
  model: string;
  defaultBaseUrl: string;
  defaultModel: string;
  providers: DictationProvider[];
};

type RealtimeModelOption = {
  id: string;
  label: string;
  defaultVoice: string;
  voices: VoiceOption[];
};

type CallConfig = {
  configured: boolean;
  provider: string;
  providerName: string;
  endpoint: string;
  hasKey: boolean;
  model: string;
  voice: string;
  defaultModel: string;
  defaultVoice: string;
  defaultBaseUrl: string;
  models: RealtimeModelOption[];
  voices: VoiceOption[];
};

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function voiceLabel(voice: VoiceOption): string {
  return voice.description ? `${voice.label}（${voice.description}）` : voice.label;
}

export function NativeVoiceDictation({
  onBusyChange,
  bare = false,
  onSummaryChange,
}: {
  onBusyChange?: (busy: boolean) => void;
  bare?: boolean;
  onSummaryChange?: (summary: string) => void;
}) {
  const providerId = useId();
  const baseUrlId = useId();
  const apiKeyId = useId();
  const [config, setConfig] = useState<DictationConfig>();
  const [provider, setProvider] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<VoiceModelEntry[]>([]);
  const [probing, setProbing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function apply(next: DictationConfig) {
    setConfig(next);
    setProvider(next.provider || next.providers[0]?.id || "");
    setBaseUrl(next.endpoint || "");
    setModel(next.model || "");
    setApiKey("");
  }

  useEffect(() => {
    let active = true;
    void voiceRequest<DictationConfig>("dictationConfig", {})
      .then((value) => {
        if (active) {
          apply(value);
          setLoaded(true);
        }
      })
      .catch((cause) => {
        if (active) setError(messageOf(cause));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  useEffect(() => {
    if (!config) return;
    if (!config.configured) {
      onSummaryChange?.("未配置");
      return;
    }
    const name =
      config.providers.find((entry) => entry.id === config.provider)?.name ?? config.provider;
    onSummaryChange?.(
      `已配置 · ${name} · ${config.model || config.defaultModel || "默认模型"}`,
    );
  }, [config, onSummaryChange]);

  const selected = config?.providers.find((entry) => entry.id === provider);
  const savedHere = config?.configured && config.provider === provider;
  const selfHosted = provider === "openai-compatible";

  function chooseProvider(nextProvider: string) {
    setProvider(nextProvider);
    setApiKey("");
    setError("");
    setNotice("");
    if (config?.configured && config.provider === nextProvider) {
      setBaseUrl(config.endpoint || "");
      setModel(config.model || "");
    } else {
      setBaseUrl("");
      setModel("");
    }
  }

  async function save() {
    if (!provider || busy) return;
    setError("");
    setNotice("");
    if (!apiKey.trim() && !savedHere && !selfHosted) {
      setError("请填写 API 密钥");
      return;
    }
    setBusy(true);
    try {
      const saved = await voiceRequest<DictationConfig>("saveDictationConfig", {
        provider,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        model: model.trim(),
      });
      apply(saved);
      setNotice("语音转录设置已保存");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const value = await voiceRequest<DictationConfig>("disconnectDictation", {});
      apply(value);
      setNotice("已断开语音转录");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function probeModels() {
    if (busy || probing || !provider) return;
    setError("");
    setNotice("");
    setProbing(true);
    try {
      const result = await voiceRequest<{ models: VoiceModelEntry[]; supported: boolean }>(
        "discoverDictationModels",
        { provider, baseUrl: baseUrl.trim(), apiKey: apiKey.trim() },
      );
      const list = (result.models ?? []).filter((entry) => entry.transcription !== false);
      setModels(list);
      setNotice(
        !result.supported
          ? "上游未提供模型列表，可手填。"
          : list.length
            ? `已获取 ${list.length} 个上游模型；语音兼容性以识别结果为准。`
            : "上游返回空列表，可手填。",
      );
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setProbing(false);
    }
  }

  const fields = (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
      <Field>
        <FieldLabel htmlFor={providerId}>服务</FieldLabel>
        <NativeSelect
          id={providerId}
          className="w-full"
          value={provider}
          disabled={!loaded || busy}
          onChange={(event) => chooseProvider(event.target.value)}
        >
          {config?.providers.map((entry) => (
            <NativeSelectOption key={entry.id} value={entry.id}>
              {entry.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor={baseUrlId}>Base URL（可选）</FieldLabel>
        <Input
          id={baseUrlId}
          type="url"
          autoComplete="off"
          spellCheck={false}
          value={baseUrl}
          disabled={!loaded || busy}
          onChange={(event) => setBaseUrl(event.target.value)}
          placeholder={
            selfHosted
              ? "http://127.0.0.1:8880/v1"
              : (selected?.defaultBaseUrl || "留空使用官方地址")
          }
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={apiKeyId}>API 密钥</FieldLabel>
        <Input
          id={apiKeyId}
          type="password"
          autoComplete="new-password"
          value={apiKey}
          disabled={!loaded || busy}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={
            savedHere
              ? "留空即使用已保存的密钥"
              : selfHosted
                ? "可选"
                : "粘贴 API 密钥"
          }
        />
      </Field>
      <VoiceModelField
        label="识别模型"
        value={model}
        disabled={!loaded || busy || probing}
        models={models}
        onChange={setModel}
        placeholder={selected?.defaultModel || "留空使用默认模型"}
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!loaded || busy || probing || !provider} onClick={() => void probeModels()}>
          {probing ? "探测中…" : "探测上游模型"}
        </Button>
        <Button disabled={!loaded || busy || !provider} onClick={() => void save()}>
          {busy ? "保存中…" : "保存转录设置"}
        </Button>
        {config?.configured && (
          <Button variant="outline" disabled={busy} onClick={() => void disconnect()}>
            断开转录
          </Button>
        )}
      </div>
      {config?.configured && (
        <p className="text-xs text-muted-foreground">
          当前已连接：{config.providers.find((entry) => entry.id === config.provider)?.name ?? config.provider}
        </p>
      )}
    </div>
  );
  if (bare) return fields;
  return (
    <section className="mt-8 space-y-4 border-t border-border pt-6">
      <SectionHeading>语音转录</SectionHeading>
      <p className="text-xs text-muted-foreground">
        输入框里的语音输入（听写）使用这里的配置，与朗读、实时通话互不影响。
      </p>
      {fields}
    </section>
  );
}

export function NativeVoiceCall({
  onBusyChange,
  bare = false,
  onSummaryChange,
}: {
  onBusyChange?: (busy: boolean) => void;
  bare?: boolean;
  onSummaryChange?: (summary: string) => void;
}) {
  const baseUrlId = useId();
  const apiKeyId = useId();
  const voiceId = useId();
  const [config, setConfig] = useState<CallConfig>();
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [voice, setVoice] = useState("");
  const [discoveredModels, setDiscoveredModels] = useState<VoiceModelEntry[]>([]);
  const [probing, setProbing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function voicesFor(cfg: CallConfig, modelIdValue: string): VoiceOption[] {
    const option = cfg.models.find((entry) => entry.id === modelIdValue) ?? cfg.models[0];
    const base = option?.voices ?? [];
    if (modelIdValue === (cfg.model || cfg.defaultModel)) {
      const extra = cfg.voices.filter((entry) => !base.some((known) => known.id === entry.id));
      return [...base, ...extra];
    }
    return base;
  }

  function apply(next: CallConfig) {
    const nextModel = next.model || next.defaultModel;
    const options = next.models.find((entry) => entry.id === nextModel);
    const voiceList = voicesFor(next, nextModel);
    const nextVoice =
      next.voice && voiceList.some((entry) => entry.id === next.voice)
        ? next.voice
        : options?.defaultVoice || voiceList[0]?.id || "";
    setConfig(next);
    setBaseUrl(next.endpoint || "");
    setModel(nextModel);
    setVoice(nextVoice);
    setApiKey("");
  }

  useEffect(() => {
    let active = true;
    void voiceRequest<CallConfig>("callConfig", {})
      .then((value) => {
        if (active) {
          apply(value);
          setLoaded(true);
        }
      })
      .catch((cause) => {
        if (active) setError(messageOf(cause));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  useEffect(() => {
    if (!config) return;
    if (!config.configured) {
      onSummaryChange?.("未配置");
      return;
    }
    const modelIdValue = config.model || config.defaultModel;
    const modelLabel =
      config.models.find((entry) => entry.id === modelIdValue)?.label ?? modelIdValue;
    const voiceList = voicesFor(config, modelIdValue);
    const voiceIdValue = config.voice || config.defaultVoice || voiceList[0]?.id || "";
    const voiceName = voiceList.find((entry) => entry.id === voiceIdValue)?.label ?? voiceIdValue;
    const shortName = config.providerName.split(" · ")[0] || config.providerName;
    onSummaryChange?.(
      `已配置 · ${shortName}${modelLabel ? ` · ${modelLabel}` : ""}${voiceName ? ` · 音色 ${voiceName}` : ""}`,
    );
  }, [config, onSummaryChange]);

  const voices = config ? voicesFor(config, model) : [];

  function chooseModel(nextModel: string) {
    setModel(nextModel);
    setError("");
    setNotice("");
    if (!config) return;
    const options = config.models.find((entry) => entry.id === nextModel);
    const nextVoices = voicesFor(config, nextModel);
    if (!nextVoices.some((entry) => entry.id === voice)) {
      setVoice(options?.defaultVoice || nextVoices[0]?.id || "");
    }
  }

  async function probeModels() {
    if (busy || probing) return;
    setError("");
    setNotice("");
    setProbing(true);
    try {
      const result = await voiceRequest<{ models: VoiceModelEntry[]; supported: boolean }>(
        "discoverCallModels",
        { baseUrl: baseUrl.trim(), apiKey: apiKey.trim() },
      );
      const list = result.models ?? [];
      setDiscoveredModels(list);
      setNotice(
        !result.supported
          ? "上游未提供模型列表，可手填。"
          : list.length
            ? `已获取 ${list.length} 个上游模型；其中只有实时语音模型能用于通话，不兼容的模型保存后会失败。`
            : "上游返回空列表，可手填。",
      );
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setProbing(false);
    }
  }

  async function save() {
    if (!loaded || busy || !config) return;
    setError("");
    setNotice("");
    if (!apiKey.trim() && !config.hasKey) {
      setError("请填写实时通话的 API 密钥");
      return;
    }
    setBusy(true);
    try {
      const saved = await voiceRequest<CallConfig>("saveCallConfig", {
        apiKey: apiKey.trim(),
        baseUrl: baseUrl.trim(),
        model,
        voice,
      });
      apply(saved);
      setNotice("实时通话设置已保存");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  const fields = (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
      <Field>
        <FieldLabel>服务</FieldLabel>
        <div className="text-sm text-foreground">{config?.providerName ?? "阿里百炼 · Qwen Audio 实时"}</div>
      </Field>
      <Field>
        <FieldLabel htmlFor={baseUrlId}>Base URL（可选）</FieldLabel>
        <Input
          id={baseUrlId}
          type="url"
          autoComplete="off"
          spellCheck={false}
          value={baseUrl}
          disabled={!loaded || busy}
          onChange={(event) => setBaseUrl(event.target.value)}
          placeholder={config?.defaultBaseUrl || "wss://dashscope.aliyuncs.com/api-ws/v1/realtime"}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={apiKeyId}>API 密钥</FieldLabel>
        <Input
          id={apiKeyId}
          type="password"
          autoComplete="new-password"
          value={apiKey}
          disabled={!loaded || busy}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={config?.hasKey ? "留空即使用已保存的密钥" : "粘贴 DashScope API 密钥"}
        />
      </Field>
      <VoiceModelField
        label="实时模型"
        value={model}
        disabled={!loaded || busy || probing}
        models={[
          ...(config?.models ?? []),
          ...discoveredModels.filter((entry) => !config?.models.some((preset) => preset.id === entry.id)),
        ]}
        onChange={chooseModel}
        placeholder={config?.defaultModel || "输入模型名称"}
      />
      <Field>
        <FieldLabel htmlFor={voiceId}>音色</FieldLabel>
        <NativeSelect
          id={voiceId}
          className="w-full"
          value={voice}
          disabled={!loaded || busy}
          onChange={(event) => setVoice(event.target.value)}
        >
          {voices.map((entry) => (
            <NativeSelectOption key={entry.id} value={entry.id}>
              {voiceLabel(entry)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!loaded || busy || probing} onClick={() => void probeModels()}>
          {probing ? "探测中…" : "探测上游模型"}
        </Button>
        <Button disabled={!loaded || busy} onClick={() => void save()}>
          {busy ? "保存中…" : "保存通话设置"}
        </Button>
      </div>
    </div>
  );
  if (bare) return fields;
  return (
    <section className="mt-8 space-y-4 border-t border-border pt-6">
      <SectionHeading>实时通话</SectionHeading>
      <p className="text-xs text-muted-foreground">
        全双工实时语音通话使用这里的配置，修改保存后下一次通话生效，无需重启。
      </p>
      {fields}
    </section>
  );
}
