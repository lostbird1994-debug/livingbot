import { useEffect, useState } from "react";

/** What the inline preview needs to know about the dashboard: which widgets are pinned. */
export type BoardPresenceWidget = {
  name: string;
  title?: string;
  tabId?: string;
};

const boards = new Map<string, BoardPresenceWidget[]>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function publishBoardPresence(
  conversationId: string,
  widgets: BoardPresenceWidget[],
): void {
  boards.set(conversationId, widgets);
  notify();
}

export function clearBoardPresence(conversationId: string): void {
  if (boards.delete(conversationId)) notify();
}

function isPinned(conversationId: string, title: string): boolean {
  const normalized = title.trim();
  if (!normalized) return false;
  const widgets = boards.get(conversationId);
  if (!widgets) return false;
  return widgets.some((widget) => (widget.title ?? widget.name).trim() === normalized);
}

/** Whether the board of this chat holds a widget with `title`. */
export function useBoardHasWidget(
  conversationId: string | undefined,
  title: string,
): boolean {
  const [value, setValue] = useState(() =>
    conversationId ? isPinned(conversationId, title) : false,
  );
  useEffect(() => {
    const update = () => {
      setValue(conversationId ? isPinned(conversationId, title) : false);
    };
    update();
    listeners.add(update);
    return () => {
      listeners.delete(update);
    };
  }, [conversationId, title]);
  return value;
}

/** Asks the shell to show the dashboard tab of `conversationId`. */
export function requestOpenBoard(conversationId: string): void {
  window.dispatchEvent(
    new CustomEvent("livingbot:open-board", { detail: { conversationId } }),
  );
}

export const OPEN_BOARD_EVENT = "livingbot:open-board";
