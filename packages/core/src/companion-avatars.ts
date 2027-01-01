import { avatarIdentitySeed } from "./avatar-shape.js";

/** One of the ten little characters a Bot can wear as its default avatar. */
export interface CompanionAvatarCharacter {
  id: string;
  name: string;
  species: string;
  trait: string;
  /** The character's own pastel tone; also tints the blush when the bot has no usable color. */
  tint: string;
  /**
   * Stable numeric key saved in `#hex::mate_N`. It is the character's original slot in the
   * sixteen-avatar cast, so saved pins and hashed identities keep the same character no matter
   * how the cast is ordered or trimmed. Never renumber an existing character.
   */
  code: number;
}

/**
 * The current cast in its stable identity order (`code` ascending). Do not reorder for display:
 * use `companionAvatarsInDisplayOrder()` for the picker. Identities hash onto the original
 * sixteen slots through `LEGACY_CAST_SLOTS`, so trimming or reordering the cast never reassigns
 * a bot that still owns one of these characters.
 */
export const COMPANION_AVATARS = [
  { id: "cat", name: "猫", species: "猫", trait: "慵懒", tint: "#f9ddd0", code: 0 },
  { id: "pumpkin", name: "南瓜灯", species: "南瓜灯", trait: "暖光", tint: "#ffe2b0", code: 1 },
  { id: "owl", name: "猫头鹰", species: "猫头鹰", trait: "话多", tint: "#dcdff0", code: 2 },
  { id: "pelican", name: "鹈鹕", species: "鹈鹕", trait: "路痴", tint: "#d6e9e4", code: 3 },
  { id: "rabbit", name: "兔子", species: "兔子", trait: "胆小", tint: "#f7e0e6", code: 6 },
  { id: "frog", name: "青蛙", species: "青蛙", trait: "淡定", tint: "#d9ecd3", code: 7 },
  { id: "fox", name: "狐狸", species: "狐狸", trait: "机灵", tint: "#f8dccd", code: 9 },
  { id: "mickey", name: "米奇", species: "米奇", trait: "乐观", tint: "#f6dfd8", code: 10 },
  { id: "pierrot", name: "皮埃罗", species: "皮埃罗", trait: "爱哭", tint: "#f0d9de", code: 13 },
  { id: "dino", name: "恐龙", species: "恐龙", trait: "呆萌", tint: "#f6dfb8", code: 15 },
] as const satisfies readonly CompanionAvatarCharacter[];

export type CompanionAvatarId = (typeof COMPANION_AVATARS)[number]["id"];

export const COMPANION_AVATAR_COUNT = COMPANION_AVATARS.length;

/** The order the picker and sample sheets show the cast in; purely visual, never persisted. */
export const COMPANION_AVATAR_DISPLAY_ORDER = [
  "pelican",
  "fox",
  "dino",
  "frog",
  "rabbit",
  "cat",
  "owl",
  "mickey",
  "pumpkin",
  "pierrot",
] as const satisfies readonly CompanionAvatarId[];

/** The original sixteen-slot cast identities hash onto; removed characters are null. */
const LEGACY_CAST_SLOTS: readonly (CompanionAvatarId | null)[] = [
  "cat",
  "pumpkin",
  "owl",
  "pelican",
  null,
  null,
  "rabbit",
  "frog",
  null,
  "fox",
  "mickey",
  null,
  null,
  "pierrot",
  null,
  "dino",
];

function wrapIndex(index: number): number {
  return ((index % COMPANION_AVATAR_COUNT) + COMPANION_AVATAR_COUNT) % COMPANION_AVATAR_COUNT;
}

/**
 * The cast index a bot wears; stable for as long as its identity stays the same, and
 * unaffected by display order. Identities hash over the original sixteen slots so existing
 * bots keep their character; slots of removed characters fall back deterministically.
 */
export function companionAvatarIndex(identity: string): number {
  const seed = avatarIdentitySeed(identity);
  const legacyId = LEGACY_CAST_SLOTS[seed % LEGACY_CAST_SLOTS.length];
  if (legacyId) {
    const index = COMPANION_AVATARS.findIndex((character) => character.id === legacyId);
    if (index >= 0) return index;
  }
  return seed % COMPANION_AVATARS.length;
}

export function companionAvatarAt(index: number): CompanionAvatarCharacter {
  return COMPANION_AVATARS[wrapIndex(index)]!;
}

/** Resolve a saved `#hex::mate_N` pin to its character; undefined for malformed or retired codes. */
export function companionAvatarForCode(code: number): CompanionAvatarCharacter | undefined {
  return COMPANION_AVATARS.find((character) => character.code === code);
}

/** The character a bot wears, chosen by its identity (its id). */
export function companionAvatarFor(identity: string): CompanionAvatarCharacter {
  return companionAvatarAt(companionAvatarIndex(identity));
}

/** The cast in the order the picker and sample sheets show it. */
export function companionAvatarsInDisplayOrder(): CompanionAvatarCharacter[] {
  return COMPANION_AVATAR_DISPLAY_ORDER.map(
    (id) => COMPANION_AVATARS.find((character) => character.id === id)!,
  );
}

/** A stable identity whose avatar is the character at `index`, for previews before a bot exists. */
export function companionAvatarSampleIdentity(index: number): string {
  const wanted = wrapIndex(index);
  for (let attempt = 0; ; attempt++) {
    const identity = `companion-${wanted}-${attempt}`;
    if (companionAvatarIndex(identity) === wanted) return identity;
  }
}
