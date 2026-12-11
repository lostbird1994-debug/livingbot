import { SPACE_RULES_MAX_LENGTH } from "@livingbot/contracts";
import { Textarea } from "@livingbot/ui-web";
import { useState } from "react";
import { InheritanceBadge } from "../components/InheritanceBadge";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import { setSpaceRulesText, useSpaceRulesText } from "../lib/space-rules";
import type { SettingsSpace } from "./shell/dialogs";

/**
 * A workspace's own rules. They are added after the account's shared rules, never instead of
 * them, so ending them means clearing the field rather than rewriting anything above.
 */
export function SpaceRulesSection({ space }: { space: Pick<SettingsSpace, "id" | "name"> }) {
  const stored = useSpaceRulesText(space.id);
  const [draft, setDraft] = useState(stored);
  const [baseline, setBaseline] = useState(stored);
  // The stored text arrives with the first snapshot, which can land after this page opened.
  if (stored !== baseline) {
    setBaseline(stored);
    if (draft === baseline) setDraft(stored);
  }
  const own = Boolean(stored.trim());
  return (
    <div className="space-y-8" data-testid="space-rules">
      <SettingsGroup>
        <SettingsRow
          label={
            <span className="inline-flex flex-wrap items-center gap-2" id="space-rules-label">
              本工作区的规则
              <InheritanceBadge own={own} ownLabel="本工作区有补充" inheritedLabel="跟随全局规则" />
            </span>
          }
          description="只对这个工作区的 Bot 生效，与全局共享规则一起生效；清空即回到只跟随全局。"
        >
          <Textarea
            aria-labelledby="space-rules-label"
            data-testid="space-rules-input"
            className="min-h-48 rounded-xl border-transparent bg-muted/50 p-4 font-normal text-foreground shadow-none"
            value={draft}
            maxLength={SPACE_RULES_MAX_LENGTH}
            placeholder="例如：这个工作区的 Bot 只读客户资料，不写入本地文件。"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (draft === baseline) return;
              setSpaceRulesText(space.id, draft);
              setBaseline(draft);
            }}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
