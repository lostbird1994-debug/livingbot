export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { key: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <fieldset
      aria-label={label}
      className="m-0 inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-full border border-border p-0.5"
      style={{ background: "var(--board-control-bg)" }}
    >
      {options.map((option) => {
        const active = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.key)}
            className={`board-focusable rounded-full px-2.5 py-1 text-[11px] leading-4 whitespace-nowrap transition-colors ${
              active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
            style={active ? { background: "var(--board-active-bg)" } : undefined}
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
  return (
    <fieldset
      aria-label="图例"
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
            className={`board-focusable inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-[11px] transition-opacity ${
              off ? "opacity-40 line-through" : ""
            }`}
          >
            <span
              className="size-2 shrink-0 rounded-sm"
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
