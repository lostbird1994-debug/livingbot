import type { ModelCredential, ThinkingLevel } from "@livingbot/contracts";
import { NativeSelect, NativeSelectOption } from "@livingbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import {
  clearLayerSetting,
  readBotSetting,
  readGroupSetting,
  spaceIdForBot,
  useLayeredSettingsRevision,
  writeLayerSetting,
} from "../lib/layered-settings";
import { thinkingLevelLabel } from "../lib/model-catalog";
import { useSpaceQueries } from "../lib/query";

export type ModelOverride = {
  credentialId: string;
  modelId: string;
  thinkingLevel?: string | null;
};

const FALLBACK_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

function credentialValue(credential: ModelCredential): string {
  return `${credential.id}|${credential.modelId}`;
}

function credentialLabel(credential: ModelCredential): string {
  const base = `${credential.modelId || "（未命名模型）"} · ${credential.label}`;
  return credential.isDefault ? `${base}（全局默认）` : base;
}

function thinkingLabel(credential: ModelCredential | undefined, level: string | null | undefined) {
  if (!credential) return "—";
  if (!credential.reasoning) return "关闭";
  if (!level) return "自动";
  return thinkingLevelLabel(level as ThinkingLevel);
}

function resolveOverride(
  override: ModelOverride,
  credentials: readonly ModelCredential[],
): { credential?: ModelCredential; ref: string } {
  const credential =
    credentials.find(
      (item) => item.id === override.credentialId && item.modelId === override.modelId,
    ) ?? credentials.find((item) => item.id === override.credentialId);
  return { credential, ref: credential?.modelId ?? override.modelId };
}

function ModelSelect({
  id,
  credentials,
  value,
  followLabel,
  disabled,
  onChange,
}: {
  id: string;
  credentials: readonly ModelCredential[];
  value: string;
  followLabel: string;
  disabled?: boolean;
  onChange: (credential: ModelCredential | null, thinkingLevel: string | null | undefined) => void;
}) {
  const selected = credentials.find((item) => credentialValue(item) === value);
  const levels = selected?.thinkingLevels?.length
    ? selected.thinkingLevels
    : FALLBACK_THINKING_LEVELS;
  const thinkingId = `${id}-thinking`;
  const showThinking = Boolean(selected) || value === "__follow__";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect
        id={id}
        className="max-w-64"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "__follow__") {
            onChange(null, undefined);
            return;
          }
          const found = credentials.find((item) => credentialValue(item) === next);
          if (found) {
            onChange(
              found,
              found.reasoning ? (found.thinkingLevel ?? undefined) : undefined,
            );
          }
        }}
      >
        <NativeSelectOption value="__follow__">{followLabel}</NativeSelectOption>
        {credentials.map((credential) => (
          <NativeSelectOption key={credentialValue(credential)} value={credentialValue(credential)}>
            {credentialLabel(credential)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {showThinking ? (
        <NativeSelect
          id={thinkingId}
          aria-label="思考强度"
          className="max-w-36"
          value={selected ? (selected.thinkingLevel ?? "") : ""}
          disabled={disabled || !selected}
          onChange={(event) => {
            if (!selected) return;
            onChange(selected, event.target.value || null);
          }}
        >
          <NativeSelectOption value="">自动</NativeSelectOption>
          {levels.map((level) => (
            <NativeSelectOption key={level} value={level}>
              {level === "off" ? "关闭" : thinkingLevelLabel(level as ThinkingLevel)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : null}
    </div>
  );
}

/** Default model for a group. Bots in the group follow it unless they have their own model. */
export function GroupModelSettings({ spaceId, spaceName }: { spaceId: string; spaceName?: string }) {
  useLayeredSettingsRevision();
  const id = useId();
  const queries = useSpaceQueries();
  const credentialsQuery = useQuery(queries.models.credentials.queryOptions());
  const credentials = credentialsQuery.data ?? [];
  const globalCredential = credentials.find((item) => item.isDefault) ?? credentials[0];
  const layer = { kind: "group" as const, spaceId };
  const override = readGroupSetting<ModelOverride>(spaceId, "model");
  const resolved = override ? resolveOverride(override, credentials) : undefined;
  const value = resolved?.credential ? credentialValue(resolved.credential) : "__follow__";

  return (
    <div className="space-y-4" data-testid="group-model-settings">
      <p className="px-1 text-[13px] text-muted-foreground">
        {spaceName ? `「${spaceName}」分组` : "这个分组"}
        的默认模型。分组里的 Bot 没有单独设置模型时，都用这里的设置；没改就跟随全局。
      </p>
      {credentialsQuery.error ? (
        <p role="alert" className="text-sm text-destructive">
          {credentialsQuery.error.message}
        </p>
      ) : null}
      <SettingsGroup>
        <SettingsRow
          label={
            <label htmlFor={`${id}-model`} className="text-[14px] text-foreground">
              默认模型
            </label>
          }
          description={
            override
              ? `已单独设置，只对这个分组生效。全局默认是 ${globalCredential ? globalCredential.modelId : "未配置"}。`
              : `跟随全局默认${globalCredential ? `（${globalCredential.modelId}）` : ""}。`
          }
          control={
            <ModelSelect
              id={`${id}-model`}
              credentials={credentials}
              value={value}
              followLabel={
                globalCredential
                  ? `跟随全局（${globalCredential.modelId}）`
                  : "跟随全局（尚未配置模型）"
              }
              onChange={(credential, thinkingLevel) => {
                if (!credential) {
                  clearLayerSetting(layer, "model");
                  return;
                }
                writeLayerSetting(layer, "model", {
                  credentialId: credential.id,
                  modelId: credential.modelId,
                  ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
                });
              }}
            />
          }
        />
      </SettingsGroup>
      {!credentialsQuery.isPending && credentials.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">还没有配置模型，请先在全局设置里添加模型。</p>
      ) : null}
      {override ? (
        <p className="px-1 text-[13px] text-muted-foreground">
          当前生效：{resolved?.ref ?? override.modelId} · 思考强度{" "}
          {thinkingLabel(resolved?.credential, override.thinkingLevel ?? resolved?.credential?.thinkingLevel)}
        </p>
      ) : null}
    </div>
  );
}

/** One Bot's model: its own pick, else its group's default, else the global model. */
export function BotModelSettings({
  botId,
  botName,
}: {
  botId: string;
  botName?: string;
}) {
  useLayeredSettingsRevision();
  const id = useId();
  const queries = useSpaceQueries();
  const credentialsQuery = useQuery(queries.models.credentials.queryOptions());
  const credentials = credentialsQuery.data ?? [];
  const globalCredential = credentials.find((item) => item.isDefault) ?? credentials[0];
  const spaceId = spaceIdForBot(botId);
  const groupOverride = spaceId ? readGroupSetting<ModelOverride>(spaceId, "model") : undefined;
  const botOverride = readBotSetting<ModelOverride>(botId, "model");
  const layer = { kind: "bot" as const, botId };
  const grouped = groupOverride ? resolveOverride(groupOverride, credentials) : undefined;
  const effective = botOverride ? resolveOverride(botOverride, credentials) : grouped;
  const value =
    botOverride && effective?.credential
      ? credentialValue(effective.credential)
      : "__follow__";
  const followLabel = groupOverride
    ? `跟随分组（${grouped?.ref ?? groupOverride.modelId}）`
    : globalCredential
      ? `跟随全局（${globalCredential.modelId}）`
      : "跟随全局";
  const source = botOverride
    ? "已单独设置，只对这个 Bot 生效。"
    : groupOverride
      ? `跟随分组默认（${grouped?.ref ?? groupOverride.modelId}）。`
      : `跟随全局默认${globalCredential ? `（${globalCredential.modelId}）` : ""}。`;

  return (
    <div className="space-y-4" data-testid="bot-model-settings">
      <p className="px-1 text-[13px] text-muted-foreground">
        这个 Bot 使用的模型与思考强度。Bot 自己没设置时跟随所在分组，分组也没设置时跟随全局。
      </p>
      {credentialsQuery.error ? (
        <p role="alert" className="text-sm text-destructive">
          {credentialsQuery.error.message}
        </p>
      ) : null}
      <SettingsGroup>
        <SettingsRow
          label={
            <label htmlFor={`${id}-model`} className="text-[14px] text-foreground">
              模型
            </label>
          }
          description={source}
          control={
            <ModelSelect
              id={`${id}-model`}
              credentials={credentials}
              value={value}
              followLabel={followLabel}
              onChange={(credential, thinkingLevel) => {
                if (!credential) {
                  clearLayerSetting(layer, "model");
                  return;
                }
                writeLayerSetting(layer, "model", {
                  credentialId: credential.id,
                  modelId: credential.modelId,
                  ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
                });
              }}
            />
          }
        />
        <SettingsRow
          label={<span className="text-[14px] text-foreground">思考强度</span>}
          description={
            botOverride
              ? thinkingLabel(effective?.credential, botOverride.thinkingLevel ?? effective?.credential?.thinkingLevel)
              : groupOverride
                ? thinkingLabel(grouped?.credential, groupOverride.thinkingLevel ?? grouped?.credential?.thinkingLevel)
                : thinkingLabel(globalCredential, globalCredential?.thinkingLevel)
          }
          control={
            <span className="text-sm text-muted-foreground">
              {botOverride ? "由这个 Bot 单独设置" : groupOverride ? "跟随分组设置" : "跟随全局设置"}
            </span>
          }
        />
      </SettingsGroup>
      {!credentialsQuery.isPending && credentials.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">还没有配置模型，请先在全局设置里添加模型。</p>
      ) : null}
      {botOverride ? (
        <p className="px-1 text-[12.5px] text-muted-foreground">
          {botName ? `${botName}：` : ""}当前生效 {effective?.ref ?? botOverride.modelId} · 思考强度{" "}
          {thinkingLabel(effective?.credential, botOverride.thinkingLevel ?? effective?.credential?.thinkingLevel)}
        </p>
      ) : null}
    </div>
  );
}
