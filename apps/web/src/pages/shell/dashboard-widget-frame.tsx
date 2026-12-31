import { Button } from "@livingbot/ui-web";
import { useCallback, useEffect, useRef, useState } from "react";
import { localPreviewClient } from "../../lib/local-workbench";
import { readWidgetPrompt, saveWidgetPrompt } from "../../lib/widget-prompt";
import type { WidgetPrompt } from "../../lib/widget-prompt";

const THEME_TOKENS: Record<string, string> = {
  surface: "background",
  card: "card",
  elevated: "popover",
  text: "foreground",
  "text-strong": "foreground",
  muted: "muted-foreground",
  border: "border",
  "border-strong": "border",
  accent: "primary",
  "accent-fill": "primary",
  "accent-fg": "primary-foreground",
  ok: "success",
  warn: "warning",
  danger: "destructive",
  radius: "radius",
  "font-body": "font-sans",
  "font-mono": "font-mono",
};

function postTheme(element: HTMLIFrameElement | null) {
  if (!element) return;
  const root = document.documentElement;
  const style = getComputedStyle(root);
  element.contentWindow?.postMessage(
    {
      type: "openclaw:widget-theme",
      mode: root.dataset.theme === "dark" ? "dark" : "light",
      tokens: Object.fromEntries(
        Object.entries(THEME_TOKENS).map(([name, token]) => [
          name,
          style.getPropertyValue(`--${token}`).trim(),
        ]),
      ),
    },
    "*",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Board widget sandbox host. Runs the widget in an iframe with the same restrictions as the
 * inline preview, plus the host bridge the dashboard widgets use (`host.open`, `prompt.send`).
 */
export function BoardWidgetFrame({
  source,
  ticket,
  title,
  onPrompt,
  onContentHeight,
}: {
  source: string;
  ticket?: string;
  title: string;
  onPrompt?: (text: string) => Promise<void>;
  onContentHeight?: (height: number) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const ticketRef = useRef(ticket);
  const promptHandler = useRef(onPrompt);
  const sizeHandler = useRef(onContentHeight);
  useEffect(() => {
    promptHandler.current = onPrompt;
    sizeHandler.current = onContentHeight;
  }, [onPrompt, onContentHeight]);
  const postHostInitRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    ticketRef.current = ticket;
    postHostInitRef.current?.();
  }, [ticket]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let bridgePort: MessagePort | undefined;
    let promptPort: MessagePort | undefined;
    let offeredTicket = "";
    let adoptedTicket = "";

    function respond(id: string, ok: boolean, result?: unknown, error?: string) {
      if (!bridgePort) return;
      try {
        bridgePort.postMessage(
          ok
            ? { type: "openclaw:widget-bridge-response", id, ok: true, result }
            : {
                type: "openclaw:widget-bridge-response",
                id,
                ok: false,
                error: error ?? "widget host request failed",
              },
        );
      } catch {
        // The frame or its port went away mid-request.
      }
    }

    function postHostInit() {
      const ticketNow = ticketRef.current;
      if (!bridgePort || !ticketNow || ticketNow === adoptedTicket || offeredTicket) return;
      offeredTicket = ticketNow;
      try {
        bridgePort.postMessage({ type: "openclaw:widget-host-init", ticket: ticketNow }, []);
      } catch {
        offeredTicket = "";
      }
    }
    postHostInitRef.current = postHostInit;

    async function handleRequest(request: {
      id: string;
      method: string;
      params: Record<string, unknown>;
      ticket: string;
    }) {
      if (request.ticket !== adoptedTicket) {
        respond(request.id, false, undefined, "widget view ticket does not match the active frame");
        return;
      }
      const params = request.params;
      try {
        switch (request.method) {
          case "host.open": {
            const url = params.url;
            if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
              throw new Error("widget link url is invalid");
            }
            window.open(url, "_blank", "noopener,noreferrer");
            respond(request.id, true, { ok: true });
            return;
          }
          case "prompt.send": {
            const text = params.text;
            if (typeof text !== "string" || !text.trim()) {
              throw new Error("widget prompt is empty");
            }
            if (text.length > 500_000) throw new Error("widget prompt is too long");
            if (navigator.userActivation && !navigator.userActivation.isActive) {
              throw new Error("widget prompt requires active user interaction");
            }
            const send = promptHandler.current;
            if (!send) throw new Error("widget prompt is not available");
            await send(text);
            respond(request.id, true, { ok: true });
            return;
          }
          case "state.emit":
            throw new Error("LivingBot 暂不支持保存小组件状态");
          case "data.read":
          case "action.run":
          case "cron.trigger":
            throw new Error("LivingBot 暂不支持该小组件操作");
          default:
            throw new Error(`widget host method is not supported: ${request.method}`);
        }
      } catch (reason) {
        respond(
          request.id,
          false,
          undefined,
          reason instanceof Error ? reason.message : "widget host request failed",
        );
      }
    }

    function handlePortMessage(event: MessageEvent) {
      const data: unknown = event.data;
      if (!isRecord(data)) return;
      if (
        data.type === "openclaw:widget-host-init-ack" &&
        typeof data.ticket === "string"
      ) {
        if (data.ticket !== offeredTicket) return;
        offeredTicket = "";
        adoptedTicket = data.ticket;
        return;
      }
      if (
        data.type !== "openclaw:widget-bridge-request" ||
        typeof data.id !== "string" ||
        !data.id ||
        typeof data.method !== "string" ||
        typeof data.ticket !== "string"
      ) {
        return;
      }
      void handleRequest({
        id: data.id,
        method: data.method,
        params: isRecord(data.params) ? data.params : {},
        ticket: data.ticket,
      });
    }

    function handleWindowMessage(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow) return;
      const data: unknown = event.data;
      if (!isRecord(data)) return;
      if (
        data.type === "openclaw:widget-size" &&
        typeof data.height === "number" &&
        Number.isFinite(data.height) &&
        data.height > 0
      ) {
        sizeHandler.current?.(Math.ceil(data.height));
        return;
      }
      if (data.type === "openclaw:widget-bridge-port-offer") {
        const port = event.ports[0];
        if (!port || bridgePort) {
          port?.close();
          return;
        }
        bridgePort = port;
        port.onmessage = handlePortMessage;
        port.start();
        postHostInit();
        return;
      }
      if (data.type === "openclaw:widget-bridge-ready") {
        postHostInit();
        return;
      }
      if (data.type === "openclaw:widget-prompt-offer") {
        const port = event.ports[0];
        if (!port || promptPort) {
          port?.close();
          return;
        }
        promptPort = port;
        port.onmessage = (message: MessageEvent) => {
          const payload: unknown = message.data;
          if (!isRecord(payload) || payload.type !== "openclaw:widget-prompt") return;
          const text = payload.prompt;
          if (
            typeof text !== "string" ||
            !text.trim() ||
            text.length > 500_000 ||
            (navigator.userActivation && !navigator.userActivation.isActive)
          ) {
            return;
          }
          void promptHandler.current?.(text).catch(() => undefined);
        };
        port.start();
        port.postMessage({ type: "openclaw:widget-prompt-host-ready" });
      }
    }

    const theme = () => postTheme(frame.current);
    element.addEventListener("load", theme);
    const appearance = new MutationObserver(theme);
    appearance.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    window.addEventListener("message", handleWindowMessage);
    theme();
    return () => {
      window.removeEventListener("message", handleWindowMessage);
      bridgePort?.close();
      promptPort?.close();
      element.removeEventListener("load", theme);
      appearance.disconnect();
      if (postHostInitRef.current === postHostInit) postHostInitRef.current = null;
    };
  }, [source]);

  return (
    <iframe
      ref={frame}
      className="h-full w-full border-0 bg-transparent"
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={source}
    />
  );
}

/**
 * Fetches the current HTML of one board widget from the workbench proxy. The iframe keeps its
 * local state while the document is unchanged; a new revision replaces it in place.
 */
export function BoardHtmlWidget({
  conversationId,
  botId,
  widgetName,
  title,
  revision,
  onContentHeight,
}: {
  conversationId: string;
  botId: string;
  widgetName: string;
  title: string;
  revision?: number;
  onContentHeight?: (height: number) => void;
}) {
  const [doc, setDoc] = useState<{ html: string; ticket?: string } | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [attempt, setAttempt] = useState(0);
  const storageKey = JSON.stringify([
    localPreviewClient.origin,
    conversationId,
    "board",
    widgetName,
  ]);
  const pending = useRef<WidgetPrompt | undefined>(readWidgetPrompt(storageKey));
  const sending = useRef(false);
  const [sendingPrompt, setSendingPrompt] = useState(false);
  const [promptError, setPromptError] = useState<string | undefined>(() =>
    pending.current ? "上次发送尚未确认" : undefined,
  );

  useEffect(() => {
    let active = true;
    void localPreviewClient
      .request<{ html?: unknown; ticket?: unknown }>(
        `/api/conversations/${encodeURIComponent(conversationId)}/board/widgets/${encodeURIComponent(widgetName)}/document`,
      )
      .then((value) => {
        if (!active) return;
        if (typeof value?.html !== "string") throw new Error("小组件内容不可用");
        setDoc((previous) => ({
          html: value.html as string,
          ...(typeof value.ticket === "string"
            ? { ticket: value.ticket }
            : previous?.ticket
              ? { ticket: previous.ticket }
              : {}),
        }));
        setError(undefined);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "小组件暂不可用");
      });
    return () => {
      active = false;
    };
  }, [conversationId, widgetName, revision, attempt]);

  const sendPrompt = useCallback(
    async (text: string) => {
      if (!botId) throw new Error("当前会话无法发送消息");
      if (sending.current) throw new Error("正在发送上一条消息");
      if (pending.current && pending.current.message !== text) {
        const message = "请先重试上次尚未确认的发送";
        setPromptError(message);
        throw new Error(message);
      }
      const input = pending.current ?? { submissionId: crypto.randomUUID(), message: text };
      pending.current = input;
      saveWidgetPrompt(storageKey, input);
      sending.current = true;
      setSendingPrompt(true);
      setPromptError(undefined);
      try {
        await localPreviewClient.send({ ...input, botId, conversationId });
        pending.current = undefined;
        saveWidgetPrompt(storageKey);
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : "发送尚未确认";
        setPromptError(message);
        throw new Error(message);
      } finally {
        sending.current = false;
        setSendingPrompt(false);
      }
    },
    [botId, conversationId, storageKey],
  );

  if (!doc) {
    if (error) {
      return (
        <div
          role="alert"
          className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center text-xs text-muted-foreground"
        >
          <span>{error}</span>
          <Button variant="ghost" size="xs" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </Button>
        </div>
      );
    }
    return (
      <div
        role="status"
        className="flex h-full items-center justify-center p-3 text-xs text-muted-foreground"
      >
        正在载入小组件…
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-0">
      <BoardWidgetFrame
        source={doc.html}
        ticket={doc.ticket}
        title={title}
        onPrompt={sendPrompt}
        onContentHeight={onContentHeight}
      />
      {error ? (
        <div
          role="alert"
          className="absolute inset-x-2 top-2 flex items-center gap-2 rounded-md border border-border/60 bg-background/95 px-2 py-1 text-[11px] text-muted-foreground shadow-sm"
        >
          <span className="min-w-0 flex-1 truncate">刷新失败：{error}</span>
          <Button variant="ghost" size="xs" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </Button>
        </div>
      ) : null}
      {promptError ? (
        <div
          role="alert"
          className="absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-md border border-destructive/30 bg-background/95 px-2 py-1 text-[11px] text-destructive shadow-sm"
        >
          <span className="min-w-0 flex-1 truncate">{promptError}</span>
          <Button
            variant="ghost"
            size="xs"
            disabled={sendingPrompt}
            onClick={() => {
              const retry = pending.current;
              if (retry) void sendPrompt(retry.message).catch(() => undefined);
            }}
          >
            重试发送
          </Button>
        </div>
      ) : null}
      {sendingPrompt ? (
        <span role="status" className="sr-only">
          正在发送…
        </span>
      ) : null}
    </div>
  );
}
