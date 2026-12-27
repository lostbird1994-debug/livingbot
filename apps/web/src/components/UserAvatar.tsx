import { UserRound } from "lucide-react";
import type { UserProfile } from "../lib/user-profile";

/** The local user's picture: their uploaded avatar, the first letter of their name, or a person. */
export function UserAvatar({
  profile,
  size = 32,
  className = "",
}: {
  profile: Pick<UserProfile, "name" | "avatar">;
  size?: number;
  className?: string;
}) {
  const initial = profile.name.trim().match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? null;
  return (
    <span
      aria-hidden="true"
      data-testid="user-avatar"
      className={`inline-grid shrink-0 place-items-center overflow-hidden rounded-full bg-primary text-primary-foreground select-none ${className}`}
      style={{ width: size, height: size }}
    >
      {profile.avatar ? (
        <img src={profile.avatar} alt="" className="size-full object-cover" />
      ) : initial ? (
        <span className="font-medium leading-none" style={{ fontSize: Math.round(size * 0.42) }}>
          {initial}
        </span>
      ) : (
        <UserRound style={{ width: Math.round(size * 0.55), height: Math.round(size * 0.55) }} strokeWidth={1.8} />
      )}
    </span>
  );
}
