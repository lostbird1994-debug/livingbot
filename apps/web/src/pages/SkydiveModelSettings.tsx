import { Button, Input, Switch } from "@livingbot/ui-web";
import { useEffect, useState } from "react";
import type { SkydiveModelView } from "../../../../apps/workbench/src/skydive-model.ts";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import { nativeModelRequest } from "./model-settings/native-model-settings-api";

type Mode = SkydiveModelView["mode"];

/**
 * Global settings → Mini Skydive. The companion app has its own key store, which used to go stale
 * silently whenever the global model or key changed. Here it follows the global primary model by
 * default, and can be pointed at a separate model without touching the companion app.
 */
export function SkydiveModelSettings() {
  const [view, setView] = useState<SkydiveModelView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<Mode>("follow");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function applyView(next: SkydiveModelView, resetFields: boolean) {
    setView(next);
    if (resetFields) {
      setMode(next.mode);
      setBaseUrl(next.custom.baseUrl);
      setModel(next.custom.model);
      setApiKey("");
    }
  }

  useEffect(() => {
    let active = true;
    void nativeModelRequest<SkydiveModelView>("/api/skydive/model-settings")
      .then((next) => {
        if (active) applyView(next, true);
      })
      .catch((cause: unknown) => {
        if (active) setLoadError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      active = false;
    };
  }, []);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await nativeModelRequest<SkydiveModelView>("/api/skydive/model-settings", {
        method: "POST",
        body:
          mode === "follow"
            ? { mode }
            : {
                mode,
                baseUrl: baseUrl.trim(),
                model: model.trim(),
                ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
              },
      });
      applyView(result, true);
      setNotice("已保存");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  if (loadError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        读取 Mini Skydive 设置失败：{loadError}
      </p>
    );
  }
  if (!view) {
    return <p className="text-sm text-muted-foreground">加载中…</p>;
  }

  const active = view.active;
  const status = view.status;
  const dirty =
    mode !== view.mode ||
    (mode === "custom" &&
      (baseUrl.trim() !== view.custom.baseUrl ||
        model.trim() !== view.custom.model ||
        apiKey.trim() !== ""));

  return (
    <div className="space-y-5">
      {!view.available && (
        <p className="text-sm text-muted-foreground">
          这台 Mac 上还没有安装 Mini Skydive。设置会先保存，安装后自动生效。
        </p>
      )}
      <SettingsGroup title="模型">
        <SettingsRow
          label="跟随全局模型"
          description="全局「模型」里当前的主模型和密钥会自动同步给 Mini Skydive；每次切换模型也会立刻同步。"
          control={
            <Switch
              id="skydive-follow-global"
              checked={mode === "follow"}
              disabled={saving}
              onCheckedChange={(checked) => {
                setMode(checked ? "follow" : "custom");
                setError("");
                setNotice("");
              }}
            />
          }
        />
        {mode === "custom" && (
          <>
            <SettingsRow
              label="服务地址"
              control={
                <Input
                  aria-label="Mini Skydive 服务地址"
                  className="w-80"
                  value={baseUrl}
                  placeholder="https://…/v1"
                  disabled={saving}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
              }
            />
            <SettingsRow
              label="模型名称"
              control={
                <Input
                  aria-label="Mini Skydive 模型名称"
                  className="w-80"
                  value={model}
                  disabled={saving}
                  onChange={(event) => setModel(event.target.value)}
                />
              }
            />
            <SettingsRow
              label="API 密钥"
              control={
                <Input
                  aria-label="Mini Skydive API 密钥"
                  type="password"
                  autoComplete="off"
                  className="w-80"
                  value={apiKey}
                  placeholder={view.custom.hasKey ? "已保存，留空保持不变" : "sk-…"}
                  disabled={saving}
                  onChange={(event) => setApiKey(event.target.value)}
                />
              }
            />
          </>
        )}
        <div className="flex flex-wrap items-center gap-3 py-4">
          <Button disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? "应用中…" : mode === "follow" ? "使用全局模型" : "保存并应用"}
          </Button>
          {notice && <span className="text-sm text-muted-foreground">{notice}</span>}
          {error && (
            <span role="alert" className="text-sm text-destructive">
              {error}
            </span>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup title="当前生效">
        <SettingsRow label="模型" control={<span className="text-sm">{active?.model ?? "—"}</span>} />
        <SettingsRow
          label="服务地址"
          control={<span className="max-w-96 truncate text-sm">{active?.baseUrl ?? "—"}</span>}
        />
        <SettingsRow
          label="来源"
          control={
            <span className="text-sm">
              {!active ? "—" : active.source === "follow" ? "跟随全局模型" : "单独设置"}
            </span>
          }
        />
        <SettingsRow
          label="Mini Skydive"
          control={
            <span className="text-sm">
              {!view.available ? "未安装" : view.backendAlive ? "运行中" : "未运行"}
            </span>
          }
        />
      </SettingsGroup>

      {view.error ? (
        <p role="alert" className="text-sm text-destructive">
          {view.error}
        </p>
      ) : status ? (
        <p className={status.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>
          {status.ok
            ? (status.message ?? "已与 Mini Skydive 同步")
            : `同步失败：${status.message ?? "请检查模型配置"}`}
        </p>
      ) : null}
    </div>
  );
}
