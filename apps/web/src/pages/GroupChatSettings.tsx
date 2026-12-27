import { Button, NativeSelect, NativeSelectOption, Switch } from "@livingbot/ui-web";
import { useId } from "react";
import { ChatBackgroundSection } from "../components/ChatBackgroundSettings";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import { getGlobalChatAvatarVisible } from "../lib/chat-avatar-preference";
import { getGlobalComposerEnterToSend } from "../lib/composer-enter-to-send-pref";
import { getGlobalConclusionFirstPreference } from "../lib/conclusion-first-preference";
import {
  clearLayerSetting,
  groupBackgroundTarget,
  readGroupSetting,
  useLayeredSettingsRevision,
  writeLayerSetting,
} from "../lib/layered-settings";
import { getGlobalRemoteImagesPreference } from "../lib/remote-images-preference";
import { getGlobalResponseStreamingPreference } from "../lib/response-streaming";
import { getGlobalToolActivityPreference } from "../lib/tool-activity-preference";
import { getGlobalTurnTitleCount, getGlobalTurnTitlesEnabled } from "../lib/turn-rail-preference";

type ChatLayerProps = { spaceId: string };

/**
 * The chat preferences one group of Bots shares. Every row follows the account-wide setting
 * until it is switched here, and can go back to following it at any time.
 */
export function GroupChatSettings({ spaceId, spaceName }: ChatLayerProps & { spaceName?: string }) {
  const id = useId();
  // Re-render whenever any layer changes, so values and "followed" labels stay current.
  useLayeredSettingsRevision();
  const layer = { kind: "group" as const, spaceId };
  const readBool = (key: string, fallback: boolean) =>
    readGroupSetting<boolean>(spaceId, key) ?? fallback;
  const writeBool = (key: string, value: boolean) => writeLayerSetting(layer, key, value);
  const follow = (key: string) => clearLayerSetting(layer, key);

  const rows: Array<{
    key: string;
    label: string;
    description: string;
    value: boolean;
    global: boolean;
    testId: string;
    onChange: (next: boolean) => void;
  }> = [
    {
      key: "composerEnterToSend",
      label: "回车发送",
      description: "关闭后用 ⌘ Enter 发送",
      value: readBool("composerEnterToSend", getGlobalComposerEnterToSend()),
      global: getGlobalComposerEnterToSend(),
      testId: "group-chat-enter-to-send",
      onChange: (next) => writeBool("composerEnterToSend", next),
    },
    {
      key: "conclusionFirst",
      label: "回复先讲结论",
      description: "先给结论，并说明任务是否完成",
      value: readBool("conclusionFirst", getGlobalConclusionFirstPreference()),
      global: getGlobalConclusionFirstPreference(),
      testId: "group-chat-conclusion-first",
      onChange: (next) => writeBool("conclusionFirst", next),
    },
    {
      key: "responseStreaming",
      label: "流式回复",
      description: "回答边生成边显示",
      value: readBool("responseStreaming", getGlobalResponseStreamingPreference() === "on"),
      global: getGlobalResponseStreamingPreference() === "on",
      testId: "group-chat-streaming",
      onChange: (next) => writeBool("responseStreaming", next),
    },
    {
      key: "showToolActivity",
      label: "显示思考与工具活动",
      description: "把工具调用与推理展开在回答上方",
      value: readBool("showToolActivity", getGlobalToolActivityPreference() === "on"),
      global: getGlobalToolActivityPreference() === "on",
      testId: "group-chat-tool-activity",
      onChange: (next) => writeBool("showToolActivity", next),
    },
    {
      key: "loadRemoteImages",
      label: "自动加载网络图片",
      description: "关闭后图片需要手动点击加载",
      value: readBool("loadRemoteImages", getGlobalRemoteImagesPreference() === "on"),
      global: getGlobalRemoteImagesPreference() === "on",
      testId: "group-chat-remote-images",
      onChange: (next) => writeBool("loadRemoteImages", next),
    },
    {
      key: "chatAvatar",
      label: "显示会话区内的头像",
      description: "聊天里显示 Bot 头像",
      value: readBool("chatAvatar", getGlobalChatAvatarVisible()),
      global: getGlobalChatAvatarVisible(),
      testId: "group-chat-avatar",
      onChange: (next) => writeBool("chatAvatar", next),
    },
    {
      key: "showTurnTitles",
      label: "会话小标题",
      description: "在长对话里标出每一轮在聊什么",
      value: readBool("showTurnTitles", getGlobalTurnTitlesEnabled()),
      global: getGlobalTurnTitlesEnabled(),
      testId: "group-chat-turn-titles",
      onChange: (next) => writeBool("showTurnTitles", next),
    },
  ];

  const titlesEnabled = readBool("showTurnTitles", getGlobalTurnTitlesEnabled());
  const globalTitleCount = getGlobalTurnTitleCount();
  const overrideTitleCount = readGroupSetting<number>(spaceId, "turnTitleCount");
  const titleCount =
    typeof overrideTitleCount === "number" ? overrideTitleCount : globalTitleCount;

  return (
    <div className="space-y-8" data-testid="group-chat-settings">
      <p className="px-1 text-[13px] text-muted-foreground">
        这一组 Bot 的聊天偏好。没改的项跟随全局设置；单独改过的项只对这个分组生效。
      </p>
      <SettingsGroup title="聊天">
        {rows.map((row) => {
          const overridden = readGroupSetting<boolean>(spaceId, row.key) !== undefined;
          return (
            <SettingsRow
              key={row.key}
              label={
                <label htmlFor={`${id}-${row.key}`} className="text-[14px] text-foreground">
                  {row.label}
                </label>
              }
              description={
                <span className="flex flex-wrap items-center gap-2">
                  <span>
                    {overridden
                      ? `已单独设置（全局默认${row.global ? "开" : "关"}）`
                      : `跟随全局（${row.global ? "开" : "关"}）`}
                    {row.description ? ` · ${row.description}` : ""}
                  </span>
                  {overridden ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid={`${row.testId}-follow`}
                      onClick={() => follow(row.key)}
                    >
                      恢复跟随全局
                    </Button>
                  ) : null}
                </span>
              }
              control={
                <Switch
                  id={`${id}-${row.key}`}
                  data-testid={row.testId}
                  checked={row.value}
                  onCheckedChange={row.onChange}
                />
              }
            />
          );
        })}
        {titlesEnabled ? (
          <SettingsRow
            label={
              <label
                htmlFor={`${id}-turnTitleCount`}
                className="text-[14px] text-foreground"
              >
                小标题显示条数
              </label>
            }
            description={
              <span className="flex flex-wrap items-center gap-2">
                <span>
                  {overrideTitleCount !== undefined
                    ? `已单独设置（全局默认 ${globalTitleCount}）`
                    : `跟随全局（${globalTitleCount}）`}
                </span>
                {overrideTitleCount !== undefined ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid="group-chat-turn-title-count-follow"
                    onClick={() => follow("turnTitleCount")}
                  >
                    恢复跟随全局
                  </Button>
                ) : null}
              </span>
            }
            control={
              <NativeSelect
                id={`${id}-turnTitleCount`}
                data-testid="group-chat-turn-title-count"
                value={String(titleCount)}
                onChange={(event) =>
                  writeLayerSetting(layer, "turnTitleCount", Number(event.target.value))
                }
              >
                {Array.from({ length: 21 }, (_, index) => index + 5).map((count) => (
                  <NativeSelectOption key={count} value={String(count)}>
                    {count}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            }
          />
        ) : null}
      </SettingsGroup>
      <SettingsGroup title="聊天背景">
        <ChatBackgroundSection
          botId={groupBackgroundTarget(spaceId)}
          botName={spaceName ?? "这个分组"}
          group
        />
      </SettingsGroup>
    </div>
  );
}
