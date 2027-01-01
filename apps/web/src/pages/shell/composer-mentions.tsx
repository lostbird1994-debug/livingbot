import { t } from "@lingui/core/macro";
import type { ArtifactKind } from "@livingbot/contracts";
import { artifactKind } from "@livingbot/contracts";
import type { ComposerMention, ComposerMentionBinding } from "@livingbot/core";
import { composerMentionSegments, mentionChipKey } from "@livingbot/core";
import { BotAvatar, resolvePersonaColorDef } from "@livingbot/ui-web";
import {
  BookOpen,
  ChevronRight,
  Clock,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  Folder,
  FolderOpen,
  Presentation,
  Puzzle,
  X,
} from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SOURCE_KINDS } from "../warehouse/format";
import type { SourceKind } from "../warehouse/types";
import { FALLBACK_BOT_COLOR } from "./chat-shared";

const OUTPUT_ICONS: Record<ArtifactKind, typeof File> = {
  image: FileImage,
  pdf: FileText,
  word: FileType,
  sheet: FileSpreadsheet,
  slide: Presentation,
  code: FileCode,
  text: FileText,
  video: FileVideo,
  audio: FileAudio,
  archive: FileArchive,
  file: File,
};

function sourceVisual(kind?: string) {
  return kind && kind in SOURCE_KINDS ? SOURCE_KINDS[kind as SourceKind] : undefined;
}

/**
 * The little mark a mention carries wherever it is drawn (picker rows, sent bubbles): a type
 * icon for routines/connectors/files/outputs, or the round G / @ badge for groups.
 */
export function MentionKindIcon({
  kind,
  name = "",
  fileKind,
  mimeType,
  size = 16,
  className,
}: {
  kind: ComposerMention["kind"];
  name?: string;
  fileKind?: "file" | "dir";
  mimeType?: string;
  size?: number;
  className?: string;
}) {
  if (kind === "group" || kind === "everyone") {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          fontSize: Math.max(8, Math.round(size * 0.62)),
        }}
        className="grid shrink-0 place-items-center rounded-full bg-current/15 font-bold leading-none"
      >
        {kind === "group" ? "G" : "@"}
      </span>
    );
  }
  const iconClass = `shrink-0 ${className ?? ""}`;
  if (kind === "routine") return <Clock size={size} strokeWidth={1.8} className={iconClass} />;
  if (kind === "connector") return <Puzzle size={size} strokeWidth={1.8} className={iconClass} />;
  if (kind === "file") {
    const Icon = fileKind === "dir" ? Folder : FileText;
    return <Icon size={size} strokeWidth={1.8} className={iconClass} />;
  }
  if (kind === "artifact") {
    const Icon = OUTPUT_ICONS[artifactKind(mimeType ?? "", name)];
    return <Icon size={size} strokeWidth={1.8} className={iconClass} />;
  }
  if (kind === "source") return <BookOpen size={size} strokeWidth={1.8} className={iconClass} />;
  return null;
}

export function MentionOptionIcon({ mention }: { mention: ComposerMention }) {
  // Routine rows read cleaner without a leading clock; the category row already carries the cue.
  if (mention.kind === "routine") return null;
  if (mention.kind === "connector") {
    return <Puzzle size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
  }
  if (mention.kind === "file") {
    const Icon = mention.fileKind === "dir" ? Folder : FileText;
    return <Icon size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
  }
  if (mention.kind === "artifact") {
    const Icon = OUTPUT_ICONS[artifactKind(mention.mimeType ?? "", mention.name)];
    return <Icon size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
  }
  if (mention.kind === "source") {
    const visual = sourceVisual(mention.sourceKind);
    if (!visual) {
      return <BookOpen size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
    }
    const Icon = visual.icon;
    return (
      <span
        aria-hidden="true"
        className="grid size-4 shrink-0 place-items-center rounded-[4px]"
        style={{ backgroundColor: visual.bg, color: visual.fg }}
      >
        <Icon size={11} strokeWidth={2} />
      </span>
    );
  }
  if (mention.kind === "group") {
    return (
      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-accent text-[9px] text-foreground/75">
        G
      </span>
    );
  }
  if (mention.kind === "everyone") {
    return (
      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-accent text-[9px] text-foreground/75">
        @
      </span>
    );
  }
  return (
    <BotAvatar
      avatarSet={mention.avatarSet}
      color={mention.color ?? FALLBACK_BOT_COLOR}
      identity={mention.id}
      size={16}
    />
  );
}

function MentionCardIcon({ mention }: { mention: ComposerMention }) {
  if (mention.kind === "routine") {
    return <Clock size={12} strokeWidth={1.7} className="text-muted-foreground/70" />;
  }
  if (mention.kind === "connector") {
    return <Puzzle size={12} strokeWidth={1.7} className="text-muted-foreground/70" />;
  }
  if (mention.kind === "file") {
    const Icon = mention.fileKind === "dir" ? Folder : FileText;
    return <Icon size={12} strokeWidth={1.7} className="text-muted-foreground/70" />;
  }
  if (mention.kind === "artifact") {
    const Icon = OUTPUT_ICONS[artifactKind(mention.mimeType ?? "", mention.name)];
    return <Icon size={12} strokeWidth={1.7} className="text-muted-foreground/70" />;
  }
  if (mention.kind === "source") {
    const visual = sourceVisual(mention.sourceKind);
    if (!visual) {
      return <BookOpen size={12} strokeWidth={1.7} className="text-muted-foreground/70" />;
    }
    const Icon = visual.icon;
    return <Icon size={12} strokeWidth={1.9} style={{ color: visual.fg }} aria-hidden="true" />;
  }
  if (mention.kind === "group" || mention.kind === "everyone") {
    return (
      <span className="grid size-3 place-items-center rounded-full bg-accent text-[9px] leading-none text-foreground/75">
        {mention.kind === "group" ? "G" : "@"}
      </span>
    );
  }
  return (
    <BotAvatar
      avatarSet={mention.avatarSet}
      color={mention.color ?? FALLBACK_BOT_COLOR}
      identity={mention.id}
      size={12}
    />
  );
}

export type MentionPickerCategory = "routines" | "connectors" | "artifacts" | "sources";

type MentionPickerOptionBase = {
  key: string;
  label: string;
  meta?: string;
  section?: string;
};

export type MentionPickerTopOption =
  | (MentionPickerOptionBase & { type: "mention"; mention: ComposerMention })
  | (MentionPickerOptionBase & { type: "category"; category: MentionPickerCategory });

export type MentionPickerSubmenuOption = MentionPickerOptionBase & {
  type: "mention";
  mention: ComposerMention;
};

export type MentionPickerSubmenu = {
  category: MentionPickerCategory;
  label: string;
  options: MentionPickerSubmenuOption[];
  loading?: boolean;
  error?: string | null;
  empty?: string;
};

function PickerRowIcon({
  option,
}: {
  option: MentionPickerTopOption | MentionPickerSubmenuOption;
}) {
  if (option.type === "mention") return <MentionOptionIcon mention={option.mention} />;
  if (option.type === "category") {
    if (option.category === "routines")
      return <Clock size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
    if (option.category === "connectors")
      return <Puzzle size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
    if (option.category === "artifacts")
      return <FolderOpen size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
    return <BookOpen size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
  }
  return <FileText size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />;
}

const PICKER_PANEL =
  "rk-thin-scroll w-[300px] max-w-full max-h-[320px] overflow-y-auto overscroll-contain rounded-[12px] border border-border bg-background p-1 shadow-[0_8px_24px_-12px_rgba(15,23,42,0.28)]";

function pickerRowClass(highlighted: boolean): string {
  return `flex h-8 w-full items-center gap-2 rounded-[8px] px-2 text-start text-[13px] leading-none transition-colors ${
    highlighted ? "bg-accent text-foreground" : "text-foreground hover:bg-accent"
  }`;
}

function PickerRowBody({ option }: { option: MentionPickerTopOption | MentionPickerSubmenuOption }) {
  const category = option.type === "category";
  return (
    <>
      <PickerRowIcon option={option} />
      <span dir="auto" className="min-w-0 flex-1 truncate">
        {option.label}
      </span>
      {option.meta ? (
        <span
          dir="auto"
          className="max-w-[45%] shrink-0 truncate text-[11px] text-muted-foreground"
        >
          {option.meta}
        </span>
      ) : null}
      {category ? (
        <ChevronRight size={14} strokeWidth={1.8} className="shrink-0 text-muted-foreground" />
      ) : null}
    </>
  );
}

/** Compact, scrollable `@` menu with a second-level panel for large collections. */
export function MentionPicker({
  id,
  options,
  activeKey,
  submenu,
  onHover,
  onSelect,
}: {
  id: string;
  options: MentionPickerTopOption[];
  activeKey: string | null;
  submenu: MentionPickerSubmenu | null;
  onHover: (
    option: MentionPickerTopOption | MentionPickerSubmenuOption,
    region: "top" | "sub",
  ) => void;
  onSelect: (option: MentionPickerTopOption | MentionPickerSubmenuOption) => void;
}) {
  const topRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [openLeft, setOpenLeft] = useState(false);
  const topIndex = options.findIndex((option) => option.key === activeKey);
  const subOptions = submenu?.options ?? [];
  const subIndex = subOptions.findIndex((option) => option.key === activeKey);
  const inSubmenu = submenu !== null && subIndex >= 0;
  const parentIndex = submenu
    ? options.findIndex(
        (option) => option.type === "category" && option.category === submenu.category,
      )
    : -1;
  const activeTop = topIndex >= 0 ? topIndex : parentIndex >= 0 ? parentIndex : 0;
  const activeSub = subIndex;

  // Beside the main panel by default; when the composer sits near the right edge, open the
  // second level to the left so it never hangs off the viewport.
  useLayoutEffect(() => {
    if (!submenu) {
      setOpenLeft(false);
      return;
    }
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const needed = 300 + 8;
    setOpenLeft(window.innerWidth - rect.right < needed && rect.left >= needed);
  }, [submenu]);

  useEffect(() => {
    const scope = inSubmenu ? subRef.current : topRef.current;
    const active = scope?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (active && typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ block: "nearest" });
    }
  }, [activeKey, submenu, inSubmenu]);

  let lastSection: string | undefined;
  let lastSubSection: string | undefined;
  return (
    <div
      ref={shellRef}
      className="relative mb-2 w-fit max-w-full"
      data-testid="mention-picker-shell"
    >
      <div
        ref={topRef}
        id={id}
        role="listbox"
        aria-label={t`Mentions`}
        data-testid="mention-picker"
        className={PICKER_PANEL}
      >
        {options.map((option, index) => {
          const highlighted = index === activeTop;
          const showSection = Boolean(option.section) && option.section !== lastSection;
          if (option.section) lastSection = option.section;
          const optionId = `${id}-option-${index}`;
          return (
            <Fragment key={option.key}>
              {showSection ? (
                <div className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                  {option.section}
                </div>
              ) : null}
              <button
                id={optionId}
                type="button"
                role="option"
                aria-selected={highlighted}
                aria-label={option.type === "mention" ? option.mention.name : option.label}
                data-category={option.type === "category" ? option.category : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(option)}
                onMouseMove={() => onHover(option, "top")}
                className={pickerRowClass(highlighted)}
              >
                <PickerRowBody option={option} />
              </button>
            </Fragment>
          );
        })}
      </div>
      {submenu ? (
        // Anchored beside the main list instead of sharing its flex row, so opening a
        // second level never reflows or lifts the panel the reader is pointing at.
        <div className={`absolute top-0 z-20 ${openLeft ? "right-full pr-2" : "left-full pl-2"}`}>
          <div
            ref={subRef}
            id={`${id}-submenu`}
            role="listbox"
            aria-label={submenu.label}
            data-testid="mention-submenu"
            data-category={submenu.category}
            className={PICKER_PANEL}
          >
            {submenu.loading ? (
              <div className="px-2 py-2 text-[12px] text-muted-foreground">{t`Loading…`}</div>
            ) : null}
            {submenu.error ? (
              <div role="alert" className="px-2 py-2 text-[12px] text-destructive">
                {submenu.error}
              </div>
            ) : null}
            {!submenu.loading && !submenu.error && subOptions.length === 0 && submenu.empty ? (
              <div className="px-2 py-2 text-[12px] text-muted-foreground">{submenu.empty}</div>
            ) : null}
            {!submenu.loading && !submenu.error
              ? subOptions.map((option, index) => {
                  const highlighted = index === activeSub;
                  const optionId = `${id}-sub-${index}`;
                  const showSection =
                    Boolean(option.section) && option.section !== lastSubSection;
                  if (option.section) lastSubSection = option.section;
                  return (
                    <Fragment key={option.key}>
                      {showSection ? (
                        <div className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                          {option.section}
                        </div>
                      ) : null}
                      <button
                        id={optionId}
                        type="button"
                        role="option"
                        aria-selected={highlighted}
                        aria-label={option.mention.name}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => onSelect(option)}
                        onMouseMove={() => onHover(option, "sub")}
                        className={pickerRowClass(highlighted)}
                      >
                        <PickerRowBody option={option} />
                      </button>
                    </Fragment>
                  );
                })
              : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ComposerMentionHighlights({
  ref,
  text,
  bindings,
  targets,
  className,
}: {
  ref: Ref<HTMLDivElement>;
  text: string;
  bindings: readonly ComposerMentionBinding[];
  targets: readonly ComposerMention[];
  className: string;
}) {
  const current = new Map(targets.map((target) => [mentionChipKey(target), target]));
  return (
    <div ref={ref} inert aria-hidden className={className}>
      {composerMentionSegments(text, bindings).map((segment, index) => {
        const binding = segment.binding;
        if (!binding) return <Fragment key={index}>{segment.text}</Fragment>;
        const mention = current.get(mentionChipKey(binding.mention)) ?? binding.mention;
        return (
          <span
            key={index}
            data-testid="mention-chip"
            data-mention-kind={mention.kind}
            className="rounded-full bg-accent ring-1 ring-accent box-decoration-clone"
            style={
              mention.kind === "bot" && mention.color
                ? { color: resolvePersonaColorDef(mention.id, mention.color).light }
                : undefined
            }
          >
            <span className="relative text-transparent">
              @
              <span className="absolute inset-0 grid place-items-center">
                <MentionCardIcon mention={mention} />
              </span>
            </span>
            {segment.text.slice(1)}
          </span>
        );
      })}
      {text.endsWith("\n") ? " " : null}
    </div>
  );
}

/** The selected skill, shown before the draft in the composer field. */
export function ComposerChip({
  icon,
  label,
  removeLabel,
  onRemove,
  ...props
}: {
  icon: ReactNode;
  label: string;
  removeLabel: string;
  onRemove: () => void;
} & ComponentProps<"span">) {
  return (
    <span
      {...props}
      className="inline-flex max-w-full items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[12.5px] leading-5 text-foreground"
    >
      {icon}
      <span dir="auto" className="truncate">
        {label}
      </span>
      <button
        type="button"
        aria-label={removeLabel}
        onClick={onRemove}
        className="-m-0.5 rounded-full p-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
      >
        <X size={12} strokeWidth={2} />
      </button>
    </span>
  );
}
