import { createServer, type Server } from "node:http";

/** The OAuth callback query Feishu sends back to the loopback listener. */
export type FeishuOAuthCallback = {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
};

export type FeishuOAuthReply = { ok: boolean; title?: string; message: string };

/**
 * Hosts the one-shot loopback callback listener for Feishu OAuth. The workbench port is dynamic,
 * so a fixed port (17890 by default) is used; the listener only accepts one callback, never
 * authenticates with the workbench token, and shuts itself down after the callback or timeout.
 */
export type FeishuOAuthHost = {
  start(options: {
    onCallback: (query: FeishuOAuthCallback) => Promise<FeishuOAuthReply>;
    timeoutMs?: number;
  }): Promise<{ redirectUri: string }>;
  stop(): void;
  active(): boolean;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function page(title: string, message: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;max-width:32rem;margin:12vh auto;padding:0 1.5rem;color:#1f2328;line-height:1.6}h1{font-size:1.35rem}p{color:#57606a}</style>
</head>
<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body>
</html>`;
}

export function createFeishuOAuthHost(
  options: { port?: number; host?: string; path?: string; timeoutMs?: number } = {},
): FeishuOAuthHost {
  const port = options.port ?? 17890;
  const host = options.host ?? "127.0.0.1";
  const callbackPath = options.path ?? "/callback";
  const defaultTimeout = options.timeoutMs ?? 5 * 60_000;

  let server: Server | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let starting: Promise<{ redirectUri: string }> | undefined;
  let activeCallback: ((query: FeishuOAuthCallback) => Promise<FeishuOAuthReply>) | undefined;

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };

  const stop = () => {
    clearTimer();
    activeCallback = undefined;
    starting = undefined;
    const current = server;
    server = undefined;
    if (!current) return;
    current.closeAllConnections?.();
    current.close();
  };

  const armTimeout = (timeoutMs: number) => {
    clearTimer();
    timer = setTimeout(() => {
      stop();
    }, timeoutMs);
    timer.unref?.();
  };

  const start: FeishuOAuthHost["start"] = async ({ onCallback, timeoutMs }) => {
    activeCallback = onCallback;
    armTimeout(timeoutMs ?? defaultTimeout);
    if (server) {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      return { redirectUri: `http://${host}:${actualPort}${callbackPath}` };
    }
    if (starting) return starting;

    starting = new Promise<{ redirectUri: string }>((resolve, reject) => {
      const candidate = createServer((request, response) => {
        void (async () => {
          let url: URL;
          try {
            url = new URL(request.url ?? "/", `http://${host}`);
          } catch {
            response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
            response.end("Bad request");
            return;
          }
          if (request.method !== "GET" || url.pathname !== callbackPath) {
            response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
            response.end("Not found");
            return;
          }
          const callback = activeCallback;
          if (!callback) {
            response.writeHead(410, { "content-type": "text/plain; charset=utf-8" });
            response.end("This sign-in link has expired");
            return;
          }
          const query: FeishuOAuthCallback = {
            ...(url.searchParams.get("code") ? { code: url.searchParams.get("code")! } : {}),
            ...(url.searchParams.get("state") ? { state: url.searchParams.get("state")! } : {}),
            ...(url.searchParams.get("error") ? { error: url.searchParams.get("error")! } : {}),
            ...(url.searchParams.get("error_description")
              ? { errorDescription: url.searchParams.get("error_description")! }
              : {}),
          };
          let reply: FeishuOAuthReply;
          try {
            reply = await callback(query);
          } catch (error) {
            reply = {
              ok: false,
              title: "连接没有完成",
              message:
                error instanceof Error ? error.message : "飞书授权没有完成，请回到 LivingBot 重试",
            };
          }
          const html = page(reply.title ?? (reply.ok ? "连接成功" : "连接没有完成"), reply.message);
          response.writeHead(reply.ok ? 200 : 400, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          });
          response.end(html, () => stop());
        })().catch(() => {
          if (!response.headersSent) {
            response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
            response.end("Internal error");
          } else {
            response.end();
          }
        });
      });
      candidate.once("error", (error: NodeJS.ErrnoException) => {
        starting = undefined;
        clearTimer();
        activeCallback = undefined;
        const busy =
          error.code === "EADDRINUSE"
            ? `端口 ${port} 被占用，关闭占用它的程序后再试`
            : `无法启动飞书登录回调（${error.code ?? error.message}）`;
        reject(new Error(busy));
      });
      candidate.listen(port, host, () => {
        candidate.off("error", () => undefined);
        candidate.on("error", () => undefined);
        server = candidate;
        starting = undefined;
        const address = candidate.address();
        const actualPort = typeof address === "object" && address ? address.port : port;
        resolve({ redirectUri: `http://${host}:${actualPort}${callbackPath}` });
      });
    });
    return starting;
  };

  return {
    start,
    stop,
    active: () => Boolean(server),
  };
}
