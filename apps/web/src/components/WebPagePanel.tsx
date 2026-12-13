import { Button, Input } from "@livingbot/ui-web";
import { ArrowLeft, ArrowRight, ExternalLink, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { desktopBridge } from "../lib/desktop";

/** The session a page opened beside the chat keeps, shared with the shell's own link window. */
const WEB_PARTITION = "persist:weblinks";

/** The parts of Electron's `<webview>` this panel drives. */
type WebviewElement = HTMLElement & {
  loadURL: (url: string) => Promise<void> | void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  stop: () => void;
};

/** A typed address becomes a URL; anything else is left for the browser to explain. */
export function withScheme(value: string): string {
  const trimmed = value.trim();
  return /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Whether this build can draw a page beside the chat at all. */
export function webPageAvailable(): boolean {
  return Boolean(desktopBridge());
}

export function openInSystemBrowser(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

/**
 * A link opened beside the chat, as a browser would show it: its address stays visible and
 * editable, and its history is the page's own. The shell draws the page; a browser build has
 * no way to embed one, so the address stands alone as a link.
 */
export function WebPagePanel({ url }: { url: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<WebviewElement | null>(null);
  const [draft, setDraft] = useState(url);
  const [current, setCurrent] = useState(url);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [history, setHistory] = useState({ back: false, forward: false });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const page = document.createElement("webview") as WebviewElement;
    page.className = "flex h-full w-full";
    page.setAttribute("src", url);
    page.setAttribute("partition", WEB_PARTITION);
    element.appendChild(page);
    view.current = page;

    const settled = () => {
      setLoading(false);
      setHistory({ back: page.canGoBack(), forward: page.canGoForward() });
    };
    const arrived = (event: Event) => {
      const url = (event as unknown as { url?: string }).url;
      if (!url) return;
      setCurrent(url);
      setDraft(url);
      setFailed(null);
      settled();
    };
    const started = () => {
      setLoading(true);
      setFailed(null);
    };
    const fail = (event: Event) => {
      const detail = event as unknown as { errorCode?: number; errorDescription?: string };
      setLoading(false);
      // Aborts come from a navigation the person replaced; only real failures earn a message.
      if (detail.errorCode === -3) return;
      setFailed(detail.errorDescription ?? "这个页面没能加载。");
    };
    const events: [string, (event: Event) => void][] = [
      ["did-start-loading", started],
      ["did-stop-loading", settled],
      ["did-navigate", arrived],
      ["did-navigate-in-page", arrived],
      ["did-fail-load", fail],
    ];
    for (const [name, listener] of events) page.addEventListener(name, listener);
    return () => {
      for (const [name, listener] of events) page.removeEventListener(name, listener);
      page.remove();
      view.current = null;
    };
  }, [url]);

  function go(address: string) {
    if (!address.trim()) return;
    setFailed(null);
    void view.current?.loadURL(withScheme(address));
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          aria-label="后退"
          disabled={!history.back}
          onClick={() => view.current?.goBack()}
        >
          <ArrowLeft className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          aria-label="前进"
          disabled={!history.forward}
          onClick={() => view.current?.goForward()}
        >
          <ArrowRight className="size-4" />
        </Button>
        <form
          className="min-w-0 flex-1"
          onSubmit={(event) => {
            event.preventDefault();
            go(draft);
          }}
        >
          <Input
            aria-label="网址"
            className="h-7 text-[12px]"
            value={draft}
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={() => setDraft(current)}
          />
        </form>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          aria-label={loading ? "停止" : "刷新"}
          onClick={() => (loading ? view.current?.stop() : view.current?.reload())}
        >
          <RotateCw className={loading ? "size-4 animate-spin" : "size-4"} />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          aria-label="在浏览器中打开"
          onClick={() => openInSystemBrowser(current)}
        >
          <ExternalLink className="size-4" />
        </Button>
      </div>
      {failed ? (
        <p
          role="alert"
          className="border-b border-border/60 px-3 py-2 text-[12px] text-destructive"
        >
          {failed}
        </p>
      ) : null}
      <div ref={host} className="min-h-0 flex-1" />
    </div>
  );
}

/** Shown where a page cannot be drawn, so the address still takes the person somewhere. */
export function WebPageUnavailable({ url }: { url: string }) {
  return (
    <div className="flex h-full flex-col items-start gap-3 p-5 text-sm">
      <p className="text-muted-foreground">
        网页在桌面应用里打开在对话侧边，浏览器里只能新开标签。
      </p>
      <Button type="button" variant="outline" onClick={() => openInSystemBrowser(url)}>
        在浏览器中打开
      </Button>
    </div>
  );
}
