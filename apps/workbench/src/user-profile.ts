import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { UserProfileSnapshot } from "../../../packages/workbench/src/user-profile.ts";
import {
  USER_PROFILE_AVATAR_MAX_CHARS,
  USER_PROFILE_GLOBAL_DOC,
  USER_PROFILE_MAX_DOC,
  USER_PROFILE_MAX_NAME,
  userProfileSection,
} from "../../../packages/workbench/src/user-profile.ts";

/** An uploaded picture is stored as a data URL; anything else is refused. */
const AVATAR_PATTERN = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+=*$/;

function profileFile(root: string) {
  return join(root, "user-profile.json");
}

/** The global USER.md, one file shared by every bot. */
function globalUserDocFile(root: string) {
  return join(root, USER_PROFILE_GLOBAL_DOC);
}

async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function readAvatar(value: unknown): string | null {
  return typeof value === "string" && value.length <= USER_PROFILE_AVATAR_MAX_CHARS && AVATAR_PATTERN.test(value)
    ? value
    : null;
}

export async function readUserProfile(root: string): Promise<UserProfileSnapshot> {
  let stored: Record<string, unknown> = {};
  const raw = await readText(profileFile(root));
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        stored = parsed as Record<string, unknown>;
    } catch {
      // A damaged file reads as an empty profile; the next save rewrites it.
    }
  }
  return {
    name: typeof stored.name === "string" ? stored.name.slice(0, USER_PROFILE_MAX_NAME) : "",
    avatar: readAvatar(stored.avatar),
    userDoc: (await readText(globalUserDocFile(root))).slice(0, USER_PROFILE_MAX_DOC),
  };
}

/** Partial update: only keys present in the input change; blank text clears the value. */
export async function writeUserProfile(
  root: string,
  input: Record<string, unknown>,
): Promise<UserProfileSnapshot> {
  const current = await readUserProfile(root);
  const next: UserProfileSnapshot = { ...current };
  let profileChanged = false;
  let docChanged = false;
  if ("name" in input) {
    if (typeof input.name !== "string") throw new Error("名字格式不正确");
    const name = input.name.trim().slice(0, USER_PROFILE_MAX_NAME);
    if (name !== next.name) profileChanged = true;
    next.name = name;
  }
  if ("avatar" in input) {
    const value = input.avatar;
    if (value !== null && typeof value !== "string") throw new Error("头像格式不正确");
    const avatar = value === null || value === "" ? null : value;
    if (avatar !== null && avatar.length > USER_PROFILE_AVATAR_MAX_CHARS)
      throw new Error("头像图片过大");
    if (avatar !== null && !AVATAR_PATTERN.test(avatar)) throw new Error("头像格式不正确");
    if (avatar !== next.avatar) profileChanged = true;
    next.avatar = avatar;
  }
  if ("userDoc" in input) {
    if (typeof input.userDoc !== "string") throw new Error("用户说明格式不正确");
    if (input.userDoc.length > USER_PROFILE_MAX_DOC)
      throw new Error(`用户说明不能超过 ${USER_PROFILE_MAX_DOC} 字`);
    if (input.userDoc !== next.userDoc) docChanged = true;
    next.userDoc = input.userDoc;
  }
  await mkdir(root, { recursive: true });
  if (profileChanged)
    await writeFile(
      profileFile(root),
      `${JSON.stringify({ name: next.name, avatar: next.avatar }, null, 2)}\n`,
      { mode: 0o600 },
    );
  if (docChanged) await writeFile(globalUserDocFile(root), next.userDoc, { mode: 0o600 });
  return next;
}

/** The system-prompt section for a turn, or "" when the user has filled nothing in. */
export async function userProfileGuidance(root: string): Promise<string> {
  try {
    return userProfileSection(await readUserProfile(root));
  } catch {
    // A broken profile must not cost the turn its guidance.
    return "";
  }
}
