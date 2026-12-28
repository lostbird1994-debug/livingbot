import { scopedOverride, subscribeLayeredSettings } from "./layered-settings";
import { persistLocalUiPreference } from "./local-ui-preferences";
import type { RemoteImagesPreference } from "@livingbot/core";
import { normalizeRemoteImagesPreference, REMOTE_IMAGES_STORAGE_KEY } from "@livingbot/core";

export type { RemoteImagesPreference };

const listeners = new Set<() => void>();
let memoryPreference: RemoteImagesPreference | null = null;

function getLocalStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readStored(): string | null {
  try {
    return getLocalStorage()?.getItem(REMOTE_IMAGES_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

/** Saved choice wins. Nothing saved keeps web images behind a tap. */
export function getGlobalRemoteImagesPreference(): RemoteImagesPreference {
  return memoryPreference ?? normalizeRemoteImagesPreference(readStored());
}

export function getRemoteImagesPreference(): RemoteImagesPreference {
  const override = scopedOverride<boolean>("loadRemoteImages");
  if (override !== undefined) return override ? "on" : "off";
  return memoryPreference ?? normalizeRemoteImagesPreference(readStored());
}

export function getRemoteImagesEnabled(): boolean {
  return getRemoteImagesPreference() === "on";
}

export function setRemoteImagesPreference(
  preference: RemoteImagesPreference,
): RemoteImagesPreference {
  memoryPreference = preference;
  persistLocalUiPreference("livingbot.loadRemoteImages", preference);
  try {
    getLocalStorage()?.setItem(REMOTE_IMAGES_STORAGE_KEY, preference);
  } catch {
    // Ignore quota / private-mode failures; the in-memory preference still applies.
  }
  for (const listener of listeners) listener();
  return preference;
}

export function subscribeRemoteImages(listener: () => void): () => void {
  listeners.add(listener);
  const off = subscribeLayeredSettings(listener);
  return () => {
    listeners.delete(listener);
    off();
  };
}
