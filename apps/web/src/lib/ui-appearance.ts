import { persistLocalUiPreference } from "./local-ui-preferences";
import type { AppearancePreference, ResolvedAppearance } from "@livingbot/ui-tokens";
import {
  appearanceColorScheme,
  persistAppearancePreference,
  resolveAppearance,
  resolveAppearancePreference,
  webTokensForAppearance,
} from "@livingbot/ui-tokens";

export { APPEARANCE_PREFERENCES } from "@livingbot/ui-tokens";
export type { AppearancePreference, ResolvedAppearance };

const THEME_COLOR_META = 'meta[name="theme-color"]';

export function readSystemAppearance(
  media: Pick<MediaQueryList, "matches"> | null = typeof window !== "undefined"
    ? window.matchMedia("(prefers-color-scheme: light)")
    : null,
): ResolvedAppearance {
  return media?.matches ? "light" : "dark";
}

export function applyResolvedAppearance(
  appearance: ResolvedAppearance,
  root: HTMLElement | null = typeof document !== "undefined" ? document.documentElement : null,
): void {
  if (!root) return;
  const scheme = appearanceColorScheme(appearance);
  // Preferences are re-applied whenever the roster refreshes: only touch the DOM when a
  // value actually changed, so an unchanged refresh never restyles the whole page.
  if (root.dataset.theme !== appearance) root.dataset.theme = appearance;
  // `color-scheme` only accepts light or dark; themes say which one they read as.
  if (root.style.colorScheme !== scheme) root.style.colorScheme = scheme;
  if (typeof document === "undefined") return;
  const meta = document.querySelector(THEME_COLOR_META);
  if (meta) {
    const background = webTokensForAppearance(appearance).background;
    if (meta.getAttribute("content") !== background) meta.setAttribute("content", background);
  }
}

export function applyUiAppearance(
  preference: AppearancePreference = resolveAppearancePreference(),
  system: ResolvedAppearance = readSystemAppearance(),
): ResolvedAppearance {
  const resolved = resolveAppearance(preference, system);
  applyResolvedAppearance(resolved);
  return resolved;
}

export function setUiAppearance(preference: AppearancePreference): ResolvedAppearance {
  persistAppearancePreference(preference);
  persistLocalUiPreference("livingbot.uiAppearance", preference);
  return applyUiAppearance(preference);
}

export function getUiAppearancePreference(): AppearancePreference {
  return resolveAppearancePreference();
}

/** Keep `data-theme` in sync when the OS scheme changes and preference is System. */
export function watchSystemAppearance(
  onChange: (system: ResolvedAppearance) => void = () => {
    if (resolveAppearancePreference() === "system") applyUiAppearance("system");
  },
): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => undefined;
  }
  const media = window.matchMedia("(prefers-color-scheme: light)");
  const handler = () => onChange(media.matches ? "light" : "dark");
  media.addEventListener("change", handler);
  return () => media.removeEventListener("change", handler);
}
