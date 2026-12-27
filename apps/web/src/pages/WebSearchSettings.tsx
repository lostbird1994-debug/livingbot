import { useLingui } from "@lingui/react/macro";
import { Button, Input, NativeSelect, NativeSelectOption, Switch } from "@livingbot/ui-web";
import { useEffect, useRef, useState } from "react";
import type {
  WebSearchProviderId,
  WebSearchProviderView,
  WebSearchRegion,
  WebSearchSettingsInput,
  WebSearchSettingsView,
} from "../../../../apps/workbench/src/web-search-settings.ts";
import { publishWebSearchSettings, webSearchApi } from "../lib/web-search-api";
import { desktopBridge } from "../lib/desktop";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Hands an http(s) URL to the system browser. The desktop shell opens it directly so it never
 * depends on a popup being allowed; a plain browser falls back to a new tab.
 */
function openExternalPage(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
  } catch {
    return;
  }
  const links = desktopBridge()?.links;
  if (links?.openExternal) {
    void links.openExternal(url).catch(() => undefined);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

const NO_KEYS: Record<WebSearchProviderId, string> = {
  minimax: "",
  grok: "",
  kimi: "",
  deepseek: "",
};

/**
 * Global settings → 联网搜索. Shows the kernel's four web search providers in the order it tries
 * them, keeps each key in the kernel config only while its switch is on, and pins one provider
 * or lets the kernel fall back automatically.
 */
export function WebSearchSettings() {
  const { t } = useLingui();
  const [view, setView] = useState<WebSearchSettingsView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [keys, setKeys] = useState<Record<WebSearchProviderId, string>>(NO_KEYS);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [codeCopied, setCodeCopied] = useState(false);

  function applyView(next: WebSearchSettingsView) {
    setView(next);
    publishWebSearchSettings(next);
  }

  useEffect(() => {
    let active = true;
    void webSearchApi
      .settings()
      .then((next) => {
        if (active) applyView(next);
      })
      .catch((cause: unknown) => {
        if (active) setLoadError(errorText(cause));
      });
    return () => {
      active = false;
    };
  }, []);

  const loginStatus = view?.xaiLogin.status;
  const loginActive = loginStatus === "starting" || loginStatus === "waiting";
  const loginUrl = loginActive ? view?.xaiLogin.url : undefined;
  const polling = useRef(false);
  /** The sign-in page opened for this attempt, so polling never opens a second tab. */
  const openedLoginUrl = useRef<string | null>(null);
  useEffect(() => {
    if (!loginActive) {
      openedLoginUrl.current = null;
      return;
    }
    if (!loginUrl || openedLoginUrl.current === loginUrl) return;
    openedLoginUrl.current = loginUrl;
    openExternalPage(loginUrl);
  }, [loginActive, loginUrl]);
  useEffect(() => {
    if (!loginActive) setCodeCopied(false);
  }, [loginActive]);
  useEffect(() => {
    if (!loginActive) return;
    const timer = window.setInterval(() => {
      if (polling.current) return;
      polling.current = true;
      void webSearchApi
        .settings()
        .then((next) => applyView(next))
        .catch(() => undefined)
        .finally(() => {
          polling.current = false;
        });
    }, 800);
    return () => window.clearInterval(timer);
  }, [loginActive]);

  async function refresh() {
    try {
      applyView(await webSearchApi.settings());
    } catch {
      // Keep the last view; the next save or poll brings a fresh one.
    }
  }

  async function save(body: WebSearchSettingsInput, tag: string): Promise<boolean> {
    if (busy) return false;
    setBusy(tag);
    setError("");
    setNotice("");
    try {
      applyView(await webSearchApi.save(body));
      setNotice(t`Saved`);
      return true;
    } catch (cause) {
      setError(errorText(cause));
      // A failed save can still have installed a plugin or stored a key before stopping.
      await refresh();
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function startLogin() {
    if (busy) return;
    setBusy("xai:start");
    setError("");
    setNotice("");
    try {
      applyView(await webSearchApi.startXaiLogin());
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  async function cancelLogin() {
    if (busy) return;
    setBusy("xai:cancel");
    setError("");
    try {
      applyView(await webSearchApi.cancelXaiLogin());
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  async function copyCode() {
    const code = view?.xaiLogin.code;
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCodeCopied(true);
      window.setTimeout(() => setCodeCopied(false), 2000);
    } catch {
      // The code stays selectable by hand when the clipboard is unavailable.
    }
  }

  async function logout() {
    if (busy) return;
    setBusy("xai:logout");
    setError("");
    setNotice("");
    try {
      applyView(await webSearchApi.logoutXai());
      setNotice(t`Signed out of xAI`);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  async function toggleProvider(provider: WebSearchProviderView, next: boolean) {
    const draft = keys[provider.id]?.trim() ?? "";
    if (next && draft) {
      if (await save({ providers: { [provider.id]: { apiKey: draft } } }, `${provider.id}:switch`)) {
        setKeys((prev) => ({ ...prev, [provider.id]: "" }));
      }
      return;
    }
    if (
      next &&
      !provider.hasKey &&
      !(provider.id === "grok" && provider.oauth?.signedIn)
    ) {
      setNotice("");
      setError(t`Enter the ${provider.name} API key below first.`);
      return;
    }
    await save({ providers: { [provider.id]: { enabled: next } } }, `${provider.id}:switch`);
  }

  async function saveKey(provider: WebSearchProviderView) {
    const draft = keys[provider.id]?.trim() ?? "";
    if (!draft) return;
    if (await save({ providers: { [provider.id]: { apiKey: draft } } }, `${provider.id}:key`)) {
      setKeys((prev) => ({ ...prev, [provider.id]: "" }));
    }
  }

  async function clearKey(provider: WebSearchProviderView) {
    await save({ providers: { [provider.id]: { clearKey: true } } }, `${provider.id}:clear`);
  }

  async function setRegion(provider: WebSearchProviderView, region: WebSearchRegion) {
    await save({ providers: { [provider.id]: { region } } }, `${provider.id}:region`);
  }

  async function setMode(value: string) {
    if (value === "auto") {
      await save({ mode: "auto" }, "mode");
      return;
    }
    await save({ mode: "pinned", pinnedProvider: value as WebSearchProviderId }, "mode");
  }

  async function setShowInComposer(next: boolean) {
    await save({ showInComposer: next }, "composer");
  }

  if (loadError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t`Could not load web search settings: `}
        {loadError}
      </p>
    );
  }
  if (!view) {
    return <p className="text-sm text-muted-foreground">{t`Loading…`}</p>;
  }

  const providerHint = (provider: WebSearchProviderView) => {
    if (provider.id === "minimax") return t`Tried first. Pick the international or China endpoint.`;
    if (provider.id === "grok") return t`Sign in with an xAI account or paste an API key.`;
    if (provider.id === "kimi") return t`Pick the international or China endpoint.`;
    return t`Tried last when enabled.`;
  };

  const oauthBlock = (provider: WebSearchProviderView) => {
    if (provider.id !== "grok") return null;
    const oauth = provider.oauth ?? { signedIn: false };
    const login = view.xaiLogin;
    const loginPageUrl = login.url;
    return (
      <div className="mt-3 rounded-xl border border-border/70 px-3 py-3 text-[13px]">
        {oauth.signedIn ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {t`Signed in to xAI`}
              {oauth.email || oauth.displayName ? ` · ${oauth.email ?? oauth.displayName}` : ""}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void logout()}
            >
              {t`Sign out`}
            </Button>
          </div>
        ) : loginActive ? (
          <div className="space-y-3">
            <p className="font-medium">{t`Finish signing in with xAI in your browser`}</p>
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground marker:text-muted-foreground">
              <li>{t`Open the xAI sign-in page — it opens in your browser automatically.`}</li>
              <li>{t`Sign in to your xAI (Grok) account.`}</li>
              <li>{t`Enter the code below on that page and approve the sign-in.`}</li>
            </ol>
            {login.code ? (
              <div className="flex flex-wrap items-center gap-2">
                <code className="rounded-md border border-border bg-muted px-2.5 py-1 font-mono text-[16px] font-semibold tracking-[0.12em]">
                  {login.code}
                </code>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void copyCode()}
                >
                  {codeCopied ? t`Copied` : t`Copy code`}
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground">{t`Starting xAI sign-in…`}</p>
            )}
            {loginPageUrl ? (
              <Button
                variant="default"
                size="sm"
                disabled={busy !== null}
                onClick={() => openExternalPage(loginPageUrl)}
              >
                {t`Open the xAI sign-in page`}
              </Button>
            ) : null}
            <p className="text-muted-foreground">
              {login.expiresInMinutes
                ? t`Code valid for ${login.expiresInMinutes} minutes.`
                : ""}{" "}
              {t`This page updates by itself once you approve.`}
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void cancelLogin()}
            >
              {t`Cancel`}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void startLogin()}
            >
              {t`Sign in with xAI`}
            </Button>
            {login.status === "failed" && login.error ? (
              <span role="alert" className="text-destructive">
                {login.error}
              </span>
            ) : null}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <SettingsGroup title={t`Search providers`} data-testid="web-search-providers">
        {view.providers.map((provider) => {
          const rowBusy = busy === `${provider.id}:switch`;
          return (
            <SettingsRow
              key={provider.id}
              label={
                <span className="flex items-center gap-2">
                  {provider.name}
                  <span className="text-xs font-normal text-muted-foreground">
                    {t`Order ${provider.order}`}
                  </span>
                  <span
                    className={
                      provider.enabled
                        ? "text-xs font-normal text-success"
                        : "text-xs font-normal text-muted-foreground"
                    }
                  >
                    {provider.enabled ? t`Enabled` : t`Disabled`}
                  </span>
                </span>
              }
              description={
                <>
                  {providerHint(provider)}
                  {provider.needsPlugin && !provider.pluginInstalled
                    ? ` ${t`Enabling installs its component automatically; the first save can take a minute.`}`
                    : ""}
                </>
              }
              control={
                <Switch
                  id={`web-search-${provider.id}`}
                  aria-label={t`Enable ${provider.name}`}
                  checked={provider.enabled}
                  disabled={busy !== null && !rowBusy}
                  onCheckedChange={(checked) => void toggleProvider(provider, checked)}
                />
              }
            >
              <div className="space-y-3">
                {oauthBlock(provider)}
                {provider.id === "minimax" || provider.id === "kimi" ? (
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="text-muted-foreground">{t`Endpoint`}</span>
                    <NativeSelect
                      aria-label={t`${provider.name} endpoint`}
                      className="max-w-40"
                      value={provider.region ?? "global"}
                      disabled={busy !== null}
                      onChange={(event) =>
                        void setRegion(provider, event.target.value as WebSearchRegion)
                      }
                    >
                      <NativeSelectOption value="global">{t`International`}</NativeSelectOption>
                      <NativeSelectOption value="cn">{t`China`}</NativeSelectOption>
                    </NativeSelect>
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    aria-label={t`${provider.name} API key`}
                    type="password"
                    autoComplete="off"
                    className="w-72 max-w-full"
                    value={keys[provider.id]}
                    placeholder={
                      provider.hasKey
                        ? t`Leave blank to keep the saved key`
                        : t`Paste an API key`
                    }
                    disabled={busy !== null}
                    onChange={(event) =>
                      setKeys((prev) => ({ ...prev, [provider.id]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void saveKey(provider);
                    }}
                  />
                  <Button
                    size="sm"
                    disabled={busy !== null || !keys[provider.id]?.trim()}
                    onClick={() => void saveKey(provider)}
                  >
                    {busy === `${provider.id}:key` ? t`Saving…` : t`Save key`}
                  </Button>
                  {provider.hasKey ? (
                    <>
                      {provider.keyHint ? (
                        <span className="text-xs text-muted-foreground">{provider.keyHint}</span>
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void clearKey(provider)}
                      >
                        {t`Clear key`}
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
            </SettingsRow>
          );
        })}
      </SettingsGroup>

      <SettingsGroup title={t`Which provider answers`}>
        <SettingsRow
          label={t`Selection`}
          description={t`Automatic tries each enabled provider in order and moves on when one is unavailable or unreachable.`}
          control={
            <NativeSelect
              aria-label={t`Provider selection`}
              className="w-56"
              value={view.mode === "pinned" && view.pinnedProvider ? view.pinnedProvider : "auto"}
              disabled={busy !== null}
              onChange={(event) => void setMode(event.target.value)}
            >
              <NativeSelectOption value="auto">{t`Automatic`}</NativeSelectOption>
              {view.providers
                .filter(
                  (provider) =>
                    provider.enabled ||
                    (view.mode === "pinned" && provider.id === view.pinnedProvider),
                )
                .map((provider) => (
                  <NativeSelectOption key={provider.id} value={provider.id}>
                    {t`Only ${provider.name}`}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          }
        />
        <SettingsRow
          label={t`Show the search button in the message box`}
          description={t`Off by default. Turning it on shows a web search toggle next to every message box; turning it off does not turn web search off.`}
          control={
            <Switch
              id="web-search-show-in-composer"
              checked={view.showInComposer}
              disabled={busy !== null}
              onCheckedChange={(checked) => void setShowInComposer(checked)}
            />
          }
        />
      </SettingsGroup>

      {view.configured ? null : (
        <p className="text-sm text-muted-foreground">
          {t`No provider is enabled yet, so web search stays off until one is turned on.`}
        </p>
      )}
      {notice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
