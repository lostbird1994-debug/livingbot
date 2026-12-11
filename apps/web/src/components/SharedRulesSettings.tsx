import { SHARED_RULES_MAX_LENGTH } from "@livingbot/contracts";
import { Textarea } from "@livingbot/ui-web";
import { useState } from "react";
import { setSharedRules, useSharedRules } from "../lib/shared-rules";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/**
 * One text the user writes and every bot carries on every turn. Saved when the field is left
 * rather than on each keystroke: a turn reads what is stored, so an in-progress sentence would
 * otherwise reach the model mid-word.
 */
export function SharedRulesSettings() {
  const stored = useSharedRules();
  const [draft, setDraft] = useState(stored);
  const [baseline, setBaseline] = useState(stored);
  // The stored text arrives with the first snapshot, which can land after this screen opened.
  if (stored !== baseline) {
    setBaseline(stored);
    if (draft === baseline) setDraft(stored);
  }
  return (
    <div className="settings-overview" data-testid="shared-rules-settings">
      <SettingsGroup>
        <SettingsRow
          label={<span id="shared-rules-label">共享规则</span>}
          description="对所有 Bot 的每一轮对话生效。"
        >
          <Textarea
            aria-labelledby="shared-rules-label"
            data-testid="shared-rules-input"
            className="min-h-48 rounded-xl border-transparent bg-muted/50 p-4 font-normal text-foreground shadow-none"
            value={draft}
            maxLength={SHARED_RULES_MAX_LENGTH}
            placeholder="例如：涉及金额的计算必须给出算式。"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (draft === baseline) return;
              setSharedRules(draft);
              setBaseline(draft);
            }}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
