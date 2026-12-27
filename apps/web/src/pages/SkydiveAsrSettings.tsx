import { Button, Input, NativeSelect, NativeSelectOption } from "@livingbot/ui-web";
import { useState } from "react";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import {
  BAILIAN_DEFAULT_ENDPOINT,
  DEFAULT_ASR_ENDPOINT,
  DEFAULT_ASR_MODEL,
  errorText,
  skySettingsApi,
  type SkydiveAsrMode,
  type SkydiveSettingsView,
} from "./skydive-settings-client";

type Props = {
  view: SkydiveSettingsView;
  onView: (next: SkydiveSettingsView) => void;
};

/**
 * Speech recognition for MiniSkydive, stored where its own settings window stores it: the
 * macOS defaults for the selected engine / address / model and credentials.json for the key.
 * A running brain is updated live through POST /v1/config.
 */
export function SkydiveAsrSettings({ view, onView }: Props) {
  const [mode, setMode] = useState<SkydiveAsrMode>(view.asr.mode);
  const [endpoint, setEndpoint] = useState(view.asr.endpoint);
  const [model, setModel] = useState(view.asr.model);
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [probing, setProbing] = useState(false);
  const [probeNote, setProbeNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const dirty =
    mode !== view.asr.mode ||
    (mode !== "local" &&
      (endpoint.trim() !== view.asr.endpoint || model.trim() !== view.asr.model)) ||
    apiKey.trim() !== "" ||
    clearKey;

  function changeMode(next: SkydiveAsrMode) {
    setMode(next);
    if (next === "bailian" && (!endpoint.trim() || endpoint.trim() === DEFAULT_ASR_ENDPOINT)) {
      setEndpoint(BAILIAN_DEFAULT_ENDPOINT);
    }
    if (next === "http" && (!endpoint.trim() || endpoint.trim() === BAILIAN_DEFAULT_ENDPOINT)) {
      setEndpoint(DEFAULT_ASR_ENDPOINT);
    }
    if (next === "bailian" && model.trim() === DEFAULT_ASR_MODEL) {
      setModel("");
    }
    setModels([]);
    setProbeNote("");
    setError("");
    setNotice("");
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await skySettingsApi.update({
        asr: {
          mode,
          endpoint: endpoint.trim(),
          model: model.trim(),
          ...(clearKey ? { clearKey: true } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        },
      });
      onView(result);
      setMode(result.asr.mode);
      setEndpoint(result.asr.endpoint);
      setModel(result.asr.model);
      setApiKey("");
      setClearKey(false);
      setModels([]);
      setProbeNote("");
      setNotice(
        result.backendAlive ? "已保存并应用" : "已保存，Mini Skydive 启动后自动生效",
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  async function probe() {
    if (probing) return;
    setProbing(true);
    setError("");
    setNotice("");
    setProbeNote("");
    try {
      const result = await skySettingsApi.probeAsr({
        mode,
        endpoint: endpoint.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      const list = result.models ?? [];
      setModels(list);
      setProbeNote(
        list.length ? `已获取 ${list.length} 个上游模型，可在上方直接选择。` : "上游返回空列表，可手填。",
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setProbing(false);
    }
  }

  const remote = mode !== "local";

  return (
    <SettingsGroup title="语音识别">
      <SettingsRow
        label="识别引擎"
        description={
          mode === "local"
            ? "本机离线语音识别，无需联网，也不用填 API 密钥。"
            : undefined
        }
        control={
          <NativeSelect
            aria-label="Mini Skydive 识别引擎"
            className="w-64"
            value={mode}
            disabled={saving}
            onChange={(event) => changeMode(event.target.value as SkydiveAsrMode)}
          >
            <NativeSelectOption value="local">本地</NativeSelectOption>
            <NativeSelectOption value="http">自定义 API</NativeSelectOption>
            <NativeSelectOption value="bailian">百炼原生</NativeSelectOption>
          </NativeSelect>
        }
      />
      {mode === "bailian" && (
        <p className="pb-3 text-xs text-muted-foreground">
          百炼原生格式（multimodal-generation）。地址填服务根地址或兼容地址即可（如
          https://dashscope.aliyuncs.com），会自动拼出原生接口。注意：想边说边出字请用流式模型（如
          qwen-audio-3.0-asr-flash-streaming）；其他模型只能等你说完后整段识别。
        </p>
      )}
      {remote && (
        <>
          <SettingsRow
            label="识别地址"
            control={
              <Input
                aria-label="Mini Skydive 识别地址"
                className="w-80 font-mono"
                value={endpoint}
                placeholder={
                  mode === "bailian"
                    ? "https://dashscope.aliyuncs.com"
                    : DEFAULT_ASR_ENDPOINT
                }
                disabled={saving}
                onChange={(event) => setEndpoint(event.target.value)}
              />
            }
          />
          <SettingsRow
            label="识别模型"
            control={
              <Input
                aria-label="Mini Skydive 识别模型"
                className="w-80 font-mono"
                value={model}
                placeholder={
                  mode === "bailian"
                    ? "qwen-audio-3.0-asr-flash-streaming"
                    : "FunAudioLLM/SenseVoiceSmall"
                }
                disabled={saving}
                onChange={(event) => setModel(event.target.value)}
              />
            }
          />
          {models.length > 0 && (
            <SettingsRow
              label="从探测结果选择"
              control={
                <NativeSelect
                  aria-label="从探测结果选择识别模型"
                  className="w-80"
                  value={models.includes(model) ? model : ""}
                  disabled={saving}
                  onChange={(event) => setModel(event.target.value)}
                >
                  <NativeSelectOption value="">选择上游模型…</NativeSelectOption>
                  {models.map((entry) => (
                    <NativeSelectOption key={entry} value={entry}>
                      {entry}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              }
            />
          )}
          <SettingsRow
            label="API 密钥"
            description={
              clearKey
                ? "保存后将清除已保存的密钥。"
                : view.asr.hasKey
                  ? "已保存密钥；留空保持不变，输入新密钥即可替换。"
                  : undefined
            }
            control={
              <>
                <Input
                  aria-label="Mini Skydive 识别 API 密钥"
                  type="password"
                  autoComplete="off"
                  className="w-80"
                  value={apiKey}
                  placeholder={
                    clearKey ? "输入新密钥可替换" : view.asr.hasKey ? "已保存，留空保持不变" : "sk-…"
                  }
                  disabled={saving}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    if (clearKey) setClearKey(false);
                  }}
                />
                {view.asr.hasKey &&
                  (clearKey ? (
                    <Button
                      variant="outline"
                      disabled={saving}
                      onClick={() => setClearKey(false)}
                    >
                      取消清除
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      disabled={saving}
                      onClick={() => {
                        setApiKey("");
                        setClearKey(true);
                      }}
                    >
                      清除
                    </Button>
                  ))}
              </>
            }
          />
        </>
      )}
      <div className="flex flex-wrap items-center gap-3 py-4">
        <Button disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "应用中…" : "保存并应用"}
        </Button>
        {remote && (
          <Button
            variant="outline"
            disabled={saving || probing || (mode === "http" && !endpoint.trim())}
            onClick={() => void probe()}
          >
            {probing ? "探测中…" : "探测上游模型"}
          </Button>
        )}
        {notice && <span className="text-sm text-muted-foreground">{notice}</span>}
        {probeNote && (
          <span role="status" className="text-sm text-muted-foreground">
            {probeNote}
          </span>
        )}
        {error && (
          <span role="alert" className="text-sm text-destructive">
            {error}
          </span>
        )}
      </div>
    </SettingsGroup>
  );
}
