import { useEffect, useRef } from "react";
import { openLocalThreadEvents } from "./local-workbench";
import { remoteApi } from "./remote-collab";

export type LocalJournalEvent = { type: string; data?: Record<string, unknown> };
export type LocalJournalHandler = (events: LocalJournalEvent[], types: Set<string>) => void;

/** The local store's current event cursor, used as the starting point of a subscription. */
export async function localJournalHead(): Promise<number> {
  try {
    const snapshot = await remoteApi<{ cursor?: number }>("/api/snapshot?head=1");
    return typeof snapshot.cursor === "number" ? snapshot.cursor : 0;
  } catch {
    return 0;
  }
}

/**
 * Subscribe to this device's local journal instead of polling. Bursts within 60ms are coalesced
 * into one callback; a dropped stream is reopened after a short pause from the last cursor.
 */
export function useLocalJournal(onEvents: LocalJournalHandler): void {
  const handlerRef = useRef(onEvents);
  handlerRef.current = onEvents;
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | null = null;
    let pending: LocalJournalEvent[] = [];
    const flush = () => {
      timer = null;
      if (!pending.length) return;
      const batch = pending;
      pending = [];
      handlerRef.current(batch, new Set(batch.map((event) => event.type)));
    };
    const push = (event: LocalJournalEvent) => {
      pending.push(event);
      if (pending.length > 200) pending = pending.slice(-200);
      if (timer === null) timer = window.setTimeout(flush, 60);
    };
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const id = window.setTimeout(resolve, ms);
        controller.signal.addEventListener(
          "abort",
          () => {
            window.clearTimeout(id);
            resolve();
          },
          { once: true },
        );
      });
    const run = async () => {
      let cursor = await localJournalHead();
      while (!controller.signal.aborted) {
        try {
          for await (const event of openLocalThreadEvents(controller.signal, cursor)) {
            if (controller.signal.aborted) break;
            if (typeof event.cursor === "number" && event.cursor > cursor) cursor = event.cursor;
            if (!event.type || event.type === "heartbeat") continue;
            push({ type: event.type, data: event.data });
          }
        } catch {
          // Stream dropped: fall through to the reconnect pause.
        }
        if (controller.signal.aborted) break;
        await wait(1500);
      }
    };
    void run();
    return () => {
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);
}
