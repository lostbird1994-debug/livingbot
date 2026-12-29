import { Button, toast } from "@livingbot/ui-web";
import { AlertCircle, ChevronDown, Feather } from "lucide-react";
import { useState } from "react";
import { readableError } from "../../lib/readable-error";
import { disconnectFeishu } from "./api";
import { FeishuConnectGuide } from "./FeishuConnectGuide";
import { FloatingPanel } from "./Float";
import { errorText } from "./format";
import type { WarehouseFeishuIntegration } from "./types";

const NO_APP_HINT =
  "还没有可用的飞书应用：先到任意 Bot 的设置 → 渠道 里连接飞书，再回来连接你的飞书账号。";

function feishuState(integration?: WarehouseFeishuIntegration) {
  const user = integration?.user;
  const connected = Boolean(user?.connected && user.status === "ok");
  const expired = Boolean(user?.connected && user.status !== "ok");
  return { user, connected, expired };
}

/** Inline "connect my Feishu account" block used inside the add-source dialog. */
export function FeishuAccess({
  integration,
  onChanged,
  missingAppHint,
}: {
  integration?: WarehouseFeishuIntegration;
  onChanged: () => Promise<void> | void;
  /** Shown when there is no Feishu app to authorize against yet. */
  missingAppHint?: string;
}) {
  const [guideOpen, setGuideOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  if (!integration) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        正在读取飞书连接…
      </div>
    );
  }

  const { user, connected, expired } = feishuState(integration);
  const canAuthorize = integration.canAuthorize !== false;

  async function disconnect() {
    if (disconnecting) return;
    setDisconnecting(true);
    try {
      await disconnectFeishu();
      toast.success("已断开飞书");
      await onChanged();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          {connected ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-[#0b6e3f]">
                <span aria-hidden="true" className="size-[7px] rounded-full bg-[#00854a]" />
                飞书：已连接为 {user?.name ?? "我的飞书"}（只读）
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={!canAuthorize}
                onClick={() => setGuideOpen(true)}
                className="h-7 rounded-lg px-2 text-xs"
              >
                重新连接
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={disconnecting}
                onClick={() => void disconnect()}
                className="h-7 rounded-lg px-2 text-xs text-muted-foreground"
              >
                {disconnecting ? "断开中…" : "断开"}
              </Button>
            </>
          ) : expired ? (
            <>
              <span className="inline-flex items-center gap-1.5 text-[#aa6300]">
                <AlertCircle aria-hidden="true" className="size-3.5" />
                飞书登录已过期
              </span>
              <Button
                variant="outline"
                size="sm"
                title={canAuthorize ? undefined : "还没有可用的飞书应用，点开查看怎么配置"}
                onClick={() => setGuideOpen(true)}
                className="h-7 rounded-lg px-2 text-xs"
              >
                重新连接
              </Button>
            </>
          ) : (
            <>
              <span className="text-muted-foreground">还没连接飞书</span>
              <Button
                variant="outline"
                size="sm"
                title={canAuthorize ? undefined : "还没有可用的飞书应用，点开查看怎么配置"}
                onClick={() => setGuideOpen(true)}
                className="h-7 rounded-lg px-2 text-xs"
              >
                连接我的飞书（只读）
              </Button>
            </>
          )}
        </div>
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          以你的飞书身份读取；授权给 Bot 后，能向它提问的人会用你的身份读这份资料。
        </p>
        {!canAuthorize && !connected ? (
          <p className="m-0 text-xs leading-relaxed text-[#aa6300]">
            {missingAppHint ?? NO_APP_HINT}
          </p>
        ) : null}
      </div>
      {guideOpen ? (
        <FeishuConnectGuide
          onClose={() => setGuideOpen(false)}
          onChanged={onChanged}
          canAuthorize={canAuthorize}
          missingAppHint={missingAppHint}
          appId={integration.appId}
          needSetup={!user?.connected}
        />
      ) : null}
    </>
  );
}

/**
 * Feishu account control for the warehouse toolbar: a quiet chip that opens a small
 * popover with the connection state and its management actions (reconnect / disconnect).
 */
export function FeishuAccount({
  integration,
  onChanged,
  missingAppHint,
}: {
  integration?: WarehouseFeishuIntegration;
  onChanged: () => Promise<void> | void;
  missingAppHint?: string;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  if (!integration) return null;

  const { user, connected, expired } = feishuState(integration);
  const canAuthorize = integration.canAuthorize !== false;

  async function disconnect() {
    if (disconnecting) return;
    setDisconnecting(true);
    try {
      await disconnectFeishu();
      toast.success("已断开飞书");
      setAnchor(null);
      await onChanged();
    } catch (cause) {
      toast.error(readableError(errorText(cause)));
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) =>
          setAnchor((current) => (current ? null : event.currentTarget.getBoundingClientRect()))
        }
        className="inline-flex h-[34px] max-w-[190px] items-center gap-1.5 rounded-[10px] border border-border bg-background px-2.5 text-[12.5px] text-foreground transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {connected ? (
          <>
            <Feather aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span aria-hidden="true" className="size-[6px] shrink-0 rounded-full bg-[#00854a]" />
            <span className="min-w-0 truncate">飞书 · {user?.name ?? "已连接"}</span>
          </>
        ) : expired ? (
          <>
            <AlertCircle aria-hidden="true" className="size-3.5 shrink-0 text-[#aa6300]" />
            <span className="truncate">飞书已过期</span>
          </>
        ) : (
          <>
            <Feather aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">连接飞书</span>
          </>
        )}
        <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      </button>
      {anchor ? (
        <FloatingPanel
          anchor={anchor}
          label="飞书连接"
          role="dialog"
          width={284}
          onClose={() => setAnchor(null)}
        >
          <div className="flex flex-col gap-2 p-1.5">
            <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
              {connected ? (
                <>
                  <span aria-hidden="true" className="size-[7px] rounded-full bg-[#00854a]" />
                  已连接为 {user?.name ?? "我的飞书"}（只读）
                </>
              ) : expired ? (
                <>
                  <AlertCircle aria-hidden="true" className="size-3.5 text-[#aa6300]" />
                  飞书登录已过期
                </>
              ) : (
                "还没连接飞书"
              )}
            </div>
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              资料仓库里的飞书资料会用你的飞书身份读取，只能读到你自己能看到的内容。
            </p>
            {!canAuthorize && !connected ? (
              <p className="m-0 rounded-lg bg-[#fff7e8] px-2.5 py-2 text-xs leading-relaxed text-[#aa6300]">
                {missingAppHint ?? NO_APP_HINT}
              </p>
            ) : null}
            {connected ? (
              <div className="flex items-center gap-1.5 pt-0.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disconnecting}
                  onClick={() => {
                    setAnchor(null);
                    setGuideOpen(true);
                  }}
                  className="h-7 flex-1 rounded-lg px-2 text-xs"
                >
                  重新连接
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disconnecting}
                  onClick={() => void disconnect()}
                  className="h-7 rounded-lg px-2 text-xs text-muted-foreground"
                >
                  {disconnecting ? "断开中…" : "断开"}
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setAnchor(null);
                  setGuideOpen(true);
                }}
                className="mt-0.5 h-7 w-full rounded-lg px-2 text-xs"
              >
                {expired ? "重新连接" : "连接我的飞书（只读）"}
              </Button>
            )}
          </div>
        </FloatingPanel>
      ) : null}
      {guideOpen ? (
        <FeishuConnectGuide
          onClose={() => setGuideOpen(false)}
          onChanged={onChanged}
          canAuthorize={canAuthorize}
          missingAppHint={missingAppHint}
          appId={integration.appId}
          needSetup={!user?.connected}
        />
      ) : null}
    </>
  );
}
