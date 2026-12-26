import type { Bot } from "@livingbot/contracts";
import { BotAvatar } from "@livingbot/ui-web";
import { Check } from "lucide-react";
import { FloatingPanel } from "./Float";

/** Checkbox-styled bot list for a source's grant list ("谁能用"). */
export function BotCheckList({
  bots,
  checkedIds,
  onToggle,
  disabled,
  label,
}: {
  bots: Bot[];
  checkedIds: string[];
  onToggle: (botId: string) => void;
  disabled?: boolean;
  label: string;
}) {
  if (!bots.length) {
    return <p className="px-2.5 py-2 text-xs text-muted-foreground">还没有 Bot</p>;
  }
  return (
    <fieldset aria-label={label} className="m-0 min-w-0 border-0 p-0">
      {bots.map((bot) => {
        const checked = checkedIds.includes(bot.id);
        return (
          <button
            key={bot.id}
            type="button"
            role="menuitemcheckbox"
            aria-checked={checked}
            aria-label={bot.name}
            disabled={disabled}
            onClick={() => onToggle(bot.id)}
            className="flex h-[34px] w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-accent disabled:opacity-60"
          >
            <BotAvatar color={bot.color} avatarSet={bot.avatarSet} identity={bot.id} size={22} />
            <span className="min-w-0 flex-1 truncate">{bot.name}</span>
            <span
              aria-hidden="true"
              className={`grid size-4 shrink-0 place-items-center rounded-[5px] border ${
                checked
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border text-transparent"
              }`}
            >
              <Check className="size-3" strokeWidth={2.8} />
            </span>
          </button>
        );
      })}
    </fieldset>
  );
}

export function WhoCanUse({
  bots,
  selectedIds,
  anchor,
  saving,
  onToggle,
  onClose,
}: {
  bots: Bot[];
  selectedIds: string[];
  anchor: DOMRect;
  saving?: boolean;
  onToggle: (botId: string) => void;
  onClose: () => void;
}) {
  return (
    <FloatingPanel anchor={anchor} label="谁能用" role="dialog" onClose={onClose}>
      <div className="px-2.5 pb-1 pt-1 text-[11px] text-muted-foreground">谁能用</div>
      <BotCheckList
        bots={bots}
        checkedIds={selectedIds}
        onToggle={onToggle}
        disabled={saving}
        label="谁能用"
      />
    </FloatingPanel>
  );
}
