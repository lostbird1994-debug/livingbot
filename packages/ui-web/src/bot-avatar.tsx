import type { BotAvatarSet } from "@livingbot/contracts";
import type { BotColorDef, LogoAvatarActivity } from "@livingbot/core";
import {
  ACTIVE_RUN_STATUSES,
  BOT_AVATAR_COLORS,
  BOT_COLOR_LIST,
  companionAvatarAt,
  companionAvatarFor,
  companionAvatarForCode,
  DEFAULT_BOT_AVATAR_COLOR,
  resolvePersonaColorDef,
} from "@livingbot/core";
import { memo, useMemo } from "react";
import type { CompanionAvatarState } from "./companion-avatar.js";
import { CompanionAvatar } from "./companion-avatar.js";
import { cn } from "./lib/utils.js";
import "./styles.css";

export type { BotColorDef };
export { BOT_AVATAR_COLORS, BOT_COLOR_LIST, DEFAULT_BOT_AVATAR_COLOR, resolvePersonaColorDef };

/** At this size an avatar is a page's subject, not a list icon: its ring orbits slowly. */
const HERO_AVATAR_SIZE = 56;

function avatarTier(size: number): "hero" | undefined {
  return size >= HERO_AVATAR_SIZE ? "hero" : undefined;
}

export function parseBotAvatar(
  rawColor: string,
  _identity?: string,
): {
  color: string;
  /** A pinned companion character (`#hex::mate_N`); absent means "this bot's own character". */
  companionCode?: number;
  isImage: boolean;
  imageUrl?: string;
} {
  if (!rawColor) return { color: "#F97316", isImage: false };
  // Only data: image URLs are rendered. Arbitrary http(s)/blob values in `color`
  // must not become <img src> (SSRF / tracking when other members view the bot).
  if (rawColor.startsWith("data:image/")) {
    return { color: "#F97316", isImage: true, imageUrl: rawColor };
  }
  if (rawColor.includes("::mate_")) {
    const parts = rawColor.split("::mate_");
    const color = parts[0] || "#F97316";
    const rawCode = parts[1] ?? "";
    const parsedCode = /^\d+$/.test(rawCode) ? Number(rawCode) : Number.NaN;
    const character = Number.isSafeInteger(parsedCode)
      ? companionAvatarForCode(parsedCode)
      : undefined;
    if (!character) return { color, isImage: false };
    return { color, companionCode: character.code, isImage: false };
  }
  // Retired studio shapes: the geometric mascots are gone, the bot's colour is kept.
  if (rawColor.includes("::shape_")) {
    return { color: rawColor.split("::shape_")[0] || "#F97316", isImage: false };
  }
  return { color: rawColor, isImage: false };
}

const AVATAR_HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function defaultBotAvatarValue(rawColor: string): string {
  const parsed = parseBotAvatar(rawColor);
  if (rawColor && !parsed.isImage && AVATAR_HEX.test(parsed.color)) return parsed.color;
  return DEFAULT_BOT_AVATAR_COLOR;
}

export interface BotAvatarProps {
  color: string;
  /** Kept for stored records; every drawn avatar is one of the sixteen companion animals. */
  avatarSet?: BotAvatarSet;
  activity?: LogoAvatarActivity;
  size?: number;
  status?: string;
  identity?: string;
  /** A short-lived expression (e.g. "happy" for a moment after plain praise). */
  mood?: "happy";
  /** Explicit companion state (idle / listening / thinking / speaking / sleeping / happy). */
  state?: CompanionAvatarState;
  className?: string;
}

export const BotAvatar = memo(function BotAvatar({
  color,
  size = 36,
  status,
  identity = "",
  mood,
  state,
  className,
}: BotAvatarProps) {
  const isWorking = ACTIVE_RUN_STATUSES.some((s) => s === status);

  const parsed = useMemo(() => parseBotAvatar(color, identity), [color, identity]);
  const effectiveId = identity || parsed.color || "agent";

  const colorDef = useMemo(
    () => resolvePersonaColorDef(effectiveId, parsed.color),
    [effectiveId, parsed.color],
  );

  if (parsed.isImage && parsed.imageUrl) {
    const tier = avatarTier(size);
    return (
      <div
        className={cn("livingbot-bot-avatar relative shrink-0 select-none", className)}
        data-working={isWorking}
        data-tier={tier}
        style={{ width: size, height: size }}
      >
        <div className="livingbot-bot-avatar-picture relative flex h-full w-full items-center justify-center overflow-hidden rounded-full border border-border bg-secondary">
          <img src={parsed.imageUrl} alt="" className="h-full w-full object-cover" />
        </div>
        {/* Kept mounted so the last ring can finish leaving before the layer fades. */}
        {tier === "hero" ? (
          <span className="livingbot-bot-avatar-ripple" aria-hidden="true" />
        ) : null}
        {isWorking ? (
          <svg
            className="livingbot-bot-avatar-ring livingbot-bot-avatar-ring-working absolute pointer-events-none"
            style={{
              inset: -4,
              width: size + 8,
              height: size + 8,
            }}
            viewBox="0 0 48 48"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="24"
              cy="24"
              r="22"
              className="stroke-status-working"
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeDasharray="45 80"
            />
          </svg>
        ) : null}
      </div>
    );
  }

  const pinned =
    parsed.companionCode === undefined ? undefined : companionAvatarForCode(parsed.companionCode);
  const character = pinned ?? companionAvatarFor(effectiveId);

  return (
    <CompanionAvatar
      character={character}
      color={colorDef.hex}
      identity={effectiveId}
      size={size}
      isWorking={isWorking}
      mood={mood}
      state={state}
      className={className}
    />
  );
});

/** A single button in the sixteen-character picker. */
export function BotShapePreview({
  characterIndex,
  identity,
  label,
  color,
  selected,
  onClick,
}: {
  /** Pin a companion character; omit it to preview the one `identity` hashes to. */
  characterIndex?: number;
  identity?: string;
  label?: string;
  color: string;
  selected?: boolean;
  onClick?: () => void;
}) {
  const colorDef = resolvePersonaColorDef("preview", color);
  const character =
    characterIndex === undefined
      ? companionAvatarFor(identity ?? "preview")
      : companionAvatarAt(characterIndex);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label ?? character.name}
      aria-pressed={selected ?? false}
      className={cn(
        "relative flex size-11 items-center justify-center rounded-xl transition-transform hover:scale-105 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover",
        selected
          ? "ring-2 ring-primary ring-offset-2 ring-offset-popover bg-white/10"
          : "hover:bg-white/5",
      )}
    >
      <CompanionAvatar
        character={character}
        color={colorDef.hex}
        identity={identity ?? `companion-${character.id}`}
        size={34}
        isWorking={false}
      />
    </button>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <div className="flex h-11 w-11 items-center justify-center gap-1.5 rounded-full bg-card">
        <span className="h-4 w-[7px] rounded-full bg-primary" />
        <span className="h-4 w-[7px] rounded-full bg-primary" />
      </div>
      <span className="font-[Aeonik,ui-sans-serif] text-[28px] tracking-tight text-foreground">
        LivingBot
      </span>
    </div>
  );
}
