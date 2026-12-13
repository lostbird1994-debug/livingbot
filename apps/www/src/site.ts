/**
 * The public domain is not chosen yet. Set `PUBLIC_SITE_URL` in the build
 * environment to the real one; every canonical URL, sitemap entry, hreflang
 * alternates and llms.txt link derives from `SITE_URL` below.
 */
const PLACEHOLDER_SITE_URL = "https://livingbot.example";

export const SITE_URL = (
  (import.meta.env.PUBLIC_SITE_URL as string | undefined) || PLACEHOLDER_SITE_URL
).replace(/\/+$/, "");

export const SITE_NAME = "LivingBot";
export const SITE_DESCRIPTION =
  "LivingBot is an open source Grok Bot alternative for persistent AI teammates that do real work. Self-hosted: your keys, your model, your machine.";

/** Where the app itself is served. Self-hosting is the only way to run LivingBot. */
export const APP_URL = SITE_URL;
export const PLUGIN_SUBMISSIONS_URL = `${APP_URL}/api/v1/plugin-submissions`;
export const CATALOG_URL =
  "https://rakazo-public.fsn1.your-objectstorage.com/integrations/catalog.json";

export const GITHUB_REPO = "lostbird1994-debug/livingbot";
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
export const GITHUB_API_REPO = `https://api.github.com/repos/${GITHUB_REPO}`;
export const IOS_APP_URL = `${GITHUB_URL}/releases`;
export const ANDROID_APK_URL = `${GITHUB_URL}/releases`;
export const DOCS_URL = `${GITHUB_URL}/blob/main/docs/self-host.md`;
export const SELF_HOST_SECRETS_URL = `${GITHUB_URL}/blob/main/docs/self-host-secrets.md`;
export const SELF_HOST_RESTRICTED_URL = `${GITHUB_URL}/blob/main/docs/self-host-restricted-network.md`;
export const SETUP_PROMPT_URL = `${GITHUB_URL}/blob/main/SETUP_PROMPT.md`;
export const SELF_HOST_GUIDE_PATH = "/self-hosted-ai-agent/";
export const OPENCLAW_ALTERNATIVE_PATH = "/openclaw-alternative/";
export const CHANGELOG_URL = `${GITHUB_URL}/releases`;
export const LATEST_RELEASE_URL = `${CHANGELOG_URL}/latest`;

/** Placeholder addresses: swap the domain when the real one is registered. */
export const CONTACT_EMAIL = "hello@livingbot.example";
export const SECURITY_EMAIL = "security@livingbot.example";
export const LEGAL_NAME = "LivingBot";
