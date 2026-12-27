import { Button } from "@livingbot/ui-web";
import { useCallback, useEffect, useRef, useState } from "react";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import {
  errorText,
  skySettingsApi,
  type SkydivePermissionsView,
  type SkydiveSettingsPane,
} from "./skydive-settings-client";

const REFRESH_DELAY_MS = 800;

function grantLabel(granted: boolean | null | undefined, available: boolean): string {
  if (!available) return "未检测";
  if (granted === true) return "已授权";
  if (granted === false) return "未授权";
  return "无法检测";
}

/**
 * MiniSkydive's permissions tab. Its computer-use tools run in its own Python process, so Screen
 * Recording and Accessibility are checked and requested there (the same probe LivingBot's
 * permission banner uses); the microphone grant belongs to the companion app itself, so this
 * opens the matching System Settings pane.
 */
export function SkydivePermissionsSettings() {
  const [view, setView] = useState<SkydivePermissionsView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const timer = useRef<number | null>(null);

  const refresh = useCallback(async (fresh: boolean) => {
    try {
      const next = await skySettingsApi.permissions(fresh);
      setView(next);
      setLoadError("");
    } catch (cause) {
      setLoadError(errorText(cause));
    }
  }, []);

  useEffect(() => {
    void refresh(false);
    const onFocus = () => void refresh(true);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [refresh]);

  async function requestGrant(kind: "accessibility" | "screenRecording") {
    if (busy) return;
    setBusy(kind);
    setActionError("");
    setNotice("");
    try {
      const result = await skySettingsApi.requestPermission(kind);
      if (!result.ok) {
        setActionError("没能唤起系统授权窗口，请在系统设置 → 隐私与安全性里手动授权。");
      } else {
        setNotice("已请求授权，请在系统弹窗或系统设置里打开开关。");
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => void refresh(true), REFRESH_DELAY_MS);
      }
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy("");
    }
  }

  async function openPane(kind: SkydiveSettingsPane) {
    if (busy) return;
    setBusy(`open:${kind}`);
    setActionError("");
    try {
      const result = await skySettingsApi.openSettingsPane(kind);
      if (!result.ok) {
        setActionError("没能打开系统设置，请手动打开「系统设置 → 隐私与安全性」。");
      }
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy("");
    }
  }

  async function openApp() {
    if (busy) return;
    setBusy("open-app");
    setActionError("");
    try {
      await skySettingsApi.openApp();
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy("");
    }
  }

  const available = view?.available === true;

  return (
    <SettingsGroup title="权限">
      <SettingsRow
        label="屏幕录制"
        description="用于提供实时画面上下文和主动看屏。"
        control={
          <>
            <span className="text-sm text-muted-foreground">
              {grantLabel(view?.screenRecording, available)}
            </span>
            <Button
              variant="outline"
              disabled={busy !== ""}
              onClick={() => void requestGrant("screenRecording")}
            >
              {busy === "screenRecording" ? "请求中…" : "去授权…"}
            </Button>
          </>
        }
      />
      <SettingsRow
        label="辅助功能"
        description="用于在 macOS 上点击、输入、滚动和执行快捷键。"
        control={
          <>
            <span className="text-sm text-muted-foreground">
              {grantLabel(view?.accessibility, available)}
            </span>
            <Button
              variant="outline"
              disabled={busy !== ""}
              onClick={() => void requestGrant("accessibility")}
            >
              {busy === "accessibility" ? "请求中…" : "去授权…"}
            </Button>
          </>
        }
      />
      <SettingsRow
        label="麦克风"
        description="用于 7×24 小时实时流式语音输入；首次在 Mini Skydive 里开始聆听时由系统弹窗授权。"
        control={
          <Button
            variant="outline"
            disabled={busy !== ""}
            onClick={() => void openPane("microphone")}
          >
            打开系统设置
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-3 py-4">
        <Button
          variant="outline"
          disabled={busy !== ""}
          onClick={() => {
            setNotice("");
            setActionError("");
            void refresh(true);
          }}
        >
          刷新状态
        </Button>
        <Button
          variant="outline"
          disabled={busy !== ""}
          onClick={() => void openApp()}
        >
          打开 Mini Skydive
        </Button>
        {(notice || actionError || loadError) && (
          <span
            role={actionError || loadError ? "alert" : "status"}
            className={
              actionError || loadError
                ? "text-sm text-destructive"
                : "text-sm text-muted-foreground"
            }
          >
            {actionError || loadError || notice}
          </span>
        )}
      </div>
      {!available && !loadError && view && (
        <p className="pb-4 text-xs text-muted-foreground">
          未检测到 Mini Skydive 的运行环境：打开 Mini Skydive 后这里会显示它的权限状态。
        </p>
      )}
      <p className="pb-4 text-xs text-muted-foreground">
        提示：用新版本替换 Mini Skydive 后，如果系统设置里的开关已打开但仍未被识别，请在系统设置中选中
        Mini Skydive，点「−」移除后再点「+」重新添加。
      </p>
    </SettingsGroup>
  );
}
