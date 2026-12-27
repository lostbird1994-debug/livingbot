import { Button, Input, NativeSelect, NativeSelectOption, Switch } from "@livingbot/ui-web";
import { useState } from "react";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import { desktopBridge } from "../lib/desktop";
import {
  errorText,
  skySettingsApi,
  type SkydiveSettingsView,
} from "./skydive-settings-client";

type Props = {
  view: SkydiveSettingsView;
  onView: (next: SkydiveSettingsView) => void;
};

const PHONE_CONSOLE_URL = "http://127.0.0.1:8790/console";

function openExternalPage(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
  } catch {
    return;
  }
  const links = desktopBridge()?.links;
  if (links?.openExternal) {
    void links.openExternal(url).catch(() => undefined);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

/**
 * MiniSkydive's general tab: the WebSocket the companion connects to, the control target
 * (this Mac or an Android phone over ADB) and its behaviour switches. Connection and behaviour
 * live in the companion's defaults and apply when it next starts or connects; the control target
 * is applied live through the running brain's /v1/device.
 */
export function SkydiveGeneralSettings({ view, onView }: Props) {
  const [wsUrl, setWsUrl] = useState(view.general.brainWsUrl);
  const [driveMode, setDriveMode] = useState(view.general.driveMode);
  const [routeCaptions, setRouteCaptions] = useState(view.general.routeCaptions);
  const [seeOwnWindow, setSeeOwnWindow] = useState(view.general.seeOwnWindow);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const [adbSerial, setAdbSerial] = useState(view.device?.adbSerial ?? "");
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceNotice, setDeviceNotice] = useState("");
  const [deviceError, setDeviceError] = useState("");

  const target = view.device?.target ?? "auto";
  const adbDevices = view.device?.adbDevices ?? [];
  const generalDirty =
    wsUrl.trim() !== view.general.brainWsUrl ||
    driveMode !== view.general.driveMode ||
    routeCaptions !== view.general.routeCaptions ||
    seeOwnWindow !== view.general.seeOwnWindow;
  const serialDirty = adbSerial.trim() !== (view.device?.adbSerial ?? "");

  async function saveGeneral() {
    if (saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await skySettingsApi.update({
        general: {
          brainWsUrl: wsUrl.trim(),
          driveMode,
          routeCaptions,
          seeOwnWindow,
        },
      });
      onView(result);
      setWsUrl(result.general.brainWsUrl);
      setDriveMode(result.general.driveMode);
      setRouteCaptions(result.general.routeCaptions);
      setSeeOwnWindow(result.general.seeOwnWindow);
      setNotice("已保存，重启 Mini Skydive 后生效");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  async function saveDevice(nextTarget: "auto" | "android", serial: string) {
    if (deviceBusy) return;
    setDeviceBusy(true);
    setDeviceError("");
    setDeviceNotice("");
    try {
      const result = await skySettingsApi.update({
        device: { target: nextTarget, adbSerial: serial },
      });
      onView(result);
      setAdbSerial(result.device?.adbSerial ?? "");
      setDeviceNotice("已应用");
    } catch (cause) {
      setDeviceError(errorText(cause));
    } finally {
      setDeviceBusy(false);
    }
  }

  async function refreshAdb() {
    if (deviceBusy) return;
    setDeviceBusy(true);
    setDeviceError("");
    setDeviceNotice("");
    try {
      const next = await skySettingsApi.read(true);
      onView(next);
      const count = next.device?.adbDevices.length ?? 0;
      setDeviceNotice(count ? `已识别 ${count} 台 ADB 设备` : "没有发现 ADB 设备");
    } catch (cause) {
      setDeviceError(errorText(cause));
    } finally {
      setDeviceBusy(false);
    }
  }

  return (
    <SettingsGroup title="通用">
      <SettingsRow
        label="后台 WebSocket 地址"
        description="Mini Skydive 连接的后台地址；修改后需要重启 Mini Skydive 才会重新连接。"
        control={
          <Input
            aria-label="Mini Skydive 后台 WebSocket 地址"
            className="w-80 font-mono"
            value={wsUrl}
            placeholder="ws://127.0.0.1:8790/v1/session"
            disabled={saving}
            onChange={(event) => setWsUrl(event.target.value)}
          />
        }
      />
      <SettingsRow
        label="目标设备"
        description={
          view.backendAlive
            ? "选择 Mini Skydive 控制这台 Mac 还是通过 ADB 控制安卓手机。"
            : "Mini Skydive 运行时才能修改控制目标。"
        }
        control={
          <NativeSelect
            aria-label="Mini Skydive 目标设备"
            className="w-56"
            value={target}
            disabled={deviceBusy || !view.backendAlive}
            onChange={(event) =>
              void saveDevice(event.target.value === "android" ? "android" : "auto", adbSerial)
            }
          >
            <NativeSelectOption value="auto">macOS 电脑</NativeSelectOption>
            <NativeSelectOption value="android">安卓手机（ADB）</NativeSelectOption>
          </NativeSelect>
        }
      />
      {target === "android" && (
        <>
          <SettingsRow
            label="ADB 序列号"
            description="留空自动选第一台 USB / 无线手机。"
            control={
              <>
                <Input
                  aria-label="Mini Skydive ADB 序列号"
                  className="w-64 font-mono"
                  value={adbSerial}
                  placeholder="留空自动选择"
                  disabled={deviceBusy || !view.backendAlive}
                  onChange={(event) => setAdbSerial(event.target.value)}
                />
                <Button
                  variant="outline"
                  disabled={deviceBusy || !view.backendAlive || !serialDirty}
                  onClick={() => void saveDevice("android", adbSerial.trim())}
                >
                  应用
                </Button>
              </>
            }
          />
          <SettingsRow
            label="手机连接"
            description={
              adbDevices.length
                ? `已识别的 ADB 设备：${adbDevices.join("、")}`
                : "请连接已开启 USB 调试的安卓手机（或执行 adb connect <ip>:5555）。对着 Mac 麦克风说话即可控制手机。"
            }
            control={
              <>
                <Button
                  variant="outline"
                  disabled={deviceBusy || !view.backendAlive}
                  onClick={() => void refreshAdb()}
                >
                  {deviceBusy ? "扫描中…" : "刷新 ADB"}
                </Button>
                <Button
                  variant="outline"
                  disabled={!view.backendAlive}
                  onClick={() => openExternalPage(PHONE_CONSOLE_URL)}
                >
                  打开手机实时画面
                </Button>
              </>
            }
          />
        </>
      )}
      {target === "android" || deviceNotice || deviceError ? (
        <div className="flex flex-wrap items-center gap-3 py-2">
          {deviceNotice && <span className="text-sm text-muted-foreground">{deviceNotice}</span>}
          {deviceError && (
            <span role="alert" className="text-sm text-destructive">
              {deviceError}
            </span>
          )}
        </div>
      ) : null}
      <SettingsRow
        label="允许控制桌面（驾驶模式）"
        description="关闭后 Mini Skydive 只观察和回答，不会真的点击、输入或执行桌面操作。"
        control={
          <Switch
            id="skydive-drive-mode"
            checked={driveMode}
            disabled={saving}
            onCheckedChange={setDriveMode}
          />
        }
      />
      <SettingsRow
        label="把简短回复和语音转写显示在底部字幕"
        control={
          <Switch
            id="skydive-route-captions"
            checked={routeCaptions}
            disabled={saving}
            onCheckedChange={setRouteCaptions}
          />
        }
      />
      <SettingsRow
        label="允许模型看到 Mini Skydive 自己的窗口"
        control={
          <Switch
            id="skydive-see-own-window"
            checked={seeOwnWindow}
            disabled={saving}
            onCheckedChange={setSeeOwnWindow}
          />
        }
      />
      <div className="flex flex-wrap items-center gap-3 py-4">
        <Button disabled={!generalDirty || saving} onClick={() => void saveGeneral()}>
          {saving ? "保存中…" : "保存通用设置"}
        </Button>
        {notice && <span className="text-sm text-muted-foreground">{notice}</span>}
        {error && (
          <span role="alert" className="text-sm text-destructive">
            {error}
          </span>
        )}
      </div>
    </SettingsGroup>
  );
}
