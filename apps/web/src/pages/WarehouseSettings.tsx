import { NativeSelect, NativeSelectOption, Switch, toast } from "@livingbot/ui-web";
import { useState } from "react";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import { readableError } from "../lib/readable-error";
import { saveWarehouseSettings } from "./warehouse/api";
import { errorText } from "./warehouse/format";
import { useRefreshWarehouse, useWarehouseSettings } from "./warehouse/useWarehouse";
import { useWarehouseViewMode } from "./warehouse/view-mode";

/** Global settings → 资料仓库: how new sources are scanned and how the list looks. */
export function WarehouseSettings() {
  const settingsQuery = useWarehouseSettings();
  const refresh = useRefreshWarehouse();
  const [mode, setMode] = useWarehouseViewMode();
  const [saving, setSaving] = useState(false);
  const autoScanOnAdd = settingsQuery.data?.autoScanOnAdd !== false;
  const loadError = settingsQuery.isError ? errorText(settingsQuery.error) : "";

  async function toggleAutoScan(next: boolean) {
    if (saving) return;
    setSaving(true);
    try {
      await saveWarehouseSettings({ autoScanOnAdd: next });
      await refresh();
      toast.success(
        next ? "新加入的来源会自动扫描并交给整理" : "新加入的来源不会自动扫描，需要时点刷新",
      );
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {loadError ? (
        <p role="alert" className="m-0 text-sm text-destructive">
          资料仓库设置读取失败：{readableError(loadError)}
        </p>
      ) : null}
      <SettingsGroup title="加入资料">
        <SettingsRow
          label="自动扫描新资料"
          description="打开后，新加进来的资料会自动扫描目录并交给整理人写说明书；关闭后先不扫描，需要时到资料仓库里点刷新。"
          control={
            <Switch
              aria-label="自动扫描新资料"
              checked={autoScanOnAdd}
              disabled={saving || settingsQuery.isPending}
              onCheckedChange={(checked) => void toggleAutoScan(checked)}
            />
          }
        />
      </SettingsGroup>
      <SettingsGroup title="显示">
        <SettingsRow
          label="资料仓库的显示方式"
          description="详细模式显示一句话定位和标签；精简模式只显示图标和名称，适合资料很多时快速翻找。"
          control={
            <NativeSelect
              aria-label="资料仓库的显示方式"
              value={mode}
              onChange={(event) => setMode(event.target.value === "compact" ? "compact" : "detail")}
            >
              <NativeSelectOption value="detail">详细</NativeSelectOption>
              <NativeSelectOption value="compact">精简</NativeSelectOption>
            </NativeSelect>
          }
        />
      </SettingsGroup>
    </div>
  );
}
