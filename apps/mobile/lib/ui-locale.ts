export const UI_LOCALES = ["en", "zh-CN"] as const;

export type UiLocale = (typeof UI_LOCALES)[number];

export const UI_LOCALE_STORAGE_KEY = "rakazo.uiLocale";

export const UI_LOCALE_LABELS: Record<UiLocale, string> = {
  en: "English",
  "zh-CN": "简体中文",
};
/** Languages offered in settings. English remains the untranslated source text. */
export const UI_LOCALE_CHOICES = ["zh-CN"] as const satisfies readonly UiLocale[];

export function htmlLangForLocale(locale: string): string {
  return locale === "zh-CN" ? "zh-CN" : locale;
}

/** Explicit English stays the source language. Every other tag, including a first launch, is 简体中文. */
export function normalizeUiLocale(raw: string | null | undefined): UiLocale {
  if (!raw?.trim()) return "zh-CN";
  const lowered = raw.trim().toLowerCase().replaceAll("_", "-");
  if (lowered === "en" || lowered.startsWith("en-")) return "en";
  return "zh-CN";
}

export type ResolveUiLocaleOptions = {
  stored?: string | null;
  envDefault?: string | null;
  deviceLanguage?: string | null;
};

/**
 * Order: saved choice → `EXPO_PUBLIC_DEFAULT_UI_LOCALE` → device language → English.
 */
export function resolveUiLocale(options: ResolveUiLocaleOptions = {}): UiLocale {
  if (options.stored) return normalizeUiLocale(options.stored);
  if (options.envDefault) return normalizeUiLocale(options.envDefault);
  if (options.deviceLanguage) return normalizeUiLocale(options.deviceLanguage);
  return "zh-CN";
}
