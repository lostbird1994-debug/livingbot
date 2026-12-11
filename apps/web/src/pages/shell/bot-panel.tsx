import { Trans, useLingui } from "@lingui/react/macro";
import type {
  AgentSkillCatalogEntry,
  Bot,
  BotAvatarSet,
  ComputerMode,
  ModelCatalogEntry,
  ThinkingLevel,
} from "@livingbot/contracts";
import {
  BOT_COMPUTER_MODES,
  BOT_DESCRIPTION_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  BUILTIN_TOOL_NAMES,
  isBuiltinToolName,
  resolveBotAvatarSet,
} from "@livingbot/contracts";
import {
  chatModelChoices,
  connectedModelChoices,
  credentialForModel,
  modelOptionKey,
  parseModelOptionKey,
  resolveSelectableModelId,
} from "@livingbot/core";
import {
  Button,
  Disclosure,
  Input,
  NativeSelect,
  NativeSelectOption,
  SectionHeading,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Toggle,
} from "@livingbot/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Download, Settings, X } from "lucide-react";
import type { ReactNode } from "react";
import { Suspense, useEffect, useId, useRef, useState } from "react";
import { ChatBackgroundSection } from "../../components/ChatBackgroundSettings";
import { ErrorBoundary, SectionLoadFailed } from "../../components/ErrorBoundary";
import { InheritanceBadge } from "../../components/InheritanceBadge";
import { InstructionSettings } from "../../components/InstructionSettings";
import { BotVoiceSettings } from "../../components/voice/BotVoiceSettings";
import { botProfilePatch } from "../../lib/bot-profile-patch";
import { localConnected } from "../../lib/local-workbench";
import { thinkingLevelLabel } from "../../lib/model-catalog";
import { lazyComponent } from "../../lib/preload-recovery";
import { useSpaceQueries } from "../../lib/query";
import { errorText } from "../../lib/user-error";
import { AvatarStudioPopover } from "./avatar-studio-popover";
import { BiliWhaleSection } from "./bili-whale-panel";
import { ChatModelPicker } from "./chat-model-picker";
import { panelBar } from "./panel-bar";
import { ExclusiveSkills } from "./skill-document";

const ScratchpadSection = lazyComponent(() =>
  import("../ScratchpadSection").then((module) => module.ScratchpadSection),
);

const LoadedContextPanel = lazyComponent(() =>
  import("../LoadedContextPanel").then((module) => module.LoadedContextPanel),
);

const rowLabelClass = "text-sm text-foreground";

/** The advanced fields one Save sends, in the order their saved snapshot keeps them. */
function advancedValues(bot: Bot) {
  return [
    bot.modelProvider && bot.modelId ? modelOptionKey(bot.modelProvider, bot.modelId) : "",
    bot.thinkingLevel ?? "",
    bot.computerMode,
    bot.memoryScope,
    bot.autoSpeak,
    bot.voiceId ?? "",
  ] as const;
}

export function ComputerModePicker({
  value,
  onChange,
  disabled = false,
}: {
  value: ComputerMode;
  onChange: (value: ComputerMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
      {BOT_COMPUTER_MODES.map((mode) => (
        <Toggle
          key={mode}
          disabled={disabled}
          pressed={value === mode}
          onPressedChange={(pressed) => {
            if (pressed) onChange(mode);
          }}
          className="capitalize text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
        >
          {mode === "team" ? <Trans>Team</Trans> : <Trans>Private</Trans>}
        </Toggle>
      ))}
    </div>
  );
}

export type BotPanelTab = "computer" | "routines" | "loaded" | "skills" | "settings" | "whale";

/** The sections the Bot settings dialog shows one at a time. */
export type BotSettingsPage = "role" | "model" | "voice" | "memory" | "tools";

/** A bot's profile above its Computer, Routines and Advanced tabs. */
export function BotSettings({
  bot,
  spaceName,
  tab = "settings",
  onTabChange,
  computer,
  routines,
  memoryProviderConfigured,
  onSave,
  onExport,
  onClear,
  focusModel = 0,
  onOpenConnections,
  onClose,
  page,
  onOpenSettings,
  showTabs = true,
}: {
  bot: Bot;
  spaceName?: string;
  tab?: BotPanelTab;
  onTabChange?: (tab: BotPanelTab) => void;
  computer?: ReactNode;
  routines?: ReactNode;
  focusModel?: number;
  onOpenConnections?: () => void;
  onClose?: () => void;
  /** Shows this one section alone, without the tabs, for the Bot settings dialog. */
  page?: BotSettingsPage;
  /** Puts the dialog one click away at the top of Advanced. */
  onOpenSettings?: () => void;
  /** False when the panel's own tab strip already names this section. */
  showTabs?: boolean;
  /** Unused: the skill sections read and save the shared cached skill list. */
  onSkillsChange?: (skills: AgentSkillCatalogEntry[]) => void;
  memoryProviderConfigured: boolean;
  onSave: (patch: {
    name?: string;
    description?: string;
    instructions?: string;
    color?: string;
    avatarSet?: BotAvatarSet;
    notifyOnFinish?: boolean;
    computerMode?: ComputerMode;
    memoryScope?: "isolated" | "shared" | null;
    autoSpeak?: boolean;
    fleetManagement?: boolean;
    crossSpaceCommunication?: boolean;
    voiceId?: string | null;
    modelProvider?: string | null;
    modelId?: string | null;
    thinkingLevel?: ThinkingLevel | null;
    disabledBuiltinTools?: string[];
  }) => Promise<void>;
  onExport: () => Promise<void>;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const [loadedOpened, setLoadedOpened] = useState(tab === "loaded");
  const [tasksOpened, setTasksOpened] = useState(tab === "routines");
  useEffect(() => {
    if (tab === "loaded") setLoadedOpened(true);
    if (tab === "routines") setTasksOpened(true);
  }, [tab]);
  const ids = useId();
  const modelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusModel && tab === "settings") {
      modelRef.current?.scrollIntoView?.({ block: "nearest" });
      modelRef.current?.querySelector<HTMLElement>('[id$="-model"]')?.focus();
    }
  }, [tab, focusModel]);
  const [name, setName] = useState(bot.name);
  const savedNameRef = useRef(bot.name);
  const [description, setDescription] = useState(bot.description);
  // A roster refresh can skip replacing bots while a reorder is in flight, so
  // this prop keeps the description from when the panel opened. Later saves
  // compare against the description last saved here; otherwise a model or
  // voice change treats that stale text as an edit and overwrites instructions.
  const savedDescriptionRef = useRef(bot.description ?? "");
  const [color, setColor] = useState(bot.color);
  const [avatarSet, setAvatarSet] = useState(() => resolveBotAvatarSet(bot.avatarSet));
  const [notifyOnFinish, setNotifyOnFinish] = useState(bot.notifyOnFinish ?? true);
  const acceptedAutomatic = useRef({
    color: bot.color,
    avatarSet: resolveBotAvatarSet(bot.avatarSet),
    notifyOnFinish: bot.notifyOnFinish ?? true,
  });
  const automaticRevision = useRef({ color: 0, avatarSet: 0, notifyOnFinish: 0 });
  const [computerMode, setComputerMode] = useState(bot.computerMode);
  const [memoryScope, setMemoryScope] = useState(bot.memoryScope);
  const [autoSpeak, setAutoSpeak] = useState(bot.autoSpeak);
  const [crossSpaceCommunication, setCrossSpaceCommunication] = useState(
    bot.crossSpaceCommunication ?? true,
  );
  useEffect(
    () => setCrossSpaceCommunication(bot.crossSpaceCommunication ?? true),
    [bot.crossSpaceCommunication],
  );
  const [fleetManagement, setFleetManagement] = useState(bot.fleetManagement);
  useEffect(() => setFleetManagement(bot.fleetManagement), [bot.fleetManagement]);
  const [voiceId, setVoiceId] = useState(bot.voiceId ?? "");
  const [modelKey, setModelKey] = useState(
    bot.modelProvider && bot.modelId ? modelOptionKey(bot.modelProvider, bot.modelId) : "",
  );
  const [thinkingLevel, setThinkingLevel] = useState(bot.thinkingLevel ?? "");
  const [disabledBuiltinTools, setDisabledBuiltinTools] = useState<string[]>(
    bot.disabledBuiltinTools ?? [],
  );
  // The list on screen is updated before the save returns. This stays on the
  // last list the server accepted so a rejection can undo that preview.
  const persistedDisabledToolsRef = useRef(disabledBuiltinTools);
  const serverDisabledToolsRef = useRef(disabledBuiltinTools);
  const pendingSavesRef = useRef(0);
  useEffect(() => {
    const next = bot.disabledBuiltinTools ?? [];
    if (serverDisabledToolsRef.current === next) return;
    serverDisabledToolsRef.current = next;
    persistedDisabledToolsRef.current = next;
    if (pendingSavesRef.current === 0) setDisabledBuiltinTools(next);
  }, [bot.disabledBuiltinTools]);
  // Shared with the model and voice settings, so a revisit paints at once and refreshes behind.
  const queries = useSpaceQueries();
  const refresh = { refetchOnMount: "always" } as const;
  const voices = useQuery({ ...queries.voice.voices.queryOptions({ input: {} }), ...refresh }).data;
  const credentialsQuery = useQuery({ ...queries.models.credentials.queryOptions(), ...refresh });
  const catalogQuery = useQuery({ ...queries.models.list.queryOptions(), ...refresh });
  const meQuery = useQuery({ ...queries.me.queryOptions(), ...refresh });
  const credentials = credentialsQuery.data ?? NO_CREDENTIALS;
  const catalog = catalogQuery.data ?? NO_CATALOG;
  const me = meQuery.data ?? null;
  // A failed catalog load must not clear an existing thinkingLevel override on save.
  const modelMetaReady =
    credentialsQuery.data !== undefined &&
    catalogQuery.data !== undefined &&
    meQuery.data !== undefined;
  const [saving, setSaving] = useState(false);
  const [savedAdvanced, setSavedAdvanced] = useState(() => JSON.stringify(advancedValues(bot)));
  const advancedSnapshot = JSON.stringify([
    modelKey,
    thinkingLevel,
    computerMode,
    memoryScope,
    autoSpeak,
    voiceId,
  ]);
  const dirty =
    name.trim() !== savedNameRef.current.trim() ||
    advancedSnapshot !== savedAdvanced ||
    description.trim() !== savedDescriptionRef.current;
  const [error, setError] = useState<string | null>(null);
  const saveQueueRef = useRef(Promise.resolve());
  const executeSaveRef = useRef<
    (
      patchOverrides?: {
        name?: string;
        description?: string;
        color?: string;
        avatarSet?: BotAvatarSet;
        notifyOnFinish?: boolean;
        fleetManagement?: boolean;
        crossSpaceCommunication?: boolean;
        disabledBuiltinTools?: string[];
        baseDisabledBuiltinTools?: string[];
      },
      revisions?: { color: number; avatarSet: number; notifyOnFinish: number },
    ) => Promise<void>
  >(async () => undefined);
  // The panel can open on a cached bot. When a newer copy arrives, every field not edited since
  // follows it, so a later save does not send the cached values back over it. A copy that is not
  // newer (a roster read from before a save) is ignored.
  const shownBotRef = useRef(bot);
  useEffect(() => {
    if (bot.updatedAt <= shownBotRef.current.updatedAt) return;
    shownBotRef.current = bot;
    if (name.trim() === savedNameRef.current.trim()) setName(bot.name);
    savedNameRef.current = bot.name;
    if (description.trim() === savedDescriptionRef.current) setDescription(bot.description);
    savedDescriptionRef.current = bot.description ?? "";
    const accepted = acceptedAutomatic.current;
    const nextNotify = bot.notifyOnFinish ?? true;
    if (color === accepted.color) setColor(bot.color);
    const nextAvatarSet = resolveBotAvatarSet(bot.avatarSet);
    if (avatarSet === accepted.avatarSet) setAvatarSet(nextAvatarSet);
    if (notifyOnFinish === accepted.notifyOnFinish) setNotifyOnFinish(nextNotify);
    acceptedAutomatic.current = {
      color: bot.color,
      avatarSet: nextAvatarSet,
      notifyOnFinish: nextNotify,
    };
    const saved = JSON.parse(savedAdvanced) as unknown[];
    const next = advancedValues(bot);
    if (modelKey === saved[0]) setModelKey(next[0]);
    if (thinkingLevel === saved[1]) setThinkingLevel(next[1]);
    if (computerMode === saved[2]) setComputerMode(next[2]);
    if (memoryScope === saved[3]) setMemoryScope(next[3]);
    if (autoSpeak === saved[4]) setAutoSpeak(next[4]);
    if (voiceId === saved[5]) setVoiceId(next[5]);
    setSavedAdvanced(JSON.stringify(next));
  }, [bot]);

  const connectedOptions = connectedModelChoices(credentials, catalog);
  const storedModel = modelKey ? parseModelOptionKey(modelKey) : null;
  const selectedModel = storedModel
    ? {
        provider: storedModel.provider,
        modelId: resolveSelectableModelId(catalog, storedModel.provider, storedModel.modelId),
      }
    : null;
  const selectedModelKey = selectedModel
    ? modelOptionKey(selectedModel.provider, selectedModel.modelId)
    : "";

  const defaultEntry = me?.defaultModel
    ? catalogEntry(catalog, me.defaultProvider, me.defaultModel)
    : undefined;
  const modelChoices = chatModelChoices(
    connectedOptions,
    selectedModelKey,
    t`Space default`,
    defaultEntry?.images,
  );

  const effectiveProvider = selectedModel?.provider ?? me?.defaultProvider ?? null;
  const effectiveModelId = selectedModel?.modelId ?? me?.defaultModel ?? null;
  const effectiveEntry =
    effectiveProvider && effectiveModelId
      ? catalog.find(
          (entry) =>
            entry.provider === effectiveProvider &&
            resolveSelectableModelId(catalog, entry.provider, entry.id) === effectiveModelId,
        )
      : undefined;
  const effectiveCredential = credentialForModel(credentials, effectiveProvider, effectiveModelId);
  const thinkingOptions = (
    effectiveCredential?.thinkingLevels ??
    effectiveEntry?.thinkingLevels ??
    []
  ).filter((level) => level !== "off");
  const defaultThinkingLevel = effectiveCredential?.thinkingLevel ?? "medium";

  async function executeSave(
    patchOverrides?: {
      name?: string;
      description?: string;
      color?: string;
      avatarSet?: BotAvatarSet;
      notifyOnFinish?: boolean;
      fleetManagement?: boolean;
      crossSpaceCommunication?: boolean;
      disabledBuiltinTools?: string[];
      baseDisabledBuiltinTools?: string[];
    },
    revisions?: { color: number; avatarSet: number; notifyOnFinish: number },
  ) {
    try {
      setSaving(true);
      setError(null);
      if (patchOverrides?.crossSpaceCommunication !== undefined) {
        await onSave({ crossSpaceCommunication: patchOverrides.crossSpaceCommunication });
        return;
      }
      if (patchOverrides?.fleetManagement !== undefined) {
        await onSave({ fleetManagement: patchOverrides.fleetManagement });
        return;
      }
      const selected = selectedModel;
      const nextName = (patchOverrides?.name !== undefined ? patchOverrides.name : name).trim();
      const nextDescription = (
        patchOverrides?.description !== undefined ? patchOverrides.description : description
      ).trim();
      const nextColor = patchOverrides?.color !== undefined ? patchOverrides.color : color;
      const nextAvatarSet = patchOverrides?.avatarSet ?? avatarSet;
      const nextNotify =
        patchOverrides?.notifyOnFinish !== undefined
          ? patchOverrides.notifyOnFinish
          : notifyOnFinish;

      if (nextName) setName(nextName);
      setDescription(nextDescription);
      const patch = {
        ...(nextName && nextName !== savedNameRef.current.trim() ? { name: nextName } : {}),
        // Keep untouched profile fields off the wire.
        ...botProfilePatch(savedDescriptionRef.current, nextDescription),
        // Unchanged color stays off the wire so a legacy named value cannot fail a name save.
        ...(nextColor !== acceptedAutomatic.current.color ? { color: nextColor } : {}),
        ...(patchOverrides?.avatarSet !== undefined ||
        nextAvatarSet !== acceptedAutomatic.current.avatarSet
          ? { avatarSet: nextAvatarSet }
          : {}),
        notifyOnFinish: nextNotify,
        computerMode,
        memoryScope,
        autoSpeak,
        voiceId: voiceId || null,
        modelProvider: selected?.provider ?? null,
        modelId: selected?.modelId ?? null,
        ...(modelMetaReady &&
        (thinkingOptions.length > 0 ||
          (selected?.provider ?? null) !== bot.modelProvider ||
          (selected?.modelId ?? null) !== bot.modelId)
          ? {
              thinkingLevel: thinkingOptions.length
                ? ((thinkingLevel || null) as ThinkingLevel | null)
                : null,
            }
          : {}),
      };
      const requestedTools = patchOverrides?.disabledBuiltinTools;
      const baseTools = patchOverrides?.baseDisabledBuiltinTools ?? [];
      // Preserve this edit's additions/removals against any refreshed server list.
      // Retry if a refresh arrives while the request is in flight.
      for (;;) {
        const serverTools = serverDisabledToolsRef.current;
        const nextTools =
          requestedTools === undefined
            ? undefined
            : [
                ...persistedDisabledToolsRef.current.filter(
                  (name) => !baseTools.includes(name) || requestedTools.includes(name),
                ),
                ...requestedTools.filter(
                  (name) =>
                    !baseTools.includes(name) && !persistedDisabledToolsRef.current.includes(name),
                ),
              ];
        // Unrelated saves omit the list, preserving changes from other sessions.
        await onSave({
          ...patch,
          ...(nextTools !== undefined ? { disabledBuiltinTools: nextTools } : {}),
        });
        if (nextTools === undefined) break;
        if (
          serverTools !== serverDisabledToolsRef.current &&
          !sameStringList(nextTools, serverDisabledToolsRef.current)
        )
          continue;
        persistedDisabledToolsRef.current = nextTools;
        break;
      }
      acceptedAutomatic.current = {
        color: nextColor,
        avatarSet: nextAvatarSet,
        notifyOnFinish: nextNotify,
      };
      if (nextName) savedNameRef.current = nextName;
      savedDescriptionRef.current = nextDescription;
      setSavedAdvanced(
        JSON.stringify([modelKey, thinkingLevel, computerMode, memoryScope, autoSpeak, voiceId]),
      );
    } catch (err) {
      if (
        patchOverrides?.color !== undefined &&
        revisions?.color === automaticRevision.current.color
      )
        setColor(acceptedAutomatic.current.color);
      if (
        patchOverrides?.avatarSet !== undefined &&
        revisions?.avatarSet === automaticRevision.current.avatarSet
      )
        setAvatarSet(acceptedAutomatic.current.avatarSet);
      if (
        patchOverrides?.notifyOnFinish !== undefined &&
        revisions?.notifyOnFinish === automaticRevision.current.notifyOnFinish
      )
        setNotifyOnFinish(acceptedAutomatic.current.notifyOnFinish);
      if (patchOverrides?.crossSpaceCommunication !== undefined)
        setCrossSpaceCommunication(!patchOverrides.crossSpaceCommunication);
      if (patchOverrides?.fleetManagement !== undefined)
        setFleetManagement(!patchOverrides.fleetManagement);
      setError(errorText(err, t`Could not save`));
    } finally {
      pendingSavesRef.current -= 1;
      if (pendingSavesRef.current === 0) {
        setDisabledBuiltinTools([...persistedDisabledToolsRef.current]);
      }
      setSaving(pendingSavesRef.current > 0);
    }
  }
  executeSaveRef.current = executeSave;

  function disableBuiltinTool(raw: string) {
    const name = raw.trim();
    if (!name) return;
    if (!isBuiltinToolName(name)) return;
    setError(null);
    if (disabledBuiltinTools.includes(name)) return;
    const next = [...disabledBuiltinTools, name];
    setDisabledBuiltinTools(next);
    void enqueueSave({ disabledBuiltinTools: next });
  }

  function enqueueSave(patchOverrides?: {
    name?: string;
    description?: string;
    color?: string;
    avatarSet?: BotAvatarSet;
    notifyOnFinish?: boolean;
    fleetManagement?: boolean;
    crossSpaceCommunication?: boolean;
    disabledBuiltinTools?: string[];
  }) {
    // Serialize full-object auto-saves so an older in-flight request cannot
    // finish after a newer one and clobber fields. Always call through a ref so
    // queued work reads the latest field values, not a stale render closure.
    pendingSavesRef.current += 1;
    if (patchOverrides?.color !== undefined) automaticRevision.current.color += 1;
    if (patchOverrides?.avatarSet !== undefined) automaticRevision.current.avatarSet += 1;
    if (patchOverrides?.notifyOnFinish !== undefined) automaticRevision.current.notifyOnFinish += 1;
    const revisions = { ...automaticRevision.current };
    const queuedPatch =
      patchOverrides?.disabledBuiltinTools === undefined
        ? patchOverrides
        : {
            ...patchOverrides,
            baseDisabledBuiltinTools: [...persistedDisabledToolsRef.current],
          };
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(() => executeSaveRef.current(queuedPatch, revisions));
    return saveQueueRef.current;
  }

  // 养鱼设置只属于装了这个项目的 bot：建 bot 时用 spawnKey 打标，别的 bot 看不到这个标签页。
  const hasWhale = bot.spawnKey === "bili-whale";

  // The panel's sections are also the Bot settings dialog's pages, so each one is a single
  // element both places render instead of a second copy of every field.
  const profileHeader = (
    <div data-testid="bot-profile-header" className="flex items-center gap-3 pb-4">
      <div className="shrink-0">
        <AvatarStudioPopover
          value={color}
          identity={bot.id}
          status={bot.status}
          size={40}
          avatarSet={avatarSet}
          onChange={(newColor, nextAvatarSet) => {
            setColor(newColor);
            if (nextAvatarSet !== undefined) setAvatarSet(nextAvatarSet);
            void enqueueSave({
              color: newColor,
              ...(nextAvatarSet !== undefined ? { avatarSet: nextAvatarSet } : {}),
            });
          }}
        />
      </div>
      <InlineProfileField
        label={t`Name`}
        editLabel={t`Edit name`}
        value={name}
        maxLength={BOT_NAME_MAX_LENGTH}
        className="text-start text-base font-semibold"
        onCommit={(value) => {
          if (!value.trim()) return;
          setName(value.trim());
          void enqueueSave({ name: value });
        }}
      />
      {onClose ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto shrink-0"
          aria-label={t`Close panel`}
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.8} />
        </Button>
      ) : null}
    </div>
  );

  const descriptionInput = (
    <Textarea
      id={`${ids}-description`}
      aria-label={t`How other bots see it`}
      value={description}
      maxLength={BOT_DESCRIPTION_MAX_LENGTH}
      onChange={(event) => setDescription(event.target.value)}
      onBlur={() => void enqueueSave()}
      placeholder={t`What this bot is for`}
      rows={2}
      className="min-h-16 resize-none field-sizing-content"
    />
  );
  const descriptionField = (
    <SettingsGroup label={t`How other bots see it`} plain>
      {descriptionInput}
    </SettingsGroup>
  );

  const modelSection = localConnected() ? (
    <SettingsGroup label={t`Model`} plain>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <InheritanceBadge own={false} inheritedLabel="跟随全局" />
        <span className="text-muted-foreground">这个 Bot 没有单独选择模型。</span>
      </div>
      {onOpenConnections && (
        <Button variant="outline" onClick={onOpenConnections}>
          修改全局模型
        </Button>
      )}
    </SettingsGroup>
  ) : (
    <div ref={modelRef}>
      <div className="mb-2 flex items-center justify-between text-xs font-medium text-muted-foreground pe-1">
        <Trans>Model</Trans>
        {onOpenConnections ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t`Model connections`}
            onClick={onOpenConnections}
          >
            <Settings className="size-4" />
          </Button>
        ) : null}
      </div>
      <div className="rounded-xl bg-muted/50 p-4 space-y-3">
        <div className="flex min-h-11 items-center justify-between gap-3">
          <label htmlFor={`${ids}-model`} className="sr-only">
            <Trans>Model</Trans>
          </label>
          <div className="min-w-0 w-full [&>div]:mt-0 [&>button]:mt-0">
            <ChatModelPicker
              id={`${ids}-model`}
              choices={modelChoices}
              value={selectedModelKey}
              onChange={(key) => {
                setModelKey(key);
                setThinkingLevel("");
              }}
            />
          </div>
        </div>
        {thinkingOptions.length ? (
          <label
            htmlFor={`${ids}-thinking`}
            className="flex min-h-11 items-center justify-between gap-3 text-sm text-foreground"
          >
            <Trans>Thinking</Trans>
            <NativeSelect
              id={`${ids}-thinking`}
              className="max-w-2/3"
              value={thinkingLevel}
              onChange={(event) => setThinkingLevel(event.target.value)}
            >
              <NativeSelectOption value="">
                {t`Default (${thinkingLevelLabel(defaultThinkingLevel)})`}
              </NativeSelectOption>
              {thinkingOptions.map((level) => (
                <NativeSelectOption key={level} value={level}>
                  {thinkingLevelLabel(level)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
        ) : null}
      </div>
    </div>
  );

  const memoryRow = memoryProviderConfigured ? (
    <div className="mt-4 text-sm text-foreground">
      <Trans>Memory scope</Trans>
      <div className="mt-2 flex gap-2">
        {(
          [
            { value: null, label: t`Inherit default` },
            { value: "isolated" as const, label: t`Isolated` },
            { value: "shared" as const, label: t`Shared` },
          ] satisfies Array<{ value: "isolated" | "shared" | null; label: string }>
        ).map((option) => (
          <Toggle
            key={option.label}
            variant="outline"
            size="sm"
            pressed={memoryScope === option.value}
            onPressedChange={(pressed) => {
              if (pressed) setMemoryScope(option.value);
            }}
            className="flex-1 aria-pressed:border-foreground/40 aria-pressed:text-foreground"
          >
            {option.label}
          </Toggle>
        ))}
      </div>
    </div>
  ) : null;

  const notifyRow = (
    <label
      htmlFor={`${ids}-notify-finish`}
      id={`${ids}-notify-finish-label`}
      className="flex min-h-11 items-center justify-between gap-3 rounded-xl bg-muted/50 p-4 text-sm"
    >
      <Trans>When it finishes or needs input</Trans>
      <Switch
        id={`${ids}-notify-finish`}
        checked={notifyOnFinish}
        onCheckedChange={(checked) => {
          setNotifyOnFinish(checked);
          void enqueueSave({ notifyOnFinish: checked });
        }}
      />
    </label>
  );

  const voiceRows = (
    <>
      <BotVoiceSettings key={bot.id} bot={bot} />
      <SettingsGroup label={t`Voice`}>
        <label
          htmlFor={`${ids}-auto-speak`}
          className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm text-foreground"
        >
          <span className={rowLabelClass}>
            <Trans>Read replies aloud</Trans>
          </span>
          <Switch
            id={`${ids}-auto-speak`}
            checked={autoSpeak}
            onCheckedChange={(checked) => setAutoSpeak(checked)}
          />
        </label>
        {voices?.length ? (
          <label
            htmlFor={`${ids}-voice`}
            className="flex min-h-11 items-center justify-between gap-3 text-sm text-foreground"
          >
            <Trans>Voice</Trans>
            <NativeSelect
              id={`${ids}-voice`}
              className="max-w-2/3"
              value={voiceId}
              onChange={(event) => setVoiceId(event.target.value)}
            >
              <NativeSelectOption value="">{t`Account default`}</NativeSelectOption>
              {voices.map((voice) => (
                <NativeSelectOption key={voice.id} value={voice.id}>
                  {voice.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
        ) : null}
      </SettingsGroup>
    </>
  );

  const voiceSection = (
    <Disclosure
      summary={<Trans>Voice and notifications</Trans>}
      summaryClassName="w-full justify-between text-sm font-medium"
      contentClassName="space-y-4 pt-3"
    >
      {notifyRow}
      {voiceRows}
    </Disclosure>
  );

  const permissionsGroup = localConnected() ? null : (
    <SettingsGroup label={t`Permissions`}>
      <div className="flex min-h-11 items-center justify-between gap-3 text-sm">
        <label htmlFor={`${ids}-cross-space`} className={rowLabelClass}>
          <Trans>Allow cross-space bot communication</Trans>
        </label>
        <Switch
          id={`${ids}-cross-space`}
          checked={crossSpaceCommunication}
          disabled={saving}
          onCheckedChange={(checked) => {
            setCrossSpaceCommunication(checked);
            void enqueueSave({ crossSpaceCommunication: checked });
          }}
        />
      </div>
      <div className="flex min-h-11 items-center justify-between gap-3 text-sm">
        <label htmlFor={`${ids}-fleet-management`} className={rowLabelClass}>
          <Trans>Manage the bots it creates</Trans>
        </label>
        <Switch
          id={`${ids}-fleet-management`}
          checked={fleetManagement}
          disabled={saving}
          onCheckedChange={(checked) => {
            setFleetManagement(checked);
            void enqueueSave({ fleetManagement: checked });
          }}
        />
      </div>
    </SettingsGroup>
  );

  const toolsGroup = (
    <SettingsGroup label={t`Tools`} plain>
      <section data-testid="bot-settings-tools">
        <div className="space-y-2 [&>*]:mt-0">
          <div>
            <NativeSelect
              id={`${ids}-disabled-tools`}
              aria-label={t`Disable a tool`}
              value=""
              onChange={(event) => disableBuiltinTool(event.target.value)}
              className="w-full"
            >
              <NativeSelectOption value="">{t`Disable a tool`}</NativeSelectOption>
              {BUILTIN_TOOL_NAMES.filter((name) => !disabledBuiltinTools.includes(name)).map(
                (name) => (
                  <NativeSelectOption key={name} value={name}>
                    {humanizeTool(name)}
                  </NativeSelectOption>
                ),
              )}
            </NativeSelect>
          </div>
          {disabledBuiltinTools.map((toolName) => (
            <div
              key={toolName}
              className="flex min-h-11 items-center justify-between gap-3 text-sm"
            >
              <span>{humanizeTool(toolName)}</span>
              <Button
                id={`${ids}-disabled-${toolName}`}
                variant="ghost"
                size="icon-xs"
                aria-label={t`Enable ${humanizeTool(toolName)}`}
                title={t`Enable ${humanizeTool(toolName)}`}
                onClick={() => {
                  const next = disabledBuiltinTools.filter((entry) => entry !== toolName);
                  setDisabledBuiltinTools(next);
                  void enqueueSave({ disabledBuiltinTools: next });
                }}
              >
                <X className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      </section>
    </SettingsGroup>
  );

  const permissionsSection = (
    <Disclosure
      summary={<Trans>Permissions and collaboration</Trans>}
      summaryClassName="w-full justify-between text-sm font-medium"
      contentClassName="space-y-4 pt-3"
    >
      {permissionsGroup}
      {toolsGroup}
    </Disclosure>
  );

  const appearanceSection = (
    <Disclosure
      summary={<Trans>Appearance · this device</Trans>}
      summaryClassName="w-full justify-between text-sm font-medium"
      contentClassName="pt-3 [&>section]:mt-0"
    >
      <ChatBackgroundSection botId={bot.id} botName={name} />
    </Disclosure>
  );

  const dataSection = (
    <Disclosure
      summary={<Trans>Conversation data</Trans>}
      summaryClassName="w-full justify-between text-sm font-medium"
      contentClassName="space-y-4 pt-3"
    >
      <div className="overflow-hidden rounded-xl bg-muted/50 px-4">
        <button
          type="button"
          className="flex min-h-12 w-full items-center justify-between text-sm"
          onClick={() => {
            setError(null);
            onExport().catch((err: unknown) => setError(errorText(err)));
          }}
        >
          <Trans>Export</Trans>
          <Download className="size-4 text-muted-foreground" />
        </button>
        <button
          type="button"
          className="min-h-12 w-full border-t border-border text-start text-sm text-destructive"
          onClick={onClear}
        >
          <Trans>Clear conversation</Trans>
        </button>
      </div>
    </Disclosure>
  );

  const saveButton = dirty ? (
    <Button
      className="sticky bottom-0 mt-5 w-full"
      disabled={saving}
      onClick={() => {
        void enqueueSave({
          name,
          description,
          color,
          notifyOnFinish,
        });
      }}
    >
      <Trans>Save</Trans>
    </Button>
  ) : null;

  if (page) {
    return (
      <div data-testid="bot-settings" data-page={page} className="space-y-6">
        {page === "role" ? (
          <>
            {profileHeader}
            {descriptionField}
            {appearanceSection}
            <InstructionSettings key={bot.id} bot={bot} />
          </>
        ) : null}
        {page === "model" ? modelSection : null}
        {page === "memory" ? (
          <SettingsGroup label={t`Memory`}>
            <div className="px-4 py-2.5">{memoryRow}</div>
          </SettingsGroup>
        ) : null}
        {page === "voice" ? (
          <div className="space-y-4">
            {notifyRow}
            {voiceRows}
          </div>
        ) : null}
        {page === "tools" ? (
          <div className="space-y-4">
            {permissionsGroup}
            {toolsGroup}
          </div>
        ) : null}
        {saveButton}
        {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
      </div>
    );
  }

  return (
    <div data-testid="bot-settings">
      <Tabs value={tab} onValueChange={(next) => onTabChange?.(next as BotPanelTab)}>
        {showTabs ? (
          <div
            className={`sticky top-0 z-10 -mx-5 border-b border-border/60 bg-background px-4 ${panelBar}`}
          >
            <span aria-hidden="true" className="absolute inset-x-0 bottom-full h-5 bg-background" />
            {/* Six short labels and two controls share one row, so the row never scrolls sideways. */}
            <TabsList className="min-w-0 flex-1 flex-nowrap justify-start gap-0.5 overflow-x-auto rounded-lg bg-muted/60 p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>button]:flex-none [&>button]:px-1.5 [&>button]:text-[13px] [&>button]:transition-none">
              <TabsTrigger value="computer" data-testid="bot-panel-tab-computer">
                文件
              </TabsTrigger>
              <TabsTrigger value="loaded" data-testid="bot-panel-tab-loaded">
                上下文
              </TabsTrigger>
              {localConnected() && (
                <TabsTrigger value="skills" data-testid="bot-panel-tab-skills">
                  技能
                </TabsTrigger>
              )}
              <TabsTrigger value="routines" data-testid="bot-panel-tab-routines">
                任务
              </TabsTrigger>
              <TabsTrigger value="settings" data-testid="bot-panel-tab-settings">
                设置
              </TabsTrigger>
              {hasWhale ? (
                <TabsTrigger value="whale" data-testid="bot-panel-tab-whale">
                  养鱼
                </TabsTrigger>
              ) : null}
            </TabsList>
          </div>
        ) : null}
        <TabsContent value="computer" className="pt-4">
          {computer}
        </TabsContent>
        <TabsContent value="routines" className="pt-5" keepMounted>
          {tasksOpened ? (
            <div className="space-y-7" data-testid="bot-task-list">
              {routines}
              <ErrorBoundary fallback={<SectionLoadFailed />}>
                <Suspense fallback={null}>
                  <ScratchpadSection key={bot.id} botId={bot.id} active={tab === "routines"} />
                </Suspense>
              </ErrorBoundary>
            </div>
          ) : null}
        </TabsContent>
        {/* The skills surface pads itself: its drill-down header has to sit flush. */}
        {localConnected() && tab === "skills" && (
          <TabsContent value="skills">
            <ExclusiveSkills key={bot.id} botId={bot.id} />
          </TabsContent>
        )}
        <TabsContent value="loaded" className="pt-4" keepMounted>
          {loadedOpened ? (
            <ErrorBoundary fallback={<SectionLoadFailed />}>
              <Suspense fallback={null}>
                <LoadedContextPanel
                  key={bot.id}
                  botId={bot.id}
                  spaceName={spaceName}
                  bot={bot}
                  active={tab === "loaded"}
                  publicProfile={descriptionInput}
                />
              </Suspense>
            </ErrorBoundary>
          ) : null}
        </TabsContent>
        {hasWhale ? (
          <TabsContent value="whale" data-testid="bot-settings-whale">
            <BiliWhaleSection bot={bot} active={tab === "whale"} />
          </TabsContent>
        ) : null}
        {/* Keep editable drafts when switching between the bot's tabs. */}
        <TabsContent value="settings" keepMounted data-testid="bot-settings-advanced">
          <div className="space-y-5 pt-5 [&>[data-slot=disclosure]]:border-t [&>[data-slot=disclosure]]:border-border/60 [&>[data-slot=disclosure]]:pt-4">
            {profileHeader}
            {onOpenSettings ? (
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-between rounded-xl bg-muted/40 px-3.5"
                onClick={onOpenSettings}
              >
                <span className="flex items-center gap-2">
                  <ArrowUpRight className="size-4 text-muted-foreground" />
                  <Trans>Open in Bot settings</Trans>
                </span>
              </Button>
            ) : null}
            {modelSection}
            {memoryRow}
            {voiceSection}
            {permissionsSection}
            {appearanceSection}
            {dataSection}
          </div>
          {saveButton}
        </TabsContent>
      </Tabs>
      {error ? <p className="mt-2 text-[13px] text-destructive">{error}</p> : null}
    </div>
  );
}

const NO_CREDENTIALS: never[] = [];
const NO_CATALOG: ModelCatalogEntry[] = [];

function sameStringList(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

function catalogEntry(
  catalog: ModelCatalogEntry[],
  provider: string | null | undefined,
  modelId: string,
) {
  if (!provider) return undefined;
  return catalog.find((entry) => entry.provider === provider && entry.id === modelId);
}

function InlineProfileField({
  label,
  editLabel,
  value,
  maxLength,
  className,
  onCommit,
}: {
  label: string;
  editLabel: string;
  value: string;
  maxLength: number;
  className: string;
  onCommit: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);
  function commit() {
    if (cancelled.current) return;
    setEditing(false);
    if (draft.trim() !== value.trim()) onCommit(draft);
  }
  return editing ? (
    <Input
      autoFocus
      aria-label={label}
      value={draft}
      maxLength={maxLength}
      className={`h-auto border-transparent bg-transparent p-0 text-center shadow-none ${className}`}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
        if (event.key === "Escape") {
          cancelled.current = true;
          setEditing(false);
        }
      }}
    />
  ) : (
    <button
      type="button"
      aria-label={editLabel}
      className={`min-w-0 max-w-full cursor-text break-words rounded px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
      onClick={() => {
        cancelled.current = false;
        setDraft(value);
        setEditing(true);
      }}
    >
      {value}
    </button>
  );
}

/** `plain` drops the card for a section whose single control already draws its own frame. */
function SettingsGroup({
  label,
  plain = false,
  children,
}: {
  label: string;
  plain?: boolean;
  children: ReactNode;
}) {
  return (
    <section>
      <SectionHeading variant="label" className="mb-2">
        {label}
      </SectionHeading>
      <div className={`space-y-3 [&>*]:mt-0 ${plain ? "" : "rounded-xl bg-muted/50 p-4"}`}>
        {children}
      </div>
    </section>
  );
}
function humanizeTool(name: string) {
  const words = name.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
