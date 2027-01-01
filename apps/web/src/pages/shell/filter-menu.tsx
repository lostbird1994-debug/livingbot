import type { Bot } from "@livingbot/contracts";
import { BotAvatar, cn } from "@livingbot/ui-web";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type FilterMenuOption = {
  value: string;
  label: string;
  count?: number;
  bot?: Pick<Bot, "id" | "color" | "avatarSet">;
};

/**
 * Compact toolbar filter: one button that opens a menu of "all" + the choices.
 * Shared by the Bot / cadence / source / task-type filters on 待办清单 / 定时任务 / 运行记录.
 */
export function FilterMenu({
  label,
  allLabel = "全部",
  total,
  options,
  value,
  onChange,
}: {
  label: string;
  allLabel?: string;
  total?: number;
  options: FilterMenuOption[];
  value: string | null;
  onChange: (next: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const selected =
    value === null ? null : (options.find((option) => option.value === value) ?? null);
  const hasAvatars = options.some((option) => option.bot !== undefined);

  const pick = (next: string | null) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <div className="lb-fm" ref={rootRef}>
      <button
        type="button"
        className={cn("lb-fm-btn", value !== null && "is-active")}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((current) => !current)}
      >
        {selected?.bot ? (
          <span className="lb-fm-av" aria-hidden="true">
            <BotAvatar
              color={selected.bot.color}
              avatarSet={selected.bot.avatarSet}
              identity={selected.bot.id}
              size={18}
            />
          </span>
        ) : null}
        <span className="lb-fm-txt">{selected ? selected.label : allLabel}</span>
        <ChevronDown size={12} strokeWidth={1.9} className="lb-fm-caret" aria-hidden="true" />
      </button>
      {open ? (
        <div className="lb-fm-menu" role="menu" aria-label={label}>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={value === null}
            className="lb-fm-opt"
            onClick={() => pick(null)}
          >
            {hasAvatars ? <span className="lb-fm-av is-all" aria-hidden="true" /> : null}
            <span className="lb-fm-opt-name">{allLabel}</span>
            {total !== undefined ? <span className="lb-fm-num">{total}</span> : null}
            <span className="lb-fm-mark" aria-hidden="true">
              {value === null ? <Check size={13} strokeWidth={2} /> : null}
            </span>
          </button>
          {options.map((option) => {
            const active = value === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className="lb-fm-opt"
                onClick={() => pick(option.value)}
              >
                {hasAvatars ? (
                  option.bot ? (
                    <span className="lb-fm-av" aria-hidden="true">
                      <BotAvatar
                        color={option.bot.color}
                        avatarSet={option.bot.avatarSet}
                        identity={option.bot.id}
                        size={16}
                      />
                    </span>
                  ) : (
                    <span className="lb-fm-av is-all" aria-hidden="true" />
                  )
                ) : null}
                <span className="lb-fm-opt-name">{option.label}</span>
                {option.count !== undefined ? (
                  <span className="lb-fm-num">{option.count}</span>
                ) : null}
                <span className="lb-fm-mark" aria-hidden="true">
                  {active ? <Check size={13} strokeWidth={2} /> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
