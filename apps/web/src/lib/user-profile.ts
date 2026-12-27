import {
  USER_PROFILE_MAX_DOC,
  USER_PROFILE_MAX_NAME,
  type UserProfileSnapshot,
} from "@livingbot/contracts";
import { useEffect, useSyncExternalStore } from "react";
import { localVoiceFetch } from "./local-workbench";

/** The local user's profile: how bots address them, their picture, and the global USER.md. */
export type UserProfile = UserProfileSnapshot;

const EMPTY: UserProfile = { name: "", avatar: null, userDoc: "" };

let profile: UserProfile = EMPTY;
let loaded = false;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function normalize(value: unknown): UserProfile {
  const data = (value ?? {}) as Record<string, unknown>;
  return {
    name: typeof data.name === "string" ? data.name.slice(0, USER_PROFILE_MAX_NAME) : "",
    avatar: typeof data.avatar === "string" && data.avatar ? data.avatar : null,
    userDoc: typeof data.userDoc === "string" ? data.userDoc.slice(0, USER_PROFILE_MAX_DOC) : "",
  };
}

export async function loadUserProfile(force = false): Promise<void> {
  if (loaded && !force) return;
  if (pending) return pending;
  pending = (async () => {
    try {
      const response = await localVoiceFetch("/api/user-profile", { method: "GET" });
      if (!response.ok) return;
      profile = normalize(await response.json());
      loaded = true;
      emit();
    } catch {
      // Keep the empty profile; the next mount tries again.
    } finally {
      pending = null;
    }
  })();
  return pending;
}

export async function saveUserProfile(input: Partial<UserProfile>): Promise<UserProfile> {
  const response = await localVoiceFetch("/api/user-profile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      typeof (data as { error?: unknown } | null)?.error === "string"
        ? ((data as { error: string }).error)
        : "保存失败，请重试",
    );
  profile = normalize(data);
  loaded = true;
  emit();
  return profile;
}

/** Test seam: writes the in-memory profile without touching the local service. */
export function hydrateUserProfile(next: Partial<UserProfile>) {
  profile = normalize({ ...profile, ...next });
  loaded = true;
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUserProfile(): UserProfile {
  useEffect(() => {
    void loadUserProfile();
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => profile,
    () => EMPTY,
  );
}
