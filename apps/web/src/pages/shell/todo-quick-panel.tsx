import type { Bot } from "@livingbot/contracts";
import { BotAvatar, Button, cn } from "@livingbot/ui-web";
import { ListTodo } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { TodoBoard } from "../../components/todo-board";
import { isApplePlatform } from "./shell-shortcuts";

type TodoBot = Pick<Bot, "id" | "name" | "color" | "avatarSet">;

/**
 * The chat's to-do popover: the one place a user looks at what their Bot noted down, and the
 * quickest place to add, tick or drop an item. Open state lives in the shell so the shortcut
 * and the header button drive the same panel.
 */
export function TodoQuickPanel({
  bot,
  open,
  onOpenChange,
}: {
  bot: TodoBot;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [openCount, setOpenCount] = useState(0);
  const [bump, setBump] = useState(0);
  const bumpRef = useRef(0);

  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const previousCount = useRef<number | null>(null);
  const popoverId = useId();
  const shortcut = isApplePlatform() ? "⌘⇧T" : "Ctrl+Shift+T";

  // A fresh Bot starts from its own count; never inherit the previous Bot's badge while loading.
  useEffect(() => {
    previousCount.current = null;
    setOpenCount(0);
  }, [bot.id]);

  // Pulse the badge when the unfinished count moves, never on the first load.
  useEffect(() => {
    if (previousCount.current !== null && previousCount.current !== openCount) {
      bumpRef.current += 1;
      setBump(bumpRef.current);
    }
    previousCount.current = openCount;
  }, [openCount]);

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
    <div ref={anchorRef} className="lb-todo app-no-drag relative flex">
      <Button
        ref={triggerRef}
        variant="ghost"
        size="icon-lg"
        aria-label={openCount ? `待办，${openCount} 件未完成` : "待办"}
        aria-expanded={open}
        aria-controls={popoverId}
        title={`待办（${shortcut}）`}
        onClick={() => {
          if (open) {
            onOpenChange(false);
            triggerRef.current?.focus();
          } else {
            onOpenChange(true);
          }
        }}
        className={cn(
          "lb-todo-trigger relative rounded-full text-muted-foreground hover:text-foreground",
          open && "bg-accent text-foreground",
        )}
      >
        <ListTodo strokeWidth={1.7} className="size-[19px]" aria-hidden="true" />
        {openCount > 0 ? (
          <span
            key={bump}
            className={cn("lb-todo-badge", bump > 0 && "lb-todo-badge-bump")}
            aria-hidden="true"
          >
            {openCount > 99 ? "99+" : openCount}
          </span>
        ) : null}
      </Button>
      <div
        id={popoverId}
        role="region"
        aria-label="待办"
        className={cn("lb-todo-popover", open && "lb-todo-open")}
      >
        <div className="lb-todo-head">
          <span className="lb-todo-mark" aria-hidden="true">
            <ListTodo size={15} strokeWidth={1.75} />
          </span>
          <span className="lb-todo-title">待办</span>
          <span className="lb-todo-scope">
            <BotAvatar
              color={bot.color}
              avatarSet={bot.avatarSet}
              identity={bot.id}
              size={17}
              className="lb-todo-scope-avatar"
            />
            <b>{bot.name}</b>
          </span>
          <span
            className="lb-todo-keys"
            title={`快捷键 ${shortcut}：打开或关闭待办`}
          >
            <kbd className="lb-todo-kbd">{shortcut}</kbd>
          </span>
        </div>
        <TodoBoard
          bot={bot}
          open={open}
          onSummary={({ open: nextOpen }) => setOpenCount(nextOpen)}
        />
      </div>
    </div>
  );
}
