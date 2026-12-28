import { Trans, useLingui } from "@lingui/react/macro";
import type { UsageSummary } from "@livingbot/contracts";
import {
  webDaiTokens,
  webDarkTokens,
  webIndigoTokens,
  webLightTokens,
  webMalachiteTokens,
  webPorcelainTokens,
} from "@livingbot/ui-tokens";
import {
  Button,
  Field,
  FieldLabel,
  Input,
  Label,
  NativeSelect,
  NativeSelectOption,
  OptionSelect,
  Switch,
  ToggleGroup,
  ToggleGroupItem,
} from "@livingbot/ui-web";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@livingbot/ui-web/components/ui/table";
import type { RefObject } from "react";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import { ChatBackgroundSection } from "../components/ChatBackgroundSettings";
import { ComputerDeviceSettings } from "../components/ComputerDeviceSettings";
import { ComputersUnavailableHint } from "../components/ComputersUnavailableHint";
import { DesktopUpdateSection } from "../components/DesktopUpdates";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import { TrustedLinkSitesSettings } from "../components/TrustedLinkSitesSettings";
import type { BotsSidebarDensity } from "../lib/bots-sidebar-density-pref";
import {
  getBotsSidebarDensity,
  setBotsSidebarDensity,
  subscribeBotsSidebarDensity,
} from "../lib/bots-sidebar-density-pref";
import { getChatAvatarVisible, setChatAvatarVisible } from "../lib/chat-avatar-preference";
import { GLOBAL_CHAT_BACKGROUND_ID } from "../lib/chat-background";
import type { AppTextSize, ChatWidth } from "../lib/reading-prefs";
import {
  getAppTextSize,
  getChatWidth,
  setAppTextSize,
  setChatWidth,
  subscribeReadingPrefs,
} from "../lib/reading-prefs";
import { setTurnTitleCount, setTurnTitlesEnabled, useTurnRailPreference } from "../lib/turn-rail-preference";
import {
  setConclusionFirstPreference,
  useConclusionFirstPreference,
} from "../lib/conclusion-first-preference";
import {
  getComposerEnterToSend,
  setComposerEnterToSend,
  subscribeComposerEnterToSend,
} from "../lib/composer-enter-to-send-pref";
import { getActiveUiLocale, setUiLocale } from "../lib/i18n";
import { localTimezone, sameTimeZone, timezoneOptions } from "../lib/local-timezone";
import {
  getRemoteImagesPreference,
  setRemoteImagesPreference,
} from "../lib/remote-images-preference";
import {
  getResponseStreamingPreference,
  setResponseStreamingPreference,
} from "../lib/response-streaming";
import {
  getToolActivityPreference,
  setToolActivityPreference,
} from "../lib/tool-activity-preference";
import type { AppearancePreference } from "../lib/ui-appearance";
import { getUiAppearancePreference, setUiAppearance } from "../lib/ui-appearance";
import type { UiLocale } from "../lib/ui-locale";
import { UI_LOCALE_LABELS, UI_LOCALES } from "../lib/ui-locale";

export type SettingsGeneralProps = {
  email?: string | null;
  name: string;
  onNameSaved?: () => Promise<void>;
  /** The user's saved IANA timezone, or null before one is set. */
  timezone?: string | null;
  onTimezoneChange?: (timezone: string) => Promise<void>;
  onAccountImported?: () => Promise<void>;
  onImportAgent?: () => void;
};

export function GeneralSettingsPanels({
  email,
  name,
  onNameSaved,
  timezone = null,
  onTimezoneChange,
  onAccountImported,
  onImportAgent,
  section,
}: SettingsGeneralProps & { section?: "appearance" | "chat" | "regional" }) {
  const { t } = useLingui();
  const [locale, setLocale] = useState<UiLocale>(() => getActiveUiLocale());
  const localeRequestRef = useRef(0);
  const [appearance, setAppearance] = useState<AppearancePreference>(() =>
    getUiAppearancePreference(),
  );
  const sidebarDensity = useSyncExternalStore(
    subscribeBotsSidebarDensity,
    getBotsSidebarDensity,
    () => "comfortable",
  );
  const sidebarDensityLabelId = useId();
  const textSize = useSyncExternalStore(subscribeReadingPrefs, getAppTextSize, () => "default");
  const chatWidth = useSyncExternalStore(subscribeReadingPrefs, getChatWidth, () => "default");
  const textSizeLabelId = useId();
  const chatWidthLabelId = useId();
  const [streamReplies, setStreamReplies] = useState(
    () => getResponseStreamingPreference() === "on",
  );
  const streamRepliesId = useId();
  const [showToolActivity, setShowToolActivity] = useState(
    () => getToolActivityPreference() === "on",
  );
  const showToolActivityId = useId();
  const enterToSend = useSyncExternalStore(
    subscribeComposerEnterToSend,
    getComposerEnterToSend,
    () => false,
  );
  const enterToSendId = useId();
  const [loadRemoteImages, setLoadRemoteImages] = useState(
    () => getRemoteImagesPreference() === "on",
  );
  const loadRemoteImagesId = useId();
  const [chatAvatar, setChatAvatar] = useState(() => getChatAvatarVisible());
  const chatAvatarId = useId();
  const turnRail = useTurnRailPreference();
  const conclusionFirst = useConclusionFirstPreference();
  const conclusionFirstId = useId();
  const turnTitlesId = useId();
  const turnTitleCountId = useId();
  const timezoneId = useId();
  const [timezonePending, setTimezonePending] = useState(false);
  const [timezoneError, setTimezoneError] = useState<string | null>(null);
  const deviceTimezone = localTimezone();

  function chooseLocale(next: UiLocale) {
    if (next === locale) return;
    const requestId = ++localeRequestRef.current;
    setLocale(next);
    void setUiLocale(next).then((activated) => {
      if (requestId !== localeRequestRef.current) return;
      setLocale(activated);
    });
  }

  async function chooseTimezone(next: string) {
    if (!onTimezoneChange || timezonePending || next === timezone) return;
    setTimezonePending(true);
    setTimezoneError(null);
    try {
      await onTimezoneChange(next);
    } catch {
      setTimezoneError(t`Couldn't update your timezone`);
    } finally {
      setTimezonePending(false);
    }
  }

  return (
    <div className="settings-overview">
      {section !== "chat" && (
        <SettingsGroup title={section ? undefined : <Trans>Preferences</Trans>}>
          {section !== "regional" && (
            <>
              <SettingsRow label={section === "appearance" ? "主题" : <Trans>Appearance</Trans>}>
                <div>
                  <AppearancePicker
                    value={appearance}
                    onChange={(next) => {
                      setAppearance(next);
                      setUiAppearance(next);
                    }}
                  />
                </div>
              </SettingsRow>
              <SettingsRow
                label={
                  <span id={sidebarDensityLabelId}>
                    <Trans>Sidebar density</Trans>
                  </span>
                }
                control={
                  <ToggleGroup
                    aria-labelledby={sidebarDensityLabelId}
                    data-testid="bots-sidebar-density-select"
                    value={[sidebarDensity]}
                    onValueChange={([next]) => {
                      if (next) setBotsSidebarDensity(next as BotsSidebarDensity);
                    }}
                    spacing={1}
                    className="grid min-w-0 grid-cols-2 rounded-lg bg-muted p-1"
                  >
                    <ToggleGroupItem
                      value="comfortable"
                      data-testid="bots-sidebar-density-comfortable"
                      className="text-[13px] aria-pressed:bg-background aria-pressed:shadow-sm"
                    >
                      <Trans>Comfortable</Trans>
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="compact"
                      data-testid="bots-sidebar-density-compact"
                      className="text-[13px] aria-pressed:bg-background aria-pressed:shadow-sm"
                    >
                      <Trans>Compact</Trans>
                    </ToggleGroupItem>
                  </ToggleGroup>
                }
              />
              <SettingsRow
                label={
                  <span id={textSizeLabelId}>字体大小</span>
                }
                control={
                  <ToggleGroup
                    aria-labelledby={textSizeLabelId}
                    data-testid="app-text-size-select"
                    value={[textSize]}
                    onValueChange={([next]) => {
                      if (next) setAppTextSize(next as AppTextSize);
                    }}
                    spacing={1}
                    className="grid min-w-0 grid-cols-4 rounded-lg bg-muted p-1"
                  >
                    {(
                      [
                        ["small", "小"],
                        ["default", "默认"],
                        ["large", "大"],
                        ["largest", "特大"],
                      ] as const
                    ).map(([value, label]) => (
                      <ToggleGroupItem
                        key={value}
                        value={value}
                        data-testid={`app-text-size-${value}`}
                        className="text-[13px] aria-pressed:bg-background aria-pressed:shadow-sm"
                      >
                        {label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                }
              />
              <SettingsRow
                label={
                  <span id={chatWidthLabelId}>正文宽度</span>
                }
                control={
                  <ToggleGroup
                    aria-labelledby={chatWidthLabelId}
                    data-testid="chat-width-select"
                    value={[chatWidth]}
                    onValueChange={([next]) => {
                      if (next) setChatWidth(next as ChatWidth);
                    }}
                    spacing={1}
                    className="grid min-w-0 grid-cols-3 rounded-lg bg-muted p-1"
                  >
                    {(
                      [
                        ["narrow", "窄"],
                        ["default", "默认"],
                        ["wide", "宽"],
                      ] as const
                    ).map(([value, label]) => (
                      <ToggleGroupItem
                        key={value}
                        value={value}
                        data-testid={`chat-width-${value}`}
                        className="text-[13px] aria-pressed:bg-background aria-pressed:shadow-sm"
                      >
                        {label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                }
              />
            </>
          )}
          {section !== "appearance" && (
            <>
              <SettingsRow
                label={<Trans>Language</Trans>}
                control={<UiLocalePicker value={locale} onChange={chooseLocale} />}
              />
              {onTimezoneChange ? (
                <div data-testid="timezone-settings">
                  <SettingsRow
                    label={
                      <span id={timezoneId}>
                        <Trans>Timezone</Trans>
                      </span>
                    }
                    control={
                      <NativeSelect
                        aria-labelledby={timezoneId}
                        data-testid="timezone-select"
                        value={timezone ?? deviceTimezone}
                        disabled={timezonePending}
                        onChange={(event) => void chooseTimezone(event.target.value)}
                        className="w-56 max-w-full"
                      >
                        {timezoneOptions(timezone ?? deviceTimezone).map((zone) => (
                          <NativeSelectOption key={zone} value={zone}>
                            {zone.replaceAll("_", " ")}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    }
                  >
                    {!timezone || !sameTimeZone(timezone, deviceTimezone) ? (
                      <div className="mt-2 flex justify-end">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-auto max-w-full py-1.5 text-left whitespace-normal"
                          disabled={timezonePending}
                          data-testid="timezone-use-device"
                          onClick={() => void chooseTimezone(deviceTimezone)}
                        >
                          <Trans comment="Switches the saved timezone to this device's, e.g. 'Use Pacific/Auckland'">
                            Use {deviceTimezone.replaceAll("_", " ")}
                          </Trans>
                        </Button>
                      </div>
                    ) : null}
                    {timezoneError ? (
                      <p role="alert" className="mt-2 text-right text-[12.5px] text-destructive">
                        {timezoneError}
                      </p>
                    ) : null}
                  </SettingsRow>
                </div>
              ) : null}
            </>
          )}
        </SettingsGroup>
      )}

      {(!section || section === "chat") && (
        <>
          <SettingsGroup title="聊天背景">
            <ChatBackgroundSection
              botId={GLOBAL_CHAT_BACKGROUND_ID}
              botName="全部会话"
              global
            />
          </SettingsGroup>
          <SettingsGroup title={section ? undefined : <Trans>Chat</Trans>}>
            <SettingsRow
              label={
                <Label htmlFor={enterToSendId} className="text-[14px] text-foreground">
                  <Trans>Send with Enter</Trans>
                </Label>
              }
              description="关闭后用 ⌘ Enter 发送"
              control={
                <Switch
                  id={enterToSendId}
                  data-testid="composer-enter-to-send-toggle"
                  checked={enterToSend}
                  onCheckedChange={(checked) => setComposerEnterToSend(checked)}
                />
              }
            />
          </SettingsGroup>
          <SettingsGroup title="回答展示">
            <SettingsRow
              label={<Label htmlFor={conclusionFirstId} className="text-[14px] text-foreground">回复先讲结论</Label>}
              description="先给结论，并说明任务是否完成"
              control={
                <Switch
                  id={conclusionFirstId}
                  data-testid="conclusion-first-toggle"
                  checked={conclusionFirst}
                  onCheckedChange={setConclusionFirstPreference}
                />
              }
            />
            <SettingsRow
              label={
                <Label htmlFor={streamRepliesId} className="text-[14px] text-foreground">
                  <Trans>Stream replies</Trans>
                </Label>
              }
              description="回答边生成边显示"
              control={
                <Switch
                  id={streamRepliesId}
                  data-testid="response-streaming-toggle"
                  checked={streamReplies}
                  onCheckedChange={(checked) => {
                    setStreamReplies(checked);
                    setResponseStreamingPreference(checked ? "on" : "off");
                  }}
                />
              }
            />
            <SettingsRow
              label={
                <Label htmlFor={showToolActivityId} className="text-[14px] text-foreground">
                  <Trans>Show thinking and tool activity</Trans>
                </Label>
              }
              description="把工具调用与推理展开在回答上方"
              control={
                <Switch
                  id={showToolActivityId}
                  data-testid="tool-activity-toggle"
                  checked={showToolActivity}
                  onCheckedChange={(checked) => {
                    setShowToolActivity(checked);
                    setToolActivityPreference(checked ? "on" : "off");
                  }}
                />
              }
            />
            <SettingsRow
              label={
                <Label htmlFor={loadRemoteImagesId} className="text-[14px] text-foreground">
                  <Trans>Load web images automatically</Trans>
                </Label>
              }
              description="关闭后图片需要手动点击加载"
              control={
                <Switch
                  id={loadRemoteImagesId}
                  data-testid="remote-images-toggle"
                  checked={loadRemoteImages}
                  onCheckedChange={(checked) => {
                    setLoadRemoteImages(checked);
                    setRemoteImagesPreference(checked ? "on" : "off");
                  }}
                />
              }
            />
            <SettingsRow
              label={
                <Label htmlFor={chatAvatarId} className="text-[14px] text-foreground">
                  显示会话区内的头像
                </Label>
              }
              control={
                <Switch
                  id={chatAvatarId}
                  data-testid="chat-avatar-toggle"
                  checked={chatAvatar}
                  onCheckedChange={(checked) => {
                    setChatAvatar(checked);
                    setChatAvatarVisible(checked);
                  }}
                />
              }
            />
          </SettingsGroup>
          <SettingsGroup title="会话标题">
            <SettingsRow
              label={<Label htmlFor={turnTitlesId} className="text-[14px] text-foreground">会话小标题</Label>}
              description="在长对话里标出每一轮在聊什么"
              control={<Switch id={turnTitlesId} data-testid="turn-titles-toggle" checked={turnRail.enabled} onCheckedChange={setTurnTitlesEnabled} />}
            />
            {turnRail.enabled && (
              <SettingsRow
                label={<Label htmlFor={turnTitleCountId} className="text-[14px] text-foreground">小标题显示条数</Label>}
                control={
                  <NativeSelect id={turnTitleCountId} data-testid="turn-title-count" value={String(turnRail.count)} onChange={(event) => setTurnTitleCount(Number(event.target.value))}>
                    {Array.from({ length: 21 }, (_, index) => index + 5).map((count) => (
                      <NativeSelectOption key={count} value={String(count)}>{count}</NativeSelectOption>
                    ))}
                  </NativeSelect>
                }
              />
            )}
          </SettingsGroup>
        </>
      )}

      {(!section || section === "chat") && <TrustedLinkSitesSettings />}
      {!section && <ComputerDeviceSettings />}

    </div>
  );
}

export function UsageSettingsPanel({
  usage,
  panelRef,
}: {
  usage?: UsageSummary | null;
  panelRef?: RefObject<HTMLDivElement | null>;
}) {
  const { t, i18n } = useLingui();
  const count = new Intl.NumberFormat(i18n.locale);
  const usd = new Intl.NumberFormat(i18n.locale, {
    style: "currency",
    currency: "USD",
  });
  const number = (value: number | null | undefined) => (value == null ? "—" : count.format(value));
  const cost = (value: number | null | undefined) =>
    value == null ? "—" : value > 0 && value < 0.01 ? `<${usd.format(0.01)}` : usd.format(value);
  const models = usage?.models ?? [];
  return (
    <div ref={panelRef} tabIndex={-1} data-testid="usage-settings" className="outline-none">
      {usage ? (
        <dl className="grid grid-cols-3 gap-3">
          {[
            { label: t`Runs`, value: number(usage.runs) },
            { label: t`Tokens`, value: number(usage.totalTokens) },
            { label: t`Cost`, value: cost(usage.costUsd) },
          ].map((stat) => (
            <div key={stat.label} className="rounded-xl border border-border px-4 py-3">
              <dt className="text-[12.5px] text-muted-foreground">{stat.label}</dt>
              <dd className="mt-1 text-[18px] font-medium tabular-nums text-foreground">
                {stat.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {models.length > 0 ? (
        <div className="mt-4 rounded-xl border border-border px-2">
          <Table className="text-[13.5px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground">
                  <Trans>Model</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Calls</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Input</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Output</Trans>
                </TableHead>
                <TableHead className="text-right text-muted-foreground">
                  <Trans>Cost</Trans>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {models.map((row) => (
                <TableRow key={`${row.provider}:${row.model}`} className="hover:bg-transparent">
                  <TableCell>
                    <div className="text-foreground">{row.model}</div>
                    <div className="text-[12px] text-muted-foreground">{row.provider}</div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {number(row.modelCalls)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {number(row.inputTokens)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {number(row.outputTokens)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{cost(row.costUsd)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </div>
  );
}

export function ComputerSettingsPanel({
  sandboxProvider,
  onSandboxProviderChange,
  onRecoveryDismissed,
}: {
  sandboxProvider?: string | null;
  onSandboxProviderChange?: (sandboxProvider: string) => void;
  onRecoveryDismissed?: () => void;
}) {
  return (
    <div
      data-testid="computers-setup-settings"
      className="rounded-xl border border-border px-4 py-4"
    >
      <h3 className="text-heading3 font-medium text-foreground">
        <Trans>Computers</Trans>
      </h3>
      <ComputersUnavailableHint
        className="mt-3 text-[13px] leading-relaxed text-muted-foreground"
        sandboxProvider={sandboxProvider}
        onRecovered={onSandboxProviderChange}
        onRecoveryDismissed={onRecoveryDismissed}
      />
    </div>
  );
}

export function UpdatesSettingsPanel() {
  return (
    <div className="space-y-5">
      <DesktopUpdateSection />
    </div>
  );
}

function AppearancePicker({
  value,
  onChange,
}: {
  value: AppearancePreference;
  onChange: (next: AppearancePreference) => void;
}) {
  const { t } = useLingui();
  // The swatch is each theme's action colour, so the chip reads as that palette
  // before you switch to it. System is split, since it follows the OS.
  const options: { value: AppearancePreference; label: string; swatch: string }[] = [
    {
      value: "system",
      label: t`System`,
      swatch: "linear-gradient(90deg, #FFFFFF 0 50%, #161616 50% 100%)",
    },
    { value: "light", label: t`Light`, swatch: webLightTokens.primary },
    { value: "dark", label: t`Dark`, swatch: webDarkTokens.primary },
    { value: "porcelain", label: t`Porcelain`, swatch: webPorcelainTokens.primary },
    { value: "indigo", label: t`Indigo`, swatch: webIndigoTokens.primary },
    { value: "malachite", label: t`Malachite`, swatch: webMalachiteTokens.primary },
    { value: "dai", label: t`Dai`, swatch: webDaiTokens.primary },
  ];

  return (
    <div data-testid="ui-appearance-select" className="flex flex-wrap justify-start gap-2">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-testid={`ui-appearance-${option.value}`}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground aria-pressed:border-primary aria-pressed:text-foreground"
        >
          <span
            aria-hidden="true"
            className="size-3 shrink-0 rounded-full border border-border"
            style={{ background: option.swatch }}
          />
          {option.label}
        </button>
      ))}
    </div>
  );
}

function UiLocalePicker({
  value,
  onChange,
}: {
  value: UiLocale;
  onChange: (locale: UiLocale) => void;
}) {
  const { t } = useLingui();
  return (
    <OptionSelect
      className="w-56 max-w-full"
      data-testid="ui-locale-select"
      aria-label={t`Language`}
      options={UI_LOCALES.map((code) => ({
        value: code,
        label: UI_LOCALE_LABELS[code],
      }))}
      value={value}
      onValueChange={onChange}
    />
  );
}
