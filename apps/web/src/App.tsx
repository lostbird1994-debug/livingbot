import { Trans, useLingui } from "@lingui/react/macro";
import type { LinkFavicons } from "@livingbot/chat-ui/web";
import { LinkFaviconsContext, RemoteImagesContext } from "@livingbot/chat-ui/web";
import { Button } from "@livingbot/ui-web";
import { Suspense, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { LoadingState } from "./components/ai/primitives";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { MarkdownLinkPrompt } from "./components/markdown-link-prompt";
import { PageLoading } from "./components/PageLoading";
import { syncCallIdentity } from "./lib/call-session";
import { syncWebLogoAvatarIdentity } from "./lib/logo-avatar-activity";
import { markAfterPaint, markOnce } from "./lib/performance";
import { QueryUserProvider } from "./lib/query";
import { getRemoteImagesEnabled, subscribeRemoteImages } from "./lib/remote-images-preference";
import { useLocalSession } from "./lib/local-workbench";
import { rpc } from "./lib/rpc";
import { ShellPage } from "./pages/Shell";

// Link icons come from the local service, which fetches and caches them; the page never asks the site.
const linkFavicons: LinkFavicons = {
  load: (origin) => rpc.links.favicon({ origin }),
};

export function App() {
  const loadRemoteImages = useSyncExternalStore(
    subscribeRemoteImages,
    getRemoteImagesEnabled,
    () => false,
  );
  return (
    <RemoteImagesContext.Provider value={loadRemoteImages}>
      <LinkFaviconsContext.Provider value={linkFavicons}>
        <ErrorBoundary fallback={<AppFailed />}>
          <LocalApp />
        </ErrorBoundary>
      </LinkFaviconsContext.Provider>
    </RemoteImagesContext.Provider>
  );
}

function LocalApp() {
  const session = useLocalSession();
  const userId = session.data?.user.id;

  useLayoutEffect(() => {
    if (!userId) return;
    syncWebLogoAvatarIdentity(userId);
    syncCallIdentity(userId);
  }, [userId]);

  useLayoutEffect(() => {
    if (session.isPending) return;
    markOnce("rk:renderer:session-committed");
    markAfterPaint("rk:renderer:session-painted");
  }, [session.isPending]);

  if (session.isPending) {
    return <PageLoading data-app-state="session-pending" />;
  }
  if (!userId) {
    return <LocalServiceUnavailable />;
  }

  return (
    <QueryUserProvider value={userId}>
      <MarkdownLinkPrompt>
        <div className="h-full" data-app-state="ready">
          <Suspense fallback={<PageLoading />}>
            <Routes>
              <Route path="/" element={<Navigate to="/app" replace />} />
              <Route path="/app" element={<ShellPage />} />
              <Route path="/app/g/:groupId" element={<ShellPage />} />
              <Route path="/app/r/:remoteGroupId" element={<ShellPage />} />
              <Route path="/app/artifacts" element={<ShellPage />} />
              <Route path="/app/artifacts/:artifactId" element={<ShellPage />} />
              <Route path="/app/insights" element={<ShellPage />} />
              <Route path="/app/goals" element={<ShellPage />} />
              <Route path="/app/goals/:goalId" element={<ShellPage />} />
              <Route path="/app/:botId" element={<ShellPage />} />
              <Route path="*" element={<Navigate to="/app" replace />} />
            </Routes>
          </Suspense>
        </div>
      </MarkdownLinkPrompt>
    </QueryUserProvider>
  );
}

/** The desktop app hands over its local connection at startup; this shows until it arrives. */
function LocalServiceUnavailable() {
  const { t } = useLingui();
  return (
    <div className="grid h-full place-items-center bg-background px-6 text-center">
      <div className="flex flex-col items-center">
        <LoadingState label={t`Connecting to the local service`} />
        <p className="mt-3 text-[13.5px] text-muted-foreground/80">
          <Trans>Open LivingBot from the desktop app to connect to this computer's service.</Trans>
        </p>
        <div className="mt-4">
          <Button variant="secondary" onClick={() => window.location.reload()}>
            <Trans>Retry now</Trans>
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Last resort for a render failure no inner boundary caught: offer a reload instead of a blank page. */
function AppFailed() {
  return (
    <div
      className="grid h-full place-items-center bg-background px-6 text-center"
      data-app-state="failed"
    >
      <div className="flex flex-col items-center">
        <p className="text-[13.5px] text-muted-foreground/80">
          <Trans>Something went wrong. Try again.</Trans>
        </p>
        <div className="mt-4">
          <Button variant="secondary" onClick={() => window.location.reload()}>
            <Trans>Refresh</Trans>
          </Button>
        </div>
      </div>
    </div>
  );
}
