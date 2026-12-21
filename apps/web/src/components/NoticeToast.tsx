import type { BotAvatarSet } from "@livingbot/contracts";
import { BotAvatar } from "@livingbot/ui-web";
import { useCallback, useEffect, useRef, useState } from "react";

type DesktopNotice = {
  name: string;
  outcome: "completed" | "failed";
  identity: string;
  color: string;
  avatarSet?: BotAvatarSet;
};

type NoticeBridge = {
  onShow: (listener: (notice: DesktopNotice) => void) => void;
  open: () => void;
  dismiss: () => void;
  hold?: () => void;
  resume?: () => void;
};

const LINGER_MS = 5200;

function noticeBridge(): NoticeBridge | undefined {
  return (window as Window & { notice?: NoticeBridge }).notice;
}

/**
 * The desktop alert window (`?notice=1`): one finished result, the Bot that produced it,
 * and a click that opens that result. It wears the same avatar the sidebar wears.
 */
export function NoticeToast() {
  const [notice, setNotice] = useState<DesktopNotice>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const bridge = noticeBridge();

  const linger = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => bridge?.dismiss(), LINGER_MS);
  }, [bridge]);

  useEffect(() => {
    bridge?.onShow((incoming) => {
      setNotice(incoming);
      linger();
    });
    return () => clearTimeout(timer.current);
  }, [bridge, linger]);

  if (!notice) return null;

  return (
    <div className="flex h-screen w-screen p-3">
      <div className="group relative h-fit w-full rounded-2xl border border-border bg-popover shadow-[0_3px_12px_rgba(0,0,0,0.16)]">
        <button
          type="button"
          onClick={() => bridge?.open()}
          onMouseEnter={() => {
            clearTimeout(timer.current);
            bridge?.hold?.();
          }}
          onMouseLeave={() => {
            bridge?.resume?.();
            linger();
          }}
          className="flex w-full cursor-default items-start gap-3 px-3.5 py-3 text-left"
        >
          <BotAvatar
            avatarSet={notice.avatarSet}
            color={notice.color}
            identity={notice.identity}
            size={40}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate pr-4 text-[13px] font-semibold leading-[18px] text-popover-foreground">
              {notice.name}
            </span>
            <span
              className={
                notice.outcome === "failed"
                  ? "mt-0.5 block text-[12.5px] leading-[17px] text-destructive"
                  : "mt-0.5 block text-[12.5px] leading-[17px] text-muted-foreground"
              }
            >
              {notice.outcome === "failed" ? "工作未完成" : "工作已完成"}
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-label="关闭"
          onClick={() => bridge?.dismiss()}
          className="absolute right-1.5 top-1.5 flex size-[18px] items-center justify-center rounded-full bg-foreground/10 text-[12px] leading-none text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
        >
          ×
        </button>
      </div>
    </div>
  );
}
