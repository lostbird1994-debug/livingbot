import { useLingui } from "@lingui/react/macro";

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  variant = "track",
}: {
  options: readonly { key: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  /**
   * "track" is the recessed pill track used for primary filters in the toolbar;
   * "text" is the quiet underlined switch for a card header, so cards don't
   * repeat a pill box in every corner of the page.
   */
  variant?: "track" | "text";
}) {
  if (variant === "text") {
    return (
      <fieldset
        aria-label={label}
        className="m-0 inline-flex max-w-full flex-wrap items-center gap-x-3.5 gap-y-1 border-0 p-0"
      >
        {options.map((option) => {
          const active = option.key === value;
          return (
            <button
              key={option.key}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.key)}
              className={`board-focusable relative inline-flex min-h-7 items-center px-1.5 py-1.5 text-[11px] leading-4 whitespace-nowrap transition-colors ${
                active ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {option.label}
              {active ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-1 bottom-0 h-[2px] rounded-full"
                  style={{ background: "var(--board-tab-indicator)" }}
                />
              ) : null}
            </button>
          );
        })}
      </fieldset>
    );
  }
  return (
    <fieldset
      aria-label={label}
      className="m-0 inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-[9px] p-0.5"
      style={{ background: "var(--board-segment-track)" }}
    >
      {options.map((option) => {
        const active = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.key)}
            className={`board-focusable inline-flex min-h-7 items-center rounded-[7px] px-3 py-1.5 text-[11px] leading-4 whitespace-nowrap transition-colors ${
              active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
            style={
              active
                ? {
                    background: "var(--board-segment-active-bg)",
                    boxShadow: "var(--board-segment-active-shadow)",
                  }
                : undefined
            }
          >
            {option.label}
          </button>
        );
      })}
    </fieldset>
  );
}

export function LegendChips({
  items,
  hidden,
  onToggle,
}: {
  items: { key: string; label: string; color: string; detail?: string }[];
  hidden: Set<string>;
  onToggle: (key: string) => void;
}) {
  const { t } = useLingui();
  return (
    <fieldset
      aria-label={t`Legend`}
      className="m-0 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-0 p-0"
    >
      {items.map((item) => {
        const off = hidden.has(item.key);
        return (
          <button
            key={item.key}
            type="button"
            aria-pressed={!off}
            onClick={() => onToggle(item.key)}
            className={`board-focusable inline-flex min-h-7 items-center gap-1.5 rounded-full px-2 py-1.5 text-[11px] transition-opacity ${
              off ? "opacity-40 line-through" : ""
            }`}
          >
            <span
              className="size-2 shrink-0 rounded-[2px]"
              style={{ background: item.color }}
              aria-hidden="true"
            />
            <span>{item.label}</span>
            {item.detail ? (
              <span className="text-muted-foreground tabular-nums">{item.detail}</span>
            ) : null}
          </button>
        );
      })}
    </fieldset>
  );
}
