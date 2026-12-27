/**
 * The user's own profile, shared by every bot in this installation: how they are addressed,
 * their picture, and the global USER.md text every turn receives.
 *
 * Each bot keeps its own USER.md inside its workspace (the "用户身份" of its role card). This
 * global one is added on top for all bots, is edited only from the user's profile dialog, and
 * is not something a bot rewrites.
 */
export const USER_PROFILE_GLOBAL_DOC = "USER.md";

/** Long enough for a real name, short enough to stay one line in a prompt. */
export const USER_PROFILE_MAX_NAME = 60;

/** Enough for a short introduction; the per-bot USER.md and shared rules carry longer notes. */
export const USER_PROFILE_MAX_DOC = 4000;

/** A downscaled avatar data URL; keeps the stored profile small. */
export const USER_PROFILE_AVATAR_MAX_CHARS = 1_500_000;

export type UserProfileSnapshot = {
  name: string;
  /** Data URL (image/webp, image/png, image/jpeg or image/gif), or null when none is set. */
  avatar: string | null;
  /** Body of the global USER.md. */
  userDoc: string;
};

/**
 * The section every bot receives when the user has filled anything in. The heading is kept
 * because a bare paragraph would read as one more work method or rule; "" means nothing is sent.
 */
export function userProfileSection(
  profile: { name?: string; userDoc?: string } | undefined,
): string {
  const name = typeof profile?.name === "string" ? profile.name.trim().slice(0, USER_PROFILE_MAX_NAME) : "";
  const doc = typeof profile?.userDoc === "string" ? profile.userDoc.trim().slice(0, USER_PROFILE_MAX_DOC) : "";
  if (!name && !doc) return "";
  const lines = ["## 关于用户（全局 USER.md，用户在个人资料里填写，对所有 Bot 都有效）"];
  if (name) lines.push(`- 称呼：${name}`);
  if (doc) lines.push(doc);
  return lines.join("\n");
}
