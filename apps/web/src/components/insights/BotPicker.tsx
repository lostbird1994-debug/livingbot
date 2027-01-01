import { useLingui } from "@lingui/react/macro";
import { Check, ChevronDown, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

export type BotOption = { id: string; name: string };

/**
 * Searchable Bot filter. A native <select> becomes unusable once there are
 * dozens of Bots, so this is a small combobox: type to narrow, arrows + Enter
 * to pick, Escape to close, and clicks outside dismiss it.
 */
export function BotPicker({
  value,
  bots,
  extra,
  onChange,
}: {
  value: string | null;
  bots: BotOption[];
  /** Current selection when it is not present in the options list. */
  extra?: BotOption | null;
  onChange: (botId: string | null) => void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const allBots = t`All bots`;
  const current = value
    ? (bots.find((bot) => bot.id === value) ?? extra ?? { id: value, name: value })
    : null;
  const currentName = current ? current.name : allBots;

  const options = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const all: { id: string | null; name: string }[] = [
      { id: null, name: allBots },
      ...bots,
      ...(current && value && !bots.some((bot) => bot.id === value) ? [current] : []),
    ];
    if (!keyword) return all;
    return all.filter((option) => option.name.toLowerCase().includes(keyword));
  }, [allBots, bots, current, query, value]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHighlight(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  function choose(botId: string | null) {
    onChange(botId);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t`Bot filter: ${currentName}`}
        onClick={() => setOpen((value) => !value)}
        className="board-focusable board-select inline-flex h-8 max-w-[180px] items-center gap-1.5 text-xs"
      >
        <span className="truncate">{currentName}</span>
        <ChevronDown className="ml-auto size-3.5 shrink-0 opacity-60" aria-hidden />
      </button>
      {open ? (
        <div className="absolute top-full left-0 z-40 mt-1 w-64 rounded-lg border border-border bg-[var(--background)] p-1.5 shadow-lg">
          <label className="relative block">
            <Search
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setHighlight(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(false);
                  return;
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setHighlight((index) => Math.min(options.length - 1, index + 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlight((index) => Math.max(0, index - 1));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const option = options[highlight];
                  if (option) choose(option.id);
                }
              }}
              placeholder={t`Search bot name`}
              aria-label={t`Search bots`}
              className="board-input w-full pl-7 text-xs"
            />
          </label>
          <ul role="listbox" aria-label={t`Choose a bot`} className="mt-1.5 max-h-60 space-y-0.5 overflow-y-auto">
            {options.length === 0 ? (
              <li className="px-2 py-1.5 text-xs text-muted-foreground">{t`No matching bots`}</li>
            ) : (
              options.map((option, index) => {
                const selected = (option.id ?? null) === (value ?? null);
                return (
                  <li key={option.id ?? "__all__"}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseEnter={() => setHighlight(index)}
                      onClick={() => choose(option.id)}
                      className={`board-focusable flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs ${
                        index === highlight ? "bg-[var(--board-hover)]" : ""
                      } ${selected ? "font-medium" : ""}`}
                    >
                      <Check
                        className={`size-3.5 shrink-0 ${selected ? "opacity-100" : "opacity-0"}`}
                        aria-hidden
                      />
                      <span className="truncate">{option.name}</span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
