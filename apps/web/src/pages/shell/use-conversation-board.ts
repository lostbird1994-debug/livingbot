import { useCallback, useEffect, useRef, useState } from "react";
import { publishBoardPresence } from "../../lib/board-presence";
import {
  localConnected,
  localPreviewClient,
  useLocalJournalRefresh,
} from "../../lib/local-workbench";

export type BoardPresentation = "split" | "expanded";

export type BoardTab = {
  tabId: string;
  title: string;
  position: number;
  chatDock?: string;
};

export type BoardWidget = {
  name: string;
  tabId: string;
  title?: string;
  contentKind?: string;
  contentOwner?: string;
  pluginKind?: string;
  props?: unknown;
  presentation?: string;
  heightMode?: string;
  sizeW: number;
  sizeH: number;
  position: number;
  grantState?: string;
  revision?: number;
  kindLabel?: string;
};

export type ProgressStep = {
  step: string;
  status: string;
  outcome?: string;
};

export type ProgressCard = {
  sessionKey?: string;
  revision?: number;
  updatedAt?: number;
  markdown?: string;
  steps?: ProgressStep[];
};

export type ProgressSession = {
  status?: string;
  startedAt?: number;
  endedAt?: number;
  hasActiveSubagentRun?: boolean;
  lastRunError?: string;
};

export type BoardProgress = {
  card?: ProgressCard | null;
  session?: ProgressSession;
};

export type BoardSnapshot = {
  sessionKey?: string;
  revision: number;
  tabs: BoardTab[];
  widgets: BoardWidget[];
  presentation: BoardPresentation;
  progress?: BoardProgress;
};

export type BoardOp =
  | { kind: "tab_create"; tabId: string; title: string }
  | { kind: "tab_update"; tabId: string; title?: string; position?: number }
  | { kind: "tab_delete"; tabId: string }
  | { kind: "tabs_reorder"; tabIds: string[] }
  | { kind: "widget_move"; name: string; tabId?: string; position?: number; after?: string }
  | {
      kind: "widget_resize";
      name: string;
      sizeW: number;
      sizeH: number;
      heightMode?: "auto" | "fixed";
    }
  | { kind: "widget_remove"; name: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeTabs(raw: unknown): BoardTab[] {
  if (!Array.isArray(raw)) return [];
  const tabs: BoardTab[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.tabId !== "string" || !entry.tabId) continue;
    tabs.push({
      tabId: entry.tabId,
      title: stringOr(entry.title, entry.tabId),
      position: numberOr(entry.position, tabs.length),
      ...(typeof entry.chatDock === "string" ? { chatDock: entry.chatDock } : {}),
    });
  }
  return tabs.sort((a, b) => a.position - b.position);
}

function normalizeWidgets(raw: unknown, tabs: BoardTab[]): BoardWidget[] {
  if (!Array.isArray(raw)) return [];
  const fallbackTab = tabs[0]?.tabId ?? "main";
  const widgets: BoardWidget[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.name !== "string" || !entry.name) continue;
    const { name: _name, tabId: _tabId, sizeW: _sizeW, sizeH: _sizeH, position: _position, ...rest } =
      entry;
    widgets.push({
      ...(rest as Omit<BoardWidget, "name" | "tabId" | "sizeW" | "sizeH" | "position">),
      name: entry.name,
      tabId: typeof entry.tabId === "string" && entry.tabId ? entry.tabId : fallbackTab,
      sizeW: Math.max(1, Math.min(12, Math.round(numberOr(entry.sizeW, 3)))),
      sizeH: Math.max(1, Math.min(20, Math.round(numberOr(entry.sizeH, 3)))),
      position: numberOr(entry.position, 0),
    });
  }
  return widgets.sort((a, b) => a.position - b.position);
}

function normalizeProgress(raw: unknown): BoardProgress | undefined {
  if (!isRecord(raw)) return undefined;
  const card = isRecord(raw.card)
    ? {
        ...(typeof raw.card.sessionKey === "string" ? { sessionKey: raw.card.sessionKey } : {}),
        ...(typeof raw.card.revision === "number" ? { revision: raw.card.revision } : {}),
        ...(typeof raw.card.updatedAt === "number" ? { updatedAt: raw.card.updatedAt } : {}),
        ...(typeof raw.card.markdown === "string" ? { markdown: raw.card.markdown } : {}),
        ...(Array.isArray(raw.card.steps)
          ? {
              steps: raw.card.steps.flatMap((entry) =>
                isRecord(entry) && typeof entry.step === "string" && typeof entry.status === "string"
                  ? [
                      {
                        step: entry.step,
                        status: entry.status,
                        ...(typeof entry.outcome === "string" ? { outcome: entry.outcome } : {}),
                      },
                    ]
                  : [],
              ),
            }
          : {}),
      }
    : raw.card === null
      ? null
      : undefined;
  const session = isRecord(raw.session)
    ? {
        ...(typeof raw.session.status === "string" ? { status: raw.session.status } : {}),
        ...(typeof raw.session.startedAt === "number" ? { startedAt: raw.session.startedAt } : {}),
        ...(typeof raw.session.endedAt === "number" ? { endedAt: raw.session.endedAt } : {}),
        ...(typeof raw.session.hasActiveSubagentRun === "boolean"
          ? { hasActiveSubagentRun: raw.session.hasActiveSubagentRun }
          : {}),
        ...(typeof raw.session.lastRunError === "string"
          ? { lastRunError: raw.session.lastRunError }
          : {}),
      }
    : undefined;
  return { ...(card !== undefined ? { card } : {}), ...(session ? { session } : {}) };
}

function normalizeSnapshot(raw: unknown): BoardSnapshot | undefined {
  if (!isRecord(raw)) return undefined;
  const tabs = normalizeTabs(raw.tabs);
  const widgets = normalizeWidgets(raw.widgets, tabs);
  const progress = normalizeProgress(raw.progress);
  return {
    ...(typeof raw.sessionKey === "string" ? { sessionKey: raw.sessionKey } : {}),
    revision: numberOr(raw.revision, 0),
    tabs,
    widgets,
    presentation: raw.presentation === "expanded" ? "expanded" : "split",
    ...(progress ? { progress } : {}),
  };
}

function presenceWidgets(widgets: BoardWidget[]) {
  return widgets.map((widget) => ({
    name: widget.name,
    title: widget.title ?? widget.name,
    tabId: widget.tabId,
  }));
}

function isProgressWidget(widget: BoardWidget): boolean {
  return widget.contentKind === "plugin" && widget.pluginKind === "session:progress";
}

type BoardState = {
  conversationId: string;
  snapshot?: BoardSnapshot;
  error?: string;
  loading: boolean;
};

export type ConversationBoard = {
  snapshot: BoardSnapshot | undefined;
  error: string | undefined;
  loading: boolean;
  refresh: () => Promise<void>;
  applyLayout: (ops: BoardOp[]) => Promise<void>;
  updatePresentation: (presentation: BoardPresentation) => Promise<BoardPresentation>;
};

/**
 * Reads and edits one private chat's session dashboard. The kernel owns the board;
 * this hook only speaks to the workbench proxy with the conversation id.
 */
export function useConversationBoard(
  conversationId: string | null | undefined,
): ConversationBoard {
  const id = conversationId ?? null;
  const [state, setState] = useState<BoardState | undefined>();
  const current = useRef<string | null>(id);
  current.current = id;
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    const target = current.current;
    if (!target || !localConnected()) return;
    const mine = ++sequence.current;
    setState((previous) =>
      previous?.conversationId === target
        ? { ...previous, loading: true }
        : { conversationId: target, loading: true },
    );
    try {
      const raw = await localPreviewClient.request<unknown>(
        `/api/conversations/${encodeURIComponent(target)}/board`,
      );
      if (mine !== sequence.current || current.current !== target) return;
      const snapshot = normalizeSnapshot(raw);
      if (!snapshot) throw new Error("看板数据不可用");
      setState({ conversationId: target, snapshot, loading: false });
      publishBoardPresence(target, presenceWidgets(snapshot.widgets));
    } catch (reason) {
      if (mine !== sequence.current || current.current !== target) return;
      setState((previous) => ({
        conversationId: target,
        ...(previous?.conversationId === target && previous.snapshot
          ? { snapshot: previous.snapshot }
          : {}),
        error: reason instanceof Error ? reason.message : "看板暂不可用",
        loading: false,
      }));
    }
  }, []);

  useEffect(() => {
    sequence.current += 1;
    if (!id) return;
    void refresh();
  }, [id, refresh]);

  useLocalJournalRefresh(
    ["board.changed"],
    () => refresh(),
    (event) =>
      event.type === "journal.reset" ||
      event.data.conversationId === undefined ||
      event.data.conversationId === id,
  );

  const applyLayout = useCallback(async (ops: BoardOp[]) => {
    const target = current.current;
    if (!target) return;
    const raw = await localPreviewClient.request<unknown>(
      `/api/conversations/${encodeURIComponent(target)}/board/layout`,
      { ops },
    );
    const partial = normalizeSnapshot(raw);
    if (!partial) throw new Error("看板布局未保存");
    if (current.current !== target) return;
    setState((previous) => {
      if (previous?.conversationId !== target || !previous.snapshot) {
        publishBoardPresence(target, presenceWidgets(partial.widgets));
        return { conversationId: target, snapshot: partial, loading: false };
      }
      const base = previous.snapshot;
      const keepProgress =
        base.progress !== undefined && partial.widgets.some(isProgressWidget);
      const next: BoardSnapshot = {
        ...base,
        revision: partial.revision,
        tabs: partial.tabs,
        widgets: partial.widgets,
        presentation: base.presentation,
        ...(keepProgress ? { progress: base.progress } : {}),
      };
      if (!keepProgress) delete next.progress;
      publishBoardPresence(target, presenceWidgets(next.widgets));
      return { conversationId: target, snapshot: next, loading: false };
    });
  }, []);

  const updatePresentation = useCallback(async (presentation: BoardPresentation) => {
    const target = current.current;
    if (!target) return presentation;
    const raw = await localPreviewClient.request<{ presentation?: unknown }>(
      `/api/conversations/${encodeURIComponent(target)}/board/presentation`,
      { presentation },
      "PATCH",
    );
    const saved: BoardPresentation = raw?.presentation === "expanded" ? "expanded" : "split";
    setState((previous) =>
      previous?.conversationId === target && previous.snapshot
        ? {
            ...previous,
            snapshot: { ...previous.snapshot, presentation: saved },
          }
        : previous,
    );
    return saved;
  }, []);

  const matches = state?.conversationId === id;
  return {
    snapshot: matches ? state?.snapshot : undefined,
    error: matches ? state?.error : undefined,
    loading: matches ? state!.loading : Boolean(id),
    refresh,
    applyLayout,
    updatePresentation,
  };
}
