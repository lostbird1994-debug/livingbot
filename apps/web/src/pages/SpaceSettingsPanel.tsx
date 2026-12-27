import { Trans, useLingui } from "@lingui/react/macro";
import type { SpaceSetting } from "@livingbot/contracts";
import { Button, Input } from "@livingbot/ui-web";
import { useEffect, useId, useState } from "react";
import { readGroupSetting, useLayeredSettingsRevision } from "../lib/layered-settings";
import { localConnected } from "../lib/local-workbench";
import { useSpaceRulesText } from "../lib/space-rules";
import { InheritanceBadge } from "../components/InheritanceBadge";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import type { SettingsSpace } from "./shell/dialogs";
import type { SettingsSection } from "./shell-overlay";

/** The settings a workspace may keep its own copy of, and the page each one lives on. */
const OWNED: ReadonlyArray<{ setting: SpaceSetting; section: SettingsSection }> = [
  { setting: "models", section: "space-models" },
  { setting: "voice", section: "space-voice" },
  { setting: "confirmations", section: "space-confirmations" },
  { setting: "credentials", section: "space-vault" },
];

/** One space's overview: its name and which settings it owns. Deleting stays in the sidebar menu. */
export function SpaceSettingsPanel({
  space,
  onRename,
  onBusyChange,
  onOpenSection,
  overrides,
}: {
  space: SettingsSpace;
  onRename: (name: string) => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onOpenSection?: (section: SettingsSection) => void;
  /** The settings this workspace keeps its own copy of; undefined hides the summary. */
  overrides?: readonly string[];
}) {
  const { t } = useLingui();
  const nameId = useId();
  const revision = useLayeredSettingsRevision();
  const rulesText = useSpaceRulesText(space.id);
  const displayName = space.id === "local" ? "未分组" : space.name;
  void revision;
  const [draft, setDraft] = useState(displayName);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onBusyChange?.(pending);
  }, [pending, onBusyChange]);

  async function save() {
    const trimmed = draft.trim();
    if (pending) return;
    // An empty or unchanged name keeps the current one without a request.
    if (!trimmed || trimmed === space.name) {
      setDraft(displayName);
      setError(null);
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onRename(trimmed);
      setDraft(trimmed);
    } catch (err) {
      setError(
        err instanceof Error && err.message.trim() ? err.message : t`Could not rename space`,
      );
    } finally {
      setPending(false);
    }
  }

  const labels: Record<SpaceSetting, string> = {
    models: t`Models`,
    voice: t`Voice`,
    confirmations: t`Approvals`,
    credentials: t`Vault`,
  };

  return (
    <div className="space-y-8" data-testid="space-settings">
      {space.id === "local" ? (
        <p className="px-1 text-[13px] text-muted-foreground">
          「未分组」里的 Bot 还没有归到任何分组。在侧边栏右键 Bot 可以把它移到新建的分组。
        </p>
      ) : null}
      {space.canRename ? (
        <SettingsGroup>
          <SettingsRow
            label={
              <label htmlFor={nameId}>
                <Trans>Name</Trans>
              </label>
            }
            control={
              <Input
                id={nameId}
                className="w-56"
                maxLength={60}
                value={draft}
                disabled={pending}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setError(null);
                }}
                onBlur={() => void save()}
                onKeyDown={(event) => {
                  if (event.key === "Escape") event.stopPropagation();
                  // Enter or Escape that ends an IME composition is not a commit or cancel.
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                  if (event.key === "Escape") {
                    setDraft(displayName);
                    setError(null);
                  }
                }}
              />
            }
          >
            {error ? (
              <p role="alert" className="pt-2 text-[12.5px] text-destructive">
                {error}
              </p>
            ) : null}
          </SettingsRow>
        </SettingsGroup>
      ) : null}
      {localConnected() ? (
        <section data-testid="space-settings-overrides" className="space-y-2">
          <h3 className="px-1 text-[14px] font-medium text-foreground">这个分组的设置</h3>
          <div className="divide-y divide-border rounded-xl border border-border">
            {[
              {
                section: "space-rules" as SettingsSection,
                label: "补充规则",
                own: Boolean(rulesText.trim()),
              },
              {
                section: "space-chat" as SettingsSection,
                label: "聊天",
                own: [
                  "conclusionFirst",
                  "responseStreaming",
                  "showToolActivity",
                  "loadRemoteImages",
                  "chatAvatar",
                  "composerEnterToSend",
                  "showTurnTitles",
                  "turnTitleCount",
                ].some((key) => readGroupSetting(space.id, key) !== undefined),
              },
              {
                section: "space-models" as SettingsSection,
                label: "模型",
                own: readGroupSetting(space.id, "model") !== undefined,
              },
              {
                section: "space-voice" as SettingsSection,
                label: "语音",
                own: readGroupSetting(space.id, "voice") !== undefined,
              },
              {
                section: "space-maintenance" as SettingsSection,
                label: "每日维护",
                own: readGroupSetting(space.id, "maintenance") !== undefined,
              },
              {
                section: "space-confirmations" as SettingsSection,
                label: "审批",
                own: readGroupSetting(space.id, "approvalMode") !== undefined,
              },
            ].map((item) => (
              <div
                key={item.section}
                data-testid={`group-layer-${item.section}`}
                className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2.5"
              >
                <div className="flex flex-wrap items-center gap-2 text-[14px] text-foreground">
                  <span>{item.label}</span>
                  <InheritanceBadge
                    own={Boolean(item.own)}
                    ownLabel="已单独设置"
                    inheritedLabel="跟随全局"
                  />
                </div>
                {onOpenSection ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="rounded-full"
                    aria-label={t`Open`}
                    onClick={() => onOpenSection(item.section)}
                  >
                    <Trans>Open</Trans>
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}
      {overrides ? (
        <section data-testid="space-settings-overrides" className="space-y-2">
          <h3 className="px-1 text-[14px] font-medium text-foreground">
            <Trans>This workspace's own settings</Trans>
          </h3>
          <div className="divide-y divide-border rounded-xl border border-border">
            {OWNED.map((item) => {
              const own = overrides.includes(item.setting);
              return (
                <div
                  key={item.setting}
                  data-testid={`space-override-${item.setting}`}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2.5"
                >
                  <div className="flex flex-wrap items-center gap-2 text-[14px] text-foreground">
                    <span>{labels[item.setting]}</span>
                    <InheritanceBadge
                      own={own}
                      ownLabel={t`Customized`}
                      inheritedLabel={t`Following the global default`}
                    />
                  </div>
                  {onOpenSection ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="rounded-full"
                      aria-label={t`Open`}
                      onClick={() => onOpenSection(item.section)}
                    >
                      <Trans>Open</Trans>
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
