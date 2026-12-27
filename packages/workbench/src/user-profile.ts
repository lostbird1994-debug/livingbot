/**
 * The turn's global user section is built where the profile is defined, so the turn and the
 * profile dialog cannot disagree about the format.
 */
export {
  USER_PROFILE_AVATAR_MAX_CHARS,
  USER_PROFILE_GLOBAL_DOC,
  USER_PROFILE_MAX_DOC,
  USER_PROFILE_MAX_NAME,
  userProfileSection,
} from "../../contracts/src/user-profile.ts";
export type { UserProfileSnapshot } from "../../contracts/src/user-profile.ts";
