import type { IncomingMessage, ServerResponse } from "node:http";
import type { Conversation } from "../../../packages/workbench/src/contracts.ts";
import type { KernelControl } from "../../../packages/workbench/src/service.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { prepareWidgetHtml } from "./widget-preview.ts";

export type BoardHttpDeps = {
  store: WorkbenchStore;
  kernel: KernelControl;
  /** Origin of the local kernel gateway HTTP server, for fetching widget documents. */
  kernelOrigin: string;
  token: string;
  authenticate(request: IncomingMessage, token: string): void;
  input(request: IncomingMessage): Promise<Record<string, unknown>>;
  send(response: ServerResponse, status: number, value: unknown): void;
  fail(status: number, message: string, code?: string): Error;
};

type BoardTab = {
  tabId: string;
  title: string;
  position: number;
  chatDock?: string;
};

type BoardWidget = {
  name: string;
  tabId: string;
  title?: string;
  contentKind?: string;
  contentOwner?: string;
  pluginKind?: string;
  props?: unknown;
  presentation?: string;
  heightMode?: string;
  sizeW?: number;
  sizeH?: number;
  position?: number;
  grantState?: string;
  revision?: number;
  instanceId?: string;
  declaredSummary?: string[];
  kindLabel?: string;
  frameUrl?: string;
  viewTicket?: string;
  viewTicketTtlMs?: number;
};

type BoardSnapshot = {
  sessionKey?: string;
  revision?: number;
  tabs?: BoardTab[];
  widgets?: BoardWidget[];
};

type ProgressCard = {
  sessionKey?: string;
  revision?: number;
  updatedAt?: number;
  markdown?: string;
  steps?: Array<{ step: string; status: string; outcome?: string }>;
};

type BoardTarget = {
  conversation: Conversation;
  botId: string;
  sessionKey: string;
  agentId: string;
};

/** Hidden private conversations never expose a board. */
const HIDDEN_PRIVATE_FLAGS = [
  "helperFor",
  "backgroundTaskFor",
  "routineFor",
  "peerInboxFor",
  "feedbackTicketFor",
  "designReviewFor",
] as const;

const TAB_ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const WIDGET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DOCK_VALUES = new Set(["left", "right", "bottom", "hidden"]);
const HEIGHT_MODES = new Set(["auto", "fixed"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeSegment(raw: string, fail: BoardHttpDeps["fail"]): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw fail(400, "Invalid path encoding");
  }
}

function stringField(
  value: unknown,
  name: string,
  limits: { min?: number; max?: number } = {},
  fail: BoardHttpDeps["fail"],
): string {
  if (typeof value !== "string") throw fail(400, `Invalid ${name}`);
  const trimmed = value.trim();
  if (limits.min !== undefined && trimmed.length < limits.min) throw fail(400, `Invalid ${name}`);
  if (limits.max !== undefined && trimmed.length > limits.max) throw fail(400, `Invalid ${name}`);
  return value;
}

function optionalString(
  value: unknown,
  name: string,
  limits: { min?: number; max?: number } = {},
  fail: BoardHttpDeps["fail"],
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return stringField(value, name, limits, fail);
}

function integerField(value: unknown, name: string, min: number, fail: BoardHttpDeps["fail"]): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
    throw fail(400, `Invalid ${name}`);
  }
  return value;
}

/** Whitelisted layout operation; never accepts widget content writes. */
function sanitizeOp(raw: unknown, fail: BoardHttpDeps["fail"]): Record<string, unknown> {
  if (!isRecord(raw) || typeof raw.kind !== "string") throw fail(400, "Invalid board operation");
  const kind = raw.kind;
  switch (kind) {
    case "tab_create": {
      const tabId = stringField(raw.tabId, "tabId", {}, fail);
      if (!TAB_ID_PATTERN.test(tabId)) throw fail(400, "Invalid tabId");
      const title = stringField(raw.title, "title", { min: 1, max: 80 }, fail);
      const chatDock = optionalString(raw.chatDock, "chatDock", {}, fail);
      if (chatDock !== undefined && !DOCK_VALUES.has(chatDock)) throw fail(400, "Invalid chatDock");
      return { kind, tabId, title, ...(chatDock ? { chatDock } : {}) };
    }
    case "tab_update": {
      const tabId = stringField(raw.tabId, "tabId", {}, fail);
      const op: Record<string, unknown> = { kind, tabId };
      if (raw.title !== undefined) op.title = stringField(raw.title, "title", { min: 1, max: 80 }, fail);
      if (raw.chatDock !== undefined) {
        const chatDock = stringField(raw.chatDock, "chatDock", {}, fail);
        if (!DOCK_VALUES.has(chatDock)) throw fail(400, "Invalid chatDock");
        op.chatDock = chatDock;
      }
      if (raw.position !== undefined) op.position = integerField(raw.position, "position", 0, fail);
      if (Object.keys(op).length === 1) throw fail(400, "Invalid board operation");
      return op;
    }
    case "tab_delete":
      return { kind, tabId: stringField(raw.tabId, "tabId", {}, fail) };
    case "tabs_reorder": {
      if (!Array.isArray(raw.tabIds) || !raw.tabIds.every((entry) => typeof entry === "string")) {
        throw fail(400, "Invalid tabIds");
      }
      return { kind, tabIds: raw.tabIds as string[] };
    }
    case "widget_move": {
      const name = stringField(raw.name, "name", {}, fail);
      if (!WIDGET_NAME_PATTERN.test(name)) throw fail(400, "Invalid name");
      const op: Record<string, unknown> = { kind, name };
      if (raw.tabId !== undefined) op.tabId = stringField(raw.tabId, "tabId", {}, fail);
      if (raw.position !== undefined) op.position = integerField(raw.position, "position", 0, fail);
      if (raw.after !== undefined) op.after = stringField(raw.after, "after", {}, fail);
      if (raw.position !== undefined && raw.after !== undefined) {
        throw fail(400, "position and after are mutually exclusive");
      }
      return op;
    }
    case "widget_resize": {
      const name = stringField(raw.name, "name", {}, fail);
      if (!WIDGET_NAME_PATTERN.test(name)) throw fail(400, "Invalid name");
      const sizeW = integerField(raw.sizeW, "sizeW", 1, fail);
      const sizeH = integerField(raw.sizeH, "sizeH", 1, fail);
      if (sizeW > 12 || sizeH > 20) throw fail(400, "Invalid widget size");
      const heightMode = optionalString(raw.heightMode, "heightMode", {}, fail);
      if (heightMode !== undefined && !HEIGHT_MODES.has(heightMode)) {
        throw fail(400, "Invalid heightMode");
      }
      return { kind, name, sizeW, sizeH, ...(heightMode ? { heightMode } : {}) };
    }
    case "widget_remove": {
      const name = stringField(raw.name, "name", {}, fail);
      if (!WIDGET_NAME_PATTERN.test(name)) throw fail(400, "Invalid name");
      return { kind, name };
    }
    default:
      throw fail(400, "Unsupported board operation");
  }
}

function publicWidget(widget: BoardWidget): Record<string, unknown> {
  const {
    frameUrl: _frameUrl,
    viewTicket: _viewTicket,
    viewTicketTtlMs: _viewTicketTtlMs,
    ...rest
  } = widget;
  return rest;
}

function publicSnapshot(snapshot: BoardSnapshot, extra: Record<string, unknown> = {}) {
  return {
    ...(typeof snapshot.sessionKey === "string" ? { sessionKey: snapshot.sessionKey } : {}),
    revision: typeof snapshot.revision === "number" ? snapshot.revision : 0,
    tabs: Array.isArray(snapshot.tabs) ? snapshot.tabs : [],
    widgets: Array.isArray(snapshot.widgets)
      ? snapshot.widgets.map((widget) => ({
          sizeW: 3,
          sizeH: 3,
          position: 0,
          ...publicWidget(widget),
        }))
      : [],
    ...extra,
  };
}

/**
 * Session dashboard proxy routes. All board state lives in the kernel; this layer checks
 * conversation ownership (Bot private chats only) and forwards whitelisted operations.
 */
export function createBoardHttp(deps: BoardHttpDeps) {
  const { store, kernel } = deps;

  const resolveTarget = (rawId: string): BoardTarget => {
    const conversationId = decodeSegment(rawId, deps.fail);
    const conversation = store.get<Conversation>("conversations", conversationId);
    if (!conversation || conversation.kind !== "private" || conversation.archivedAt !== undefined) {
      throw deps.fail(404, "Unknown conversation");
    }
    if (HIDDEN_PRIVATE_FLAGS.some((flag) => conversation[flag] !== undefined)) {
      throw deps.fail(404, "Unknown conversation");
    }
    const botId = conversation.botIds[0];
    if (!botId) throw deps.fail(404, "Unknown conversation");
    try {
      const sessionKey = store.engineSessionKey(conversationId, botId);
      const agentId = store.engineAgentId(conversationId, botId);
      return { conversation, botId, sessionKey, agentId };
    } catch {
      throw deps.fail(404, "Unknown conversation");
    }
  };

  const snapshotFor = async (target: BoardTarget): Promise<BoardSnapshot> => {
    const snapshot = await kernel.request<BoardSnapshot>("board.get", {
      sessionKey: target.sessionKey,
      agentId: target.agentId,
    });
    return isRecord(snapshot) ? (snapshot as BoardSnapshot) : {};
  };

  const describeSession = async (target: BoardTarget): Promise<Record<string, unknown> | undefined> => {
    try {
      const result = await kernel.request<{ session?: Record<string, unknown> }>("sessions.describe", {
        key: target.sessionKey,
        agentId: target.agentId,
      });
      return isRecord(result) && isRecord(result.session) ? result.session : undefined;
    } catch {
      return undefined;
    }
  };

  const presentationFor = (session: Record<string, unknown> | undefined): "split" | "expanded" => {
    const value = session?.boardPresentation;
    return value === "expanded" ? "expanded" : "split";
  };

  const readBoard = async (target: BoardTarget) => {
    const snapshot = await snapshotFor(target);
    const session = await describeSession(target);
    const presentation = presentationFor(session);
    const widgets = Array.isArray(snapshot.widgets) ? snapshot.widgets : [];
    let progress: Record<string, unknown> | undefined;
    if (
      widgets.some(
        (widget) => widget.contentKind === "plugin" && widget.pluginKind === "session:progress",
      )
    ) {
      let card: ProgressCard | null = null;
      try {
        const result = await kernel.request<{ card?: ProgressCard | null }>("progressCard.get", {
          sessionKey: target.sessionKey,
          agentId: target.agentId,
        });
        card = isRecord(result) && result.card && isRecord(result.card) ? (result.card as ProgressCard) : null;
      } catch {
        card = null;
      }
      progress = {
        card,
        ...(session
          ? {
              session: {
                status: session.status,
                startedAt: session.startedAt,
                endedAt: session.endedAt,
                hasActiveSubagentRun: session.hasActiveSubagentRun,
                lastRunError: session.lastRunError,
              },
            }
          : {}),
      };
    }
    return {
      ...publicSnapshot(snapshot, { presentation }),
      ...(progress ? { progress } : {}),
    };
  };

  const handle = async (
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
  ): Promise<boolean> => {
    const board = /^\/api\/conversations\/([^/]+)\/board$/.exec(url.pathname);
    const document = /^\/api\/conversations\/([^/]+)\/board\/widgets\/([^/]+)\/document$/.exec(
      url.pathname,
    );
    const layout = /^\/api\/conversations\/([^/]+)\/board\/layout$/.exec(url.pathname);
    const presentation = /^\/api\/conversations\/([^/]+)\/board\/presentation$/.exec(
      url.pathname,
    );
    if (!board && !document && !layout && !presentation) return false;
    const supported =
      (board && method === "GET") ||
      (document && method === "GET") ||
      (layout && method === "POST") ||
      (presentation && method === "PATCH");
    deps.authenticate(request, deps.token);
    if (!supported) throw deps.fail(405, "Method not allowed");

    if (board) {
      const target = resolveTarget(board[1]!);
      deps.send(response, 200, await readBoard(target));
      return true;
    }

    if (document) {
      const target = resolveTarget(document[1]!);
      const name = decodeSegment(document[2]!, deps.fail);
      if (!WIDGET_NAME_PATTERN.test(name)) throw deps.fail(404, "Unknown widget");
      const snapshot = await snapshotFor(target);
      const widgets = Array.isArray(snapshot.widgets) ? snapshot.widgets : [];
      const widget = widgets.find((entry) => entry.name === name);
      if (!widget) throw deps.fail(404, "Unknown widget");
      if (widget.contentKind !== "html") throw deps.fail(404, "Unknown widget");
      if (widget.grantState !== "none" && widget.grantState !== "granted") {
        throw deps.fail(404, "Widget is not available");
      }
      if (typeof widget.frameUrl !== "string" || !widget.frameUrl.startsWith("/__openclaw__/board/")) {
        throw deps.fail(404, "Widget is not available");
      }
      const origin = deps.kernelOrigin.replace(/\/+$/, "");
      let result: Response;
      try {
        result = await fetch(`${origin}${widget.frameUrl}`, {
          method: "GET",
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        throw deps.fail(502, "Widget document is unavailable", "widget_unavailable");
      }
      if (!result.ok) {
        throw deps.fail(502, "Widget document is unavailable", "widget_unavailable");
      }
      const html = await prepareWidgetHtml(target.sessionKey, await result.text());
      deps.send(response, 200, {
        html,
        ticket: typeof widget.viewTicket === "string" ? widget.viewTicket : undefined,
        revision: widget.revision,
        ttlMs: widget.viewTicketTtlMs,
      });
      return true;
    }

    if (layout) {
      const target = resolveTarget(layout[1]!);
      const input = await deps.input(request);
      if (!Array.isArray(input.ops) || input.ops.length === 0 || input.ops.length > 100) {
        throw deps.fail(400, "Invalid board operations");
      }
      const ops = input.ops.map((op) => sanitizeOp(op, deps.fail));
      const snapshot = await kernel.request<BoardSnapshot>("board.update", {
        sessionKey: target.sessionKey,
        agentId: target.agentId,
        ops,
      });
      deps.send(response, 200, publicSnapshot(isRecord(snapshot) ? snapshot : {}));
      return true;
    }

    const target = resolveTarget(presentation![1]!);
    const input = await deps.input(request);
    if (input.presentation !== "split" && input.presentation !== "expanded") {
      throw deps.fail(400, "Invalid presentation");
    }
    const result = await kernel.request<{ entry?: { boardPresentation?: string } }>("sessions.patch", {
      key: target.sessionKey,
      agentId: target.agentId,
      boardFace: "dashboard",
      boardPresentation: input.presentation,
    });
    const saved =
      isRecord(result) && isRecord(result.entry) && result.entry.boardPresentation === "expanded"
        ? "expanded"
        : input.presentation;
    deps.send(response, 200, { presentation: saved });
    return true;
  };

  return handle;
}
