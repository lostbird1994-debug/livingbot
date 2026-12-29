import { Button, toast } from "@livingbot/ui-web";
import { Check, Copy, ExternalLink, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { copyText as copyToClipboard } from "../../lib/copy-text";
import { desktopBridge } from "../../lib/desktop";
import { readableError } from "../../lib/readable-error";
import { readIntegrations, startFeishuOAuth } from "./api";
import { errorText } from "./format";
import { Modal } from "./Modal";

/** How often to check whether Feishu finished authorizing in the browser. */
const POLL_MS = 2000;
const POLL_LIMIT_MS = 2 * 60_000;
const REDIRECT_URI = "http://127.0.0.1:17890/callback";
const OPEN_PLATFORM_URL = "https://open.feishu.cn/app";
const SCOPES = [
  { scope: "docx:document:readonly", label: "查看文档" },
  { scope: "wiki:wiki:readonly", label: "查看知识库" },
  { scope: "bitable:app:readonly", label: "查看多维表格" },
  { scope: "drive:drive:readonly", label: "查看云盘文件" },
  { scope: "offline_access", label: "自动续期（离线访问）" },
];
const SCOPE_TEXT = SCOPES.map((item) => item.scope).join(" ");

/** Hands an http(s) URL to the system browser so the Feishu page never depends on popups. */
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

async function copyText(text: string, done: string) {
  try {
    await copyToClipboard(text);
    toast.success(done);
  } catch {
    toast.error("复制失败，请手动选中复制");
  }
}

type Phase = "setup" | "ready" | "starting" | "waiting" | "timeout";

/**
 * Guided Feishu sign-in: first walks through the one-time Feishu Open Platform setup
 * (redirect URL, read-only scopes, publishing a version), then opens the browser and
 * waits here for the callback.
 */
export function FeishuConnectGuide({
  onClose,
  onChanged,
  canAuthorize = true,
  missingAppHint,
  appId,
  needSetup = true,
}: {
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  canAuthorize?: boolean;
  missingAppHint?: string;
  /** Feishu App ID of the app being authorized (not a secret). */
  appId?: string;
  /** First connection shows the Open Platform setup checklist; reconnects go straight to authorize. */
  needSetup?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>(needSetup ? "setup" : "ready");
  const [authorizeUrl, setAuthorizeUrl] = useState("");
  const [error, setError] = useState("");
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (phase !== "waiting") return;
    let active = true;
    let checking = false;
    const startedAt = Date.now();
    async function check() {
      if (!active || checking) return;
      checking = true;
      try {
        const next = await readIntegrations();
        if (!active) return;
        const user = next.feishu.user;
        if (user?.connected && user.status === "ok") {
          toast.success(user.name ? `已连接飞书：${user.name}` : "已连接飞书");
          await onChangedRef.current();
          onCloseRef.current();
        }
      } catch {
        // One failed poll is harmless; keep watching until the window closes.
      } finally {
        checking = false;
      }
    }
    const timer = window.setInterval(() => {
      if (Date.now() - startedAt > POLL_LIMIT_MS) {
        setPhase("timeout");
        return;
      }
      void check();
    }, POLL_MS);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [phase]);

  const start = useCallback(async () => {
    if (phase === "starting") return;
    setError("");
    setPhase("starting");
    try {
      const started = await startFeishuOAuth();
      setAuthorizeUrl(started.authorizeUrl);
      openExternalPage(started.authorizeUrl);
      setPhase("waiting");
    } catch (cause) {
      setError(readableError(errorText(cause)));
      setPhase(needSetup ? "setup" : "ready");
    }
  }, [phase, needSetup]);

  const waiting = phase === "waiting";
  const busy = phase === "starting";
  const setup = phase === "setup";

  return (
    <Modal
      title="连接我的飞书（只读）"
      onClose={onClose}
      footer={
        waiting ? (
          <Button variant="outline" size="sm" onClick={onClose}>
            取消
          </Button>
        ) : phase === "timeout" ? (
          <>
            <Button variant="outline" size="sm" onClick={onClose}>
              关闭
            </Button>
            <Button variant="outline" size="sm" onClick={() => setPhase("setup")}>
              查看配置步骤
            </Button>
            <Button size="sm" disabled={!canAuthorize || busy} onClick={() => void start()}>
              再试一次
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" size="sm" onClick={onClose}>
              取消
            </Button>
            <Button size="sm" disabled={!canAuthorize || busy} onClick={() => void start()}>
              {busy ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
              {busy ? "正在打开…" : setup ? "我已完成配置，去授权" : "打开飞书授权页"}
            </Button>
          </>
        )
      }
    >
      {!canAuthorize ? (
        <p className="m-0 mt-2 rounded-lg bg-[#fff7e8] px-2.5 py-2 text-xs leading-relaxed text-[#aa6300]">
          {missingAppHint ??
            "还没有可用的飞书应用：先到任意 Bot 的设置 → 渠道 里连接飞书，或展开「高级 · 用应用身份访问」填写应用凭证。"}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {waiting ? (
        <>
          <div className="mt-3 flex items-center gap-2 text-[13px] text-foreground">
            <Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin" />
            等待你在飞书页面点「同意」…
          </div>
          <p className="m-0 mt-2 text-xs leading-relaxed text-muted-foreground">
            同意后回到这里会自动完成，不用手动刷新。
          </p>
          <p className="m-0 mt-2 text-xs leading-relaxed text-muted-foreground">
            没有看到飞书页面？
            <button
              type="button"
              onClick={() => openExternalPage(authorizeUrl)}
              className="font-medium text-foreground underline underline-offset-2"
            >
              再打开一次
            </button>
          </p>
          <button
            type="button"
            onClick={() => setPhase("setup")}
            className="mt-3 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            飞书页面报错了？查看开放平台配置步骤
          </button>
        </>
      ) : phase === "timeout" ? (
        <>
          <p role="alert" className="m-0 mt-3 text-[13px] leading-relaxed text-foreground">
            没有收到飞书授权，可能是还没点「同意」，或者飞书页面报了错。
          </p>
          <p className="m-0 mt-2 text-xs leading-relaxed text-muted-foreground">
            可以再试一次；如果飞书页面提示错误，先点「查看配置步骤」检查回调地址和权限。
          </p>
        </>
      ) : setup ? (
        <>
          <p className="m-0 mt-3 text-[13px] leading-relaxed text-muted-foreground">
            第一次连接前，需要先在飞书开放平台把 LivingBot 使用的应用配置好（约 2
            分钟，只需做一次）。
          </p>
          <ol className="m-0 mt-3 flex list-none flex-col gap-3 p-0 text-[13px] leading-relaxed">
            <li>
              <div className="font-medium text-foreground">
                1 打开飞书开放平台，进入 LivingBot 用的应用
              </div>
              <p className="m-0 mt-0.5 text-xs leading-relaxed text-muted-foreground">
                用管理员账号登录，选之前给 LivingBot
                扫码连接飞书渠道的那个企业自建应用（或「高级」里填过 App ID 的应用）。
              </p>
              {appId ? (
                <p className="m-0 mt-1 text-xs text-muted-foreground">
                  要进的应用 App ID：
                  <code className="break-all font-mono text-[11px] text-foreground">{appId}</code>
                </p>
              ) : null}
              <Button
                variant="outline"
                size="sm"
                className="mt-1.5 h-7 rounded-lg px-2 text-xs"
                onClick={() => openExternalPage(OPEN_PLATFORM_URL)}
              >
                <ExternalLink aria-hidden="true" className="size-3" />
                打开飞书开放平台
              </Button>
            </li>
            <li>
              <div className="font-medium text-foreground">
                2 「安全设置 → 重定向 URL」添加回调地址
              </div>
              <div className="mt-1 flex items-center gap-1.5 rounded-lg bg-muted/60 px-2 py-1.5">
                <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-foreground">
                  {REDIRECT_URI}
                </code>
                <button
                  type="button"
                  aria-label="复制回调地址"
                  onClick={() => void copyText(REDIRECT_URI, "已复制回调地址")}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <Copy aria-hidden="true" className="size-3" />
                  复制
                </button>
              </div>
            </li>
            <li>
              <div className="font-medium text-foreground">3 「权限管理」逐个开通以下只读权限</div>
              <div className="mt-1 flex flex-col gap-1 rounded-lg bg-muted/60 px-2 py-1.5">
                {SCOPES.map((item) => (
                  <div key={item.scope} className="flex items-baseline gap-1.5 text-[11px]">
                    <code className="font-mono text-foreground">{item.scope}</code>
                    <span className="text-muted-foreground">{item.label}</span>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => void copyText(SCOPE_TEXT, "已复制全部权限")}
                  className="mt-0.5 inline-flex w-fit items-center gap-1 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  <Copy aria-hidden="true" className="size-3" />
                  复制全部权限
                </button>
              </div>
            </li>
            <li>
              <div className="font-medium text-foreground">4 发布版本让配置生效</div>
              <p className="m-0 mt-0.5 text-xs leading-relaxed text-muted-foreground">
                到「版本管理与发布」创建版本并发布；如果需要管理员审核，等通过后再回来。
              </p>
            </li>
          </ol>
          <button
            type="button"
            onClick={() => setPhase("ready")}
            className="mt-3 inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            <Check aria-hidden="true" className="size-3" />
            之前已经配置过？直接去授权
          </button>
        </>
      ) : (
        <>
          <p className="m-0 mt-3 text-[13px] leading-relaxed text-muted-foreground">
            用你的飞书账号登录并同意只读授权，LivingBot
            就能以你的身份读取你本来能看的飞书文档，不会修改任何内容。
          </p>
          <ol className="m-0 mt-3 flex list-decimal flex-col gap-1.5 pl-4 text-[13px] leading-relaxed">
            <li>点下面的「打开飞书授权页」，浏览器会打开飞书</li>
            <li>登录你的飞书账号，点「同意」授权只读访问</li>
            <li>回到这里会自动显示「已连接」，不用手动刷新</li>
          </ol>
          <button
            type="button"
            onClick={() => setPhase("setup")}
            className="mt-3 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            应用配置不对？查看飞书开放平台配置步骤
          </button>
        </>
      )}
    </Modal>
  );
}
