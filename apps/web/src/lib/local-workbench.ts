import type {
  AppBootstrap,
  BackgroundTask,
  BotActivity,
  FeedbackReason,
  Group,
  MessageBlock,
  ProductEvent,
  QueuedMessage,
  QueueState,
  ReplyPreview,
  Run,
  ThreadMessage,
  ThreadSnapshot,
} from "@livingbot/contracts";
import {
  AppBootstrapSchema,
  artifactKind,
  BotSchema,
  CreateBotInput,
  CreateGroupInput,
  GroupSchema,
  pickBotActivity,
  readSpaceRules,
  resolveBotAvatarSet,
  SPACE_RULES_PREFERENCE,
  UpdateBotInput,
  UpdateGroupInput,
} from "@livingbot/contracts";
import {
  callIdFromClientNonce,
  createRefreshCoalescer,
  linksInText,
  plainTextFromMarkdown,
  previewMessageText,
  runThreadSubscription,
  snippetAroundMatch,
  truncatedPlainText,
} from "@livingbot/core";
import { toast } from "@livingbot/ui-web";
/**
 * Local-service boundary for the desktop build.
 *
 * The shell speaks the product's RPC contract; the 2.0 application exposes a
 * local HTTP API with a bearer token. This adapter maps the handful of
 * procedures the shell actually calls onto those endpoints, so the original
 * components render real local data instead of a mock or an empty list.
 */
import { useEffect, useRef, useState } from "react";
import type {
  Artifact,
  Conversation,
  DesignReview,
  DesignReviewLetter,
  FeedbackLetter,
  FeedbackTicket,
  Interaction,
  InteractionAnswer,
  Message,
  Run as NativeRun,
  PeerLetter,
  Task,
  UpvoteIntent,
  UpvoteListRow,
  UpvoteRecord,
} from "../../../../packages/workbench/src/contracts";
import { isQuietAssistantMessage } from "../../../../packages/workbench/src/reply-content";
import type { Routine as NativeRoutine } from "../../../../packages/workbench/src/routines";
import { setBotsSidebarDensity } from "./bots-sidebar-density-pref";
import { setChatAvatarVisible } from "./chat-avatar-preference";
import { setComposerEnterToSend } from "./composer-enter-to-send-pref";
import { hydrateConclusionFirstPreference } from "./conclusion-first-preference";
import { desktopBridge } from "./desktop";
import { setUiLocale } from "./i18n";
import { hydrateBotSpaces, hydrateLayeredSettings } from "./layered-settings";
import { localAbilitiesRpc } from "./local-abilities";
import { handleLocalModelSettings, readLocalModelDefaults } from "./local-model-settings";
import { createLocalRoutinesHandler, productLocalRoutine } from "./local-routines";
import { hydrateLocalUiPreferences, uiPreferenceRevision } from "./local-ui-preferences";
import { sortTranscriptOrder } from "./message-order";
import type { MotionArc, MotionSpeed } from "./motion-preference";
import {
  setMotionArc,
  setMotionEnabled,
  setMotionSoundEnabled,
  setMotionSpeed,
  setMotionTrailVisible,
} from "./motion-preference";
import type { FileOpenMode, LinkOpenMode } from "./opening-prefs";
import { setFileOpenMode, setLinkOpenMode } from "./opening-prefs";
import { readableStatusText } from "./readable-error";
import type { AppTextSize, ChatWidth } from "./reading-prefs";
import { setAppTextSize, setChatWidth } from "./reading-prefs";
import { setRemoteImagesPreference } from "./remote-images-preference";
import { setResponseStreamingPreference } from "./response-streaming";
import { hydrateSharedRules } from "./shared-rules";
import { applySidebarGroupOrder } from "./sidebar-group-order";
import { hydrateSpaceRules } from "./space-rules";
import { setToolActivityPreference } from "./tool-activity-preference";
import { setTurnTitleCount, setTurnTitlesEnabled } from "./turn-rail-preference";
import type { AppearancePreference } from "./ui-appearance";
import { APPEARANCE_PREFERENCES, setUiAppearance } from "./ui-appearance";
import type { UiLocale } from "./ui-locale";
import { UI_LOCALES } from "./ui-locale";
import { hydrateBotVoicePreferences } from "./voice-assistant-pref";

type Connection = { origin: string; token: string; spaceId?: string };

/** Shared by the unchanged 1.0 TTS/recording clients in local mode. */
export async function localVoiceFetch(path: string, init: RequestInit): Promise<Response> {
  const local = await localConnection();
  if (!local) return fetch(path, init);
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${local.token}`);
  headers.set("x-livingbot-space-id", selectedLocalSpaceId());
  return fetch(`${local.origin}${path}`, { ...init, headers });
}

/**
 * Headers for the streaming dictation tap, which posts JSON on its own instead of going
 * through localVoiceFetch. A browser session carries its cookie and adds nothing here.
 */
export async function localVoiceHeaders(headers?: HeadersInit): Promise<Headers> {
  const merged = new Headers(headers);
  const local = await localConnection();
  if (local) merged.set("authorization", `Bearer ${local.token}`);
  return merged;
}

let pending: Promise<Connection | null> | undefined;
let resolved: Connection | null = null;
let shellCursor: number | undefined;
const interactions = new Map<string, Interaction>();
const HISTORY_CACHE_SIZE = 24;
/** Newest messages fetched with one snapshot; older ones arrive a page at a time. */
const THREAD_PAGE_SIZE = 80;
type LocalHistory = {
  messages: LocalMessage[];
  artifacts?: Artifact[];
  cursor: number;
  /** Journal boundary of the snapshot that used this history. */
  snapshotCursor?: number;
  /** Index of `messages[0]` in the conversation's whole visible transcript. */
  pageStart: number;
  /** `before` value that fetches the page above these messages, when any exist. */
  olderBefore: number | null;
};
type LocalHistoryDelta = Pick<LocalHistory, "messages" | "cursor"> & {
  artifacts?: Artifact[];
  pageStart?: number;
  olderBefore?: number | null;
  reset?: boolean;
  removedMessageIds?: string[];
};
const histories = new Map<string, { value?: LocalHistory; pending?: Promise<LocalHistory> }>();
type RunsPageSnapshot = {
  bots: LocalBot[];
  tasks: Task[];
  runs: NativeRun[];
  conversations: Conversation[];
  activity?: Record<
    string,
    {
      startedAt?: number;
      completedAt?: number;
      summary?: string;
      error?: string;
      origin?: "manual" | "routine" | "idle_review" | "delegation";
      routineName?: string;
      artifacts?: string[];
      usage?: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        reasoning: number;
        total: number;
        calls: number;
        toolCalls: number;
      };
      retryable?: boolean;
    }
  >;
};
// Share only concurrent active/recent reads. A journal refresh must never see a prior page.
const runsPages = new WeakMap<Connection, Promise<RunsPageSnapshot>>();
function loadRunsPage(connection: Connection): Promise<RunsPageSnapshot> {
  const shared = runsPages.get(connection);
  if (shared) return shared;
  const pending = request<RunsPageSnapshot>(connection, "/api/runs?limit=200").finally(() => {
    if (runsPages.get(connection) === pending) runsPages.delete(connection);
  });
  runsPages.set(connection, pending);
  return pending;
}

/** Target resolutions kept briefly, so one switch does not re-ask for the whole inventory. */
const resolvedTargets = new Map<string, { at: number; value: ResolvedTarget }>();
const TARGET_CACHE_MS = 30_000;
/** Latest artifact rows per conversation, so a live message renders file cards without a snapshot. */
const conversationArtifacts = new Map<string, Artifact[]>();
const productMessages = new WeakMap<
  LocalMessage,
  {
    seq: number;
    botId: string;
    artifacts: string;
    parent?: LocalMessage;
    feedbackKey: string;
    value: ThreadMessage;
  }
>();

/** Copy for messages that carry no text of their own; only these words are ever shown. */
const REPLY_PREVIEW_COPY = { photo: "Photo", attachment: "Attachment", message: "Message" };

/** The quoted line a reply shows: the parent's own words, without its markdown. */
function replyPreviewOf(parent: LocalMessage, artifacts: Artifact[]): ReplyPreview {
  const role = parent.role === "assistant" ? "bot" : parent.role;
  return {
    role,
    ...(parent.botId ? { botId: parent.botId } : {}),
    text: previewMessageText(
      { role, blocks: toProductBlocks(parent.blocks, artifacts) },
      REPLY_PREVIEW_COPY,
    ),
  };
}

/** Cursor deltas retain unchanged message objects across live updates. */
async function threadHistory(
  connection: Connection,
  conversationId: string,
): Promise<LocalHistory> {
  const key = `${connection.origin}:${conversationId}`;
  let cached = histories.get(key);
  if (!cached) {
    cached = {};
    histories.set(key, cached);
    if (histories.size > HISTORY_CACHE_SIZE) histories.delete(histories.keys().next().value!);
  }
  if (cached.pending) {
    await cached.pending;
    return threadHistory(connection, conversationId);
  }
  const entry = cached;
  const previous = entry.value;
  // The first read asks for the newest page only; later reads take the delta the server
  // marks with `cursor`, so a live turn never resends the whole transcript.
  entry.pending = request<LocalHistoryDelta>(
    connection,
    `/api/conversations/${encodeURIComponent(conversationId)}/messages${
      previous ? `?after=${previous.cursor}` : `?limit=${THREAD_PAGE_SIZE}`
    }`,
  )
    .then((delta) => {
      const base = delta.reset === false ? previous : undefined;
      const rows = new Map((base?.messages ?? []).map((message) => [message.id, message]));
      for (const id of delta.removedMessageIds ?? []) rows.delete(id);
      for (const message of delta.messages) rows.set(message.id, message);
      const value: LocalHistory = {
        messages: sortTranscriptOrder([...rows.values()]),
        artifacts: delta.artifacts ?? previous?.artifacts,
        cursor: delta.cursor,
        pageStart: delta.pageStart ?? base?.pageStart ?? 0,
        olderBefore:
          delta.olderBefore !== undefined ? delta.olderBefore : (base?.olderBefore ?? null),
      };
      entry.value = value;
      return value;
    })
    .finally(() => {
      entry.pending = undefined;
    });
  return entry.pending;
}

/** One older or centred page, read without touching the cached tail the chat keeps open. */
async function threadPage(
  connection: Connection,
  conversationId: string,
  query: { before?: number; around?: string },
): Promise<LocalHistory> {
  const params = new URLSearchParams({ limit: String(THREAD_PAGE_SIZE) });
  if (query.before !== undefined) params.set("before", String(query.before));
  if (query.around !== undefined) params.set("around", query.around);
  const delta = await request<LocalHistoryDelta>(
    connection,
    `/api/conversations/${encodeURIComponent(conversationId)}/messages?${params}`,
  );
  return {
    messages: sortTranscriptOrder(delta.messages),
    artifacts: delta.artifacts,
    cursor: delta.cursor,
    pageStart: delta.pageStart ?? 0,
    olderBefore: delta.olderBefore ?? null,
  };
}

export function localInteraction(id: string): Interaction | undefined {
  return interactions.get(id);
}

/**
 * Group-owner approvals waiting right now: a shared-group Bot stepped outside its
 * own workspace (or wants an app/network) and the kernel is holding its tool call
 * until the owner decides. Read from the snapshot so a refreshed page recovers them.
 */
export async function localPendingGroupApprovals(): Promise<Interaction[]> {
  const connection = await localConnection();
  if (!connection) return [];
  const snapshot = await request<{ interactions?: Interaction[] }>(connection, "/api/snapshot");
  const prompts = snapshot.interactions ?? [];
  for (const prompt of prompts) interactions.set(prompt.id, prompt);
  const now = Date.now();
  return prompts.filter(
    (prompt) =>
      prompt.kind === "plugin-approval" &&
      (prompt.status === "pending" || prompt.status === "answering") &&
      (!prompt.expiresAt || prompt.expiresAt > now),
  );
}

export const localInteractionClient = {
  async resolveInteraction(
    taskId: string,
    id: string,
    answer: InteractionAnswer,
  ): Promise<Interaction> {
    const connection = await localConnection();
    if (!connection) throw new Error("本机服务未连接");
    const prompt = await request<Interaction>(
      connection,
      // Colons are valid path-segment characters. Keep scheduled task IDs readable
      // to older local backends while an updated renderer runs before restart.
      `/api/tasks/${encodeURIComponent(taskId).replace(/%3A/gi, ":")}/interactions/${encodeURIComponent(id)}/resolve`,
      { method: "POST", body: JSON.stringify(answer) },
      // A decision should reach the gateway in milliseconds; a bounded wait keeps
      // the dialog from sitting on "正在提交…" when the local service is stuck.
      20_000,
    );
    interactions.set(prompt.id, prompt);
    return prompt;
  },
};

const STORAGE_KEY = "livingbot.local-connection";

function readAddressConnection(): Connection | null {
  const params = new URLSearchParams(window.location?.search ?? "");
  const origin = params.get("localOrigin");
  const token = params.get("localToken");
  if (!origin || !token) return null;
  const url = new URL(origin);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname)
  ) {
    throw new Error("只接受本机服务地址");
  }
  const connection = { origin: url.origin, token };
  // Persist before React's initial route redirect can discard these parameters.
  adoptConnection(connection);
  stripAddressBar();
  return connection;
}

function readStored(): Connection | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Connection;
    return parsed.origin && parsed.token ? parsed : null;
  } catch {
    return null;
  }
}

/** A browser session can carry the same pair the desktop preload hands out. */
export function adoptConnection(connection: Connection): void {
  resolved = connection;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(connection));
  } catch {
    // Session storage is best-effort; the in-memory copy still works.
  }
}

export function forgetConnection(): void {
  disposeLocalEventHub();
  if (resolved) runsPages.delete(resolved);
  shellCursor = undefined;
  resolved = null;
  pending = undefined;
  interactions.clear();
  histories.clear();
  resolvedTargets.clear();
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** Connect the existing desktop notification click to its retained conversation. */
export function subscribeLocalResults(open: (route: string) => void): () => void {
  const bridge = (
    window as Window & {
      livingbotDesktop?: {
        onOpenResult?: (receive: (id: string) => void) => () => void;
      };
    }
  ).livingbotDesktop;
  return (
    bridge?.onOpenResult?.((id) => {
      void (async () => {
        const connection = await localConnection();
        if (!connection) return;
        // Read the row itself: a click can arrive long after the notification fired, and the
        // snapshot only carries the most recent results.
        const notice = await request<{ conversationId: string; botId: string }>(
          connection,
          `/api/notifications/${encodeURIComponent(id)}`,
        ).catch(() => null);
        if (!notice) return;
        const conversation = await request<Conversation>(
          connection,
          `/api/conversations/${encodeURIComponent(notice.conversationId)}`,
        ).catch(() => null);
        if (!conversation) return;
        if (conversation.kind === "group") {
          open(`/app/g/${conversation.id}`);
        } else {
          // A result produced by a task session opens that session, not the Bot's home
          // thread, so the message the notification points at is actually there.
          const main = await mainConversationId(connection, notice.botId).catch(() => "");
          const session = conversation.id === main ? "" : conversation.id;
          open(`/app/${notice.botId}${session ? `?task=${encodeURIComponent(session)}` : ""}`);
        }
        await request(connection, `/api/notifications/${encodeURIComponent(id)}/read`, {
          method: "POST",
        });
      })().catch(console.error);
    }) ?? (() => {})
  );
}

/** Desktop asks the preload; a browser uses the pair from the address bar. */
export function localConnection(): Promise<Connection | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  pending ??= (async () => {
    if (resolved) return resolved;
    const stored = readStored();
    if (stored) {
      resolved = stored;
      return stored;
    }
    const addressed = readAddressConnection();
    if (addressed) return addressed;
    const bridge =
      (window as Window & { livingbotDesktop?: { connect?: () => Promise<Connection | null> } })
        .livingbotDesktop ??
      (desktopBridge() as { connect?: () => Promise<Connection | null> } | undefined);
    const fromDesktop = await bridge?.connect?.().catch(() => null);
    if (fromDesktop?.origin && fromDesktop.token) {
      resolved = { origin: fromDesktop.origin, token: fromDesktop.token };
      return resolved;
    }
    return null;
  })();
  return pending;
}

async function request<T>(
  connection: Connection,
  path: string,
  init?: RequestInit,
  timeoutMs?: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = timeoutMs === undefined ? undefined : new AbortController();
  if (controller) timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${connection.origin}${path}`, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
      headers: {
        authorization: `Bearer ${connection.token}`,
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (error) {
    if (controller?.signal.aborted) throw new Error("请求超时，请重试");
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
  const text = await response.text();
  const value = text ? JSON.parse(text) : undefined;
  if (!response.ok)
    throw new Error(String((value as { error?: string } | undefined)?.error ?? "本地服务请求失败"));
  return value as T;
}

/** Read-only insights data for the Run Board (运行看板). */
export async function localInsights<T>(path: string): Promise<T> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  return request<T>(connection, path);
}

/** Bot-to-Bot letters, optionally narrowed to one conversation room. */
export async function localPeerLetters(roomId?: string): Promise<PeerLetter[]> {
  const connection = await localConnection();
  if (!connection) return [];
  const query = roomId ? `?roomId=${encodeURIComponent(roomId)}` : "";
  const result = await request<{ letters?: PeerLetter[] }>(connection, `/api/peer-letters${query}`);
  return result.letters ?? [];
}

/** The owner stops waiting for a letter; the receiver's turn is cancelled. */
export async function localCancelPeerLetter(id: string): Promise<PeerLetter> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  const result = await request<{ letter: PeerLetter }>(
    connection,
    `/api/peer-letters/${encodeURIComponent(id)}/cancel`,
    { method: "POST", body: "{}" },
  );
  return result.letter;
}

/** Ask the same partner the same question again after a letter went unanswered. */
export async function localRetryPeerLetter(id: string): Promise<PeerLetter> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  const result = await request<{ letter: PeerLetter }>(
    connection,
    `/api/peer-letters/${encodeURIComponent(id)}/retry`,
    { method: "POST", body: "{}" },
  );
  return result.letter;
}

/** Feedback tickets (down-vote follow-ups) and their Bot-to-admin letters. */
export type LocalFeedbackTickets = { tickets: FeedbackTicket[]; letters: FeedbackLetter[] };

export async function localFeedbackTickets(): Promise<LocalFeedbackTickets> {
  const connection = await localConnection();
  if (!connection) return { tickets: [], letters: [] };
  const result = await request<Partial<LocalFeedbackTickets>>(connection, "/api/feedback-tickets");
  return { tickets: result.tickets ?? [], letters: result.letters ?? [] };
}

export async function localFeedbackTicketAction(
  ticketId: string,
  action: "resend" | "undo" | "dismiss",
): Promise<unknown> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  return request<unknown>(
    connection,
    `/api/feedback-tickets/${encodeURIComponent(ticketId)}/${action}`,
    { method: "POST" },
  );
}

/** One compact row of the feedback record list (see `FeedbackTickets.listPage`). */
export type LocalFeedbackTicketRow = Pick<
  FeedbackTicket,
  | "id"
  | "messageId"
  | "conversationId"
  | "botId"
  | "botName"
  | "adminBotId"
  | "adminBotName"
  | "noSecondReview"
  | "reasons"
  | "note"
  | "stage"
  | "outcome"
  | "awaiting"
  | "allowUnverified"
  | "round"
  | "reworkCount"
  | "createdAt"
  | "updatedAt"
  | "closedAt"
> & { botColor?: string; changesCount: number };

export type LocalFeedbackTicketPage = {
  items: LocalFeedbackTicketRow[];
  counts: { total: number; active: number; closed: number };
  nextCursor?: string;
};

/** Paged, searchable feedback tickets; active rows always come back whole. */
export async function localFeedbackTicketsPage(options: {
  status?: "all" | "active" | "closed";
  botId?: string;
  q?: string;
  cursor?: string;
  limit?: number;
}): Promise<LocalFeedbackTicketPage> {
  const connection = await localConnection();
  if (!connection) return { items: [], counts: { total: 0, active: 0, closed: 0 } };
  const query = new URLSearchParams();
  if (options.status) query.set("status", options.status);
  if (options.botId) query.set("botId", options.botId);
  if (options.q) query.set("q", options.q);
  if (options.cursor) query.set("cursor", options.cursor);
  if (options.limit) query.set("limit", String(options.limit));
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const result = await request<Partial<LocalFeedbackTicketPage>>(
    connection,
    `/api/feedback-tickets${suffix}`,
  );
  return {
    items: result.items ?? [],
    counts: result.counts ?? { total: 0, active: 0, closed: 0 },
    ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
  };
}

/** Full detail of one feedback ticket (letters, log, file snapshots). */
export async function localFeedbackTicketDetail(ticketId: string): Promise<FeedbackTicket> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  const result = await request<{ ticket: FeedbackTicket }>(
    connection,
    `/api/feedback-tickets/${encodeURIComponent(ticketId)}`,
  );
  return result.ticket;
}

/** Paged, searchable up-vote records ("赞过的"). */
export async function localUpvotes(
  options: { q?: string; cursor?: string; limit?: number } = {},
): Promise<{
  items: UpvoteListRow[];
  counts: { total: number; active: number };
  nextCursor?: string;
}> {
  const connection = await localConnection();
  if (!connection) return { items: [], counts: { total: 0, active: 0 } };
  const query = new URLSearchParams();
  if (options.q) query.set("q", options.q);
  if (options.cursor) query.set("cursor", options.cursor);
  if (options.limit) query.set("limit", String(options.limit));
  const suffix = query.toString() ? `?${query.toString()}` : "";
  const result = await request<{
    items?: UpvoteListRow[];
    counts?: { total: number; active: number };
    nextCursor?: string;
  }>(connection, `/api/upvotes${suffix}`);
  return {
    items: result.items ?? [],
    counts: result.counts ?? { total: 0, active: 0 },
    ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
  };
}

/** Full detail of one up-vote record, including its file changes. */
export async function localUpvoteDetail(id: string): Promise<UpvoteRecord> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  const result = await request<{ record: UpvoteRecord }>(
    connection,
    `/api/upvotes/${encodeURIComponent(id)}`,
  );
  return result.record;
}

/** Withdraw or retry an up-vote record. */
export async function localUpvoteAction(
  id: string,
  action: "withdraw" | "retry",
): Promise<{ record: UpvoteRecord; removed?: boolean }> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  return request<{ record: UpvoteRecord; removed?: boolean }>(
    connection,
    `/api/upvotes/${encodeURIComponent(id)}/${action}`,
    { method: "POST" },
  );
}

/** Design-review tickets (dashboard component designs reviewed by the super admin) and their letters. */
export type LocalDesignReviews = { reviews: DesignReview[]; letters: DesignReviewLetter[] };

export async function localDesignReviews(): Promise<LocalDesignReviews> {
  const connection = await localConnection();
  if (!connection) return { reviews: [], letters: [] };
  const result = await request<Partial<LocalDesignReviews>>(connection, "/api/design-reviews");
  return { reviews: result.reviews ?? [], letters: result.letters ?? [] };
}

export async function localDesignReviewAction(
  reviewId: string,
  action: "resend" | "dismiss",
): Promise<unknown> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务未连接");
  return request<unknown>(
    connection,
    `/api/design-reviews/${encodeURIComponent(reviewId)}/${action}`,
    { method: "POST" },
  );
}

/** `[Bot: name](bot:<id>)` is how a selected peer is stored; readers see `@name`. */
export function readableBotMentions(text: string): string {
  return text.replace(/\[Bot:\s*([^\]\n]+)\]\(bot:[A-Za-z0-9_-]+\)/g, "@$1");
}

/** A file's bytes as base64, chunked so a large document never overflows the argument stack. */
function base64FromBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

type LocalBot = {
  autoSpeak?: boolean;
  voiceId?: string;
  createdAt?: number;
  id: string;
  spaceId?: string;
  agentId: string;
  name: string;
  /** "work" (default) or "companion" (虚拟伙伴). */
  kind?: string;
  personaId?: string;
  description?: string;
  identity?: string;
  color?: string;
  avatarSet?: string;
  pinned?: boolean;
  position?: number;
  sectionId?: string;
  archivedAt?: number;
  notifyOnFinish?: boolean;
  spawnKey?: string;
  /** What this Bot is busy with right now, computed by the service roster. */
  activity?: BotActivity | null;
};
type LocalMessage = Message;
type LocalRoster = {
  spaces: {
    id: string;
    name: string;
    isDefault: boolean;
    hasContent: boolean;
    canRename: boolean;
    canDelete: boolean;
    botCount: number;
    bots: (LocalBot & { threadId?: string })[];
    groups: Conversation[];
    botSections: {
      id: string;
      name: string;
      position: number;
      createdAt?: number;
      updatedAt?: number;
    }[];
  }[];
  tasks: { botId: string; status: string; stopRequestedAt?: number }[];
  readState?: { conversationId: string; lastReadSeq: number; unread: boolean }[];
  lastMessageSeq?: Record<string, number>;
  lastMessages?: Record<string, { role: string; text: string; createdAt: number }>;
  lastReplyAt?: Record<string, number>;
};
type LocalSnapshot = {
  cursor?: number;
  bots: LocalBot[];
  conversations: Conversation[];
  tasks: {
    id: string;
    botId: string;
    conversationId: string;
    status: string;
    run?: LocalRun | null;
    title?: string;
    reportConversationId?: string;
    updatedAt?: number;
    createdAt?: number;
    stopRequestedAt?: number;
    routine?: unknown;
    delegation?: unknown;
    dailyReview?: unknown;
    idleReview?: unknown;
    feedbackTicket?: unknown;
    upvote?: unknown;
    designReview?: unknown;
  }[];
  interactions: Interaction[];
  artifacts?: Artifact[];
  /** Verdicts the reader already gave, so a reopened thread shows them rated. */
  feedback?: {
    messageId: string;
    sentiment: "up" | "down";
    reasons?: FeedbackReason[];
    note?: string;
    intent?: UpvoteIntent;
  }[];
  settings?: { model?: unknown };
  readState?: { conversationId: string; lastReadSeq: number; unread: boolean }[];
  lastMessageSeq?: Record<string, number>;
  lastMessages?: Record<string, { role: string; text: string; createdAt: number }>;
  /** Newest assistant reply time per conversation (epoch ms). */
  lastReplyAt?: Record<string, number>;
  /** Waiting composer messages for one conversation, when the snapshot was asked for it. */
  queue?: QueueState;
  /** Backend-owned kernel state: turns can start once this phase is "ready". */
  kernel?: { phase: string };
};

/** A conversation's newest message as a sidebar row shows it: one bounded line and when it arrived. */
function lastMessageLine(
  snapshot: Pick<LocalSnapshot, "lastMessages">,
  conversationId: string | undefined,
): { preview: string; updatedAt: string } | undefined {
  const latest = conversationId ? snapshot.lastMessages?.[conversationId] : undefined;
  if (!latest) return undefined;
  return {
    preview: truncatedPlainText(readableBotMentions(readableStatusText(latest.text)), 160)
      .replace(/\s+/g, " ")
      .trim(),
    updatedAt: new Date(latest.createdAt).toISOString(),
  };
}

/** Our product records keep text, thinking, tools, questions and files; keep them all. */
export function toProductBlocks(
  blocks: LocalMessage["blocks"],
  artifacts: Artifact[] = [],
): MessageBlock[] {
  const output: MessageBlock[] = [];
  let steps: { label: string; count: number; tool?: string; detail?: string }[] = [];
  const flushSteps = () => {
    if (steps.length) output.push({ kind: "steps", steps });
    steps = [];
  };
  for (const block of blocks) {
    if (block.kind === "file_change") {
      flushSteps();
      output.push({
        kind: "file_change",
        path: block.path,
        ...(block.backup ? { backup: block.backup } : {}),
        before: block.before,
        after: block.after,
      });
      continue;
    }
    if (
      block.kind === "voice_call" ||
      block.kind === "call_request" ||
      block.kind === "voice_task"
    ) {
      flushSteps();
      const { id: _id, ...call } = block;
      output.push(call);
      continue;
    }
    if (block.kind === "widget") {
      flushSteps();
      output.push({
        kind: "text",
        text: `${block.title}（交互预览）`,
        preview: { blockId: block.id, title: block.title },
      });
      continue;
    }
    if (block.kind === "figure") {
      flushSteps();
      output.push({ kind: "figure", title: block.title, ref: block.ref });
      continue;
    }
    if (block.kind === "text") {
      flushSteps();
      if (block.text)
        output.push({
          kind: "text",
          text: readableBotMentions(block.text),
          ...(block.voicePlayback ? { voicePlayback: block.voicePlayback } : {}),
        });
      continue;
    }
    if (block.kind === "reasoning") {
      flushSteps();
      if (block.text) output.push({ kind: "reasoning", text: block.text });
      continue;
    }
    if (block.kind === "tool") {
      steps.push({
        label: block.title ?? block.name ?? "工具",
        count: 1,
        tool: block.name,
        detail: block.detail,
      });
      continue;
    }
    flushSteps();
    // Approval and question blocks need an answer from the user; keep them visible.
    if (block.kind === "approval" || block.kind === "question") {
      output.push({ kind: "ask", text: block.title ?? "需要确认" });
      continue;
    }
    if (block.kind === "file") {
      // A delivered file keeps its real identity so the shell can open or download it. A
      // delivered picture is shown as the picture itself: the reader wanted to see it, and a
      // screenshot wrapped as a download card is not the same thing.
      const artifactId = block.artifactId ?? block.id ?? "";
      const name = block.name ?? "交付文件";
      const mimeType = block.mediaType ?? "application/octet-stream";
      const image = imageMediaType(mimeType, name);
      output.push(
        image
          ? { kind: "image", artifactId, name, mimeType: image }
          : {
              kind: "file",
              artifactId,
              name,
              mimeType,
              size: artifacts.find((file) => file.id === artifactId)?.bytes ?? 0,
            },
      );
    }
  }
  flushSteps();
  return output;
}

const SPACE_STORAGE_KEY = "livingbot:space-id";
function selectedLocalSpaceId(connection?: Connection): string {
  if (connection?.spaceId !== undefined) return connection.spaceId;
  try {
    return window.localStorage.getItem(SPACE_STORAGE_KEY) || "local";
  } catch {
    return "local";
  }
}
const SPACE_ID = "local";
const USER_ID = "local-owner";

/**
 * Every private conversation of one Bot in the original task-session shape.
 * The Bot's main conversation is not a task session: the shell shows it as the
 * Bot's own thread, so listing it here would duplicate it and hide the restorable
 * rows that live in the "deleted" filter.
 */
async function privateSessions(connection: Connection, botId: string): Promise<TaskSessionRow[]> {
  const [snapshot, main] = await Promise.all([
    request<LocalSnapshot>(
      connection,
      `/api/snapshot?inventory=1&botId=${encodeURIComponent(botId)}`,
    ),
    mainConversationId(connection, botId).catch(() => ""),
  ]);
  return (
    (snapshot.conversations ?? [])
      .filter((entry) => entry.kind === "private" && (entry.botIds ?? []).includes(botId))
      .filter((entry) => entry.id !== main)
      // The Bot's built-in sub-agent helpers live in a hidden conversation; they belong in
      // the background-task list (livingbot_background), never in the user's session list.
      .filter(
        (entry) =>
          entry.helperFor === undefined &&
          entry.backgroundTaskFor === undefined &&
          entry.routineFor === undefined &&
          entry.peerInboxFor === undefined &&
          entry.feedbackTicketFor === undefined &&
          entry.designReviewFor === undefined &&
          entry.upvoteFor === undefined,
      )
      .sort(
        (a, b) =>
          Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) ||
          a.createdAt - b.createdAt ||
          a.id.localeCompare(b.id),
      )
      .map((entry) => taskSessionRow(entry, botId, main || entry.id, snapshot))
  );
}

type TaskSessionRow = {
  id: string;
  botId: string;
  threadId: string;
  mainThreadId: string;
  title: string;
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  unread: boolean;
  latestRunId: string | null;
  status: string;
  resourceWaitReason: string | null;
};

/** One session row in the original complete schema, including its live task state. */
function taskSessionRow(
  entry: Conversation,
  botId: string,
  mainThreadId: string,
  snapshot: LocalSnapshot,
): TaskSessionRow {
  const tasks = (snapshot.tasks ?? []).filter((task) => task.conversationId === entry.id);
  const latest = [...tasks]
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))[0];
  const read = (snapshot.readState ?? []).find((row) => row.conversationId === entry.id);
  const messages = (snapshot.lastMessageSeq ?? {})[entry.id];
  return {
    id: entry.id,
    botId,
    threadId: entry.id,
    mainThreadId,
    title: entry.title || "会话",
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    createdAt: new Date(entry.createdAt).toISOString(),
    updatedAt: new Date(entry.updatedAt ?? entry.createdAt).toISOString(),
    archivedAt: entry.archivedAt === undefined ? null : new Date(entry.archivedAt).toISOString(),
    unread: Boolean(
      read && (read.unread || (typeof messages === "number" && read.lastReadSeq < messages)),
    ),
    latestRunId: latest ? latest.id : null,
    status: latest ? taskSessionStatus(latest.status) : "idle",
    resourceWaitReason: latest?.status === "stopping" ? "stopping" : null,
  };
}

function taskSessionStatus(status: string): string {
  if (status === "waiting") return "waiting_input";
  if (status === "running" || status === "stopping") return "running";
  return status;
}

/** The Bot's own conversation, created on first use by the local service. */
async function mainConversationId(connection: Connection, botId: string): Promise<string> {
  if (!botId) throw new Error("缺少 Bot 标识");
  return (
    await request<{ id: string }>(
      connection,
      `/api/bots/${encodeURIComponent(botId)}/private-conversation`,
      { method: "POST" },
    )
  ).id;
}

/**
 * One place that decides which conversation a shell call addresses. Every procedure
 * that carries a thread target goes through it, so a task session can never silently
 * fall back to the Bot's main conversation.
 */
type ThreadTargetInput = { botId?: string; groupId?: string; taskSessionId?: string };
type ResolvedTarget = { conversationId: string; botId: string; groupId?: string };

/**
 * Resolving a Bot or group target costs a whole inventory snapshot, and one switch makes
 * several calls with the same target. Remember the answer briefly instead of paying again.
 */
async function resolveTarget(
  connection: Connection,
  input: ThreadTargetInput,
): Promise<ResolvedTarget> {
  const key = [
    connection.origin,
    selectedLocalSpaceId(connection),
    input.botId ?? "",
    input.groupId ?? "",
    input.taskSessionId ?? "",
  ].join("|");
  const cached = resolvedTargets.get(key);
  if (cached && Date.now() - cached.at < TARGET_CACHE_MS) return cached.value;
  const value = await resolveTargetUncached(connection, input);
  resolvedTargets.delete(key);
  resolvedTargets.set(key, { at: Date.now(), value });
  if (resolvedTargets.size > 64) resolvedTargets.delete(resolvedTargets.keys().next().value!);
  return value;
}

async function resolveTargetUncached(
  connection: Connection,
  input: ThreadTargetInput,
): Promise<ResolvedTarget> {
  const groupId = input.groupId ? String(input.groupId) : undefined;
  if (groupId) {
    const snapshot = await request<LocalSnapshot>(
      connection,
      `/api/snapshot?conversationId=${encodeURIComponent(groupId)}`,
    );
    const group = snapshot.conversations.find(
      (entry) => entry.id === groupId && entry.kind === "group",
    );
    if (!group || (group.spaceId ?? "local") !== selectedLocalSpaceId(connection))
      throw new Error("群聊不存在");
    return {
      conversationId: groupId,
      botId: String(input.botId ?? group.botIds[0] ?? ""),
      groupId,
    };
  }
  const botId = String(input.botId ?? "");
  if (!botId) throw new Error("缺少 Bot 标识");
  const snapshot = await request<LocalSnapshot>(
    connection,
    `/api/snapshot?inventory=1&botId=${encodeURIComponent(botId)}`,
  );
  const owner = snapshot.bots.find((bot) => bot.id === botId);
  if (owner && (owner.spaceId ?? "local") !== selectedLocalSpaceId(connection))
    throw new Error("Bot 不属于当前空间");
  const sessionId = input.taskSessionId ? String(input.taskSessionId) : undefined;
  if (!sessionId) return { conversationId: await mainConversationId(connection, botId), botId };
  const session = snapshot.conversations.find((entry) => entry.id === sessionId);
  if (
    !session ||
    session.kind !== "private" ||
    !session.botIds.includes(botId) ||
    (session.spaceId ?? owner?.spaceId ?? "local") !== selectedLocalSpaceId(connection)
  ) {
    throw new Error("会话不存在或不属于这个 Bot");
  }
  return { conversationId: sessionId, botId };
}

/** One session in the same shape, after a rename or archive. */
async function sessionProduct(connection: Connection, botId: string, id: string) {
  const sessions = await privateSessions(connection, botId);
  const found = sessions.find((session) => session.id === id);
  if (!found) throw new Error("会话不存在");
  return found;
}

type KernelUsage = {
  usageReport?: { state: string };
  input?: number | null;
  output?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
  totalTokens?: number | null;
  messageCounts?: { assistant?: number; total?: number };
  latency?: { count?: number; avgMs?: number };
  generationDurationMs?: number | null;
  modelUsage?: { count?: number; totals?: { totalTokens?: number } }[];
};
type UsageResponse = {
  sessions?: { key?: string; usage?: KernelUsage | null }[];
  totals?: KernelUsage | null;
  timeseries?: {
    points?: {
      timestamp: number;
      input?: number;
      output?: number;
      cacheRead?: number;
      cacheWrite?: number;
      totalTokens?: number;
    }[];
  } | null;
  latestRun?: {
    id: string;
    status: string;
    startedAt: number | null;
    completedAt: number | null;
  } | null;
  latestCalls?: KernelUsage[] | null;
  latestModelRequestDurationMs?: number | null;
};

function known(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The kernel reports prompt tokens split into uncached input plus cache reads, so a
 * hit rate is cacheRead / (input + cacheRead). A field the kernel does not report
 * stays null: the composer says "unknown" rather than showing a made-up number.
 */
function usageTotals(row: KernelUsage | null | undefined, options?: { callsFallback?: number }) {
  const reported = !row?.usageReport || row.usageReport.state === "available";
  const input = reported ? known(row?.input) : null;
  const output = reported ? known(row?.output) : null;
  const cacheRead = reported ? known(row?.cacheRead) : null;
  const cacheWrite = reported ? known(row?.cacheWrite) : null;
  const measured = [input, output, cacheRead, cacheWrite].filter(
    (value): value is number => value !== null,
  );
  const knownTokens = measured.reduce((sum, value) => sum + value, 0);
  const modelCalls = (row?.modelUsage ?? []).reduce((sum, entry) => sum + (entry.count ?? 0), 0);
  const calls = known(row?.latency?.count) ?? (modelCalls || (options?.callsFallback ?? 0));
  const reportedCalls = (row?.modelUsage ?? [])
    .filter((entry) => entry.totals && known(entry.totals.totalTokens) !== null)
    .reduce((sum, entry) => sum + (entry.count ?? 0), 0);
  const prompt = (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  // Official sessions.usage latency may be user-to-assistant elapsed time,
  // including tools and waits. It is neither model time nor generation speed.
  const duration = known(row?.generationDurationMs);
  const modelDurationMs = duration !== null && duration > 0 ? duration : null;
  // A call the kernel logged without tokens is not a zero-token call, and an empty
  // "reported" count would hide a column that does have tokens behind it.
  const measuredCalls =
    reportedCalls > 0 ? reportedCalls : measured.length > 0 ? Math.max(1, calls) : 0;
  return {
    calls,
    reportedCalls: Math.min(measuredCalls, Math.max(calls, measuredCalls)),
    tokens:
      (reported ? known(row?.totalTokens) : null) ?? (measured.length === 4 ? knownTokens : null),
    knownTokens,
    inputTokens: input === null || cacheRead === null || cacheWrite === null ? null : prompt,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheHitRate: cacheRead !== null && prompt > 0 ? cacheRead / prompt : null,
    tokensPerSecond:
      output !== null && known(row?.generationDurationMs) !== null && row!.generationDurationMs! > 0
        ? (output * 1000) / row!.generationDurationMs!
        : null,
    modelDurationMs,
  };
}

/**
 * Usage straight from the official reads: the session aggregate plus its per-call
 * ledger. "This run" includes every model call belonging to that native run.
 */
export function conversationUsage(threadId: string, raw: UsageResponse) {
  if (!Array.isArray(raw.sessions)) throw new Error("用量接口返回了未知结构");
  const merge = (rows: KernelUsage[]) => {
    const totals = rows.map((row) => usageTotals(row));
    const sum = (key: keyof ReturnType<typeof usageTotals>) =>
      totals.every((row) => row[key] !== null)
        ? totals.reduce((value, row) => value + Number(row[key]), 0)
        : null;
    const inputTokens = sum("inputTokens");
    const cacheReadTokens = sum("cacheReadTokens");
    // Reuse 1.0's all-calls-measured rule, including its positive-time guard.
    const generation = rows.every(
      (row) => known(row.generationDurationMs) !== null && row.generationDurationMs! > 0,
    )
      ? rows.reduce((value, row) => value + row.generationDurationMs!, 0)
      : null;
    const outputTokens = sum("outputTokens");
    return {
      calls: totals.reduce((value, row) => value + row.calls, 0),
      reportedCalls: totals.reduce((value, row) => value + row.reportedCalls, 0),
      tokens: sum("tokens"),
      knownTokens: sum("knownTokens") ?? 0,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheHitRate: inputTokens && cacheReadTokens !== null ? cacheReadTokens / inputTokens : null,
      tokensPerSecond:
        generation && outputTokens !== null ? (outputTokens * 1000) / generation : null,
      modelDurationMs: sum("modelDurationMs"),
    };
  };
  const total = merge(
    raw.sessions.length ? raw.sessions.map((entry) => entry.usage ?? {}) : [raw.totals ?? {}],
  );
  const points = raw.timeseries?.points ?? [];
  // The server selects the latest run with native usage, retaining the previous
  // reading while a new run has no ledger entries. No cross-thread cache here.
  const run = raw.latestRun;
  // Old fixtures can use the official timeseries while it still has individual
  // points. The live endpoint supplies raw native calls, avoiding its 200-point bins.
  const calls =
    raw.latestCalls !== undefined
      ? raw.latestCalls
      : run?.startedAt !== null && run?.startedAt !== undefined && points.length < 200
        ? points.filter(
            (point) =>
              point.timestamp >= run.startedAt! &&
              (run.completedAt === null || point.timestamp <= run.completedAt),
          )
        : null;
  const latest =
    calls?.length && run
      ? {
          runId: run.id,
          status: run.status,
          startedAt: run.startedAt === null ? null : new Date(run.startedAt).toISOString(),
          completedAt: run.completedAt === null ? null : new Date(run.completedAt).toISOString(),
          ...merge(calls.map((call) => ({ ...call, latency: { count: 1 } }))),
          // Native model_call_ended measures the request, not token generation.
          modelRequestDurationMs: known(raw.latestModelRequestDurationMs),
        }
      : null;
  return { threadId, total, latest, context: null };
}

type LocalRun = {
  id: string;
  state: string;
  createdAt: number;
  lastSequence?: number;
};

/** One product Run built from the service's run record; never the task id. */
function productRun(run: LocalRun, botId: string, threadId: string, taskId: string): Run {
  const stamp = new Date(run.createdAt).toISOString();
  const terminal = ["completed", "failed", "cancelled"].includes(run.state);
  return {
    id: run.id,
    userId: USER_ID,
    botId,
    threadId,
    taskId,
    status:
      run.state === "waiting"
        ? "waiting_input"
        : run.state === "queued"
          ? "queued"
          : run.state === "failed"
            ? "failed"
            : run.state === "cancelled"
              ? "cancelled"
              : run.state === "completed"
                ? "completed"
                : "running",
    trigger: "user",
    routineId: null,
    modelProvider: null,
    modelId: null,
    error: null,
    startedAt: terminal ? stamp : stamp,
    completedAt: terminal ? stamp : null,
    createdAt: stamp,
  };
}

function interactionMessage(prompt: Interaction, botId: string): LocalMessage {
  const answered = !["pending", "answering"].includes(prompt.status);
  return {
    id: prompt.id,
    conversationId: prompt.conversationId,
    botId,
    runId: prompt.runId,
    taskId: prompt.taskId,
    role: "assistant",
    final: answered,
    createdAt: prompt.createdAt,
    updatedAt: prompt.createdAt,
    blocks: [
      {
        id: prompt.id,
        kind: prompt.kind,
        requestId: prompt.id,
        title: prompt.title,
        payload: { prompt },
      },
    ],
  };
}

type ProductFeedback = {
  sentiment: "up" | "down";
  reasons: FeedbackReason[];
  note: string;
  intent?: UpvoteIntent;
};

function productMessage(
  message: LocalMessage,
  seq: number,
  botId: string,
  artifacts: Artifact[],
  parent?: LocalMessage,
  feedback?: ProductFeedback,
): ThreadMessage {
  const blocks = message.blocks.flatMap((block): MessageBlock[] => {
    if (block.kind !== "approval" && block.kind !== "question" && block.kind !== "plugin-approval")
      return toProductBlocks([block], artifacts);
    const prompt = block.payload.prompt as Interaction | undefined;
    if (!prompt) return toProductBlocks([block], artifacts);
    const answered = !["pending", "answering"].includes(prompt.status);
    const pluginApproval = prompt.kind === "plugin-approval";
    if (prompt.signIn)
      return [
        {
          kind: "ask",
          text: prompt.title,
          approvalRequestId: prompt.id,
          externalRequestKind: "question",
          signInConnection: prompt.signIn.name,
          status: answered ? "answered" : "pending",
        },
      ];
    const question = prompt.questions[0];
    return [
      {
        kind: "ask",
        text: pluginApproval
          ? (prompt.pluginApproval?.title ?? prompt.title)
          : prompt.questions.map((field) => field.question).join("\n\n") || prompt.title,
        approvalRequestId: prompt.id,
        externalRequestKind:
          prompt.kind === "approval" || pluginApproval ? "permission" : "question",
        ...(prompt.secureInput
          ? {
              input: "secret" as const,
              purpose: "api_key" as const,
              text: prompt.secureInput.connection ? prompt.title : prompt.secureInput.name,
              detail: prompt.secureInput.connection
                ? prompt.secureInput.connection.fields.map((field) => field.key).join(", ")
                : prompt.secureInput.allowedHosts.join(", "),
              ...(prompt.secureInput.connection
                ? {
                    secureConnection: prompt.secureInput.connection.name,
                    loginFields: prompt.secureInput.connection.fields.map((field) => field.label),
                  }
                : {}),
              ...(answered && prompt.status !== "answered" ? { dismissed: true as const } : {}),
            }
          : {}),
        status: answered ? "answered" : "pending",
        ...(answered
          ? {
              answer:
                prompt.answer?.decision ??
                Object.values(prompt.answer?.answers ?? {})
                  .flat()
                  .join(", "),
            }
          : {}),
        ...(prompt.kind === "approval" || pluginApproval ? { approvalEffectId: prompt.id } : {}),
        actions:
          prompt.kind === "approval" || pluginApproval
            ? prompt.decisions.map((decision) => ({
                id:
                  decision === "allow-once"
                    ? "allow"
                    : decision === "allow-always"
                      ? "always"
                      : "deny",
                label:
                  decision === "deny"
                    ? "拒绝"
                    : decision === "allow-always"
                      ? pluginApproval
                        ? "本次会话总是允许"
                        : "始终允许"
                      : "允许一次",
              }))
            : questionsActions(question),
      },
    ];
  });
  return {
    id: message.id,
    threadId: message.conversationId,
    seq,
    botId: message.botId || botId || undefined,
    runId: message.runId,
    ...(message.turnSeq !== undefined ? { turnSeq: message.turnSeq } : {}),
    ...(message.taskId ? { taskId: message.taskId } : {}),
    ...(message.clientNonce ? { clientNonce: message.clientNonce } : {}),
    ...(callIdFromClientNonce(message.clientNonce)
      ? { callId: callIdFromClientNonce(message.clientNonce) }
      : {}),
    role: message.role === "assistant" ? "bot" : message.role,
    blocks,
    ...(message.contextSources?.length ? { contextSources: message.contextSources } : {}),
    ...(message.botMentions?.length ? { botMentions: message.botMentions } : {}),
    ...(message.mentionRefs?.length ? { mentionRefs: message.mentionRefs } : {}),
    ...(message.replyToMessageId ? { replyToMessageId: message.replyToMessageId } : {}),
    ...(message.replyQuote ? { replyQuote: message.replyQuote } : {}),
    ...(parent ? { replyPreview: replyPreviewOf(parent, artifacts) } : {}),
    ...(message.turnTitle ? { turnTitle: message.turnTitle } : {}),
    ...(message.routine ? { routine: true } : {}),
    ...(message.author && message.author.kind !== "owner"
      ? { senderName: message.author.name }
      : {}),
    ...(feedback
      ? {
          feedback: feedback.sentiment,
          ...(feedback.reasons.length ? { feedbackReasons: feedback.reasons } : {}),
          ...(feedback.note ? { feedbackNote: feedback.note } : {}),
          ...(feedback.intent ? { feedbackIntent: feedback.intent } : {}),
        }
      : {}),
    ...(message.feedbackCard ? { feedbackCard: message.feedbackCard } : {}),
    ...(message.cardType && message.cardId
      ? { goalCard: { type: message.cardType, id: message.cardId } }
      : {}),
    createdAt: new Date(message.createdAt).toISOString(),
  };
}

function questionsActions(question: Interaction["questions"][number] | undefined) {
  return question?.options.map((option) => ({ id: option.value, label: option.label }));
}

/**
 * Where the delivered file sits inside the Bot's workspace. A relative source path is where the
 * Bot itself wrote it; otherwise fall back to the stored receipt under tasks/ (or inbox/ for an
 * attachment), which the model can always read.
 */
function artifactWorkspacePath(file: Artifact): string | undefined {
  const source = file.sourcePath?.trim();
  if (
    source &&
    !source.startsWith("/") &&
    !source.startsWith("~") &&
    !/^[a-zA-Z]:[\\/]/.test(source)
  )
    return source;
  if (file.taskId) return `tasks/${file.taskId}/deliveries/${file.id}/${file.name}`;
  if (file.origin === "attachment") return `inbox/${file.id}/${file.name}`;
  return undefined;
}

function productArtifact(file: Artifact, groupId?: string) {
  const workspacePath = artifactWorkspacePath(file);
  return {
    id: file.id,
    botId: groupId ? null : file.botId,
    groupId: groupId ?? null,
    runId: null,
    name: file.name,
    description: null,
    mimeType: file.mediaType,
    size: file.bytes,
    version: 1,
    createdAt: new Date(file.createdAt).toISOString(),
    ...(workspacePath ? { workspacePath } : {}),
  };
}

type AttachmentUpload = ThreadTargetInput & {
  conversationId?: string;
  name?: string;
  mimeType?: string;
  clientNonce?: string;
  draftTitle?: string;
};

/**
 * Writes one attachment's bytes through the service's own attachment endpoint. The nonce is
 * the file's identity there, so a retried upload returns the file it already wrote.
 */
async function attachLocalFile(connection: Connection, body: AttachmentUpload, file: File) {
  // An attachment belongs to the session it was dropped into, not always to main.
  let target: ThreadTargetInput = body;
  if (body.taskSessionId?.startsWith("draft:")) {
    if (!body.botId || body.groupId) throw new Error("新会话缺少所属 Bot");
    const created = await request<{ id: string }>(connection, "/api/conversations", {
      method: "POST",
      body: JSON.stringify({
        kind: "private",
        botIds: [body.botId],
        title: body.draftTitle?.trim() || "新会话",
        clientNonce: body.taskSessionId,
      }),
    });
    target = { botId: body.botId, taskSessionId: created.id };
  }
  const conversationId =
    body.conversationId ?? (await resolveTarget(connection, target)).conversationId;
  const group = body.groupId
    ? (await request<LocalSnapshot>(connection, "/api/snapshot")).conversations.find(
        (entry) => entry.id === body.groupId && entry.kind === "group",
      )
    : undefined;
  const attachmentBotId = body.botId ?? group?.botIds[0] ?? "";
  // A picked file can carry no type at all (a .md or .ts from Finder); the caller's inferred
  // type is the one the transcript will render it by.
  const query = new URLSearchParams({
    botId: attachmentBotId,
    name: body.name || file.name,
    mediaType: body.mimeType || file.type || "application/octet-stream",
  });
  const response = await fetch(
    `${connection.origin}/api/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(body.clientNonce ?? crypto.randomUUID())}?${query}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${connection.token}`,
        "content-type": "application/octet-stream",
      },
      body: file,
    },
  );
  if (!response.ok) {
    const failure = (await response.json().catch(() => undefined)) as
      | { error?: string }
      | undefined;
    throw new Error(failure?.error || "附件上传失败");
  }
  return productArtifact((await response.json()) as Artifact, body.groupId);
}

/**
 * Uploads picked bytes as they are. The RPC layer carries JSON only, so an attachment goes
 * straight to the local service instead of a base64 copy of itself travelling both ways.
 */
export async function localUploadAttachment(
  body: AttachmentUpload & { file: File },
): Promise<ReturnType<typeof productArtifact>> {
  const connection = await localConnection();
  if (!connection) throw new Error("本机服务不可用");
  return attachLocalFile(connection, body, body.file);
}

async function threadSnapshot(
  connection: Connection,
  target: { conversationId: string; botId: string; groupId?: string },
  options?: { page?: LocalHistory; includeInteractions?: boolean },
): Promise<ThreadSnapshot> {
  const { conversationId, botId, groupId } = target;
  const [history, snapshot] = await Promise.all([
    options?.page ?? threadHistory(connection, conversationId),
    request<LocalSnapshot>(
      connection,
      `/api/snapshot?conversationId=${encodeURIComponent(conversationId)}`,
    ),
  ]);
  const clearedAt =
    snapshot.conversations.find((entry) => entry.id === conversationId)?.clearedAt ?? 0;
  for (const prompt of snapshot.interactions ?? []) interactions.set(prompt.id, prompt);
  const tasks = snapshot.tasks.filter(
    (task) =>
      task.conversationId === conversationId &&
      ["queued", "running", "waiting", "stopping"].includes(task.status),
  );
  const runs = (
    await Promise.all(
      tasks.map(async (task) => {
        // Older local servers do not include run metadata. Null means not started yet.
        const run = task.run === undefined ? await latestRun(connection, task.id) : task.run;
        return run ? productRun(run, task.botId ?? botId, conversationId, task.id) : undefined;
      }),
    )
  ).filter((run): run is Run => Boolean(run));
  const messages = [
    ...history.messages,
    // A question stands on its own only while it waits: the reply that asked it keeps growing, so
    // a card left behind after answering would sit under content that came later and read as a new
    // reply. What was chosen stays visible in the run's own ask step.
    ...(options?.includeInteractions === false
      ? []
      : (snapshot.interactions ?? [])
          .filter(
            (prompt) =>
              prompt.conversationId === conversationId &&
              prompt.createdAt >= clearedAt &&
              (prompt.status === "pending" || prompt.status === "answering"),
          )
          .map((prompt) =>
            interactionMessage(
              prompt,
              snapshot.tasks.find((task) => task.id === prompt.taskId)?.botId ?? botId,
            ),
          )),
  ];
  const orderedMessages = sortTranscriptOrder(messages);
  const group = groupId
    ? snapshot.conversations.find((entry) => entry.id === groupId && entry.kind === "group")
    : undefined;
  const artifacts = history.artifacts ?? snapshot.artifacts ?? [];
  if (artifacts.length) conversationArtifacts.set(conversationId, artifacts);
  else conversationArtifacts.delete(conversationId);
  const artifactRevision = JSON.stringify(artifacts);
  const localById = new Map(messages.map((message) => [message.id, message]));
  const verdicts = new Map<string, ProductFeedback>(
    (snapshot.feedback ?? []).map((entry) => [
      entry.messageId,
      {
        sentiment: entry.sentiment,
        reasons: entry.reasons ?? [],
        note: entry.note ?? "",
        ...(entry.intent ? { intent: entry.intent } : {}),
      },
    ]),
  );
  // Sequence numbers are absolute positions in the whole transcript: the read boundary the
  // service stores stays aligned with what is on screen after older pages are loaded.
  const seqById = new Map(
    history.messages.map((message, index) => [message.id, history.pageStart + index]),
  );
  let nextSeq = history.pageStart + history.messages.length;
  // Resume only past changes covered by both parallel reads. Message deltas
  // still use their own cursor, even when the run state was read first.
  history.snapshotCursor = Math.min(history.cursor, snapshot.cursor ?? history.cursor);
  return {
    threadId: conversationId,
    ...(groupId ? { groupId } : { botId }),
    ...(group
      ? { groupName: group.title, members: productGroup(group, snapshot.bots).members }
      : {}),
    cursor: history.snapshotCursor,
    olderCursor: history.olderBefore,
    messages: orderedMessages.map((message) => {
      const seq = seqById.get(message.id) ?? nextSeq++;
      const parent = message.replyToMessageId ? localById.get(message.replyToMessageId) : undefined;
      const feedback = verdicts.get(message.id);
      const feedbackKey = feedback
        ? JSON.stringify([feedback.sentiment, feedback.reasons, feedback.note, feedback.intent])
        : "";
      const cached = productMessages.get(message);
      if (
        cached &&
        cached.seq === seq &&
        cached.botId === botId &&
        cached.artifacts === artifactRevision &&
        cached.parent === parent &&
        cached.feedbackKey === feedbackKey
      )
        return cached.value;
      const value = productMessage(message, seq, botId, artifacts, parent, feedback);
      productMessages.set(message, {
        seq,
        botId,
        artifacts: artifactRevision,
        parent,
        feedbackKey,
        value,
      });
      return value;
    }),
    run:
      runs.find((run) => run.status === "running" || run.status === "waiting_input") ??
      runs[0] ??
      null,
    activeRuns: runs,
    ...(snapshot.queue ? { queue: snapshot.queue } : {}),
  };
}

async function latestRun(connection: Connection, taskId: string): Promise<LocalRun | undefined> {
  const detail = await request<{ run: LocalRun | null }>(
    connection,
    `/api/tasks/${encodeURIComponent(taskId)}`,
  );
  return detail.run ?? undefined;
}

/** A stop that never reached its run would otherwise keep the Bot working forever. */
const STOP_STUCK_MS = 60_000;

export function botStatus(
  tasks: { botId: string; status: string; stopRequestedAt?: number }[],
  botId: string,
  now = Date.now(),
) {
  const active = tasks.filter((task) => {
    if (task.botId !== botId) return false;
    if (!["queued", "running", "waiting", "stopping"].includes(task.status)) return false;
    return !(
      task.status === "stopping" &&
      typeof task.stopRequestedAt === "number" &&
      now - task.stopRequestedAt > STOP_STUCK_MS
    );
  });
  if (active.some((task) => task.status === "running" || task.status === "stopping"))
    return "running";
  if (active.some((task) => task.status === "waiting")) return "waiting_input";
  return active.length ? "queued" : "idle";
}

function bot(bot: LocalBot, threadId?: string, status = "idle") {
  return botFrom(bot, threadId, status, false);
}

function botFrom(
  bot: LocalBot,
  threadId: string | undefined,
  status: string,
  unread: boolean,
  snapshot?: Pick<LocalSnapshot, "lastMessages" | "lastReplyAt">,
) {
  const stamp = new Date(bot.createdAt ?? Date.now()).toISOString();
  // The row shows the bot's newest message and when it arrived, like the 1.0 sidebar.
  const latest = snapshot ? lastMessageLine(snapshot, threadId) : undefined;
  const replyAt = threadId ? snapshot?.lastReplyAt?.[threadId] : undefined;
  return BotSchema.parse({
    id: bot.id,
    spaceId: bot.spaceId ?? SPACE_ID,
    name: bot.name,
    kind: bot.kind === "companion" ? "companion" : "work",
    ...(bot.personaId ? { personaId: bot.personaId } : {}),
    title: "",
    description: bot.description ?? "",
    instructions: bot.identity ?? "",
    color: bot.color ?? "teal",
    avatarSet: bot.avatarSet === undefined ? undefined : resolveBotAvatarSet(bot.avatarSet),
    pinned: bot.pinned ?? false,
    notifyOnFinish: bot.notifyOnFinish ?? true,
    sectionId: bot.sectionId ?? null,
    archivedAt: bot.archivedAt === undefined ? null : new Date(bot.archivedAt).toISOString(),
    unread,
    parentBotId: null,
    memoryScope: "isolated",
    threadId: threadId ?? `thread:${bot.id}`,
    preview: latest?.preview ?? "",
    status,
    ...(bot.activity ? { activity: bot.activity } : {}),
    runErrorId: null,
    computerMode: "dedicated",
    voiceId: bot.voiceId ?? null,
    autoSpeak: bot.autoSpeak ?? false,
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    teamChatAmbientEnabled: false,
    teamChatRules: "",
    webhookConfigured: false,
    spawnKey: bot.spawnKey ?? null,
    updatedAt: latest?.updatedAt ?? stamp,
    lastReplyAt: replyAt !== undefined ? new Date(replyAt).toISOString() : null,
    createdAt: stamp,
  });
}

/** A sidebar row for a Bot in any space: only the fields the row reads. */
function spaceBotFrom(
  bot: LocalBot,
  threadId: string | undefined,
  status: string,
  unread: boolean,
  snapshot?: Pick<LocalSnapshot, "lastMessages" | "lastReplyAt">,
) {
  const stamp = new Date(bot.createdAt ?? Date.now()).toISOString();
  const latest = snapshot ? lastMessageLine(snapshot, threadId) : undefined;
  const replyAt = threadId ? snapshot?.lastReplyAt?.[threadId] : undefined;
  const avatarSet =
    bot.avatarSet === undefined ? undefined : resolveBotAvatarSet(bot.avatarSet);
  return {
    id: bot.id,
    spaceId: bot.spaceId ?? SPACE_ID,
    name: bot.name,
    title: "",
    color: bot.color ?? "teal",
    ...(avatarSet === undefined ? {} : { avatarSet }),
    notifyOnFinish: bot.notifyOnFinish ?? true,
    pinned: bot.pinned ?? false,
    sectionId: bot.sectionId ?? null,
    unread,
    parentBotId: null,
    preview: latest?.preview ?? "",
    status,
    ...(bot.activity ? { activity: bot.activity } : {}),
    runErrorId: null,
    updatedAt: latest?.updatedAt ?? stamp,
    lastReplyAt: replyAt !== undefined ? new Date(replyAt).toISOString() : null,
  };
}

/** True when a conversation's newest message is past the stored read boundary. */
function conversationUnread(
  snapshot: Pick<LocalSnapshot, "readState" | "lastMessageSeq">,
  conversationId: string | undefined,
): boolean {
  if (!conversationId) return false;
  const read = (snapshot.readState ?? []).find((row) => row.conversationId === conversationId);
  const latest = (snapshot.lastMessageSeq ?? {})[conversationId];
  if (!read) return typeof latest === "number" && latest >= 0;
  return read.unread || (typeof latest === "number" && read.lastReadSeq < latest);
}

function spaceGroupFrom(
  group: Conversation,
  bots: LocalBot[],
  unread = false,
  snapshot?: Pick<LocalSnapshot, "lastMessages">,
) {
  const latest = snapshot ? lastMessageLine(snapshot, group.id) : undefined;
  return {
    id: group.id,
    spaceId: group.spaceId ?? SPACE_ID,
    name: group.title,
    pinned: group.pinned ?? false,
    sectionId: group.sectionId ?? null,
    members: group.botIds.flatMap((id) => {
      const member = bots.find((entry) => entry.id === id);
      return member
        ? [
            {
              botId: id,
              name: member.name,
              color: member.color ?? "teal",
              ...(member.avatarSet === undefined
                ? {}
                : { avatarSet: resolveBotAvatarSet(member.avatarSet) }),
            },
          ]
        : [];
    }),
    preview: latest?.preview ?? "",
    unread,
    updatedAt: latest?.updatedAt ?? new Date(group.updatedAt ?? group.createdAt).toISOString(),
    ...(group.sharedGroupId ? { sharedGroupId: group.sharedGroupId } : {}),
  };
}

function productGroup(
  group: Conversation,
  bots: LocalBot[],
  unread = false,
  snapshot?: Pick<LocalSnapshot, "lastMessages">,
): Group {
  return GroupSchema.parse({
    ...spaceGroupFrom(group, bots, unread, snapshot),
    archivedAt: group.archivedAt === undefined ? null : new Date(group.archivedAt).toISOString(),
    threadId: group.id,
    createdAt: new Date(group.createdAt).toISOString(),
  });
}

function productSection(section: {
  id: string;
  name: string;
  position: number;
  createdAt?: number;
  updatedAt?: number;
}) {
  return {
    id: section.id,
    name: section.name,
    position: section.position,
    createdAt: new Date(Number(section.createdAt ?? Date.now())).toISOString(),
    updatedAt: new Date(Number(section.updatedAt ?? Date.now())).toISOString(),
  };
}

/** The stored preference row, projected onto the fields the shell reads from `me`. */
function productPreferences(row: Record<string, unknown>): {
  avatarStyle?: string;
  timezone?: string | null;
} {
  const avatarStyle = typeof row.avatarStyle === "string" ? row.avatarStyle : undefined;
  const timezone =
    row.timezone === null || typeof row.timezone === "string"
      ? (row.timezone as string | null)
      : undefined;
  return {
    ...(avatarStyle ? { avatarStyle } : {}),
    ...(timezone !== undefined ? { timezone } : {}),
  };
}

/**
 * The sidebar's own refresh path: spaces with their Bots, groups and live row facts, without
 * the transcripts, history, interactions or settings a full snapshot carries.
 */
async function loadRoster(connection: Connection): Promise<LocalRoster> {
  const spaceId = selectedLocalSpaceId(connection);
  return request<LocalRoster>(
    connection,
    `/api/roster?spaceId=${encodeURIComponent(spaceId)}`,
  );
}

function rosterSpace(roster: LocalRoster, connection: Connection) {
  const selected = selectedLocalSpaceId(connection);
  return roster.spaces.find((space) => space.id === selected) ?? roster.spaces[0]!;
}

/** The open space's Bots as the full product records its shell renders. */
function rosterBotRows(roster: LocalRoster, space: LocalRoster["spaces"][number]) {
  return space.bots
    .filter((entry) => entry.archivedAt === undefined)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((entry) =>
      botFrom(
        entry,
        entry.threadId,
        botStatus(roster.tasks, entry.id),
        conversationUnread(roster, entry.threadId),
        roster,
      ),
    );
}

/** The shell's one bootstrap call, built from the local snapshot. */
async function bootstrap(
  connection: Connection,
  input: { botId?: string },
  includeThread = true,
): Promise<AppBootstrap> {
  const preferenceRevision = uiPreferenceRevision();
  const [allSnapshot, spaceResult, preferences] = await Promise.all([
    request<LocalSnapshot>(connection, "/api/snapshot?shell=1"),
    request<{
      spaces: {
        id: string;
        name: string;
        createdAt: number;
        isDefault: boolean;
        canRename: boolean;
        canDelete: boolean;
        hasContent: boolean;
        botCount: number;
        bots: LocalBot[];
        groups: Conversation[];
        botSections: { id: string; name: string; position: number }[];
      }[];
    }>(connection, "/api/spaces"),
    request<Record<string, unknown>>(connection, "/api/preferences"),
  ]);
  if (includeThread) shellCursor = allSnapshot.cursor;
  const spaces = spaceResult.spaces;
  const selectedSpaceId = selectedLocalSpaceId(connection);
  const activeSpace = spaces.find((space) => space.id === selectedSpaceId) ?? spaces[0]!;
  const activeBots = allSnapshot.bots.filter((bot) => (bot.spaceId ?? "local") === activeSpace.id);
  const activeConversations = allSnapshot.conversations.filter(
    (chat) => (chat.spaceId ?? "local") === activeSpace.id,
  );
  const activeConversationIds = new Set(activeConversations.map((chat) => chat.id));
  const snapshot: LocalSnapshot = {
    ...allSnapshot,
    bots: activeBots,
    conversations: activeConversations,
    tasks: allSnapshot.tasks.filter((task) => activeConversationIds.has(task.conversationId)),
    interactions: allSnapshot.interactions.filter((interaction) =>
      activeConversationIds.has(interaction.conversationId),
    ),
    readState: allSnapshot.readState?.filter((read) =>
      activeConversationIds.has(read.conversationId),
    ),
    lastMessageSeq: Object.fromEntries(
      Object.entries(allSnapshot.lastMessageSeq ?? {}).filter(([id]) =>
        activeConversationIds.has(id),
      ),
    ),
    lastMessages: Object.fromEntries(
      Object.entries(allSnapshot.lastMessages ?? {}).filter(([id]) =>
        activeConversationIds.has(id),
      ),
    ),
  };
  // Kernel-backed settings are optional for the first paint: while the kernel boots the
  // shell shows saved local data, and the Shell refreshes these when the kernel reports ready.
  const fallbackModelDefaults: {
    needsModel: boolean;
    defaultProvider: string | null;
    defaultModel: string | null;
  } = { needsModel: false, defaultProvider: null, defaultModel: null };
  const kernelReady = allSnapshot.kernel?.phase === "ready";
  const [modelDefaults, routinesResult] = await Promise.all([
    kernelReady
      ? readLocalModelDefaults(connection, request).catch(() => fallbackModelDefaults)
      : Promise.resolve(fallbackModelDefaults),
    request<{ routines: NativeRoutine[] }>(connection, "/api/routines").catch(() => ({
      routines: [] as NativeRoutine[],
    })),
  ]);
  const { routines: localRoutines } = routinesResult;
  hydrateLocalUiPreferences(
    preferences,
    (patch) =>
      request(connection, "/api/preferences", { method: "POST", body: JSON.stringify(patch) }),
    (key, value) => {
      if (key === "livingbot.conclusionFirst" && ["on", "off"].includes(value))
        hydrateConclusionFirstPreference(value);
      if (key === "livingbot.sharedRules") hydrateSharedRules(value);
      if (key === "livingbot.spaceRules")
        hydrateSpaceRules(readSpaceRules({ [SPACE_RULES_PREFERENCE]: value }));
      if (key === "livingbot.uiLocale" && UI_LOCALES.includes(value as UiLocale))
        void setUiLocale(value as UiLocale);
      if (
        key === "livingbot.uiAppearance" &&
        APPEARANCE_PREFERENCES.includes(value as AppearancePreference)
      )
        setUiAppearance(value as AppearancePreference);
      if (key === "livingbot.showToolActivity" && ["on", "off"].includes(value))
        setToolActivityPreference(value as "on" | "off");
      if (key === "livingbot.responseStreaming" && ["on", "off"].includes(value))
        setResponseStreamingPreference(value as "on" | "off");
      if (key === "livingbot.loadRemoteImages" && ["on", "off"].includes(value))
        setRemoteImagesPreference(value as "on" | "off");
      if (key === "livingbot.composerEnterToSend" && ["1", "0"].includes(value))
        setComposerEnterToSend(value === "1");
      if (key === "livingbot.chatAvatar" && ["on", "off"].includes(value))
        setChatAvatarVisible(value === "on");
      if (key === "livingbot.showTurnTitles" && ["on", "off"].includes(value))
        setTurnTitlesEnabled(value === "on");
      if (key === "livingbot.turnTitleCount") setTurnTitleCount(Number(value));
      if (key === "livingbot.botsSidebarDensity" && ["compact", "comfortable"].includes(value))
        setBotsSidebarDensity(value as "compact" | "comfortable");
      if (key === "livingbot.sidebarGroupOrder") applySidebarGroupOrder(value);
      if (
        key === "livingbot.appTextSize" &&
        ["small", "default", "large", "largest"].includes(value)
      )
        setAppTextSize(value as AppTextSize);
      if (key === "livingbot.chatWidth" && ["narrow", "default", "wide"].includes(value))
        setChatWidth(value as ChatWidth);
      if (key === "livingbot.linkOpenMode" && ["system", "in-app"].includes(value))
        setLinkOpenMode(value as LinkOpenMode);
      if (key === "livingbot.fileOpenMode" && ["preview", "system"].includes(value))
        setFileOpenMode(value as FileOpenMode);
      if (key === "livingbot.motionEffects" && ["on", "off"].includes(value))
        setMotionEnabled(value === "on");
      if (key === "livingbot.motionSpeed" && ["slow", "normal", "fast"].includes(value))
        setMotionSpeed(value as MotionSpeed);
      if (key === "livingbot.motionArc" && ["low", "normal", "high"].includes(value))
        setMotionArc(value as MotionArc);
      if (key === "livingbot.motionTrail" && ["on", "off"].includes(value))
        setMotionTrailVisible(value === "on");
      if (key === "livingbot.motionSound" && ["on", "off"].includes(value))
        setMotionSoundEnabled(value === "on");
    },
    () => toast.error("设置未保存，请重试"),
    preferenceRevision,
  );
  hydrateBotVoicePreferences(preferences, (patch) =>
    request(connection, "/api/preferences", { method: "POST", body: JSON.stringify(patch) }),
  );
  hydrateLayeredSettings(preferences, (patch) =>
    request(connection, "/api/preferences", { method: "POST", body: JSON.stringify(patch) }),
  );
  hydrateBotSpaces(
    Object.fromEntries(
      (allSnapshot.bots ?? []).map((entry) => [entry.id, entry.spaceId ?? "local"]),
    ),
  );
  const bots = (snapshot.bots ?? [])
    .filter((bot) => bot.archivedAt === undefined)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const chosen = includeThread ? (input.botId ?? bots[0]?.id) : undefined;
  // A task session is also private. Only the marked home thread can bypass server adoption.
  const homeThreads = new Map<string, string>();
  for (const chat of allSnapshot.conversations) {
    if (chat.kind !== "private" || chat.helperFor || chat.backgroundTaskFor || chat.routineFor || chat.peerInboxFor) continue;
    const id = chat.botIds[0];
    if (id && (chat.main || !homeThreads.has(id))) homeThreads.set(id, chat.id);
  }
  const mapped = activeConversations.find(
    (chat) => chat.kind === "private" && chat.main && chat.botIds[0] === chosen,
  );
  const conversation = chosen
    ? { id: mapped?.id ?? (await mainConversationId(connection, chosen)) }
    : undefined;
  const sections = activeSpace.botSections;
  const groups = (snapshot.conversations ?? []).filter((entry) => entry.kind === "group");
  const activityOf = (botId: string) =>
    pickBotActivity(allSnapshot.tasks ?? [], botId, (id) =>
      allSnapshot.conversations.find((chat) => chat.id === id),
    );
  const productBots = bots.map((entry) => {
    const threadId =
      entry.id === chosen
        ? conversation?.id
        : homeThreads.get(entry.id);
    return botFrom(
      { ...entry, activity: activityOf(entry.id) },
      threadId,
      // Work a Bot does in a hidden conversation (a feedback ticket, a background task) still
      // counts as busy: the sidebar must not show it as idle just because no visible thread holds the task.
      botStatus(allSnapshot.tasks ?? [], entry.id),
      conversationUnread(snapshot, threadId),
      snapshot,
    );
  });
  const productGroups = groups
    .filter((group) => group.archivedAt === undefined)
    .map((group) => productGroup(group, bots, conversationUnread(snapshot, group.id), snapshot));
  const archivedGroups = groups
    .filter((group) => group.archivedAt !== undefined)
    .map((group) => productGroup(group, bots, conversationUnread(snapshot, group.id), snapshot));
  const productSections = sections.map((section) => ({
    id: section.id,
    name: section.name,
    position: section.position,
    createdAt: new Date(
      Number((section as { createdAt?: number }).createdAt ?? Date.now()),
    ).toISOString(),
    updatedAt: new Date(
      Number((section as { updatedAt?: number }).updatedAt ?? Date.now()),
    ).toISOString(),
  }));
  return AppBootstrapSchema.parse({
    me: {
      userId: USER_ID,
      email: "local@livingbot.invalid",
      name: "本机用户",
      spaceId: activeSpace.id,
      ticketBoardEnabled: false,
      phoneCallsEnabled: true,
      navLinks: [],
      isDeploymentOwner: false,
      maxUploadSizeBytes: 104_857_600,
      maxAttachmentsPerMessage: 10,
      ...modelDefaults,
      hostCredentialProvider: null,
      hostCredentialSource: null,
      computerHost: "this-mac",
      canChooseHostComputer: false,
      sandboxProvider: "local",
      avatarStyle: "organic",
      ...productPreferences(preferences),
      billingEnabled: false,
    },
    bots: productBots,
    groups: productGroups,
    botSections: productSections,
    archivedBots: snapshot.bots
      .filter((entry) => entry.archivedAt !== undefined)
      .map((entry) => bot(entry)),
    archivedGroups,
    routines: localRoutines.filter((routine) => routine.botId === chosen).map(productLocalRoutine),
    spaces: spaces.map((space) => {
      const spaceBots = space.bots
        .filter((bot) => bot.archivedAt === undefined)
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
        .map((entry) => {
          const threadId = homeThreads.get(entry.id);
          return botFrom(
            { ...entry, activity: activityOf(entry.id) },
            threadId,
            botStatus(allSnapshot.tasks, entry.id),
            conversationUnread(allSnapshot, threadId),
            allSnapshot,
          );
        });
      const spaceGroups = space.groups
        .filter((group) => group.archivedAt === undefined)
        .map((group) =>
          productGroup(group, space.bots, conversationUnread(allSnapshot, group.id), allSnapshot),
        );
      return {
        id: space.id,
        name: space.name,
        isDefault: space.isDefault,
        hasContent: space.hasContent,
        canRename: space.canRename,
        canDelete: space.canDelete,
        botCount: space.botCount,
        bots: spaceBots,
        groups: spaceGroups,
        externalConversations: [],
        botSections: space.botSections.map((section) => ({
          id: section.id,
          name: section.name,
          position: section.position,
          createdAt: new Date(
            Number((section as { createdAt?: number }).createdAt ?? Date.now()),
          ).toISOString(),
          updatedAt: new Date(
            Number((section as { updatedAt?: number }).updatedAt ?? Date.now()),
          ).toISOString(),
        })),
      };
    }),
    // The bootstrap thread must carry the same run facts as a later snapshot.
    thread: chosen
      ? await threadSnapshot(connection, { conversationId: conversation!.id, botId: chosen })
      : null,
  });
}

/** The file a message actually delivered, matched by id, name or trailing path. */
function matchMessageFile(
  messages: LocalMessage[],
  artifacts: Artifact[],
  messageId: string,
  reference: string,
): { artifactId: string; name: string; bytes: number | undefined; mediaType: string } | undefined {
  const base = reference.split("/").at(-1) ?? reference;
  const candidates = messages
    .filter((message) => message.id === messageId)
    .flatMap((message) =>
      message.blocks.flatMap((block) => (block.kind === "file" ? [block] : [])),
    );
  const found = candidates.find(
    (block) =>
      block.artifactId === reference ||
      block.name === reference ||
      block.name === base ||
      block.artifactId.split("/").at(-1) === base,
  );
  if (!found) return undefined;
  // The block carries identity and name; the artifact record carries the real size.
  const artifact = artifacts.find((entry) => entry.id === found.artifactId);
  return {
    artifactId: found.artifactId,
    name: found.name,
    bytes: artifact?.bytes,
    mediaType: found.mediaType,
  };
}

/** One raw search row from the local service, in either the legacy or the grouped shape. */
type LocalSearchHit = {
  kind?: string;
  messageId?: string;
  conversationId?: string;
  role?: string;
  createdAt?: number;
  seq?: number;
  botId?: string;
  botName?: string;
  groupId?: string;
  groupName?: string;
  title?: string;
  snippet?: string;
  text?: string;
  artifactId?: string;
};
type LocalSearchGroup = {
  conversationId: string;
  kind: "private" | "group";
  botId?: string;
  botName?: string;
  groupId?: string;
  groupName?: string;
  title: string;
  total: number;
  latestAt: number;
  hits: LocalSearchHit[];
};
type LocalSearchResponse = {
  hits?: LocalSearchHit[];
  conversations?: LocalSearchHit[];
  messageGroups?: LocalSearchGroup[];
  files?: LocalSearchHit[];
};

/** Private hits reopen their exact session; group hits just open the group. */
function withTaskSession<T extends LocalSearchHit>(hit: T) {
  return hit.botId && hit.conversationId ? { ...hit, taskSessionId: hit.conversationId } : hit;
}

/** The shell's search hit: it always names the exact conversation the message lives in. */
function searchHit(hit: LocalSearchHit & { conversationId: string }, snapshot?: LocalSnapshot) {
  // The service returns conversation ids; the sidebar needs the Bot or group name and
  // must be able to reopen the exact session, not the Bot's main thread.
  const conversation = snapshot?.conversations.find((entry) => entry.id === hit.conversationId);
  const botId =
    hit.botId ?? (conversation?.kind === "private" ? conversation.botIds[0] : undefined);
  const botName = hit.botName ?? snapshot?.bots.find((entry) => entry.id === botId)?.name;
  const groupId = hit.groupId ?? (conversation?.kind === "group" ? conversation.id : undefined);
  const groupName =
    hit.groupName ?? (conversation?.kind === "group" ? conversation.title : undefined);
  return {
    kind: "message" as const,
    ...(groupId ? { groupId, groupName: groupName ?? "" } : {}),
    ...(botId ? { botId } : {}),
    ...(botName ? { botName } : {}),
    title: hit.title || botName || groupName || "消息",
    snippet: hit.text ?? "",
    messageId: hit.messageId,
    seq: hit.seq,
    conversationId: hit.conversationId,
    createdAt: hit.createdAt,
    role: hit.role,
    // Not part of the original hit, but the sidebar needs it to reopen the session
    // the message belongs to instead of the Bot's main thread.
    taskSessionId: conversation?.kind === "private" ? hit.conversationId : undefined,
  };
}

type FindItem =
  | {
      kind: "message";
      id: string;
      messageId: string;
      seq: number;
      role: "user" | "bot";
      botId?: string;
      senderName: string;
      createdAt: string;
      snippet: string;
    }
  | {
      kind: "file";
      id: string;
      messageId: string;
      seq: number;
      role: "user" | "bot";
      botId?: string;
      senderName: string;
      createdAt: string;
      name: string;
      mimeType: string;
      size?: number;
      artifactId?: string;
      path?: string;
    }
  | {
      kind: "link";
      id: string;
      messageId: string;
      seq: number;
      role: "user" | "bot";
      botId?: string;
      senderName: string;
      createdAt: string;
      url: string;
      title: string;
      host: string;
    };

const imageMediaTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

/**
 * What this file is a picture of, whatever the sender declared: a delivered screenshot often
 * arrives as a generic binary type, and a picture must still be shown as one.
 */
function imageMediaType(mediaType: string, name: string): string | undefined {
  if (mediaType.startsWith("image/")) return mediaType;
  return imageMediaTypes[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ""];
}

/** Pictures and clips share one tab, so both file listings ask the same question of a name. */
function isMediaFile(name: string, mediaType: string) {
  const kind = artifactKind(mediaType, name);
  return kind === "image" || kind === "video";
}

/** Which procedure paths this adapter can answer. Everything else stays unhandled. */
export async function localRpc(
  procedure: string,
  input?: unknown,
  spaceId?: string | null,
): Promise<unknown> {
  // oRPC addresses procedures with slashes ("threads/send"); the switches below read dotted names.
  const path = procedure.replace(/^\//, "").replaceAll("/", ".");
  const currentConnection = await localConnection();
  if (!currentConnection) throw new Error("本机服务未连接");
  const connection =
    spaceId === undefined
      ? currentConnection
      : { ...currentConnection, spaceId: spaceId ?? "local" };
  if (path === "bootstrap") return bootstrap(connection, (input ?? {}) as { botId?: string });
  if (path === "memory.loadedContext") {
    const body = (input ?? {}) as { botId?: string };
    if (!body.botId) throw new Error("缺少 Bot 标识");
    return request(connection, `/api/bots/${encodeURIComponent(body.botId)}/loaded-context`);
  }
  if (path === "memory.updateContextDocument") {
    const body = input as {
      botId: string;
      scope: "bot" | "user";
      name: string;
      content: string;
      expectedContent: string;
    };
    if (!body.botId) throw new Error("缺少 Bot 标识");
    return request(connection, `/api/bots/${encodeURIComponent(body.botId)}/context-document`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }
  if (path === "usage.thread") {
    const body = (input ?? {}) as ThreadTargetInput;
    const target = await resolveTarget(connection, body);
    const query = new URLSearchParams({
      botId: target.botId,
      conversationId: target.conversationId,
    });
    const raw = await request<Record<string, unknown>>(connection, `/api/usage?${query}`);
    return conversationUsage(target.conversationId, raw);
  }
  if (path === "preferences.update") {
    const body = (input ?? {}) as Record<string, unknown>;
    await request<unknown>(connection, "/api/preferences", {
      method: "POST",
      body: JSON.stringify(body),
    });
    return (await bootstrap(connection, {}, false)).me;
  }
  if (path.startsWith("autoReview.") || path.startsWith("approvalRules.")) {
    const body = (input ?? {}) as Record<string, unknown>;
    const scope = body.scope === "space" ? "?scope=space" : "";
    if (path === "autoReview.get") return request(connection, `/api/approval-settings${scope}`);
    if (path === "approvalRules.list") return request(connection, `/api/approval-rules${scope}`);
    if (path === "autoReview.set")
      return request(connection, `/api/approval-settings${scope}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
    if (path === "approvalRules.remove")
      return request(connection, `/api/approval-rules/remove${scope}`, {
        method: "POST",
        body: JSON.stringify({ id: body.id }),
      });
    throw new Error("原生授权可撤销，新增授权请通过执行时的审批卡片确认");
  }
  if (path === "search.query") {
    const body = (input ?? {}) as { q?: string };
    const query = String(body.q ?? "").trim();
    if (!query) return { hits: [], conversations: [], messageGroups: [], files: [] };
    const spaceId = selectedLocalSpaceId(connection);
    const result = await request<LocalSearchResponse>(
      connection,
      `/api/search?q=${encodeURIComponent(query)}&spaceId=${encodeURIComponent(spaceId)}`,
    );
    if (Array.isArray(result.messageGroups)) {
      const supplement = (hit: LocalSearchHit) =>
        withTaskSession({ ...hit, title: hit.title ?? "", snippet: hit.snippet ?? "" });
      return {
        hits: (result.hits ?? []).slice(0, 25).map(supplement),
        conversations: (result.conversations ?? []).map(supplement),
        messageGroups: result.messageGroups.map((group) => ({
          ...group,
          hits: group.hits.map(supplement),
        })),
        files: (result.files ?? []).map(supplement),
      };
    }
    // Older local services answer with flat hits only; enrich them from the snapshot.
    const snapshot = await request<LocalSnapshot>(connection, "/api/snapshot");
    const visible = new Set(
      snapshot.conversations
        .filter(
          (conversation) =>
            (conversation.spaceId ?? "local") === spaceId &&
            // A Bot's hidden background-task or peer-inbox conversation is not a sidebar session.
            conversation.helperFor === undefined &&
            conversation.backgroundTaskFor === undefined &&
            conversation.routineFor === undefined &&
            conversation.peerInboxFor === undefined &&
            conversation.feedbackTicketFor === undefined &&
            conversation.designReviewFor === undefined &&
            conversation.upvoteFor === undefined,
        )
        .map((conversation) => conversation.id),
    );
    return {
      hits: (result.hits ?? [])
        .filter((hit) => hit.conversationId && visible.has(hit.conversationId))
        .slice(0, 25)
        .map((hit) => searchHit(hit as LocalSearchHit & { conversationId: string }, snapshot)),
      conversations: [],
      messageGroups: [],
      files: [],
    };
  }
  if (path === "threads.find") {
    const body = (input ?? {}) as ThreadTargetInput & {
      mode?: string;
      query?: string;
      sender?: string;
      from?: string;
      to?: string;
      before?: number;
    };
    const target = await resolveTarget(connection, body);
    // One tab, one kind of record: the whole conversation, its files, its pictures and clips,
    // or the addresses its replies carried.
    const mode =
      body.mode === "files" || body.mode === "media" || body.mode === "links"
        ? body.mode
        : "messages";
    const query = String(body.query ?? "").trim();
    const before = typeof body.before === "number" ? body.before : undefined;
    const [history, snapshot] = await Promise.all([
      request<{ messages: LocalMessage[]; artifacts?: Artifact[] }>(
        connection,
        `/api/conversations/${encodeURIComponent(target.conversationId)}/messages`,
      ),
      request<LocalSnapshot>(connection, "/api/snapshot"),
    ]);
    const files = history.artifacts ?? snapshot.artifacts ?? [];
    const from = body.from ? Date.parse(body.from) : undefined;
    const to = body.to ? Date.parse(body.to) : undefined;
    const sender = body.sender ?? "all";
    const terms = query.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (text: string) => {
      const flat = text.normalize("NFKC").toLowerCase();
      return terms.every((term) => flat.includes(term));
    };
    const items: FindItem[] = [];
    const messages = history.messages.map((message, seq) => ({ message, seq })).reverse();
    for (const { message, seq } of messages) {
      if (before !== undefined && seq >= before) continue;
      if (sender !== "all" && (sender === "user") !== (message.role === "user")) continue;
      if (from !== undefined && message.createdAt < from) continue;
      if (to !== undefined && message.createdAt > to) continue;
      const role = message.role === "user" ? ("user" as const) : ("bot" as const);
      const senderName =
        role === "user"
          ? "你"
          : (snapshot.bots.find((bot) => bot.id === message.botId)?.name ?? "Bot");
      const common = {
        messageId: message.id,
        seq,
        role,
        ...(message.botId ? { botId: message.botId } : {}),
        senderName,
        createdAt: new Date(message.createdAt).toISOString(),
      };
      const text = message.blocks
        .flatMap((block) => (block.kind === "text" ? [block.text] : []))
        .join("\n");
      if (mode === "messages") {
        if (!text || (terms.length && !hit(text))) continue;
        // The preview reads prose, not markdown source, and keeps the words the reader searched for
        // in view instead of the first characters of a long reply.
        const plain =
          plainTextFromMarkdown(text, { maxSource: 20_000 }) || text.replace(/\s+/g, " ").trim();
        items.push({
          ...common,
          kind: "message",
          id: message.id,
          snippet: snippetAroundMatch(plain, terms[0] ?? "", 200),
        });
      } else if (mode === "links") {
        for (const [index, link] of linksInText(text).entries()) {
          if (terms.length && !hit(`${link.title} ${link.url}`)) continue;
          items.push({ ...common, kind: "link", id: `${message.id}:${index}`, ...link });
        }
      } else {
        const seen = new Set<string>();
        for (const [index, block] of message.blocks.entries()) {
          if (block.kind !== "file" || seen.has(block.artifactId)) continue;
          seen.add(block.artifactId);
          // The two tabs split the same attachments: pictures and clips on one side, everything else.
          if (isMediaFile(block.name, block.mediaType) !== (mode === "media")) continue;
          if (terms.length && !hit(block.name)) continue;
          const file = files.find((entry) => entry.id === block.artifactId);
          items.push({
            ...common,
            kind: "file",
            id: `${message.id}:${index}`,
            name: block.name,
            mimeType: block.mediaType,
            size: file?.bytes,
            artifactId: block.artifactId,
            path: block.name,
          });
        }
      }
    }
    // Keep a message's file references on the same page; the cursor is its real seq.
    const boundary = items[24]?.seq;
    const page = boundary === undefined ? items : items.filter((item) => item.seq >= boundary);
    return { items: page, nextBefore: page.length < items.length ? boundary! : null };
  }
  if (path === "threads.markRead") {
    const body = (input ?? {}) as ThreadTargetInput;
    const target = await resolveTarget(connection, body);
    const result = await request<{ ok: true; unreadAfterSeq: number | null }>(
      connection,
      `/api/conversations/${encodeURIComponent(target.conversationId)}/read-state`,
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
    return { ok: true, unreadAfterSeq: result.unreadAfterSeq ?? null };
  }
  if (path === "threads.markUnread") {
    const body = (input ?? {}) as ThreadTargetInput & { messageId?: string };
    const target = await resolveTarget(connection, body);
    await request<unknown>(
      connection,
      `/api/conversations/${encodeURIComponent(target.conversationId)}/read-state`,
      {
        method: "POST",
        body: JSON.stringify({
          unread: true,
          ...(body.messageId ? { messageId: body.messageId } : {}),
        }),
      },
    );
    return { ok: true };
  }
  if (path === "threads.feedback") {
    const body = (input ?? {}) as ThreadTargetInput & {
      messageId?: string;
      sentiment?: string | null;
      reasons?: string[];
      note?: string;
      intent?: string;
    };
    const messageId = String(body.messageId ?? "");
    const sentiment = body.sentiment ?? null;
    if (!messageId || (sentiment !== null && sentiment !== "up" && sentiment !== "down"))
      throw new Error("缺少消息或评价");
    await request<unknown>(connection, `/api/messages/${encodeURIComponent(messageId)}/feedback`, {
      method: "POST",
      body: JSON.stringify({
        sentiment,
        reasons: body.reasons ?? [],
        ...(body.note ? { note: body.note } : {}),
        ...(body.intent ? { intent: body.intent } : {}),
      }),
    });
    return { ok: true };
  }
  if (
    path === "threads.fileInfo" ||
    path === "threads.filePreview" ||
    path === "threads.fileBytes" ||
    path === "threads.fileAction"
  ) {
    const body = (input ?? {}) as ThreadTargetInput & {
      messageId?: string;
      path?: string;
      action?: "open" | "reveal";
    };
    const target = await resolveTarget(connection, body);
    const reference = String(body.path ?? "");
    if (!reference) throw new Error("缺少文件标识");
    if (!body.messageId) throw new Error("缺少消息标识");
    // The reference comes from the message text; it is matched to the file that
    // message actually owns in this conversation, never read from the host disk.
    // A path the reply only mentions is drawn as plain text, so this is reached only
    // for a file the reply carried and no longer does.
    const history = await request<{ messages: LocalMessage[]; artifacts?: Artifact[] }>(
      connection,
      `/api/conversations/${encodeURIComponent(target.conversationId)}/messages`,
    );
    const file = matchMessageFile(
      history.messages,
      history.artifacts ?? [],
      body.messageId,
      reference,
    );
    if (!file) throw new Error("这个文件没有随这条回复交付，无法在这里打开");
    const artifactId = file.artifactId;
    if (path === "threads.fileAction") {
      // The shell only needs to know the action ran; the service may answer with
      // the file's own body, so the receipt is the product's, not the transport's.
      const response = await fetch(
        `${connection.origin}/api/files/${encodeURIComponent(artifactId)}/action`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${connection.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: body.action ?? "open" }),
        },
      );
      if (!response.ok) throw new Error("文件动作未执行");
      return { ok: true as const };
    }
    const metadata =
      file.bytes !== undefined
        ? file
        : await request<{ id: string; name: string; bytes: number; mediaType: string }>(
            connection,
            `/api/files/${encodeURIComponent(artifactId)}?metadata=1`,
          );
    if (path === "threads.fileInfo") {
      return { path: reference, name: metadata.name, size: metadata.bytes };
    }
    const response = await fetch(
      `${connection.origin}/api/files/${encodeURIComponent(artifactId)}`,
      {
        headers: { authorization: `Bearer ${connection.token}` },
      },
    );
    if (!response.ok) throw new Error("文件读取失败");
    if (path === "threads.fileBytes")
      return { name: metadata.name, contentBase64: base64FromBuffer(await response.arrayBuffer()) };
    return { name: metadata.name, text: await response.text() };
  }
  if (path === "me") return (await bootstrap(connection, {}, false)).me;
  if (path === "modelDefaults") return readLocalModelDefaults(connection, request);
  if (path === "events.head") {
    const snapshot = await request<{ cursor: number }>(connection, "/api/snapshot?head=1");
    return { threadId: "local-inventory", cursor: snapshot.cursor };
  }
  if (path.startsWith("models.")) {
    const result = await handleLocalModelSettings(path, input, connection, request);
    if (result.handled) return result.value;
  }
  if (path.startsWith("routines."))
    return createLocalRoutinesHandler(connection, request)(path, input);
  if (path.startsWith("voice."))
    return request(connection, `/api/voice/rpc/${path.slice(6)}`, {
      method: "POST",
      body: JSON.stringify({
        ...((input ?? {}) as object),
        spaceId: selectedLocalSpaceId(connection),
      }),
    });
  if (
    path === "computer.files" ||
    path === "computer.fileAction" ||
    path === "computer.readFile" ||
    path === "computer.downloadFile"
  ) {
    const body = (input ?? {}) as { botId?: string; path?: string; action?: "open" | "reveal" };
    const botId = encodeURIComponent(body.botId ?? "");
    const root = `bots/${body.botId ?? ""}`;
    if (!body.botId || !body.path || (body.path !== root && !body.path.startsWith(`${root}/`))) {
      throw new Error("文件路径不属于当前 Bot");
    }
    const relativePath = body.path === root ? "" : body.path.slice(root.length + 1);
    if (path === "computer.files") {
      const query = new URLSearchParams({ path: relativePath });
      const entries = await request<{ path: string; kind: "file" | "dir"; size: number }[]>(
        connection,
        `/api/bots/${botId}/workspace-files?${query}`,
      );
      return entries.map((entry) => ({ ...entry, path: `${root}/${entry.path}` }));
    }
    // The panel's preview reads the same owned file the folder listing showed.
    if (path === "computer.readFile") {
      const query = new URLSearchParams({ path: relativePath });
      return request<{ path: string; content: string }>(
        connection,
        `/api/bots/${botId}/workspace-files/content?${query}`,
      );
    }
    // A document the panel lays out itself needs the bytes, not the text decode above.
    if (path === "computer.downloadFile") {
      const query = new URLSearchParams({ path: relativePath });
      return request<{ path: string; contentBase64: string }>(
        connection,
        `/api/bots/${botId}/workspace-files/download?${query}`,
      );
    }
    return request(connection, `/api/bots/${botId}/workspace-files/action`, {
      method: "POST",
      body: JSON.stringify({ path: relativePath, action: body.action }),
    });
  }
  if (path.startsWith("scratchpad.")) {
    const body = (input ?? {}) as {
      botId?: string;
      itemId?: string;
      title?: string;
      status?: string;
      notes?: string;
      quadrant?: string;
      includeDone?: boolean;
    };
    if (path === "scratchpad.list") {
      const query = new URLSearchParams({
        botId: body.botId ?? "",
        ...(body.includeDone ? { includeDone: "1" } : {}),
      });
      return request(connection, `/api/scratchpad?${query}`);
    }
    if (path === "scratchpad.create")
      return request(connection, "/api/scratchpad", { method: "POST", body: JSON.stringify(body) });
    if (path === "scratchpad.update")
      return request(
        connection,
        `/api/scratchpad/${encodeURIComponent(body.itemId ?? "")}/update`,
        {
          method: "PATCH",
          body: JSON.stringify(body),
        },
      );
    if (path === "scratchpad.remove")
      return request(
        connection,
        `/api/scratchpad/${encodeURIComponent(body.itemId ?? "")}/remove`,
        {
          method: "DELETE",
        },
      );
    if (path === "scratchpad.clearDone")
      return request(connection, "/api/scratchpad/clear-done", {
        method: "POST",
        body: JSON.stringify({ botId: body.botId ?? "" }),
      });
  }
  if (path === "taskSessions.background") {
    const body = (input ?? {}) as { conversationId?: string };
    return request<{ tasks: unknown[] }>(
      connection,
      `/api/background-tasks?conversationId=${encodeURIComponent(body.conversationId ?? "")}`,
    );
  }
  if (path === "taskSessions.backgroundDetail") {
    const taskId = String((input as { taskId?: string } | undefined)?.taskId ?? "");
    const { task } = await request<{ task: BackgroundTask }>(connection,
      `/api/background-tasks/${encodeURIComponent(taskId)}`);
    return { task, snapshot: await threadSnapshot(connection, {
      botId: task.botId, conversationId: task.executionConversationId,
    }) };
  }
  if (path === "taskSessions.stopBackground") {
    const body = (input ?? {}) as { taskId?: string };
    await request<unknown>(
      connection,
      `/api/tasks/${encodeURIComponent(String(body.taskId ?? ""))}/cancel`,
      { method: "POST", body: "{}" },
    );
    return { ok: true as const };
  }
  if (path === "taskSessions.capabilities") return { enabled: true, concurrency: 2 };
  if (
    path === "taskSessions.list" ||
    path === "taskSessions.start" ||
    path === "taskSessions.rename" ||
    path === "taskSessions.archive" ||
    path === "taskSessions.delete"
  ) {
    const body = (input ?? {}) as {
      botId?: string;
      taskSessionId?: string;
      title?: string;
      archived?: boolean;
      text?: string;
      clientNonce?: string;
      artifactIds?: string[];
    };
    const botId = String(body.botId ?? "");
    const sessions = await privateSessions(connection, botId);
    if (path === "taskSessions.list") {
      // The "deleted" filter in the original dialog is client-side, so archived rows
      // have to come back too; the main thread is not a task session and stays out.
      return sessions;
    }
    if (path === "taskSessions.start") {
      // A new session is a real private conversation: the kernel key is derived from
      // its id, so it never shares context with the Bot's main conversation. The nonce
      // pins that conversation, so a retried acceptance cannot open a second session.
      const title = (body.title ?? body.text ?? "新会话").trim().slice(0, 100) || "新会话";
      const submissionId =
        body.clientNonce ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const created = await request<{ id: string; title: string }>(
        connection,
        "/api/conversations",
        {
          method: "POST",
          body: JSON.stringify({
            kind: "private",
            botIds: [botId],
            title,
            clientNonce: submissionId,
          }),
        },
      );
      let task: { id: string; conversationId: string };
      let requestMatched = true;
      try {
        task = await request<{ id: string; conversationId: string }>(
          connection,
          "/api/submissions",
          {
            method: "POST",
            body: JSON.stringify({
              submissionId,
              conversationId: created.id,
              botId,
              message: body.text ?? "",
              attachmentIds: body.artifactIds,
            }),
          },
        );
      } catch (error) {
        // The same nonce with different text is not a retry: the first acceptance stands
        // and the caller keeps the edited text as a draft on that task.
        if (!/conflict/i.test(String(error))) throw error;
        const snapshot = await request<{ tasks: { id: string; conversationId: string }[] }>(
          connection,
          "/api/snapshot",
        );
        const accepted = snapshot.tasks.find((entry) => entry.conversationId === created.id);
        if (!accepted) throw error;
        task = accepted;
        requestMatched = false;
      }
      const detail = await request<{ run: { id: string } | null }>(
        connection,
        `/api/tasks/${encodeURIComponent(task.id)}`,
      ).catch(() => ({ run: null }));
      const history = await request<{ messages: LocalMessage[] }>(
        connection,
        `/api/conversations/${encodeURIComponent(created.id)}/messages`,
      ).catch(() => ({ messages: [] }));
      return {
        session: await sessionProduct(connection, botId, created.id),
        taskId: task.id,
        runId: detail?.run?.id ?? task.id,
        seq: Math.max(
          0,
          history.messages.findIndex((message) => message.id === `input:${submissionId}`),
        ),
        requestMatched,
      };
    }
    const id = String(body.taskSessionId ?? "");
    if (!id) throw new Error("缺少会话标识");
    if (path === "taskSessions.rename") {
      await request<unknown>(connection, `/api/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ title: body.title ?? "会话" }),
      });
      return sessionProduct(connection, botId, id);
    }
    if (path === "taskSessions.delete") {
      // The transcript is gone the moment the kernel answers, so its last state is read first.
      const session = await sessionProduct(connection, botId, id);
      await request<unknown>(connection, `/api/conversations/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      return session;
    }
    // Archiving keeps the messages: the conversation is marked, never dropped.
    await request<unknown>(connection, `/api/conversations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: body.archived !== false }),
    });
    return sessionProduct(connection, botId, id);
  }

  if (path === "taskSessions.activeRuns") {
    const snapshot = await request<{ tasks: Task[]; runs: NativeRun[] }>(
      connection,
      "/api/snapshot",
    );
    return snapshot.tasks
      .filter(
        (task) =>
          task.botId === (input as { botId: string }).botId &&
          !["completed", "failed", "cancelled"].includes(task.status),
      )
      .flatMap((task) => {
        const run = snapshot.runs.findLast((run) => run.taskId === task.id);
        // The dialog lists which session each active run belongs to, so stopping it
        // from the list keeps the session identity instead of collapsing to null.
        return run
          ? [
              {
                id: run.id,
                threadId: task.conversationId,
                taskSessionId: task.conversationId,
                title: task.title,
                status: productRun(run, task.botId, task.conversationId, task.id).status,
              },
            ]
          : [];
      });
  }
  if (path === "taskSessions.stopAll") {
    const body = input as { botId: string; runIds: string[] };
    const snapshot = await request<{ tasks: Task[]; runs: NativeRun[] }>(
      connection,
      "/api/snapshot",
    );
    let stopped = 0;
    for (const run of snapshot.runs.filter((run) => body.runIds.includes(run.id))) {
      const task = snapshot.tasks.find(
        (task) => task.id === run.taskId && task.botId === body.botId,
      );
      if (!task) throw new Error("任务不属于当前 Bot");
      await request(connection, `/api/tasks/${encodeURIComponent(task.id)}/cancel`, {
        method: "POST",
        body: "{}",
      });
      stopped++;
    }
    return { stopped };
  }
  if (/^(agentSkills|capabilities|connections|mcp|abilities|marketplace)\./.test(path)) {
    const result = await localAbilitiesRpc(path, input, (url, init) =>
      request(connection, url, init),
    );
    if (result !== undefined) return result;
  }
  if (path === "runs.list") {
    // History asks for its own page: the live snapshot carries only work still in flight.
    const snapshot = await loadRunsPage(currentConnection);
    const active = (input as { filter: string }).filter === "active";
    // The task board is the whole product's activity log, not one space's: scheduled
    // system work (the super admin's idle review) and bots
    // in other spaces must stay visible whichever space the user happens to be viewing.
    // One task has one current run: earlier attempts (an interrupted run later
    // continued, a retry) are history rather than rows in "Now".
    const latestRunByTask = new Map<string, NativeRun>();
    for (const run of snapshot.runs ?? []) {
      const current = latestRunByTask.get(run.taskId);
      if (!current || run.createdAt >= current.createdAt) latestRunByTask.set(run.taskId, run);
    }
    const runs = [...latestRunByTask.values()]
      .flatMap((run) => {
        const task = snapshot.tasks.find((task) => task.id === run.taskId);
        if (!task) return [];
        // The task decides whether the work is over. Its run record can still be the
        // interrupted attempt a continuation replaced, which is not waiting work.
        const finished =
          task.status === "completed"
            ? "completed"
            : task.status === "failed"
              ? "failed"
              : task.status === "cancelled"
                ? "cancelled"
                : undefined;
        const terminal =
          finished !== undefined || ["completed", "failed", "cancelled"].includes(run.state);
        if (active === terminal) return [];
        const group = snapshot.conversations.find(
          (chat) => chat.id === task.conversationId && chat.kind === "group",
        );
        const meta = snapshot.activity?.[run.id];
        const startedAt = meta?.startedAt ?? run.createdAt;
        const completedAt =
          meta?.completedAt ?? (terminal && finished ? (run.endedAt ?? task.updatedAt) : undefined);
        const status =
          finished ??
          (run.state === "interrupted"
            ? "waiting_input"
            : productRun(run, task.botId, task.conversationId, task.id).status);
        return [
          {
            runId: run.id,
            botId: task.botId,
            botName: snapshot.bots.find((bot) => bot.id === task.botId)?.name ?? task.botId,
            groupId: group?.id ?? null,
            groupName: group?.title ?? null,
            threadId: task.conversationId,
            status,
            trigger: task.routine ? "routine" : "user",
            notificationsEnabled: true,
            promptSnippet: task.title,
            agentMessage: null,
            updatedAt: new Date(run.endedAt ?? task.updatedAt).toISOString(),
            startedAt: startedAt === undefined ? null : new Date(startedAt).toISOString(),
            completedAt: completedAt === undefined ? null : new Date(completedAt).toISOString(),
            summary: meta?.summary ?? null,
            error: meta?.error ?? task.error ?? null,
            origin:
              meta?.origin ??
              (task.idleReview ? "idle_review" : task.routine ? "routine" : "manual"),
            routineName: meta?.routineName ?? null,
            artifacts: meta?.artifacts ?? [],
            usage: meta?.usage ?? null,
            retryable: meta?.retryable === true,
          },
        ];
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { runs: active ? runs : runs.slice(0, 100) };
  }
  if (path === "spaces.list") {
    const roster = await loadRoster(connection);
    const space = rosterSpace(roster, connection);
    const bare = space.bots
      .filter((entry) => entry.archivedAt === undefined)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return {
      current: {
        id: space.id,
        name: space.name,
        bots: rosterBotRows(roster, space),
        groups: space.groups
          .filter((group) => group.archivedAt === undefined)
          .map((group) =>
            productGroup(group, bare, conversationUnread(roster, group.id), roster),
          ),
        externalConversations: [],
        botSections: space.botSections.map(productSection),
      },
      spaces: roster.spaces.map((entry) => ({
        id: entry.id,
        name: entry.name,
        isDefault: entry.isDefault,
        hasContent: entry.hasContent,
        canRename: entry.canRename,
        canDelete: entry.canDelete,
        botCount: entry.botCount,
        bots: entry.bots
          .filter((bot) => bot.archivedAt === undefined)
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
          .map((bot) =>
            spaceBotFrom(
              bot,
              bot.threadId,
              botStatus(roster.tasks, bot.id),
              conversationUnread(roster, bot.threadId),
              roster,
            ),
          ),
        groups: entry.groups
          .filter((group) => group.archivedAt === undefined)
          .map((group) =>
            spaceGroupFrom(group, entry.bots, conversationUnread(roster, group.id), roster),
          ),
        externalConversations: [],
        botSections: entry.botSections.map(productSection),
      })),
    };
  }
  if (path === "spaces.create") {
    const created = await request<{ id: string; name: string }>(connection, "/api/spaces", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return {
      ...created,
      isDefault: false,
      hasContent: false,
      canRename: true,
      canDelete: true,
      botCount: 0,
      bots: [],
      groups: [],
      externalConversations: [],
      botSections: [],
    };
  }
  if (path === "spaces.rename") {
    const body = input as { spaceId: string; name: string };
    return request(connection, `/api/spaces/${encodeURIComponent(body.spaceId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name: body.name }),
    });
  }
  if (path === "spaces.remove") {
    const body = input as { spaceId: string };
    return request(connection, `/api/spaces/${encodeURIComponent(body.spaceId)}`, {
      method: "DELETE",
    });
  }
  if (path === "groups.create") {
    const body = CreateGroupInput.parse(input);
    const created = await request<Conversation>(connection, "/api/conversations", {
      method: "POST",
      body: JSON.stringify({ kind: "group", botIds: body.botIds, title: body.name }),
    });
    const snapshot = await request<LocalSnapshot>(connection, "/api/snapshot");
    return productGroup(created, snapshot.bots);
  }
  if (path === "groups.update") {
    const { groupId, name, ...patch } = UpdateGroupInput.parse(input);
    const updated = await request<Conversation>(
      connection,
      `/api/conversations/${encodeURIComponent(groupId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ ...patch, ...(name !== undefined ? { title: name } : {}) }),
      },
    );
    const snapshot = await request<LocalSnapshot>(connection, "/api/snapshot");
    return productGroup(updated, snapshot.bots);
  }
  if (path === "groups.list" || path === "groups.listArchived" || path === "groups.get") {
    const roster = await loadRoster(connection);
    const space = rosterSpace(roster, connection);
    const allBots = roster.spaces.flatMap((entry) => entry.bots);
    if (path === "groups.get") {
      const group = space.groups.find(
        (entry) => entry.id === (input as { groupId: string }).groupId,
      );
      if (!group) throw new Error("群聊不存在");
      return productGroup(group, allBots);
    }
    return space.groups
      .filter((entry) => (entry.archivedAt !== undefined) === (path === "groups.listArchived"))
      .map((entry) => productGroup(entry, allBots));
  }
  if (path === "groups.remove") {
    const { groupId } = input as { groupId: string };
    await request<Conversation>(connection, `/api/conversations/${encodeURIComponent(groupId)}`, {
      method: "DELETE",
    });
    return { ok: true };
  }
  if (path === "groups.archive" || path === "groups.restore") {
    // 归档只打标记、保留消息；恢复把它取消，两者都走 PATCH，删除才是真正的 DELETE。
    const { groupId } = input as { groupId: string };
    await request<Conversation>(connection, `/api/conversations/${encodeURIComponent(groupId)}`, {
      method: "PATCH",
      body: JSON.stringify({ archived: path === "groups.archive" }),
    });
    return { ok: true };
  }
  if (path === "bots.list" || path === "bots.listArchived" || path === "bots.get") {
    const body = (input ?? {}) as { botId?: string; id?: string };
    const roster = await loadRoster(connection);
    const space = rosterSpace(roster, connection);
    const bots = rosterBotRows(roster, space);
    const archivedBots = space.bots
      .filter((entry) => entry.archivedAt !== undefined)
      .map((entry) => bot(entry));
    if (path === "bots.list") return bots;
    if (path === "bots.listArchived") return archivedBots;
    const found = [...bots, ...archivedBots].find(
      (entry) => entry.id === (body.botId ?? body.id),
    );
    if (!found) throw new Error("Bot 不存在");
    return found;
  }
  if (path === "bots.create" || path === "bots.duplicate") {
    const body =
      path === "bots.duplicate"
        ? ((await localRpc("bots.get", input)) as Record<string, unknown>)
        : CreateBotInput.parse(input);
    const created = await request<LocalBot>(connection, "/api/bots", {
      method: "POST",
      body: JSON.stringify({
        ...(path === "bots.create"
          ? body
          : { ...body, id: undefined, spawnKey: undefined, name: `${body.name} 副本` }),
        spaceId: selectedLocalSpaceId(connection),
        identity: body.instructions ?? "",
      }),
    });
    const chat = await request<{ id: string }>(
      connection,
      `/api/bots/${encodeURIComponent(created.id)}/private-conversation`,
      { method: "POST" },
    );
    return bot(created, chat.id);
  }
  if (path === "bots.reorder") {
    await request(connection, "/api/bots/reorder", {
      method: "POST",
      body: JSON.stringify({
        ids: (input as { botIds: string[] }).botIds,
        spaceId: selectedLocalSpaceId(connection),
      }),
    });
    return { ok: true };
  }
  if (path === "bots.remove") {
    const body = input as { botId: string; deleteMemories?: boolean };
    return request(connection, `/api/bots/${encodeURIComponent(body.botId)}/remove`, {
      method: "POST",
      body: JSON.stringify({ deleteMemories: body.deleteMemories === true }),
    });
  }
  if (path === "bots.archive" || path === "bots.restore") {
    await request(
      connection,
      `/api/bots/${encodeURIComponent((input as { botId: string }).botId)}/${path.split(".")[1]}`,
      { method: "POST", body: "{}" },
    );
    return { ok: true };
  }
  if (path.startsWith("botSections.")) {
    const body = (input ?? {}) as {
      sectionId?: string;
      name?: string;
      botId?: string;
      groupId?: string;
    };
    if (path === "botSections.list")
      return (
        await request<{ sections: Record<string, unknown>[] }>(
          connection,
          `/api/bot-sections?spaceId=${encodeURIComponent(selectedLocalSpaceId(connection))}`,
        )
      ).sections.map((section) => ({ ...section, spaceId: selectedLocalSpaceId(connection) }));
    if (path === "botSections.create") {
      const section = await request<{ id: string }>(connection, "/api/bot-sections", {
        method: "POST",
        body: JSON.stringify({ name: body.name, spaceId: selectedLocalSpaceId(connection) }),
      });
      if (body.botId) await localRpc("bots.update", { botId: body.botId, sectionId: section.id });
      if (body.groupId)
        await localRpc("groups.update", { groupId: body.groupId, sectionId: section.id });
      return { ...section, spaceId: selectedLocalSpaceId(connection) };
    }
    if (path === "botSections.update")
      return {
        ...(await request<Record<string, unknown>>(
          connection,
          `/api/bot-sections/${encodeURIComponent(body.sectionId ?? "")}`,
          { method: "PATCH", body: JSON.stringify({ name: body.name }) },
        )),
        spaceId: selectedLocalSpaceId(connection),
      };
    if (path === "botSections.remove") {
      const snapshot = await request<LocalSnapshot>(connection, "/api/snapshot");
      await request(connection, `/api/bot-sections/${encodeURIComponent(body.sectionId ?? "")}`, {
        method: "DELETE",
      });
      return {
        id: body.sectionId,
        releasedBots: snapshot.bots.filter(
          (bot) =>
            bot.sectionId === body.sectionId &&
            (bot.spaceId ?? "local") === selectedLocalSpaceId(connection),
        ).length,
        releasedGroups: snapshot.conversations.filter(
          (chat) =>
            chat.sectionId === body.sectionId &&
            (chat.spaceId ?? "local") === selectedLocalSpaceId(connection),
        ).length,
      };
    }
  }
  if (path === "bots.update") {
    const body = UpdateBotInput.parse(input);
    if (body.modelProvider != null || body.modelId != null || body.thinkingLevel != null) {
      throw new Error("本机模型由全局设置统一管理");
    }
    if (body.crossSpaceCommunication !== undefined || body.fleetManagement !== undefined)
      throw new Error("本机模式暂不支持跨工作区通信或伙伴管理权限设置");
    const id = body.botId;
    const chat = await request<{ id: string }>(
      connection,
      `/api/bots/${encodeURIComponent(id)}/private-conversation`,
      { method: "POST" },
    );
    return bot(
      await request<LocalBot>(connection, `/api/bots/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...body,
          ...(body.instructions !== undefined ? { identity: body.instructions } : {}),
        }),
      }),
      chat.id,
    );
  }
  if (
    path === "threads.send" ||
    path === "threads.sendWithRoutines" ||
    path === "threads.followUp"
  ) {
    const body = (input ?? {}) as ThreadTargetInput & {
      text?: string;
      artifactIds?: string[];
      queueMode?: "steer" | "followup";
      clientNonce?: string;
      voicePlayback?: { messageId: string; heardText: string };
      replyToMessageId?: string;
      replyQuote?: string;
      mentions?: unknown[];
      contextSourceIds?: string[];
      imageHandling?: "confirm" | "file";
      draftText?: string;
      draftBindings?: unknown[];
    };
    // A send that waited in the composer queue answers with its waiting item instead of a task.
    const queuedResult = (item: QueuedMessage) => {
      const queuedSend = {
        taskId: item.id,
        runId: item.id,
        seq: -1,
        queued: true,
        queueId: item.id,
        queueItem: item,
      };
      return path === "threads.sendWithRoutines"
        ? { routineRunIds: [], send: queuedSend }
        : path === "threads.followUp"
          ? { ok: true }
          : queuedSend;
    };
    const draftFields = {
      ...(body.draftText !== undefined ? { draftText: body.draftText } : {}),
      ...(body.draftBindings ? { draftBindings: body.draftBindings } : {}),
      ...(body.mentions?.length ? { mentions: body.mentions } : {}),
      ...(body.imageHandling ? { imageHandling: body.imageHandling } : {}),
    };
    const groupId = body.groupId ? String(body.groupId) : undefined;
    const botId = String(body.botId ?? "");
    // A group turn goes through the group submission flow: the service decides who
    // receives it, and each recipient gets its own task in this one conversation.
    if (groupId) {
      const snapshot = await request<{
        conversations: { id: string; kind: string; botIds: string[]; sharedGroupId?: string }[];
      }>(connection, `/api/snapshot?conversationId=${encodeURIComponent(groupId)}`);
      const group = (snapshot.conversations ?? []).find((entry) => entry.id === groupId);
      if (!group || group.kind !== "group") throw new Error("群聊不存在");
      const submissionId =
        body.clientNonce ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const receipt = await request<{
        queued?: boolean;
        queueItem?: QueuedMessage;
        outcomes?: { botId: string; task: { id: string }; accepted: boolean; runId?: string }[];
        seq?: number;
      }>(connection, "/api/group-submissions", {
        method: "POST",
        body: JSON.stringify({
          submissionId,
          conversationId: groupId,
          // The workbench decides who this message wakes: only the members it names with @.
          botIds: [],
          message: body.text ?? "",
          attachmentIds: body.artifactIds,
          ...(body.contextSourceIds ? { contextSourceIds: body.contextSourceIds } : {}),
          queueMode: path === "threads.followUp" ? "steer" : body.queueMode,
          ...draftFields,
          ...(body.replyToMessageId ? { replyToMessageId: body.replyToMessageId } : {}),
          ...(body.replyQuote ? { replyQuote: body.replyQuote } : {}),
        }),
      });
      if (receipt.queued && receipt.queueItem) return queuedResult(receipt.queueItem);
      const accepted = (receipt.outcomes ?? []).filter((outcome) => outcome.accepted);
      const first = accepted[0];
      // A message that names no Bot is chat only: it stays in the room and wakes nobody.
      if (!first && !Array.isArray(receipt.outcomes) && !group.sharedGroupId)
        throw new Error("群内没有 Bot 接收这条消息");
      // The receipt already names the run, the message and its place; nothing else is needed.
      const seq = receipt.seq ?? -1;
      const groupSend = first
        ? {
            taskId: first.task.id,
            runId: first.runId ?? first.task.id,
            seq,
            messageId: `group-input:${submissionId}`,
          }
        : { taskId: "", runId: "", seq, messageId: `group-input:${submissionId}` };
      return path === "threads.sendWithRoutines"
        ? { routineRunIds: [], send: groupSend }
        : path === "threads.followUp"
          ? { ok: true }
          : groupSend;
    }
    // A follow-up in a task session stays in that session; only an untargeted send
    // addresses the Bot's main conversation.
    const target = await resolveTarget(connection, body);
    // The shell identifies a send by its nonce; reuse it as the accepted submission
    // identity so a retried click cannot create a second native input.
    const submissionId = body.clientNonce ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    // The acceptance receipt already carries the run it started and the message's place, so
    // a send needs no follow-up read of the task and the whole transcript.
    const task = await request<{
      id?: string;
      runId?: string;
      seq?: number;
      conversationId?: string;
      queued?: boolean;
      queueItem?: QueuedMessage;
    }>(connection, "/api/submissions", {
      method: "POST",
      body: JSON.stringify({
        submissionId,
        conversationId: target.conversationId,
        botId: target.botId,
        message: body.text ?? "",
        voicePlayback: body.voicePlayback,
        attachmentIds: body.artifactIds,
        contextSourceIds: body.contextSourceIds,
        queueMode: path === "threads.followUp" ? "steer" : body.queueMode,
        ...draftFields,
        ...(body.replyToMessageId ? { replyToMessageId: body.replyToMessageId } : {}),
        ...(body.replyQuote ? { replyQuote: body.replyQuote } : {}),
      }),
    });
    if (task.queued && task.queueItem) return queuedResult(task.queueItem);
    // A submission already rejected keeps its task without a run, as before.
    const send = {
      taskId: task.id ?? submissionId,
      runId: task.runId ?? task.id ?? submissionId,
      seq: task.seq ?? -1,
      messageId: `input:${submissionId}`,
    };
    return path === "threads.sendWithRoutines"
      ? { routineRunIds: [], send }
      : path === "threads.followUp"
        ? { ok: true }
        : send;
  }
  if (
    path === "threads.queueSend" ||
    path === "threads.queueWithdraw" ||
    path === "threads.queueRemove" ||
    path === "threads.queueReorder"
  ) {
    const body = (input ?? {}) as ThreadTargetInput & { id?: string; ids?: string[] };
    const target = await resolveTarget(connection, body);
    const base = `/api/queues/${encodeURIComponent(target.conversationId)}`;
    if (path === "threads.queueReorder")
      return request(connection, `${base}/reorder`, {
        method: "POST",
        body: JSON.stringify({ ids: body.ids ?? [] }),
      });
    if (!body.id) throw new Error("缺少队列消息标识");
    const message = `${base}/messages/${encodeURIComponent(body.id)}`;
    if (path === "threads.queueSend") {
      return request(connection, `${message}/send`, { method: "POST", body: "{}" });
    }
    if (path === "threads.queueWithdraw")
      return request(connection, `${message}/withdraw`, { method: "POST", body: "{}" });
    await request(connection, message, { method: "DELETE" });
    return { ok: true };
  }
  if (path === "threads.get" || path === "threads.head" || path === "threads.messages") {
    const body = (input ?? {}) as ThreadTargetInput & {
      before?: number;
      around?: { messageId?: string; seq?: number };
    };
    const target = await resolveTarget(connection, body);
    if (path === "threads.head") {
      const head = await request<{ cursor: number }>(connection, "/api/snapshot?head=1");
      return { threadId: target.conversationId, cursor: head.cursor };
    }
    if (path === "threads.messages") {
      const pageQuery: { before?: number; around?: string } = {};
      if (typeof body.before === "number") pageQuery.before = body.before;
      else if (body.around?.messageId) pageQuery.around = String(body.around.messageId);
      // A page request reads only that slice: no cached tail is touched, and the
      // conversation snapshot still supplies feedback, artifacts and run cards.
      const snapshot =
        pageQuery.before !== undefined || pageQuery.around !== undefined
          ? await threadSnapshot(connection, target, {
              page: await threadPage(connection, target.conversationId, pageQuery),
              includeInteractions: false,
            })
          : await threadSnapshot(connection, target);
      return {
        threadId: snapshot.threadId,
        messages: snapshot.messages,
        olderCursor: snapshot.olderCursor,
      };
    }
    return threadSnapshot(connection, target);
  }
  if (path === "threads.nameTurns") {
    // Naming runs against the model the kernel is configured with; the answer is the titles
    // that came back, so the caller can stop asking for them.
    const body = (input ?? {}) as ThreadTargetInput & { messageIds?: string[] };
    const target = await resolveTarget(connection, body);
    return request<{ named: { id: string; title: string }[] }>(
      connection,
      `/api/conversations/${encodeURIComponent(target.conversationId)}/turn-titles`,
      { method: "POST", body: JSON.stringify({ messageIds: body.messageIds ?? [] }) },
    );
  }
  if (path === "threads.stop") {
    // Stopping the thread means stopping every native run and queued input the
    // resolved conversation currently owns, and saying how many.
    const body = (input ?? {}) as ThreadTargetInput;
    const target = await resolveTarget(connection, body);
    const snapshot = await request<{
      tasks: { id: string; conversationId: string; status: string }[];
    }>(connection, "/api/snapshot");
    const active = (snapshot.tasks ?? []).filter(
      (task) =>
        task.conversationId === target.conversationId &&
        ["queued", "running", "waiting", "stopping"].includes(task.status),
    );
    for (const task of active) {
      await request<unknown>(connection, `/api/tasks/${encodeURIComponent(task.id)}/cancel`, {
        method: "POST",
        body: "{}",
      });
    }
    return {
      ok: true,
      cancelledRunCount: active.filter((task) => task.status !== "queued").length,
      cancelledPendingMessageCount: active.filter((task) => task.status === "queued").length,
    };
  }
  if (["threads.answerCall", "threads.declineCall", "threads.endCall"].includes(path)) {
    return request(connection, `/api/calls/${path.slice(8)}`, {
      method: "POST",
      body: JSON.stringify(input ?? {}),
    });
  }
  if (path === "threads.answer") {
    const body = (input ?? {}) as {
      botId?: string;
      runId: string;
      messageId: string;
      answer: string;
      dismiss?: boolean;
      clientNonce?: string;
      fields?: { label: string; value: string; hidden: boolean }[];
    };
    const snapshot = await request<{
      interactions: Interaction[];
    }>(connection, "/api/snapshot");
    const interaction = (snapshot.interactions ?? []).find(
      (entry) => entry.id === body.messageId && entry.runId === body.runId,
    );
    if (!interaction) throw new Error("没有等待回答的问题或审批");
    // An answer belongs to the session that asked; a card opened from another
    // session must not resolve it silently.
    const target = await resolveTarget(connection, body);
    if (interaction.conversationId !== target.conversationId)
      throw new Error("这张卡片不属于当前会话");
    const resolutionId = body.clientNonce ?? crypto.randomUUID();
    if (interaction.secureInput) {
      const binding = interaction.secureInput.connection;
      if (
        binding &&
        !body.dismiss &&
        (!body.fields ||
          body.fields.length !== binding.fields.length ||
          binding.fields.some((field, index) => body.fields?.[index]?.label !== field.label))
      ) {
        throw new Error("请填写全部凭证字段");
      }
      await request(
        connection,
        `/api/tasks/${encodeURIComponent(interaction.taskId)}/interactions/${encodeURIComponent(interaction.id)}/credential`,
        {
          method: "POST",
          body: JSON.stringify(
            body.dismiss
              ? { resolutionId: interaction.resolutionId ?? resolutionId, cancel: true }
              : binding
                ? {
                    values: Object.fromEntries(
                      binding.fields.map((field, index) => [field.key, body.fields![index]!.value]),
                    ),
                  }
                : { resolutionId: interaction.resolutionId ?? resolutionId, value: body.answer },
          ),
        },
      );
      return { ok: true };
    }
    const question = interaction.questions[0];
    if (interaction.kind === "question" && !question) throw new Error("问题缺少字段");
    if (
      interaction.kind === "question" &&
      (interaction.questions.length > 1 || question?.multiSelect)
    ) {
      throw new Error("请在问题卡片中完成选择");
    }
    const answer =
      interaction.kind === "approval" || interaction.kind === "plugin-approval"
        ? {
            resolutionId,
            decision:
              body.answer === "allow"
                ? "allow-once"
                : body.answer === "always"
                  ? "allow-always"
                  : body.answer,
          }
        : body.dismiss
          ? { resolutionId, cancel: true }
          : { resolutionId, answers: { [question!.id]: [body.answer] } };
    await request<unknown>(
      connection,
      `/api/tasks/${encodeURIComponent(interaction.taskId)}/interactions/${encodeURIComponent(interaction.id)}/resolve`,
      { method: "POST", body: JSON.stringify(answer) },
    );
    return { ok: true };
  }
  if (path === "threads.upload" || path === "artifacts.upload" || path === "artifacts.create") {
    const body = (input ?? {}) as ThreadTargetInput & {
      conversationId?: string;
      file?: File;
      name?: string;
      mimeType?: string;
      contentBase64?: string;
      clientNonce?: string;
      draftTitle?: string;
    };
    const file =
      body.file ??
      (body.contentBase64
        ? new File(
            [Uint8Array.from(atob(body.contentBase64), (char) => char.charCodeAt(0))],
            body.name ?? "附件",
            { type: body.mimeType ?? "application/octet-stream" },
          )
        : undefined);
    if (!file) throw new Error("没有可上传的文件");
    return attachLocalFile(connection, body, file);
  }
  if (path === "artifacts.listSpace" || path === "artifacts.list") {
    const body = (input ?? {}) as {
      botId?: string;
      cursor?: string;
      limit?: number;
      query?: string;
      kind?: string;
    };
    const query = new URLSearchParams();
    if (body.botId) query.set("botId", body.botId);
    if (body.cursor) query.set("cursor", body.cursor);
    if (body.limit) query.set("limit", String(body.limit));
    // The list asks the service to narrow, so a page of 30 is 30 matches rather than the
    // first 30 rows of everything the reader then has to squint at.
    if (body.query) query.set("query", body.query);
    if (body.kind) query.set("kind", body.kind);
    const [page, snapshot] = await Promise.all([
      request<{ files: Artifact[]; next?: string }>(connection, `/api/files?${query}`),
      request<LocalSnapshot>(connection, "/api/snapshot"),
    ]);
    const items = page.files.map((file) => ({
      ...productArtifact(
        file,
        snapshot.conversations.find(
          (chat) => chat.id === file.conversationId && chat.kind === "group",
        )?.id,
      ),
      versionCount: 1,
    }));
    return path === "artifacts.list" ? items : { items, nextCursor: page.next ?? null };
  }
  if (path === "artifacts.listVersions" || path === "artifacts.fileInfo") {
    const body = input as { artifactId?: string; familyId?: string };
    const metadata = await request<Omit<Artifact, "path"> & { localPath?: string }>(
      connection,
      `/api/files/${encodeURIComponent(body.artifactId ?? body.familyId ?? "")}?metadata=1`,
    );
    if (path === "artifacts.fileInfo")
      // The file the reply named comes first: this path is what "copy path" copies and what
      // Finder reveals, and the receipt under tasks/ is the workspace's own storage rather
      // than where the product lives. An attachment has no such path and answers with its own.
      return {
        sourcePath: metadata.sourcePath ?? metadata.localPath ?? null,
        size: metadata.bytes,
      };
    return [
      {
        id: metadata.id,
        name: metadata.name,
        version: 1,
        createdAt: new Date(metadata.createdAt).toISOString(),
      },
    ];
  }
  if (path === "artifacts.fileAction" || path === "artifacts.remove") {
    const body = input as { artifactId: string; action?: string; version?: string };
    return request(
      connection,
      `/api/files/${encodeURIComponent(body.artifactId)}/${path === "artifacts.remove" ? "trash" : "action"}`,
      {
        method: "POST",
        body: JSON.stringify({ action: body.action, version: body.version }),
      },
    );
  }
  if (path === "artifacts.get" || path === "artifacts.getById") {
    const body = (input ?? {}) as { artifactId?: string; id?: string };
    const id = String(body.artifactId ?? body.id ?? "");
    const metadata = await request<Artifact>(
      connection,
      `/api/files/${encodeURIComponent(id)}?metadata=1`,
    );
    const response = await fetch(`${connection.origin}/api/files/${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${connection.token}` },
    });
    if (!response.ok) throw new Error("文件读取失败");
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return {
      ...productArtifact(metadata),
      contentBase64: btoa(binary),
      mimeType: response.headers.get("content-type") ?? "application/octet-stream",
      size: bytes.byteLength,
    };
  }
  if (path === "threads.retry") {
    // Retrying answers the newest question again, so the turn is the service's to resolve:
    // the replies leave the transcript and the same words run once more.
    const body = (input ?? {}) as ThreadTargetInput & { messageId?: string };
    if (body.groupId) throw new Error("群聊不支持重试这一轮");
    if (!body.messageId) throw new Error("缺少消息标识");
    const target = await resolveTarget(connection, body);
    return request(
      connection,
      `/api/conversations/${encodeURIComponent(target.conversationId)}/retry`,
      {
        method: "POST",
        body: JSON.stringify({ botId: target.botId, messageId: body.messageId }),
      },
    );
  }
  if (path === "threads.edit") {
    // Rewriting a question restarts the conversation from it: the native session is cut back
    // to that turn and every later message leaves the transcript.
    const body = (input ?? {}) as ThreadTargetInput & { messageId?: string; text?: string };
    if (body.groupId) throw new Error("群聊不支持改写问题");
    if (!body.messageId) throw new Error("缺少消息标识");
    if (!body.text?.trim()) throw new Error("改写后的内容不能为空");
    const target = await resolveTarget(connection, body);
    return request(
      connection,
      `/api/conversations/${encodeURIComponent(target.conversationId)}/edit`,
      {
        method: "POST",
        body: JSON.stringify({
          botId: target.botId,
          messageId: body.messageId,
          text: body.text,
        }),
      },
    );
  }
  if (path === "threads.clear") {
    // Clearing is recoverable: the transcript leaves the view and the same
    // conversation keeps working, so nothing on disk is dropped.
    const body = (input ?? {}) as ThreadTargetInput;
    const target = await resolveTarget(connection, body);
    await request<unknown>(
      connection,
      `/api/conversations/${encodeURIComponent(target.conversationId)}/clear`,
      {
        method: "POST",
        body: "{}",
      },
    );
    return { ok: true };
  }
  if (path === "export.bot") {
    const body = (input ?? {}) as { botId?: string; botIds?: string[] } & ThreadTargetInput;
    const botId = String(body.botId ?? body.botIds?.[0] ?? "");
    if (!botId) throw new Error("缺少 Bot 标识");
    // The reviewed exporter already knows how to package a Bot; reuse it verbatim.
    const exported = await request<{
      files: { name: string; contentBase64: string }[];
      name?: string;
    }>(connection, `/api/marketplace/export`, { method: "POST", body: JSON.stringify({ botId }) });
    return exported;
  }
  if (path === "threads.file" || path === "artifacts.content") {
    const body = (input ?? {}) as { artifactId?: string; id?: string };
    const id = String(body.artifactId ?? body.id ?? "");
    const response = await fetch(`${connection.origin}/api/files/${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${connection.token}` },
    });
    if (!response.ok) throw new Error("文件读取失败");
    return { url: URL.createObjectURL(await response.blob()) };
  }
  throw new Error(`本机服务尚未实现：${path}`);
}

/**
 * A local journal `messages.changed` record already carries the whole message, so the open
 * chat can update just that one message instead of re-reading the thread snapshot for every
 * streamed token. Returns null for any other record (or a payload too incomplete to trust),
 * leaving the caller to refresh the snapshot as before.
 */
export function localLiveMessageEvent(
  stored: { cursor: number; type: string; data: Record<string, unknown> },
  target: { threadId: string; botId?: string },
  replyPreview?: ReplyPreview | null,
): ProductEvent | null {
  if (stored.type !== "messages.changed") return null;
  const data = stored.data as Partial<LocalMessage> | undefined;
  if (!data || typeof data.id !== "string" || data.conversationId !== target.threadId) return null;
  if (data.removedAt !== undefined || !Array.isArray(data.blocks)) return null;
  if (data.role !== "user" && data.role !== "assistant" && data.role !== "system") return null;
  const message = data as LocalMessage;
  if (isQuietAssistantMessage(message)) return null;
  const artifacts = conversationArtifacts.get(target.threadId) ?? [];
  const converted = productMessage(message, 0, target.botId ?? message.botId ?? "", artifacts);
  return {
    id: `local:${stored.cursor}:${message.id}`,
    spaceId: selectedLocalSpaceId(),
    botId: message.botId || target.botId || "",
    threadId: target.threadId,
    ...(message.runId ? { runId: message.runId } : {}),
    seq: stored.cursor,
    type: "thread.message.updated",
    createdAt: new Date(message.createdAt ?? Date.now()).toISOString(),
    payload: {
      messageId: message.id,
      localTranscript: true,
      localLiveMessage: true,
      role: converted.role,
      blocks: converted.blocks,
      ...(converted.clientNonce ? { clientNonce: converted.clientNonce } : {}),
      ...(converted.callId ? { callId: converted.callId } : {}),
      ...(converted.contextSources?.length ? { contextSources: converted.contextSources } : {}),
      ...(converted.botMentions?.length ? { botMentions: converted.botMentions } : {}),
      ...(converted.mentionRefs?.length ? { mentionRefs: converted.mentionRefs } : {}),
      ...(converted.replyToMessageId ? { replyToMessageId: converted.replyToMessageId } : {}),
      ...(converted.replyQuote ? { replyQuote: converted.replyQuote } : {}),
      ...((replyPreview ?? converted.replyPreview)
        ? { replyPreview: replyPreview ?? converted.replyPreview }
        : {}),
      ...(converted.routine ? { routine: true } : {}),
      ...(converted.turnTitle ? { turnTitle: converted.turnTitle } : {}),
      ...(converted.senderName ? { senderName: converted.senderName } : {}),
    },
  };
}

/**
 * A live journal message record the transcript read would hide anyway: a quiet routine's
 * in-progress activity, or a finalized reply with nothing to show. The feed advances its
 * cursor without re-reading the snapshot for every streamed frame of such a message.
 */
export function localQuietMessageRecord(
  stored: { cursor: number; type: string; data: Record<string, unknown> },
  target: { threadId: string; botId?: string },
): boolean {
  if (stored.type !== "messages.changed") return false;
  const data = stored.data as Partial<LocalMessage> | undefined;
  if (!data || typeof data.id !== "string" || data.conversationId !== target.threadId) return false;
  if (data.removedAt !== undefined || !Array.isArray(data.blocks)) return false;
  if (data.role !== "assistant") return false;
  return isQuietAssistantMessage(data as LocalMessage);
}

/**
 * The task-session chat's subscription, served from the same local journal the main
 * chat uses instead of a second transport. Each change re-reads the conversation and
 * yields the messages that appeared or changed, so live output streams into the
 * transcript exactly like the private chat.
 */
export async function* localThreadSubscription(
  input: ThreadTargetInput & { cursor?: number },
  signal: AbortSignal,
): AsyncGenerator<ProductEvent> {
  const connection = await localConnection();
  if (!connection) return;
  const target = await resolveTarget(connection, input);
  const known = new Map<string, string>();
  // Only the caller's snapshot has been painted. A new read here could silently
  // consume the first (or only) reply before the journal delivers its event.
  let coveredCursor = input.cursor ?? 0;
  const cached = histories.get(`${connection.origin}:${target.conversationId}`)?.value;
  if (cached?.snapshotCursor === coveredCursor) {
    for (const message of cached.messages) known.set(message.id, messageFingerprint(message));
  }
  for await (const stored of openLocalThreadEvents(signal, input.cursor ?? 0)) {
    if (
      stored.type === "thread.call.ended" &&
      stored.data.conversationId === target.conversationId
    ) {
      yield {
        id: `local:${stored.cursor}:call`,
        spaceId: selectedLocalSpaceId(),
        botId: target.botId,
        threadId: target.conversationId,
        seq: stored.cursor,
        type: "thread.call.ended",
        createdAt: new Date().toISOString(),
        payload: stored.data,
      };
      continue;
    }
    if (stored.type === "heartbeat") {
      yield {
        id: "local:heartbeat",
        spaceId: selectedLocalSpaceId(),
        botId: target.botId,
        threadId: target.conversationId,
        seq: 0,
        type: "heartbeat",
        createdAt: new Date().toISOString(),
        payload: {},
      };
      continue;
    }
    if (!localThreadEventTypes.has(stored.type)) continue;
    if (!localThreadEventMatches(stored, target.conversationId, target.botId)) continue;
    if (stored.type !== "journal.reset" && stored.cursor <= coveredCursor) continue;
    const history = await threadHistory(connection, target.conversationId);
    coveredCursor = Math.max(coveredCursor, history.cursor, stored.cursor);
    const artifacts = history.artifacts ?? [];
    for (const message of history.messages) {
      const fingerprint = messageFingerprint(message);
      const previous = known.get(message.id);
      if (previous === fingerprint) continue;
      known.set(message.id, fingerprint);
      yield {
        id: `local:${stored.cursor}:${message.id}`,
        spaceId: selectedLocalSpaceId(),
        botId: message.botId || target.botId,
        threadId: target.conversationId,
        seq: stored.cursor,
        runId: message.runId,
        type: previous === undefined ? "thread.message.created" : "thread.message.updated",
        createdAt: new Date(message.createdAt).toISOString(),
        payload: {
          messageId: message.id,
          localTranscript: true,
          role: message.role === "assistant" ? "bot" : message.role,
          blocks: toProductBlocks(message.blocks, artifacts),
          ...(message.clientNonce ? { clientNonce: message.clientNonce } : {}),
          ...(callIdFromClientNonce(message.clientNonce)
            ? { callId: callIdFromClientNonce(message.clientNonce) }
            : {}),
          ...(message.contextSources?.length ? { contextSources: message.contextSources } : {}),
          ...(message.botMentions?.length ? { botMentions: message.botMentions } : {}),
          ...(message.mentionRefs?.length ? { mentionRefs: message.mentionRefs } : {}),
          ...(message.replyToMessageId ? { replyToMessageId: message.replyToMessageId } : {}),
          ...(message.replyQuote ? { replyQuote: message.replyQuote } : {}),
          ...(message.replyToMessageId
            ? {
                replyPreview: productMessage(
                  message,
                  0,
                  target.botId ?? "",
                  artifacts,
                  history.messages.find((parent) => parent.id === message.replyToMessageId),
                ).replyPreview,
              }
            : {}),
        },
      };
    }
    yield {
      id: `local:${stored.cursor}:meta`,
      spaceId: selectedLocalSpaceId(),
      botId: target.botId,
      threadId: target.conversationId,
      seq: stored.cursor,
      type: "thread.meta",
      createdAt: new Date().toISOString(),
      payload: { localJournalType: stored.type },
    };
  }
}

const localThreadEventTypes = new Set([
  "messages.changed",
  "messages.removed",
  "conversations.changed",
  "tasks.changed",
  "runs.changed",
  "interactions.changed",
  "conversations.cleared",
  "conversations.main",
  "artifacts.changed",
  "bots.changed",
  "bots.removed",
  "thread.call.ended",
  "queuedMessages.changed",
  "queuedMessages.removed",
  "history.reconciled",
  "goals.changed",
  "kernel.phase",
  "kernel.ready",
  "kernel.disconnected",
  "kernel.exit",
  "kernel.generation",
  "journal.reset",
]);

/** Scope record-backed journal updates before reading a conversation again. */
export function localThreadEventMatches(
  event: { type: string; data: Record<string, unknown> },
  conversationId: string,
  botId: string,
): boolean {
  if (event.type === "journal.reset") return true;
  if (event.type === "bots.changed" || event.type === "bots.removed")
    return event.data.id === botId;
  if (!localThreadEventTypes.has(event.type)) return false;
  if (event.type.startsWith("conversations.") && typeof event.data.id === "string")
    return event.data.id === conversationId;
  if (typeof event.data.conversationId === "string")
    return (
      event.data.conversationId === conversationId ||
      event.data.reportConversationId === conversationId
    );
  if (event.type === "runs.changed" && typeof event.data.sessionKey === "string") {
    const key = event.data.sessionKey;
    // Native cron/delegation sessions have no conversation suffix; keep those updates.
    if (key.includes(":explicit:livingbot-") || key.includes(":livingbot:group:"))
      return (
        key.endsWith(`:explicit:livingbot-${conversationId}`) ||
        key.endsWith(`:livingbot:group:${conversationId}`)
      );
  }
  return true;
}

const messageFingerprints = new WeakMap<LocalMessage, string>();
function messageFingerprint(message: LocalMessage): string {
  let fingerprint = messageFingerprints.get(message);
  if (fingerprint === undefined) {
    fingerprint = JSON.stringify([
      message.blocks,
      message.final,
      message.updatedAt,
      message.contextSources,
      message.botMentions,
      message.mentionRefs,
    ]);
    messageFingerprints.set(message, fingerprint);
  }
  return fingerprint;
}

/**
 * Run `refresh` whenever the local journal reports one of `types`. The task tab row
 * uses it so a status change shows up on the event instead of waiting for its timer.
 */
type LocalJournalRecord = { type: string; data: Record<string, unknown> };

export function localBotEventMatches(event: LocalJournalRecord, botId: string): boolean {
  if (typeof event.data.botId === "string") return event.data.botId === botId;
  if (Array.isArray(event.data.botIds)) return event.data.botIds.includes(botId);
  return true;
}

export function useLocalJournalRefresh(
  types: string[],
  refresh: () => void | Promise<void>,
  accept?: (event: LocalJournalRecord) => boolean,
): void {
  // Reuse the inventory feed's current cursor and reconnect handling. Starting
  // from zero replays the entire history and can close a busy feed on backpressure.
  useLocalInventoryUpdates(
    async () => {
      await refresh();
    },
    types,
    accept,
  );
}

/** True when a local connection was already handed to this page (URL or preload). */ export function localConnected(): boolean {
  if (resolved) return true;
  try {
    if (window.sessionStorage.getItem(STORAGE_KEY)) return true;
  } catch {
    // Storage unavailable; fall back to the address bar.
  }
  return Boolean(readAddressConnection());
}

/** Reuse 1.0's reconnect loop for native journal updates outside the open chat. */
export function useLocalInventoryUpdates(
  onChange: (types: ReadonlySet<string>) => Promise<void>,
  eventTypes = [
    "tasks.changed",
    "bots.changed",
    "botSections.changed",
    "conversations.changed",
    "artifacts.changed",
    "routines.changed",
    "notifications.changed",
  ],
  accept?: (event: LocalJournalRecord) => boolean,
): void {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const acceptRef = useRef(accept);
  acceptRef.current = accept;
  const key = eventTypes.join(",");
  useEffect(() => {
    if (!localConnected()) return;
    const controller = new AbortController();
    const wanted = new Set(key.split(","));
    wanted.add("journal.reset");
    const pendingTypes = new Set<string>();
    const refresh = createRefreshCoalescer(() => {
      const types = new Set(pendingTypes);
      pendingTypes.clear();
      return onChangeRef.current(types);
    });
    let head: { threadId: string; cursor: number } | null = null;
    const load = async () => {
      head = (await localRpc("events.head", {})) as { threadId: string; cursor: number };
      return head;
    };
    void runThreadSubscription({
      signal: controller.signal,
      loadInitial: async () => {
        // Preview warmup and kernel readiness can finish between bootstrap and mount.
        if (wanted.has("previews.ready") && shellCursor !== undefined) {
          head = { threadId: "local-inventory", cursor: shellCursor };
          shellCursor = undefined;
          return head;
        }
        return load();
      },
      loadHead: load,
      refresh: async () => {
        pendingTypes.add("journal.reset");
        await refresh.invalidate();
        await load();
      },
      currentSnapshot: () => head,
      subscribe: async (cursor, signal) =>
        (async function* () {
          for await (const event of openLocalThreadEvents(signal, cursor))
            yield {
              id: `local-inventory:${event.cursor}`,
              spaceId: selectedLocalSpaceId(),
              botId: "local-inventory",
              threadId: "local-inventory",
              seq: event.cursor,
              type: event.type === "heartbeat" ? ("heartbeat" as const) : ("thread.meta" as const),
              createdAt: new Date().toISOString(),
              payload: { localJournalType: event.type, localJournalData: event.data },
            };
        })(),
      applyEvent: (event) => {
        head = { threadId: "local-inventory", cursor: event.seq };
      },
      onEvent: (event) => {
        const type = String(event.payload.localJournalType);
        if (
          wanted.has(type) &&
          (type === "journal.reset" ||
            !acceptRef.current ||
            acceptRef.current({
              type,
              data: (event.payload.localJournalData ?? {}) as Record<string, unknown>,
            }))
        ) {
          pendingTypes.add(type);
          void refresh.invalidate().catch(() => undefined);
        }
      },
    }).catch(() => undefined);
    return () => controller.abort();
  }, [key]);
}

/**
 * The desktop app has no Better Auth server: the local service already
 * authenticated the page with its own token, so the shell's session is that
 * connection. Nothing is faked beyond the identity the local service owns.
 */
export function localSession(): {
  user: {
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    image: string | null;
    createdAt: Date;
    updatedAt: Date;
  };
  session: {
    id: string;
    token: string;
    userId: string;
    createdAt: Date;
    updatedAt: Date;
    expiresAt: Date;
  };
} | null {
  if (!localConnected()) return null;
  const now = new Date();
  return {
    user: {
      id: "local-owner",
      email: "local@livingbot.invalid",
      name: "本机用户",
      emailVerified: true,
      image: null,
      createdAt: now,
      updatedAt: now,
    },
    session: {
      id: "local-session",
      token: "local",
      userId: "local-owner",
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(now.getTime() + 30 * 24 * 3600_000),
    },
  };
}

/** Removes the credential-bearing parameters while keeping the current route. */
function stripAddressBar(): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("localOrigin");
    url.searchParams.delete("localToken");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // A read-only history still leaves the in-memory connection usable.
  }
}

export interface LocalAppSession {
  data: ReturnType<typeof localSession>;
  isPending: boolean;
  error: null;
  isRefetching: boolean;
  refetch: () => Promise<void>;
}

/**
 * The desktop hands the connection over asynchronously, so the first paint cannot
 * decide on sessionStorage alone: ask once and re-render when it resolves.
 */
export function useLocalSession(): LocalAppSession {
  const [state, setState] = useState<{ ready: boolean; session: ReturnType<typeof localSession> }>(
    () => {
      const connected = localConnected();
      return { ready: connected, session: connected ? localSession() : null };
    },
  );
  useEffect(() => {
    if (state.ready) return;
    let active = true;
    void localConnection().then(() => {
      if (active) setState({ ready: true, session: localSession() });
    });
    return () => {
      active = false;
    };
  }, [state.ready]);
  return {
    data: state.session,
    isPending: !state.ready,
    error: null,
    isRefetching: false,
    refetch: async () => undefined,
  };
}

type LocalThreadEvent = { cursor: number; type: string; data: Record<string, unknown> };

type LocalEventSubscriber = {
  hub: LocalEventHub;
  after: number;
  buffer: LocalThreadEvent[];
  wake: (() => void) | null;
  error: Error | null;
  closed: boolean;
};

type LocalEventHub = {
  origin: string;
  token: string;
  controller: AbortController;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  subscribers: Set<LocalEventSubscriber>;
  cursor: number;
  closed: boolean;
};

/**
 * Browsers allow only a handful of HTTP/1.1 connections per origin. Each screen in
 * the app wants its own view of the same local journal, so every subscription shares
 * one SSE connection here; otherwise long-lived streams exhaust the pool and ordinary
 * requests (including approval decisions) queue behind them.
 */
let localEventHub: LocalEventHub | null = null;

function wakeLocalEventSubscriber(subscriber: LocalEventSubscriber): void {
  const wake = subscriber.wake;
  subscriber.wake = null;
  wake?.();
}

function stopLocalEventHub(hub: LocalEventHub): void {
  if (hub.closed) return;
  hub.closed = true;
  if (localEventHub === hub) localEventHub = null;
  hub.controller.abort();
  void hub.reader?.cancel().catch(() => undefined);
  for (const subscriber of hub.subscribers) {
    subscriber.closed = true;
    wakeLocalEventSubscriber(subscriber);
  }
}

/** Drop the shared event connection (used when the local connection is forgotten). */
function disposeLocalEventHub(): void {
  if (localEventHub) stopLocalEventHub(localEventHub);
}

function failLocalEventHub(hub: LocalEventHub, error: Error): void {
  hub.closed = true;
  if (localEventHub === hub) localEventHub = null;
  for (const subscriber of hub.subscribers) {
    if (!subscriber.error) subscriber.error = error;
    wakeLocalEventSubscriber(subscriber);
  }
}

function deliverLocalEvent(hub: LocalEventHub, frame: LocalThreadEvent): void {
  if (frame.type !== "heartbeat" && frame.cursor > hub.cursor) hub.cursor = frame.cursor;
  for (const subscriber of hub.subscribers) {
    if (subscriber.closed) continue;
    if (frame.type !== "heartbeat" && !(frame.cursor > subscriber.after)) continue;
    if (frame.type !== "heartbeat") subscriber.after = frame.cursor;
    subscriber.buffer.push(frame);
    wakeLocalEventSubscriber(subscriber);
  }
}

function startLocalEventHub(connection: Connection, after: number): LocalEventHub {
  const hub: LocalEventHub = {
    origin: connection.origin,
    token: connection.token,
    controller: new AbortController(),
    subscribers: new Set(),
    cursor: Math.max(0, after),
    closed: false,
  };
  localEventHub = hub;
  void pumpLocalEvents(hub);
  return hub;
}

async function pumpLocalEvents(hub: LocalEventHub): Promise<void> {
  try {
    const response = await fetch(`${hub.origin}/api/events?after=${hub.cursor}`, {
      headers: { authorization: `Bearer ${hub.token}`, accept: "text/event-stream" },
      signal: hub.controller.signal,
    });
    if (hub.closed || hub.controller.signal.aborted) return;
    if (!response.ok || !response.body) throw new Error("事件连接失败");
    const reader = response.body.getReader();
    hub.reader = reader;
    const decoder = new TextDecoder();
    let pending = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (hub.closed || hub.controller.signal.aborted) return;
      if (done) break;
      pending += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
      let end: number;
      while ((end = pending.indexOf("\n\n")) >= 0) {
        const frame = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const data = frame
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data) {
          if (frame.startsWith(":"))
            deliverLocalEvent(hub, { cursor: 0, type: "heartbeat", data: {} });
          continue;
        }
        const stored = JSON.parse(data) as LocalThreadEvent;
        deliverLocalEvent(hub, stored);
      }
    }
    if (!hub.controller.signal.aborted) failLocalEventHub(hub, new Error("事件连接已断开"));
  } catch (error) {
    if (!hub.controller.signal.aborted) {
      failLocalEventHub(hub, error instanceof Error ? error : new Error("事件连接失败"));
    }
  } finally {
    const reader = hub.reader;
    hub.reader = undefined;
    if (reader) {
      try {
        reader.releaseLock();
      } catch {
        // The stream was already released by cancellation.
      }
    }
    if (localEventHub === hub) localEventHub = null;
    hub.closed = true;
    for (const subscriber of hub.subscribers) {
      subscriber.closed = true;
      wakeLocalEventSubscriber(subscriber);
    }
  }
}

function subscribeLocalEvents(connection: Connection, after: number): LocalEventSubscriber {
  let hub = localEventHub;
  if (!hub || hub.closed || hub.origin !== connection.origin || hub.token !== connection.token) {
    if (hub && !hub.closed) stopLocalEventHub(hub);
    hub = startLocalEventHub(connection, after);
  }
  const subscriber: LocalEventSubscriber = {
    hub,
    after,
    buffer: [],
    wake: null,
    error: null,
    closed: false,
  };
  // A shared stream cannot replay frames it already delivered to other screens.
  // Invalidate only this late subscriber, before queuing any subsequent frames.
  if (after < hub.cursor) {
    subscriber.buffer.push({ cursor: hub.cursor, type: "journal.reset", data: {} });
    subscriber.after = hub.cursor;
  }
  hub.subscribers.add(subscriber);
  return subscriber;
}

function unsubscribeLocalEvents(subscriber: LocalEventSubscriber): void {
  subscriber.closed = true;
  wakeLocalEventSubscriber(subscriber);
  const hub = subscriber.hub;
  hub.subscribers.delete(subscriber);
  if (hub.subscribers.size === 0 && !hub.closed) stopLocalEventHub(hub);
}

/**
 * Event feed from the local service. The shell refreshes the open thread when
 * anything changes, so no delta protocol has to be invented here. All callers
 * share one underlying stream (see localEventHub above).
 */
export async function* openLocalThreadEvents(
  signal: AbortSignal,
  after = 0,
): AsyncGenerator<LocalThreadEvent> {
  const connection = await localConnection();
  if (!connection) return;
  if (signal.aborted) return;
  const subscriber = subscribeLocalEvents(connection, Math.max(0, after));
  const onAbort = () => unsubscribeLocalEvents(subscriber);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      if (subscriber.buffer.length) {
        yield subscriber.buffer.shift()!;
        continue;
      }
      if (subscriber.error) throw subscriber.error;
      if (subscriber.closed || signal.aborted) return;
      await new Promise<void>((resolve) => {
        subscriber.wake = resolve;
      });
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    unsubscribeLocalEvents(subscriber);
  }
}

/** Reuse the native preview transport without exposing connection credentials to components. */
export const localPreviewClient = {
  get origin(): string {
    return resolved?.origin ?? "";
  },
  async request<T>(path: string, body?: unknown, method?: string): Promise<T> {
    const connection = await localConnection();
    if (!connection) throw new Error("本机服务未连接");
    return request<T>(
      connection,
      path,
      method
        ? { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }
        : body === undefined
          ? undefined
          : { method: "POST", body: JSON.stringify(body) },
    );
  },
  send(input: {
    submissionId: string;
    conversationId: string;
    botId: string;
    message: string;
  }): Promise<unknown> {
    return this.request("/api/submissions", { ...input, queueMode: "steer" });
  },
};
