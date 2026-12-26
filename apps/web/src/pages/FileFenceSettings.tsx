import { Button, Switch } from "@livingbot/ui-web";
import { useEffect, useState } from "react";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import {
  type FileFenceSettings as FileFenceValues,
  readFileFenceSettings,
  saveBotFileFence,
  saveFileFenceSettings,
} from "../lib/file-fence-api";

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Global settings → 文件访问围栏. When on, a Bot may freely read and write its own workspace
 * and the local paths already granted to it through 资料仓库; anything else waits for the
 * user's approval. Shared groups keep their own stricter fence.
 */
export function FileFenceSettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void readFileFenceSettings()
      .then((settings) => {
        if (active) setEnabled(settings.enabled);
      })
      .catch((cause: unknown) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, []);

  async function toggle(next: boolean) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const settings = await saveFileFenceSettings({ enabled: next });
      setEnabled(settings.enabled);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  if (error && enabled === null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        读取文件访问围栏设置失败：{error}
      </p>
    );
  }
  if (enabled === null) {
    return <p className="text-sm text-muted-foreground">加载中…</p>;
  }

  return (
    <div className="space-y-5">
      <SettingsGroup title="文件访问围栏">
        <SettingsRow
          label="开启文件访问围栏"
          description="开启后，Bot 只能自由读写自己的工作区，以及资料仓库里授权给它的本地文件夹和文件；访问其他位置会先弹窗让你确认。也可以到「Bot」设置里为单个 Bot 单独开或关。共享群仍按自己的更严格规则处理。"
          control={
            <Switch
              id="file-fence-enabled"
              checked={enabled}
              disabled={saving}
              onCheckedChange={(checked) => void toggle(checked)}
            />
          }
        />
      </SettingsGroup>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          保存失败：{error}
        </p>
      ) : null}
    </div>
  );
}

/** One Bot's own fence switch: follow the global setting or override it for this Bot only. */
export function BotFileFenceSettings({ botId }: { botId: string }) {
  const [values, setValues] = useState<FileFenceValues | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setValues(null);
    setError("");
    void readFileFenceSettings()
      .then((settings) => {
        if (active) setValues(settings);
      })
      .catch((cause: unknown) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [botId]);

  async function save(next: boolean | null) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      setValues(await saveBotFileFence(botId, next));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  if (error && values === null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        读取文件访问围栏设置失败：{error}
      </p>
    );
  }
  if (values === null) {
    return <p className="text-sm text-muted-foreground">加载中…</p>;
  }

  const override = values.botOverrides[botId];
  const hasOverride = typeof override === "boolean";
  const globalEnabled = values.enabled;
  const effective = hasOverride ? override : globalEnabled;
  const globalText = globalEnabled ? "开启" : "关闭";

  return (
    <div className="space-y-5">
      <SettingsGroup title="文件访问围栏">
        <SettingsRow
          label="开启文件访问围栏"
          description={
            hasOverride
              ? `已为这个 Bot 单独设置，只对这个 Bot 生效（全局当前${globalText}）。共享群仍按自己的更严格规则处理。`
              : `当前跟随全局设置（全局当前${globalText}）。切换开关会只对这个 Bot 生效，不影响其他 Bot。共享群仍按自己的更严格规则处理。`
          }
          control={
            <Switch
              id="bot-file-fence-enabled"
              checked={effective}
              disabled={saving}
              // Matching the global value again means this Bot is back to following it.
              onCheckedChange={(checked) => void save(checked === globalEnabled ? null : checked)}
            />
          }
        />
        {hasOverride ? (
          <SettingsRow
            label="单独设置"
            description="不再跟随全局开关。"
            control={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={saving}
                onClick={() => void save(null)}
              >
                恢复跟随全局
              </Button>
            }
          />
        ) : null}
      </SettingsGroup>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          保存失败：{error}
        </p>
      ) : null}
    </div>
  );
}
