import "./zod-config";
import "./monitoring-bootstrap";
import { setFigureFetcher } from "@livingbot/chat-ui/web";
import { BotAvatarActivityProvider, Toaster, TooltipProvider } from "@livingbot/ui-web";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useEffect, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, useLocation } from "react-router-dom";
import { App } from "./App";
import { DesktopUpdatesProvider } from "./components/DesktopUpdates";
import { I18nBootstrap } from "./components/I18nBootstrap";
import { NoticeToast } from "./components/NoticeToast";
import { applyUiDirection } from "./lib/apply-ui-direction";
import { clientUpdates } from "./lib/client-update";
import { localVoiceFetch } from "./lib/local-workbench";
import { webLogoAvatarActivity } from "./lib/logo-avatar-activity";
import { reportCaughtReactError } from "./lib/monitoring";
import { applyLinkOpenMode, getLinkOpenMode } from "./lib/opening-prefs";
import { markAfterPaint, markOnce } from "./lib/performance";
import { installPreloadRecovery } from "./lib/preload-recovery";
import { queryClient } from "./lib/query";
import {
  applyAppTextSize,
  applyChatWidth,
  getAppTextSize,
  getChatWidth,
} from "./lib/reading-prefs";
import { captureReferral } from "./lib/referral";
import { applyUiAppearance, watchSystemAppearance } from "./lib/ui-appearance";
import { resolveUiLocale } from "./lib/ui-locale";
import { registerServiceWorker } from "./pwa/register";
import { lockStandaloneZoom } from "./pwa/standalone";
import "./styles.css";

markOnce("rk:renderer:module-evaluated");
// The desktop shows a finished result in a window of its own; that window renders the alert only.
const noticeMode = new URLSearchParams(window.location.search).has("notice");
if (noticeMode) {
  document.documentElement.dataset.notice = "";
} else {
  installPreloadRecovery();
  clientUpdates().install();
  registerServiceWorker();
  lockStandaloneZoom();
  applyUiDirection(resolveUiLocale());
  applyUiAppearance();
  // The cached reading preferences paint before the saved ones arrive, so text never jumps.
  applyChatWidth(getChatWidth());
  applyAppTextSize(getAppTextSize());
  applyLinkOpenMode(getLinkOpenMode());
  captureReferral(window.location.search);
}

function PerformanceProbe() {
  useLayoutEffect(() => {
    markOnce("rk:renderer:first-react-commit");
    markAfterPaint("rk:renderer:first-react-painted");
  }, []);
  return null;
}

/** A route change is a safe moment to move onto a newer deployment. */
function ClientUpdateOnNavigate() {
  const { pathname } = useLocation();
  const previous = useRef(pathname);
  useEffect(() => {
    if (pathname === previous.current) return;
    previous.current = pathname;
    clientUpdates().navigated();
  }, [pathname]);
  return null;
}

function AppearanceSync() {
  useEffect(() => watchSystemAppearance(), []);
  return null;
}

setFigureFetcher((ref) =>
  localVoiceFetch(`/api/figures/${encodeURIComponent(ref)}`, {
    headers: { accept: "application/json" },
  }),
);
createRoot(document.getElementById("root")!, { onCaughtError: reportCaughtReactError }).render(
  noticeMode ? (
    <NoticeToast />
  ) : (
    <StrictMode>
      <PerformanceProbe />
      <AppearanceSync />
      <I18nBootstrap>
        {/* Router state updates must not be transitions: under sustained urgent
          updates (SSE churn while a run streams) a pending navigation is
          preempted indefinitely — useSearchParams/useParams then keep serving
          the stale location, so deep links (?m=) and thread switches never
          land while the URL already moved. */}
        <BrowserRouter useTransitions={false}>
          <ClientUpdateOnNavigate />
          <QueryClientProvider client={queryClient}>
            <DesktopUpdatesProvider>
              <TooltipProvider>
                <BotAvatarActivityProvider source={webLogoAvatarActivity}>
                  <App />
                </BotAvatarActivityProvider>
              </TooltipProvider>
              <Toaster />
            </DesktopUpdatesProvider>
          </QueryClientProvider>
        </BrowserRouter>
      </I18nBootstrap>
    </StrictMode>
  ),
);
