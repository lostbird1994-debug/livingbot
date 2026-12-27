import { useQueryClient } from "@tanstack/react-query";
import { localConnected } from "../../lib/local-workbench";
import { useSpaceQueries } from "../../lib/query";
import { useSpaceRpc } from "../../lib/space-rpc";
import type { Bot } from "@livingbot/contracts";
import { Button, Input, SectionHeading, Switch } from "@livingbot/ui-web";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import type { VoiceToggleKey } from "../../lib/voice-assistant-pref";
import {
  clearBotVoiceOverrides,
  readGroupVoiceOverrides,
  readVoiceDefaults,
  resolveBotVoicePreferences,
  subscribeVoiceAssistantPrefs,
  voicePreferencesRevision,
  writeBotVoiceOverrides,
} from "../../lib/voice-assistant-pref";
import { spaceIdForBot } from "../../lib/layered-settings";
import { defaultWakeName } from "../../lib/wake-word";

type VoiceBot = Pick<Bot, "id" | "name"> &
  Partial<Pick<Bot, "notifyOnFinish" | "autoSpeak">>;

export function BotVoiceSettings({ bot }: { bot: VoiceBot }) {
  const id = useId();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const revision = useSyncExternalStore(subscribeVoiceAssistantPrefs, voicePreferencesRevision);
  const defaults = useMemo(() => readVoiceDefaults(), [revision]);
  const group = useMemo(
    () => readGroupVoiceOverrides(spaceIdForBot(bot.id)),
    [revision, bot.id],
  );
  const inherited = (key: VoiceToggleKey) => group[key] ?? defaults[key];
  const inheritedFrom = (key: VoiceToggleKey) =>
    group[key] !== undefined ? "跟随分组" : "跟随全局默认";
  const resolved = useMemo(
    () => resolveBotVoicePreferences(bot),
    [bot.id, bot.notifyOnFinish, bot.autoSpeak, revision],
  );
  const [aliases, setAliases] = useState(resolved.aliases.join("、"));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savedAliases = resolved.aliases.join("、");
  useEffect(() => {
    setAliases(savedAliases);
    setError("");
  }, [bot.id, savedAliases]);

  async function save(action: () => void | Promise<void>) {
    setSaving(true);
    try {
      await action();
      setError("");
    } catch {
      setError("无法保存语音设置，请重试。");
    } finally {
      setSaving(false);
    }
  }

  // Older data lived on the Bot record itself; once this Bot owns the choice in its device
  // preferences, reset the legacy field so "follow global" cannot fall back to it.
  async function clearLegacyChoice(key: VoiceToggleKey) {
    let updated = false;
    if (key === "notifyOnFinish" && bot.notifyOnFinish === false) {
      await rpc.bots.update({ botId: bot.id, notifyOnFinish: true });
      updated = true;
    }
    if (key === "autoSpeak" && bot.autoSpeak === true) {
      await rpc.bots.update({ botId: bot.id, autoSpeak: false });
      updated = true;
    }
    if (updated) {
      await queryClient.invalidateQueries({ queryKey: queries.bots.list.queryKey() });
    }
  }

  function toggle(key: VoiceToggleKey, value: boolean) {
    void save(async () => {
      await clearLegacyChoice(key);
      await writeBotVoiceOverrides(bot.id, { overrides: { [key]: value } });
    });
  }

  function followGlobal(key: VoiceToggleKey) {
    void save(async () => {
      await clearLegacyChoice(key);
      await clearBotVoiceOverrides(bot.id, [key]);
    });
  }

  function toggleRow(key: VoiceToggleKey, label: string, description: string) {
    const on = resolved[key];
    const own = resolved.overridden[key];
    return (
      <div className="space-y-1.5">
        <label className="flex items-center justify-between gap-3 text-sm" htmlFor={`${id}-${key}`}>
          {label}
          <Switch
            id={`${id}-${key}`}
            checked={on}
            disabled={saving}
            onCheckedChange={(checked) => toggle(key, checked)}
          />
        </label>
        <div className="flex items-start justify-between gap-2 text-xs text-muted-foreground">
          <p>
            {own
              ? `已单独设置，只对这个 Bot 生效（${inheritedFrom(key)}${inherited(key) ? "开" : "关"}）。${description}`
              : `${inheritedFrom(key)}（${inherited(key) ? "开" : "关"}）。${description}`}
          </p>
          {own ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => followGlobal(key)}
            >
              {group[key] !== undefined ? "恢复跟随分组" : "恢复跟随全局"}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <section className="mt-6 space-y-4" data-testid="bot-voice-settings">
      <div className="space-y-3">
        <SectionHeading variant="label">通知 · 此 Bot</SectionHeading>
        <div className="space-y-4 rounded-xl bg-muted/50 p-4">
          {toggleRow("notifyOnFinish", "完成后通知", "任务跑完或需要你输入时弹系统通知提醒你。")}
        </div>
      </div>
      <div className="space-y-3">
        <SectionHeading variant="label">语音 · 此设备</SectionHeading>
        <div className="space-y-4 rounded-xl bg-muted/50 p-4">
          {toggleRow("wakeEnabled", "允许语音唤醒", "喊这个 Bot 的名字就能直接和它通话。")}
          {resolved.wakeEnabled ? (
            <div className="space-y-2">
              <label className="text-xs text-muted-foreground" htmlFor={`${id}-aliases`}>
                唤醒别名
              </label>
              <Input
                id={`${id}-aliases`}
                value={aliases}
                maxLength={200}
                disabled={saving}
                placeholder={defaultWakeName(bot.name)}
                onChange={(event) => setAliases(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                默认可喊“{defaultWakeName(bot.name)}”；多个别名用顿号或逗号分隔。
              </p>
              {aliases !== resolved.aliases.join("、") ? (
                <Button
                  size="sm"
                  disabled={saving}
                  onClick={() => {
                    const names = [
                      ...new Set(
                        aliases
                          .split(/[、,，;\n；]/u)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      ),
                    ];
                    if (names.some((name) => [...name].length < 2)) {
                      setError("唤醒别名至少需要两个字或字母。");
                      return;
                    }
                    void save(() => writeBotVoiceOverrides(bot.id, { aliases: names }));
                  }}
                >
                  保存别名
                </Button>
              ) : null}
            </div>
          ) : null}
          {toggleRow(
            "notifyEnabled",
            "语音通知",
            "新回复总结成一句话播报出来；当前正在看的会话不播报。",
          )}
          {resolved.notifyEnabled ? (
            <p className="text-xs text-muted-foreground">
              {localConnected()
                ? "当前正在看的会话不播报。"
                : "AI 将新回复总结为 20 字内通知，当前正在看的会话不播报。"}
            </p>
          ) : null}
        </div>
      </div>
      <div className="space-y-3">
        <SectionHeading variant="label">朗读 · 此 Bot</SectionHeading>
        <div className="space-y-4 rounded-xl bg-muted/50 p-4">
          {toggleRow("autoSpeak", "朗读回复", "这个 Bot 的回复自动读出来（音色在下方单独选）。")}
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
