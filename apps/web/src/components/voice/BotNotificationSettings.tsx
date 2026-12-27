import { useQueryClient } from "@tanstack/react-query";
import type { Bot } from "@livingbot/contracts";
import { Button, SectionHeading, Switch } from "@livingbot/ui-web";
import { useId, useMemo, useState, useSyncExternalStore } from "react";
import { useSpaceQueries } from "../../lib/query";
import { useSpaceRpc } from "../../lib/space-rpc";
import {
  clearBotVoiceOverrides,
  readVoiceDefaults,
  resolveBotVoicePreferences,
  subscribeVoiceAssistantPrefs,
  voicePreferencesRevision,
  writeBotVoiceOverrides,
} from "../../lib/voice-assistant-pref";

type NotificationBot = Pick<Bot, "id" | "name"> & Partial<Pick<Bot, "notifyOnFinish">>;

/** This Bot's finish notification. Unless it has its own switch it follows the global default. */
export function BotNotificationSettings({ bot }: { bot: NotificationBot }) {
  const id = useId();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const revision = useSyncExternalStore(subscribeVoiceAssistantPrefs, voicePreferencesRevision);
  const defaults = useMemo(() => readVoiceDefaults(), [revision]);
  const resolved = useMemo(
    () => resolveBotVoicePreferences(bot),
    [bot.id, bot.notifyOnFinish, revision],
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const own = resolved.overridden.notifyOnFinish;

  async function save(action: () => void | Promise<void>) {
    setSaving(true);
    try {
      await action();
      setError("");
    } catch {
      setError("无法保存通知设置，请重试。");
    } finally {
      setSaving(false);
    }
  }

  // Older data lived on the Bot record itself; reset it before the Bot owns the choice so
  // "follow global" cannot fall back to the old field.
  async function clearLegacyChoice() {
    if (bot.notifyOnFinish !== false) return;
    await rpc.bots.update({ botId: bot.id, notifyOnFinish: true });
    await queryClient.invalidateQueries({ queryKey: queries.bots.list.queryKey() });
  }

  function toggle(value: boolean) {
    void save(async () => {
      await clearLegacyChoice();
      await writeBotVoiceOverrides(bot.id, { overrides: { notifyOnFinish: value } });
    });
  }

  function followGlobal() {
    void save(async () => {
      await clearLegacyChoice();
      await clearBotVoiceOverrides(bot.id, ["notifyOnFinish"]);
    });
  }

  return (
    <section className="space-y-4 text-sm" data-testid="bot-notification-settings">
      <SectionHeading>通知 · 此 Bot</SectionHeading>
      <div className="space-y-1.5 rounded-xl bg-muted/50 p-4">
        <label className="flex items-center justify-between gap-3" htmlFor={`${id}-notifyOnFinish`}>
          完成后通知
          <Switch
            id={`${id}-notifyOnFinish`}
            checked={resolved.notifyOnFinish}
            disabled={saving}
            onCheckedChange={toggle}
          />
        </label>
        <div className="flex items-start justify-between gap-2 text-xs text-muted-foreground">
          <p>
            {own
              ? `已单独设置，只对这个 Bot 生效（全局默认${defaults.notifyOnFinish ? "开" : "关"}）。`
              : `跟随全局默认（${defaults.notifyOnFinish ? "开" : "关"}）。`}
            任务跑完或需要你输入时弹系统通知提醒你；只在你不是正看着该会话时提醒。
          </p>
          {own ? (
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={followGlobal}>
              恢复跟随全局
            </Button>
          ) : null}
        </div>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
