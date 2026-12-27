import { useId, useSyncExternalStore } from "react";
import { Switch } from "@livingbot/ui-web";
import type { VoiceToggleKey } from "../../lib/voice-assistant-pref";
import {
  readGroupVoiceOverrides,
  readVoiceDefaults,
  subscribeVoiceAssistantPrefs,
  voicePreferencesRevision,
  writeGroupVoiceOverride,
  writeVoiceDefaults,
} from "../../lib/voice-assistant-pref";

const ROWS: Array<{ key: VoiceToggleKey; label: string; description: string }> = [
  {
    key: "notifyOnFinish",
    label: "完成后通知",
    description: "任务跑完或需要你输入时弹系统通知提醒你；只在你不是正看着该会话时提醒。",
  },
  {
    key: "wakeEnabled",
    label: "允许语音唤醒",
    description: "默认喊 Bot 的名字就能直接和它通话；单个 Bot 可以单独关掉或另外设置唤醒别名。",
  },
  {
    key: "notifyEnabled",
    label: "语音通知",
    description: "新回复总结成一句话播报出来；当前正在看的会话不播报。",
  },
  {
    key: "autoSpeak",
    label: "朗读回复",
    description: "Bot 的回复自动读出来；单个 Bot 可以单独开关，音色在各自的语音设置里选。",
  },
];

/**
 * The four voice/notification switches. Without `spaceId` they are the account-wide defaults;
 * with one they are that group's own choices, each following the account until changed.
 */
export function GlobalVoiceDefaults({ spaceId }: { spaceId?: string }) {
  const id = useId();
  const revision = useSyncExternalStore(
    subscribeVoiceAssistantPrefs,
    voicePreferencesRevision,
    () => 0,
  );
  const defaults = readVoiceDefaults();
  const group = readGroupVoiceOverrides(spaceId);
  void revision;
  return (
    <div className="space-y-4" data-testid={spaceId ? "group-voice-defaults" : "global-voice-defaults"}>
      <p className="text-xs text-muted-foreground">
        {spaceId
          ? "这一组 Bot 的语音开关。没改的项跟随全局默认；单独改过的项只对这个分组生效，分组里某个 Bot 自己设过时仍以 Bot 为准。"
          : "这里是所有 Bot 的默认值。某个分组或某个 Bot 单独改过它的开关后，以各自的设置为准。"}
      </p>
      {ROWS.map((row) => {
        const overridden = group[row.key] !== undefined;
        const value = group[row.key] ?? defaults[row.key];
        return (
          <div key={row.key} className="space-y-1">
            <label className="flex items-center justify-between gap-3 text-sm" htmlFor={`${id}-${row.key}`}>
              {row.label}
              <Switch
                id={`${id}-${row.key}`}
                data-testid={`voice-default-${row.key}`}
                checked={value}
                onCheckedChange={(checked) => {
                  if (spaceId) writeGroupVoiceOverride(spaceId, row.key, checked);
                  else void writeVoiceDefaults({ [row.key]: checked });
                }}
              />
            </label>
            <p className="text-xs text-muted-foreground">
              {spaceId
                ? `${overridden ? `已单独设置（全局默认${defaults[row.key] ? "开" : "关"}）` : `跟随全局（${defaults[row.key] ? "开" : "关"}）`} · ${row.description}`
                : row.description}
              {spaceId && overridden ? (
                <button
                  type="button"
                  className="ms-2 text-primary underline-offset-2 hover:underline"
                  data-testid={`voice-default-${row.key}-follow`}
                  onClick={() => writeGroupVoiceOverride(spaceId, row.key, null)}
                >
                  恢复跟随全局
                </button>
              ) : null}
            </p>
          </div>
        );
      })}
    </div>
  );
}
