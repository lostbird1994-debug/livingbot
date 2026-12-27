import { SectionHeading, Switch } from "@livingbot/ui-web";
import { useId, useSyncExternalStore } from "react";
import {
  readVoiceDefaults,
  subscribeVoiceAssistantPrefs,
  voicePreferencesRevision,
  writeVoiceDefaults,
} from "../lib/voice-assistant-pref";

/**
 * Desktop notification defaults, shared by every Bot. A Bot that changed its own switch on the
 * Voice and notifications page keeps its choice.
 */
export function GlobalNotificationSettings() {
  const id = useId();
  const revision = useSyncExternalStore(
    subscribeVoiceAssistantPrefs,
    voicePreferencesRevision,
    () => 0,
  );
  void revision;
  const enabled = readVoiceDefaults().notifyOnFinish;
  return (
    <section className="space-y-4 text-sm" data-testid="global-notifications">
      <SectionHeading>通知</SectionHeading>
      <p className="text-muted-foreground">
        这里是所有 Bot 的默认值。某个 Bot 单独改过它自己的通知开关后，以那个 Bot 自己的设置为准。
      </p>
      <div className="space-y-1">
        <label className="flex items-center justify-between gap-3" htmlFor={`${id}-notifyOnFinish`}>
          完成后通知
          <Switch
            id={`${id}-notifyOnFinish`}
            data-testid="notification-default-notifyOnFinish"
            checked={enabled}
            onCheckedChange={(checked) => void writeVoiceDefaults({ notifyOnFinish: checked })}
          />
        </label>
        <p className="text-xs text-muted-foreground">
          任务跑完或需要你输入时弹系统通知提醒你；只在你不是正看着该会话时提醒。
        </p>
      </div>
    </section>
  );
}
