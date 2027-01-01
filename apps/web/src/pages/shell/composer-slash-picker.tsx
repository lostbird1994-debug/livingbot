import { t } from "@lingui/core/macro";
import type { AgentSkillCatalogEntry } from "@livingbot/contracts";
import type { Ref } from "react";
import { useEffect, useRef } from "react";

/** Soft, theme-safe tiles so each skill reads as its own object instead of a row of cubes. */
const SKILL_TILES: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: "#E8F1FD", fg: "#2F6FD0" },
  { bg: "#EAF6EE", fg: "#2E7D4F" },
  { bg: "#FDF1E3", fg: "#B26A1B" },
  { bg: "#F3ECFC", fg: "#6B46C1" },
  { bg: "#FDECEF", fg: "#C2415A" },
  { bg: "#E4F5F5", fg: "#1F7A7A" },
  { bg: "#EEF1F6", fg: "#475569" },
  { bg: "#FBF3DB", fg: "#8A6A12" },
];

function skillTile(name: string) {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  }
  return SKILL_TILES[hash % SKILL_TILES.length]!;
}

function skillInitial(name: string): string {
  const first = Array.from(name.trim())[0] ?? "";
  return first.toUpperCase();
}

/**
 * White, composer-width popover for the `/` skill menu: keyboard-driven, and capped in height so
 * filtering never moves the composer it hangs from.
 */
export function SlashPicker({
  id,
  skills,
  activeIndex,
  hiddenCount,
  panelRef,
  onHover,
  onSelect,
}: {
  id: string;
  skills: readonly AgentSkillCatalogEntry[];
  activeIndex: number;
  hiddenCount: number;
  panelRef?: Ref<HTMLDivElement>;
  onHover: (index: number) => void;
  onSelect: (skill: AgentSkillCatalogEntry) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const hasSkills = skills.length > 0;

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    if (active && typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, skills]);

  return (
    <div
      ref={panelRef}
      data-testid="slash-picker"
      onMouseDown={(event) => event.preventDefault()}
      className="pointer-events-auto absolute bottom-full left-0 z-20 mb-2 w-full overflow-hidden rounded-[14px] border border-border bg-background shadow-[0_18px_40px_-22px_rgba(15,23,42,0.38)]"
    >
      <div
        ref={listRef}
        id={id}
        role="listbox"
        aria-label={t`Skills`}
        className="rk-thin-scroll max-h-[304px] overflow-y-auto overscroll-contain p-1"
      >
        {skills.map((skill, index) => {
          const highlighted = index === activeIndex;
          return (
            <button
              id={`${id}-option-${index}`}
              key={skill.id}
              type="button"
              role="option"
              aria-selected={highlighted}
              aria-label={t`Skill ${skill.name}`}
              data-active={highlighted ? "true" : undefined}
              onMouseMove={() => onHover(index)}
              onClick={() => onSelect(skill)}
              className={`flex h-9 w-full items-center gap-2.5 rounded-[9px] px-2 text-start transition-colors ${
                highlighted ? "bg-accent" : "hover:bg-accent/60"
              }`}
            >
              <span
                aria-hidden="true"
                className="grid size-6 shrink-0 place-items-center rounded-[7px] text-[11px] font-semibold"
                style={{
                  backgroundColor: skillTile(skill.name).bg,
                  color: skillTile(skill.name).fg,
                }}
              >
                {skillInitial(skill.name)}
              </span>
              <span
                dir="auto"
                className="max-w-[38%] shrink-0 truncate text-[13px] font-medium text-foreground"
              >
                {skill.name}
              </span>
              <span
                dir="auto"
                title={skill.description}
                className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground"
              >
                {skill.description}
              </span>
            </button>
          );
        })}
        {hasSkills && hiddenCount > 0 ? (
          <div className="px-2 py-1.5 text-[11.5px] text-muted-foreground/80">
            {t`${hiddenCount} more skills — keep typing to filter`}
          </div>
        ) : null}
        {!hasSkills ? (
          <div className="px-3 pb-2 pt-3 text-center">
            <p className="text-[12.5px] text-foreground/80">{t`No matching skills`}</p>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              {t`Keep typing, or press Esc to clear`}
            </p>
          </div>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
        {hasSkills ? <span>{t`↑↓ to select · Enter to confirm`}</span> : <span />}
        <span>{t`Esc to close`}</span>
      </div>
    </div>
  );
}
