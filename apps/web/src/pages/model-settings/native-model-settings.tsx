import type { ModelHeaderRow, ThinkingLevel } from "@livingbot/contracts";
import {
  DEFAULT_MODEL_CONTEXT_WINDOW,
  DEFAULT_MODEL_MAX_TOKENS,
  MAX_MODEL_CONTEXT_WINDOW,
  MAX_MODEL_MAX_TOKENS,
  modelHeadersInput,
  parseModelContextWindow,
  parseModelMaxTokens,
} from "@livingbot/contracts";
import { compatibleThinkingLevels } from "@livingbot/core";
import {
  Button,
  Input,
  Label,
  ModelThinkingOptions,
  NativeSelect,
  NativeSelectOption,
  SectionHeading,
  Spinner,
} from "@livingbot/ui-web";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { ModelHeadersEditor } from "../../components/ModelHeadersEditor";
import type {
  NativeModelApi,
  NativeModelChainItem,
  NativeModelEntry,
  NativeModelSettings,
} from "./native-model-settings-api";
import {
  probeNativeModels,
  readNativeModelSettings,
  saveNativeModelChain,
} from "./native-model-settings-api";

type UiProtocol = "chat-completions" | "responses" | "anthropic-messages";

type Draft = {
  index: number | null;
  id?: string;
  baseUrl: string;
  api: UiProtocol;
  apiKey: string;
  model: string;
  probeModels: string[];
  manualModel: boolean;
  reasoning: boolean;
  thinkingLevel: ThinkingLevel | null;
  maxTokens: string;
  contextWindow: string;
  supportsImages: boolean;
  headerRows: ModelHeaderRow[] | null;
  savedHeaderNames: string[];
  hasKey: boolean;
};

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function backendApi(protocol: UiProtocol): NativeModelApi {
  return protocol === "responses"
    ? "openai-responses"
    : protocol === "anthropic-messages"
      ? "anthropic-messages"
      : "openai-completions";
}

function uiProtocol(api: NativeModelApi): UiProtocol {
  return api === "openai-responses"
    ? "responses"
    : api === "anthropic-messages"
      ? "anthropic-messages"
      : "chat-completions";
}

const PROTOCOL_LABELS: Record<UiProtocol, string> = {
  "chat-completions": "Chat Completions",
  responses: "Responses",
  "anthropic-messages": "Anthropic Messages",
};

const THINKING_LABELS = {
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
} as const;

function entriesOf(settings: NativeModelSettings): NativeModelEntry[] {
  if (Array.isArray(settings.models)) return settings.models;
  if (!settings.configured || !settings.model) return [];
  return [
    {
      id: settings.id,
      model: settings.model,
      baseUrl: settings.baseUrl,
      api: settings.api,
      hasKey: settings.hasKey,
      input: settings.input,
      headerNames: settings.headerNames,
      reasoning: settings.reasoning,
      thinkingLevel: settings.thinkingLevel,
      thinkingLevels: settings.thinkingLevels,
      contextWindow: settings.contextWindow,
      maxTokens: settings.maxTokens,
    },
  ];
}

function chainFromEntry(entry: NativeModelEntry): NativeModelChainItem {
  return {
    id: entry.id,
    model: entry.model,
    api: entry.api,
    baseUrl: entry.baseUrl,
  };
}

function connectionName(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export function NativeModelSettings({
  onBusyChange,
}: {
  onBusyChange?: (busy: boolean) => void;
}) {
  const baseUrlId = useId();
  const protocolId = useId();
  const apiKeyId = useId();
  const modelId = useId();
  const [settings, setSettings] = useState<NativeModelSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState("");
  const [probeNotice, setProbeNotice] = useState("");

  function load() {
    setLoading(true);
    setLoadError("");
    void readNativeModelSettings()
      .then((value) => {
        setSettings(value);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        setLoadError(messageOf(cause));
        setLoading(false);
      });
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  function openNew() {
    setError("");
    setNotice("");
    setProbeError("");
    setProbeNotice("");
    setDraft({
      index: null,
      baseUrl: "",
      api: "chat-completions",
      apiKey: "",
      model: "",
      probeModels: [],
      manualModel: true,
      reasoning: false,
      thinkingLevel: null,
      maxTokens: String(DEFAULT_MODEL_MAX_TOKENS),
      contextWindow: String(DEFAULT_MODEL_CONTEXT_WINDOW),
      supportsImages: false,
      headerRows: null,
      savedHeaderNames: [],
      hasKey: false,
    });
  }

  function openEdit(entry: NativeModelEntry, index: number) {
    setError("");
    setNotice("");
    setProbeError("");
    setProbeNotice("");
    setDraft({
      index,
      id: entry.id,
      baseUrl: entry.baseUrl,
      api: uiProtocol(entry.api),
      apiKey: "",
      model: entry.model,
      probeModels: [],
      manualModel: true,
      reasoning: entry.reasoning ?? false,
      thinkingLevel: (entry.thinkingLevel as ThinkingLevel | null) ?? null,
      maxTokens: String(entry.maxTokens ?? DEFAULT_MODEL_MAX_TOKENS),
      contextWindow: String(entry.contextWindow ?? DEFAULT_MODEL_CONTEXT_WINDOW),
      supportsImages: entry.input.includes("image"),
      headerRows: null,
      savedHeaderNames: entry.headerNames ?? [],
      hasKey: entry.hasKey,
    });
  }

  function patchDraft(patch: Partial<Draft>) {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  }

  async function probeModels() {
    if (!draft || probing) return;
    setProbeError("");
    setProbeNotice("");
    setNotice("");
    const baseUrl = draft.baseUrl.trim();
    if (!baseUrl) {
      setProbeError("请先填写服务地址");
      return;
    }
    setProbing(true);
    try {
      const result = await probeNativeModels({
        baseUrl,
        api: backendApi(draft.api),
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        ...(draft.id ? { id: draft.id } : {}),
        ...(draft.headerRows !== null ? { headers: modelHeadersInput(draft.headerRows) } : {}),
      });
      const models = Array.isArray(result.models) ? result.models : [];
      setDraft((current) => {
        if (!current) return current;
        if (!models.length) return { ...current, probeModels: [], manualModel: true };
        const typed = current.model.trim();
        return {
          ...current,
          probeModels: models,
          manualModel: typed !== "" && !models.includes(typed),
          model: typed || models[0] || "",
        };
      });
      if (!models.length) setProbeNotice("未发现可用模型，请手动填写模型名称");
    } catch (cause) {
      setProbeError(messageOf(cause));
    } finally {
      setProbing(false);
    }
  }

  async function saveDraft() {
    if (!draft || busy || !settings) return;
    setError("");
    setNotice("");
    const baseUrl = draft.baseUrl.trim();
    if (!baseUrl) {
      setError("请填写服务地址");
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      setError("请检查模型服务地址");
      return;
    }
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      setError("请检查模型服务地址");
      return;
    }
    const model = draft.model.trim();
    if (!model) {
      setError("请填写或探测选择模型名称");
      return;
    }
    const maxTokens = parseModelMaxTokens(draft.maxTokens);
    if (maxTokens === undefined) {
      setError(`最大输出 tokens 需为 1 到 ${MAX_MODEL_MAX_TOKENS} 的整数`);
      return;
    }
    const contextWindow = parseModelContextWindow(draft.contextWindow);
    if (contextWindow === undefined) {
      setError(`上下文长度需为 1 到 ${MAX_MODEL_CONTEXT_WINDOW} 的整数`);
      return;
    }
    const entries = entriesOf(settings);
    const editing = draft.index === null ? undefined : entries[draft.index];
    if (
      editing?.hasKey &&
      !draft.apiKey.trim() &&
      parsed.href.replace(/\/$/, "") !== editing.baseUrl.replace(/\/$/, "")
    ) {
      setError("更换服务地址时请重新输入密钥");
      return;
    }
    const item: NativeModelChainItem = {
      ...(draft.id ? { id: draft.id } : {}),
      model,
      api: backendApi(draft.api),
      baseUrl,
      ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
      ...(draft.headerRows !== null ? { headers: modelHeadersInput(draft.headerRows) } : {}),
      input: draft.supportsImages ? ["text", "image"] : ["text"],
      contextWindow,
      maxTokens,
      reasoning: draft.reasoning,
      thinkingLevel: draft.reasoning ? draft.thinkingLevel : null,
      discover: true,
    };
    const current = entries.map(chainFromEntry);
    const next =
      draft.index === null
        ? [...current, item]
        : current.map((existing, index) => (index === draft.index ? item : existing));
    setBusy(true);
    try {
      const saved = await saveNativeModelChain(next);
      setSettings(saved);
      setDraft(null);
      setNotice("模型设置已保存");
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  async function commitChain(next: NativeModelEntry[], success: string) {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const saved = await saveNativeModelChain(next.map(chainFromEntry));
      setSettings(saved);
      setNotice(success);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  function move(index: number, target: number) {
    if (!settings) return;
    const entries = entriesOf(settings);
    if (target < 0 || target >= entries.length || target === index) return;
    const next = [...entries];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    void commitChain(next, "模型顺序已更新");
  }

  function remove(index: number) {
    if (!settings) return;
    const entries = entriesOf(settings);
    if (entries.length <= 1) {
      setError("至少保留一个模型");
      return;
    }
    const next = entries.filter((_, item) => item !== index);
    if (draft?.index === index) setDraft(null);
    void commitChain(next, "已移除模型");
  }

  if (loading) {
    return (
      <div className="grid place-items-center py-10" data-testid="native-model-settings">
        <Spinner className="size-5 text-muted-foreground" aria-label="正在加载模型设置" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="py-6" data-testid="native-model-settings">
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={load}>
          重试
        </Button>
      </div>
    );
  }

  const entries = settings ? entriesOf(settings) : [];
  const probeOptions =
    draft && draft.probeModels.length
      ? [...new Set([...draft.probeModels, ...(draft.model.trim() ? [draft.model.trim()] : [])])]
      : [];

  return (
    <div className="space-y-4" data-testid="native-model-settings">
      <section>
        <SectionHeading className="mb-2.5">模型</SectionHeading>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">尚未配置模型</p>
        ) : (
          <ol className="divide-y divide-border rounded-xl border border-border">
            {entries.map((entry, index) => (
              <li
                key={entry.id}
                className="flex min-h-[56px] items-center gap-3 px-3 py-2.5"
                data-testid={`native-model-row-${index}`}
              >
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-[12px] text-muted-foreground">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[15px] text-foreground">{entry.model}</span>
                    <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-[11.5px] text-muted-foreground">
                      {index === 0 ? "常驻" : "备用"}
                    </span>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">
                    {connectionName(entry.baseUrl)} · {PROTOCOL_LABELS[uiProtocol(entry.api)]}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label={`上移 ${entry.model}`}
                    title="上移"
                    disabled={busy || index === 0}
                    onClick={() => move(index, index - 1)}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label={`下移 ${entry.model}`}
                    title="下移"
                    disabled={busy || index === entries.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <ArrowDown />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label={`编辑 ${entry.model}`}
                    title="编辑"
                    disabled={busy}
                    onClick={() => openEdit(entry, index)}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label={`移除 ${entry.model}`}
                    title="移除"
                    disabled={busy || entries.length <= 1}
                    onClick={() => remove(index)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        )}
        {draft ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            disabled={busy}
            onClick={openNew}
          >
            <Plus className="size-4" aria-hidden />
            添加模型
          </Button>
        )}
      </section>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}

      {draft ? (
        <section
          className="rounded-xl border border-border p-4"
          data-testid="native-model-form"
          aria-label={draft.index === null ? "添加模型" : "编辑模型"}
        >
          <h4 className="mb-4 text-[15px] font-medium text-foreground">
            {draft.index === null ? "添加模型" : "编辑模型"}
          </h4>
          <div className="space-y-4">
            <div>
              <Label htmlFor={baseUrlId}>服务地址（Base URL）</Label>
              <Input
                id={baseUrlId}
                className="mt-2 h-10 text-foreground"
                value={draft.baseUrl}
                placeholder="https://api.example.com/v1"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => patchDraft({ baseUrl: event.target.value })}
              />
            </div>
            <div>
              <Label htmlFor={protocolId}>接口格式</Label>
              <NativeSelect
                id={protocolId}
                className="mt-2 w-full text-foreground"
                value={draft.api}
                onChange={(event) => patchDraft({ api: event.target.value as UiProtocol })}
              >
                <NativeSelectOption value="chat-completions">Chat Completions</NativeSelectOption>
                <NativeSelectOption value="responses">Responses</NativeSelectOption>
                <NativeSelectOption value="anthropic-messages">
                  Anthropic Messages
                </NativeSelectOption>
              </NativeSelect>
            </div>
            <div>
              <Label htmlFor={apiKeyId}>API 密钥</Label>
              <Input
                id={apiKeyId}
                className="mt-2 h-10 text-foreground"
                type="password"
                autoComplete="new-password"
                value={draft.apiKey}
                placeholder={
                  draft.hasKey ? "已保存，留空则沿用原密钥" : "可选，本地服务可留空"
                }
                onChange={(event) => patchDraft({ apiKey: event.target.value })}
              />
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || probing || !draft.baseUrl.trim()}
                onClick={() => void probeModels()}
              >
                {probing ? "探测中…" : "探测模型"}
              </Button>
              {probeError ? (
                <p role="alert" className="mt-2 text-sm text-destructive">
                  {probeError}
                </p>
              ) : null}
              {probeNotice ? (
                <p role="status" className="mt-2 text-xs text-muted-foreground">
                  {probeNotice}
                </p>
              ) : null}
            </div>
            <div>
              <Label htmlFor={modelId}>模型</Label>
              {probeOptions.length && !draft.manualModel ? (
                <NativeSelect
                  id={modelId}
                  className="mt-2 w-full text-foreground"
                  value={draft.model}
                  onChange={(event) => {
                    if (event.target.value === "__custom__") patchDraft({ manualModel: true });
                    else patchDraft({ model: event.target.value });
                  }}
                  aria-label="模型"
                >
                  {probeOptions.map((id) => (
                    <NativeSelectOption key={id} value={id}>
                      {id}
                    </NativeSelectOption>
                  ))}
                  <NativeSelectOption value="__custom__">手动输入模型名称…</NativeSelectOption>
                </NativeSelect>
              ) : (
                <div className="mt-2 space-y-2">
                  <Input
                    id={modelId}
                    className="h-10 text-foreground"
                    value={draft.model}
                    placeholder="exact-model-id"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => patchDraft({ model: event.target.value })}
                  />
                  {draft.probeModels.length ? (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto px-0 text-xs"
                      onClick={() => {
                        const next = draft.probeModels.includes(draft.model.trim())
                          ? draft.model.trim()
                          : (draft.probeModels[0] ?? draft.model);
                        patchDraft({ manualModel: false, model: next });
                      }}
                    >
                      从探测结果中选择
                    </Button>
                  ) : null}
                </div>
              )}
            </div>
            <ModelThinkingOptions
              defaultOpen={false}
              reasoning={draft.reasoning}
              onReasoningChange={(value) =>
                patchDraft({
                  reasoning: value,
                  ...(value ? {} : { thinkingLevel: null }),
                })
              }
              disabled={busy}
              advancedLabel="高级设置"
              thinkingLabel="支持思考"
              thinkingLevel={draft.thinkingLevel}
              onThinkingLevelChange={(value) =>
                patchDraft({ thinkingLevel: value as ThinkingLevel | null })
              }
              thinkingLevelOptions={compatibleThinkingLevels(draft.api).map((level) => ({
                value: level,
                label: (THINKING_LABELS as Record<string, string>)[level] ?? level,
              }))}
              thinkingLevelLabel="思考强度"
              thinkingLevelDefaultLabel="默认"
              maxTokens={draft.maxTokens}
              onMaxTokensChange={(value) => patchDraft({ maxTokens: value })}
              maxTokensLabel="最大输出 tokens"
              contextWindow={draft.contextWindow}
              onContextWindowChange={(value) => patchDraft({ contextWindow: value })}
              contextWindowLabel="上下文长度"
              supportsImages={draft.supportsImages}
              onSupportsImagesChange={(value) => patchDraft({ supportsImages: value })}
              imagesLabel="支持图片"
            >
              <ModelHeadersEditor
                rows={draft.headerRows}
                savedNames={draft.savedHeaderNames}
                disabled={busy}
                onChange={(rows) => patchDraft({ headerRows: rows })}
              />
            </ModelThinkingOptions>
          </div>
          <div className="mt-5 flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void saveDraft()}
            >
              {busy ? "保存中…" : "保存模型"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setProbeError("");
                setProbeNotice("");
              }}
            >
              取消
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
