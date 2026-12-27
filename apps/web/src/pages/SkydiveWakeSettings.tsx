import { Button, Input, Switch } from "@livingbot/ui-web";
import { useState } from "react";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import {
  errorText,
  skySettingsApi,
  type SkydiveSettingsView,
} from "./skydive-settings-client";

type Props = {
  view: SkydiveSettingsView;
  onView: (next: SkydiveSettingsView) => void;
};

/**
 * Voice wake hand-off for MiniSkydive: while on standby the mic only listens for the wake word
 * on-device; calling it resumes normal listening (optionally with the command in the same breath).
 * When MiniSkydive itself is closed, LivingBot keeps listening for the wake word and opens it.
 */
export function SkydiveWakeSettings({ view, onView }: Props) {
  const [enabled, setEnabled] = useState(view.wake.enabled);
  const [word, setWord] = useState(view.wake.word);
  const [idleTimeout, setIdleTimeout] = useState(String(view.wake.idleTimeoutS));
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const timeoutNumber = Number(idleTimeout);
  const normalizedTimeout =
    Number.isFinite(timeoutNumber) && timeoutNumber > 0
      ? Math.max(5, Math.min(600, Math.round(timeoutNumber)))
      : view.wake.idleTimeoutS;
  const normalizedWord = word.trim() || "Sky";
  const dirty =
    enabled !== view.wake.enabled ||
    (enabled &&
      (normalizedWord !== view.wake.word || normalizedTimeout !== view.wake.idleTimeoutS));

  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await skySettingsApi.update({
        wake: { enabled, word: normalizedWord, idleTimeoutS: normalizedTimeout },
      });
      onView(result);
      setEnabled(result.wake.enabled);
      setWord(result.wake.word);
      setIdleTimeout(String(result.wake.idleTimeoutS));
      setNotice(
        !result.wake.enabled
          ? "已关闭语音唤醒"
          : result.backendAlive
            ? `已保存，正在待机监听「${result.wake.word}」`
            : `已保存，LivingBot 正在后台监听「${result.wake.word}」`,
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsGroup title="语音唤醒">
      <SettingsRow
        label="语音唤醒（叫名字才开始听）"
        description="待机时麦克风只在本机监听唤醒词，不上传云端、不执行任务；没开 Mini Skydive 时由 LivingBot 负责听，叫到唤醒词后自动打开它并切回正常聆听。"
        control={
          <Switch
            id="skydive-wake-enabled"
            checked={enabled}
            disabled={saving}
            onCheckedChange={(checked) => {
              setEnabled(checked);
              setNotice("");
              setError("");
            }}
          />
        }
      />
      {enabled && !view.backendAlive && (
        <p className="pb-3 text-xs text-muted-foreground">
          Mini Skydive 现在没打开：LivingBot 正在后台监听「{view.wake.word}」，说它就会自动打开 Mini
          Skydive 并开始聆听。
        </p>
      )}
      {enabled && view.backendAlive && (
        <p className="pb-3 text-xs text-muted-foreground">
          Mini Skydive 正在待机监听。麦克风指示器会亮：它只在本机离线识别唤醒词，不上传云端。
        </p>
      )}
      {enabled && (
        <>
          <SettingsRow
            label="唤醒词"
            description="留空使用默认的 Sky；也支持「斯凯」「思凯」等叫法。"
            control={
              <Input
                aria-label="Mini Skydive 唤醒词"
                className="w-56"
                value={word}
                maxLength={60}
                disabled={saving}
                onChange={(event) => setWord(event.target.value)}
              />
            }
          />
          <SettingsRow
            label="空闲自动待机"
            description="唤醒后空闲超过这个时间会自动回到待机，范围 5–600 秒。"
            control={
              <>
                <Input
                  aria-label="Mini Skydive 唤醒后空闲秒数"
                  type="number"
                  min={5}
                  max={600}
                  step={5}
                  className="w-24"
                  value={idleTimeout}
                  disabled={saving}
                  onChange={(event) => setIdleTimeout(event.target.value)}
                />
                <span className="text-sm text-muted-foreground">秒</span>
              </>
            }
          />
          <p className="pb-3 text-xs text-muted-foreground">
            也可以一口气说唤醒词和指令（例如「Sky，打开浏览器」）。手动暂停（⌃Space 或 Esc
            两次）仍然会彻底关闭麦克风。
          </p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-3 py-4">
        <Button disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "应用中…" : "保存并应用"}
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
