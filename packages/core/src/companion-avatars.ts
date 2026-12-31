import { avatarIdentitySeed } from "./avatar-shape.js";

/** One of the sixteen little animals a Bot can wear as its default avatar. */
export interface CompanionAvatarCharacter {
  id: string;
  name: string;
  species: string;
  trait: string;
  /** The character's own pastel tone; also tints the blush when the bot has no usable color. */
  tint: string;
}

/**
 * The default avatar cast, in the order their illustrations are defined.
 * The order is part of the contract: identities hashed onto these indices keep their animal.
 */
export const COMPANION_AVATARS = [
  { id: "cat", name: "猫", species: "猫", trait: "慵懒", tint: "#f9ddd0" },
  { id: "capybara", name: "水豚", species: "水豚", trait: "慢悠悠", tint: "#ecdcb8" },
  { id: "owl", name: "猫头鹰", species: "猫头鹰", trait: "话多", tint: "#dcdff0" },
  { id: "pelican", name: "鹈鹕", species: "鹈鹕", trait: "路痴", tint: "#d6e9e4" },
  { id: "panda", name: "熊猫", species: "熊猫", trait: "憨", tint: "#e3e7e1" },
  { id: "shiba", name: "柴犬", species: "柴犬", trait: "元气", tint: "#f7e1c4" },
  { id: "rabbit", name: "兔子", species: "兔子", trait: "胆小", tint: "#f7e0e6" },
  { id: "frog", name: "青蛙", species: "青蛙", trait: "淡定", tint: "#d9ecd3" },
  { id: "penguin", name: "企鹅", species: "企鹅", trait: "正经", tint: "#dae3f0" },
  { id: "fox", name: "狐狸", species: "狐狸", trait: "机灵", tint: "#f8dccd" },
  { id: "hamster", name: "仓鼠", species: "仓鼠", trait: "贪吃", tint: "#f8e9cd" },
  { id: "koala", name: "考拉", species: "考拉", trait: "佛系", tint: "#e6e3dd" },
  { id: "seal", name: "海豹", species: "海豹", trait: "黏人", tint: "#d9e7ee" },
  { id: "hedgehog", name: "刺猬", species: "刺猬", trait: "害羞", tint: "#eedfd0" },
  { id: "whale", name: "鲸鱼", species: "鲸鱼", trait: "温柔", tint: "#dbe6f6" },
  { id: "dino", name: "恐龙", species: "恐龙", trait: "呆萌", tint: "#f6dfb8" },
] as const satisfies readonly CompanionAvatarCharacter[];

export type CompanionAvatarId = (typeof COMPANION_AVATARS)[number]["id"];

export const COMPANION_AVATAR_COUNT = COMPANION_AVATARS.length;

function wrapIndex(index: number): number {
  return ((index % COMPANION_AVATAR_COUNT) + COMPANION_AVATAR_COUNT) % COMPANION_AVATAR_COUNT;
}

/** The cast index a bot wears; stable for as long as its identity stays the same. */
export function companionAvatarIndex(identity: string): number {
  return avatarIdentitySeed(identity) % COMPANION_AVATAR_COUNT;
}

export function companionAvatarAt(index: number): CompanionAvatarCharacter {
  return COMPANION_AVATARS[wrapIndex(index)]!;
}

/** The character a bot wears, chosen by its identity (its id). */
export function companionAvatarFor(identity: string): CompanionAvatarCharacter {
  return companionAvatarAt(companionAvatarIndex(identity));
}

/** A stable identity whose avatar is the character at `index`, for previews before a bot exists. */
export function companionAvatarSampleIdentity(index: number): string {
  const wanted = wrapIndex(index);
  for (let attempt = 0; ; attempt++) {
    const identity = `companion-${wanted}-${attempt}`;
    if (companionAvatarIndex(identity) === wanted) return identity;
  }
}
