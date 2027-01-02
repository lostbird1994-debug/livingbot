import { BotAvatar, Button, cn } from "@livingbot/ui-web";
import { AlarmClock } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ScheduleBoard, type ScheduleBot } from "./schedule-board";

/**
 * The chat's schedule popover: every routine the Bot runs, laid out as a timeline by when it
 * next fires. Open state lives in the shell so it stays mutually exclusive with the to-do
 * popover in the same header slot.
 */
export function ScheduleQuickPanel({
  bot,
  open,
  onOpenChange,
}: {
  bot: ScheduleBot;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [runningCount, setRunningCount] = useState(0);
  const [enabledCount, setEnabledCount] = useState(0);
  const [bump, setBump] = useState(0);
  const bumpRef = useRef(0);

  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const previousRunning = useRef<number | null>(null);
  const popoverId = useId();

  // A fresh Bot starts from its own counts; never inherit the previous Bot's badge while loading.
  useEffect(() => {
    previousRunning.current = null;
    setRunningCount(0);
    setEnabledCount(0);
  }, [bot.id]);

  // Pulse the badge when the running count moves, never on the first load.
  useEffect(() => {
    if (previousRunning.current !== null && previousRunning.current !== runningCount) {
      bumpRef.current += 1;
      setBump(bumpRef.current);
    }
    previousRunning.current = runningCount;
  }, [runningCount]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && anchorRef.current?.contains(target)) return;
      onOpenChange(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onOpenChange]);

  return (
    <div ref={anchorRef} className="lb-sched-anchor app-no-drag relative flex">
      <Button
        ref={triggerRef}
        variant="ghost"
        size="icon-lg"
        aria-label={runningCount ? `定时事项，${runningCount} 个运行中` : "定时事项"}
        aria-expanded={open}
        aria-controls={popoverId}
        title="定时事项"
        onClick={() => {
          if (open) {
            onOpenChange(false);
            triggerRef.current?.focus();
          } else {
            onOpenChange(true);
          }
        }}
        className={cn(
          "lb-sched-trigger relative rounded-full text-muted-foreground hover:text-foreground",
          open && "bg-accent text-foreground",
        )}
      >
        <AlarmClock strokeWidth={1.7} className="size-[19px]" aria-hidden="true" />
        {runningCount > 0 ? (
          <span
            key={bump}
            className={cn("lb-sched-badge", bump > 0 && "lb-sched-badge-bump")}
            aria-hidden="true"
          >
            {runningCount > 99 ? "99+" : runningCount}
          </span>
        ) : null}
      </Button>
      <section id={popoverId} aria-label="定时事项" className={cn("lb-sched", open && "open")}>
        <div className="lb-sched-head">
          <span className="lb-sched-mark" aria-hidden="true">
            <AlarmClock size={15} strokeWidth={1.75} />
          </span>
          <span className="lb-sched-title">定时事项</span>
          <span className="lb-sched-scope">
            <BotAvatar
              color={bot.color}
              avatarSet={bot.avatarSet}
              identity={bot.id}
              size={17}
              className="lb-sched-scope-avatar"
            />
            <b>{bot.name}</b>
          </span>
          {enabledCount > 0 ? (
            <span className="lb-sched-count">{enabledCount} 个启用</span>
          ) : (
            <span className="lb-sched-count" />
          )}
        </div>
        <ScheduleBoard
          bot={bot}
          open={open}
          onSummary={({ running, enabled }) => {
            setRunningCount(running);
            setEnabledCount(enabled);
          }}
        />
      </section>
    </div>
  );
}
