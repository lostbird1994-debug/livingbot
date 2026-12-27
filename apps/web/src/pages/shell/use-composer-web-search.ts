import type { WebSearchSettingsView } from "../../../../../apps/workbench/src/web-search-settings.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { WEB_SEARCH_SETTINGS_EVENT, webSearchApi } from "../../lib/web-search-api";

type WebSearchSummary = { showInComposer: boolean; configured: boolean };

/**
 * The composer's web search pill: shown only when the owner turned the button on and some
 * provider can answer, and bound to the open conversation's own switch (on unless turned off).
 */
export function useComposerWebSearch(conversationId: string | undefined) {
  const [settings, setSettings] = useState<WebSearchSummary | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeConversation = useRef<string | undefined>(conversationId);
  activeConversation.current = conversationId;

  useEffect(() => {
    let active = true;
    const apply = (view: WebSearchSettingsView) => {
      if (active)
        setSettings({ showInComposer: view.showInComposer, configured: view.configured });
    };
    void webSearchApi
      .settings()
      .then(apply)
      .catch(() => undefined);
    const onChange = (event: Event) => {
      const view = (event as CustomEvent<WebSearchSettingsView>).detail;
      if (view && typeof view === "object") apply(view);
    };
    window.addEventListener(WEB_SEARCH_SETTINGS_EVENT, onChange);
    return () => {
      active = false;
      window.removeEventListener(WEB_SEARCH_SETTINGS_EVENT, onChange);
    };
  }, []);

  useEffect(() => {
    setError(null);
    setPending(false);
    setEnabled(true);
    if (!conversationId) return;
    let active = true;
    void webSearchApi
      .conversation(conversationId)
      .then((next) => {
        if (active) setEnabled(next.enabled !== false);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [conversationId]);

  const toggle = useCallback(async () => {
    const id = activeConversation.current;
    if (!id || pending) return;
    const previous = enabled;
    const next = !previous;
    setEnabled(next);
    setPending(true);
    setError(null);
    try {
      const saved = await webSearchApi.setConversation(id, next);
      if (activeConversation.current === id) setEnabled(saved.webSearch !== false);
    } catch (cause) {
      if (activeConversation.current === id) {
        setEnabled(previous);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (activeConversation.current === id) setPending(false);
    }
  }, [enabled, pending]);

  return {
    visible: Boolean(settings?.showInComposer && settings?.configured && conversationId),
    enabled,
    pending,
    error,
    toggle,
  };
}
