import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import type {
  Artifact,
  Bot,
  BotSection,
  ContextSourceRef,
  Conversation,
  FileBatch,
  Goal,
  GoalAcceptance,
  GoalAction,
  GoalActionTicket,
  GoalBrief,
  GoalCardType,
  GoalDraft,
  GoalDecision,
  GoalEvidence,
  GoalLedgerEntry,
  GoalPlan,
  GoalRecruitment,
  GoalReport,
  GoalReservation,
  GoalTask,
  ApprovalPreference,
  GroupInput,
  Interaction,
  LastMessagePreview,
  MentionRef,
  Message,
  PeerLetter,
  ProductEvent,
  ProductSpace,
  QueuedMessage,
  ReadState,
  ResultNotification,
  Run,
  ScratchpadActivity,
  ScratchpadItem,
  ScratchpadQuadrant,
  SharedGroup,
  Snapshot,
  StoredFeedback,
  SubmissionRecord,
  Task,
  TaskStatus,
} from "./contracts.ts";
import { deliveredMessages } from "./delivery-messages.ts";
import { DEFAULT_SCRATCHPAD_QUADRANT, SCRATCHPAD_QUADRANTS } from "./contracts.ts";
import { interruptedReplyParts, replyPartOwner } from "./interrupted-replies.ts";
import { hasReplyContent, isQuietAssistantMessage } from "./reply-content.ts";
import { parseSharedSessionKey, sharedSessionKey } from "./shared-group-keys.ts";
import { SUPER_ADMIN_AGENT_ID } from "./system-policy.ts";
import { mergeLedgerEntry, type RunUsage } from "./goals/budget.ts";
import { newGoal } from "./goals/machine.ts";

const terminal = new Set<TaskStatus>(["completed", "failed", "cancelled"]);
/** Task states that still own their session; a new owner cannot be adopted beside them. */
const unfinished = new Set<TaskStatus>(["queued", "running", "waiting", "stopping", "interrupted"]);
/** How old a frame may be and still open a continuation turn; a reconnect replays old chat frames. */
const continuationFrameWindowMs = 5 * 60_000;
const DEFAULT_SPACE_ID = "local";
/** Bumped when the extraction rules below change, so existing indexes rebuild once. */
const SEARCH_INDEX_VERSION = "1";
export const eventRetention = {
  maxAgeMs: 7 * 24 * 60 * 60_000,
  maxEntries: 20_000,
  maxBytes: 32 * 1024 * 1024,
};
const allowedKinds = new Set([
  "spaces",
  "botSections",
  "bots",
  "conversations",
  "tasks",
  "messages",
  "abilities",
  "artifacts",
  "figures",
  "runs",
  "submissions",
  "queuedMessages",
  "settings",
  "contextShares",
  "interactions",
  "routines",
  "routineReceipts",
  "notifications",
  "fileBatches",
  "readState",
  "feedback",
  "scratchpad",
  "toolUsage",
  "voiceCredentials",
  "skydiveModel",
  "voiceDictation",
  "voiceCallConfig",
  "sharedGroups",
  "groupMembers",
  "groupInvites",
  "groupTokens",
  "groupAudit",
  "groupRenewalRequests",
  "sharedGroupFiles",
  "remoteGroups",
  "remoteOutbox",
  "remoteMessages",
  "runFingerprints",
  "idleReviews",
  "warehouseSources",
  "warehouseMaps",
  "warehouseRoots",
  "warehouseOrganizes",
  "peerLetters",
  "feedbackTickets",
  "feedbackLetters",
  "upvotes",
  "designReviews",
  "designReviewLetters",
  "webSearch",
  "prompts",
  "goals",
  "goalBriefs",
  "goalTasks",
  "goalPlans",
  "goalActions",
  "goalTickets",
  "goalReservations",
  "goalEvidence",
  "goalAcceptances",
  "goalRecruitments",
  "goalLedger",
  "goalDecisions",
  "goalPreferences",
  "goalReports",
  "goalDrafts",
]);


/** Groups sequenced messages into turns before ordering them beside legacy standalone rows. */
function sortTranscriptRows<T extends Pick<Message, "id" | "createdAt" | "turnSeq">>(rows: T[]): T[] {
  const groups = new Map<string, { anchor: number; tie: string; rows: T[] }>();
  for (const row of rows) {
    const key = row.turnSeq === undefined ? `row:${row.id}` : `turn:${row.turnSeq}`;
    let group = groups.get(key);
    if (!group) {
      group = { anchor: row.createdAt, tie: key, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
    group.anchor = Math.min(group.anchor, row.createdAt);
  }
  let previousTurnAnchor = Number.NEGATIVE_INFINITY;
  for (const group of [...groups.values()].filter((row) => row.rows[0]?.turnSeq !== undefined).sort((a, b) => a.rows[0]!.turnSeq! - b.rows[0]!.turnSeq!)) {
    group.anchor = Math.max(group.anchor, previousTurnAnchor);
    previousTurnAnchor = group.anchor;
  }
  return [...groups.values()]
    .sort((a, b) => {
      if (a.anchor !== b.anchor) return a.anchor - b.anchor;
      const leftTurn = a.rows[0]?.turnSeq;
      const rightTurn = b.rows[0]?.turnSeq;
      return leftTurn !== undefined && rightTurn !== undefined
        ? leftTurn - rightTurn
        : a.tie.localeCompare(b.tie);
    })
    .flatMap((group) => group.rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)));
}

/** What a transcript filter reads besides its own messages, loaded once per pass. */
type TranscriptContext = {
  artifacts: Artifact[];
  task: (id: string) => Task | undefined;
};

/** One indexed message match, with a short window of its text around the hit. */
export type SearchMessageMatch = {
  messageId: string;
  conversationId: string;
  role: string;
  createdAt: number;
  snippet: string;
};

/** One indexed file sent in a message. */
export type SearchFileMatch = {
  messageId: string;
  conversationId: string;
  name: string;
  artifactId?: string;
  mimeType?: string;
  size?: number;
  createdAt: number;
};

export type SearchMessageGroup = {
  conversationId: string;
  total: number;
  latestAt: number;
  matches: SearchMessageMatch[];
};

export type SearchStoreResult = {
  groups: SearchMessageGroup[];
  files: SearchFileMatch[];
};

/** A short readable window of `text` around the first hit, never longer than the match itself. */
function searchSnippet(window: unknown, matchPos: number, textLength: number): string {
  const cleaned = String(window ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const start = Math.max(1, matchPos - 40);
  const prefix = start > 1 ? "…" : "";
  const suffix = start + 259 < textLength ? "…" : "";
  return `${prefix}${cleaned}${suffix}`;
}

/** The question's own words change in place; its files and cards stay attached to it. */
function editedBlocks(blocks: Message["blocks"], text: string): Message["blocks"] {
  const index = blocks.findIndex((block) => block.kind === "text");
  if (index === -1) return [{ id: "text", kind: "text", text }, ...blocks];
  return blocks.map((block, position) => (position === index ? { ...block, text } : block));
}

/**
 * The last thing a message says, for a sidebar row: the closing text block of a turn
 * (its answer), never the narration before a tool call. A file, question or widget
 * stands in when the message has no words of its own.
 */
function messagePreviewText(message: Message): string {
  for (let index = message.blocks.length - 1; index >= 0; index -= 1) {
    const block = message.blocks[index]!;
    if (block.kind === "text" && block.text.trim()) return block.text.trim();
  }
  for (let index = message.blocks.length - 1; index >= 0; index -= 1) {
    const block = message.blocks[index]!;
    if (block.kind === "file") return block.name;
    if (block.kind === "approval" || block.kind === "question") return block.title;
    if (block.kind === "widget") return block.title;
  }
  return "";
}

/** One local product journal. Engine storage stays behind the official Gateway API. */
export class WorkbenchStore extends EventEmitter {
  private readonly db: DatabaseSync;
  private transactionEvents: ProductEvent[] | undefined;
  /** Sidebar previews, keyed by the conversation rows they were read from. */
  private readonly latestRows = new Map<
    string,
    { key: string; row: { seq: number; message?: Message; lastReplyAt?: number } }
  >();
  /**
   * In-process revision of every conversation's preview inputs (`messages`, `tasks`,
   * `artifacts`). Every write already passes through this store, so a counter answers
   * "did this conversation change?" in O(1) instead of re-scanning a 300 MB journal per
   * conversation on every snapshot.
   */
  private readonly previewRevisions = new Map<string, number>();
  /** Artifacts are read across conversations when a superseded delivery is hidden. */
  private artifactRevision = 0;
  /** Bumped when rows are deleted without naming one conversation. */
  private previewStructureRevision = 0;

  constructor(path: string) {
    super();
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS records (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT NOT NULL CHECK(json_valid(data)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(kind,id)
      );
      CREATE INDEX IF NOT EXISTS records_conversation
        ON records(kind,json_extract(data,'$.conversationId'),created_at);
      CREATE INDEX IF NOT EXISTS records_engine_session
        ON records(kind,json_extract(data,'$.sessionKey'));
      CREATE INDEX IF NOT EXISTS records_task
        ON records(kind,json_extract(data,'$.taskId'));
      CREATE INDEX IF NOT EXISTS records_parent_task
        ON records(kind,json_extract(data,'$.parentTaskId'));
      CREATE INDEX IF NOT EXISTS records_background_task_origin
        ON records(kind,json_extract(data,'$.botId'),json_extract(data,'$.backgroundTask.originConversationId'),updated_at);
      CREATE INDEX IF NOT EXISTS records_routine
        ON records(kind,json_extract(data,'$.routineId'));
      CREATE INDEX IF NOT EXISTS records_conversation_seq
        ON records(kind,json_extract(data,'$.conversationId'),json_extract(data,'$.seq'));
      CREATE INDEX IF NOT EXISTS records_group_seq
        ON records(kind,json_extract(data,'$.groupId'),json_extract(data,'$.seq'));
      CREATE TABLE IF NOT EXISTS events (
        cursor INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        data TEXT NOT NULL CHECK(json_valid(data)),
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS engine_receipts (
        identity TEXT PRIMARY KEY,
        received_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_engine_frames (
        identity TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        generation INTEGER NOT NULL,
        frame TEXT NOT NULL CHECK(json_valid(frame)),
        received_at INTEGER NOT NULL,
        associated INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS event_journal_state (
        id INTEGER PRIMARY KEY CHECK(id=1),
        pruned_through INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO event_journal_state(id) VALUES(1);
    `);
    if (
      !this.db
        .prepare("PRAGMA table_info(events)")
        .all()
        .some((column) => column.name === "record_kind")
    )
      this.db.exec("ALTER TABLE events ADD COLUMN record_kind TEXT");
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS events_record ON events(record_kind,entity_id,cursor)",
    );
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS search_messages USING fts5(
        message_id UNINDEXED,
        conversation_id UNINDEXED,
        role UNINDEXED,
        created_at UNINDEXED,
        text,
        tokenize='trigram'
      );
      CREATE TABLE IF NOT EXISTS search_files (
        message_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        name TEXT NOT NULL,
        artifact_id TEXT,
        mime_type TEXT,
        size INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS search_files_message ON search_files(message_id);
      CREATE INDEX IF NOT EXISTS search_files_conversation ON search_files(conversation_id);
      CREATE TABLE IF NOT EXISTS search_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // Sessions deleted under the old "move to deleted" rule were never really gone. Deletion
    // is permanent now, so those strays go too instead of reappearing without a list.
    const strays = this.db
      .prepare("SELECT data FROM records WHERE kind='conversations'")
      .all()
      .map((row) => JSON.parse(String(row.data)) as Conversation)
      .filter(
        (conversation) =>
          conversation.kind === "private" &&
          conversation.archivedAt !== undefined &&
          !conversation.main,
      );
    for (const conversation of strays) this.deleteConversation(conversation.id);
    // Deep explore was removed; its hidden rooms would otherwise resurface as ordinary chats.
    for (const row of this.db.prepare("SELECT data FROM records WHERE kind='conversations'").all()) {
      const conversation = JSON.parse(String(row.data)) as Conversation & {
        warehouseExploreFor?: string;
      };
      if (conversation.warehouseExploreFor !== undefined) this.deleteConversation(conversation.id);
    }
    // Old organize records may still carry the removed explore slot; drop the stale field.
    for (const row of this.db.prepare("SELECT data FROM records WHERE kind='warehouseOrganizes'").all()) {
      const organize = JSON.parse(String(row.data)) as { id: string; explore?: unknown };
      if (!("explore" in organize)) continue;
      const { explore: _removed, ...rest } = organize;
      this.put("warehouseOrganizes", rest);
    }
    this.ensureSearchIndex();
  }

  close(): void {
    this.db.close();
  }

  /** Rebuilds the search index once per extraction version; later writes keep it in step. */
  private ensureSearchIndex(): void {
    const row = this.db.prepare("SELECT value FROM search_state WHERE key='version'").get();
    if (row && String(row.value) === SEARCH_INDEX_VERSION) return;
    this.transaction(() => {
      this.db.exec("DELETE FROM search_messages; DELETE FROM search_files;");
      const rows = this.db.prepare("SELECT data FROM records WHERE kind='messages'").all();
      for (const row of rows) this.indexMessage(JSON.parse(String(row.data)) as Message, true);
      this.db
        .prepare(
          `INSERT INTO search_state(key,value) VALUES('version',?)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
        )
        .run(SEARCH_INDEX_VERSION);
    });
  }

  /** Keeps the full-text and file indexes in step with one stored message. */
  private indexMessage(message: Message, fresh = false): void {
    if (!fresh) this.removeMessageFromSearch(message.id);
    if (message.removedAt !== undefined) return;
    const blocks = message.blocks ?? [];
    const text = blocks
      .flatMap((block) => (block.kind === "text" && block.text ? [block.text] : []))
      .join("\n")
      .trim();
    if (text) {
      this.db
        .prepare(
          `INSERT INTO search_messages(message_id,conversation_id,role,created_at,text)
           VALUES(?,?,?,?,?)`,
        )
        .run(message.id, message.conversationId, message.role, message.createdAt, text);
    }
    const insertFile = this.db.prepare(
      `INSERT INTO search_files(message_id,conversation_id,name,artifact_id,mime_type,size,created_at)
       VALUES(?,?,?,?,?,?,?)`,
    );
    for (const block of blocks) {
      if (block.kind !== "file") continue;
      const name = block.name?.trim();
      if (!name) continue;
      insertFile.run(
        message.id,
        message.conversationId,
        name,
        block.artifactId ?? null,
        block.mediaType ?? null,
        null,
        message.createdAt,
      );
    }
  }

  private removeMessageFromSearch(messageId: string): void {
    this.db.prepare("DELETE FROM search_messages WHERE message_id=?").run(messageId);
    this.db.prepare("DELETE FROM search_files WHERE message_id=?").run(messageId);
  }

  /**
   * Full-text search over indexed messages of the given conversations. Chinese substrings work
   * through the trigram tokenizer; one- and two-character queries fall back to a SQL scan.
   * Each conversation returns its newest matches and its full match count.
   */
  searchMessages(input: {
    query: string;
    conversationIds: string[];
    perConversation?: number;
    maxGroups?: number;
    maxFiles?: number;
  }): SearchStoreResult {
    const query = input.query.trim();
    const conversationIds = [...new Set(input.conversationIds)];
    if (!query || conversationIds.length === 0) return { groups: [], files: [] };
    const perConversation = input.perConversation ?? 200;
    const maxGroups = input.maxGroups ?? 30;
    const placeholders = conversationIds.map(() => "?").join(",");
    const like = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    const useFts = [...query].length >= 3;
    const matchExpr = useFts ? "search_messages MATCH ?" : "text LIKE ? ESCAPE '\\'";
    const matchParam = useFts ? `"${query.replace(/"/g, '""')}"` : like;

    const counts = this.db
      .prepare(
        `SELECT conversation_id AS id, count(*) AS total, max(created_at) AS latest
         FROM search_messages WHERE ${matchExpr} AND conversation_id IN (${placeholders})
         GROUP BY conversation_id ORDER BY latest DESC LIMIT ?`,
      )
      .all(matchParam, ...conversationIds, maxGroups) as {
      id: string;
      total: number;
      latest: number;
    }[];

    type MatchRow = {
      messageId: string;
      conversationId?: string;
      role: string;
      createdAt: number;
      pos: number;
      len: number;
      window: string;
    };
    const windowColumns = `message_id AS messageId, role, created_at AS createdAt,
        instr(lower(text), lower(?)) AS pos, length(text) AS len,
        substr(text, max(1, instr(lower(text), lower(?)) - 40), 260) AS window`;
    const toMatch = (row: MatchRow, conversationId: string): SearchMessageMatch => ({
      messageId: String(row.messageId),
      conversationId,
      role: String(row.role),
      createdAt: Number(row.createdAt),
      snippet: searchSnippet(row.window, Number(row.pos), Number(row.len)),
    });

    const groups: SearchMessageGroup[] = [];
    if (useFts) {
      const byConversation = this.db.prepare(
        `SELECT ${windowColumns} FROM search_messages
         WHERE search_messages MATCH ? AND conversation_id = ?
         ORDER BY created_at DESC, message_id DESC LIMIT ?`,
      );
      for (const count of counts) {
        const rows = byConversation.all(
          query,
          query,
          matchParam,
          count.id,
          perConversation,
        ) as unknown as MatchRow[];
        groups.push({
          conversationId: count.id,
          total: Number(count.total),
          latestAt: Number(count.latest),
          matches: rows.map((row) => toMatch(row, count.id)),
        });
      }
    } else {
      const rows = this.db
        .prepare(
          `SELECT ${windowColumns}, conversation_id AS conversationId FROM search_messages
           WHERE text LIKE ? ESCAPE '\\' AND conversation_id IN (${placeholders})
           ORDER BY created_at DESC, message_id DESC LIMIT ?`,
        )
        .all(
          query,
          query,
          like,
          ...conversationIds,
          Math.min(conversationIds.length, maxGroups) * perConversation,
        ) as unknown as MatchRow[];
      const byConversation = new Map<string, SearchMessageMatch[]>();
      for (const row of rows) {
        const id = String(row.conversationId);
        const list = byConversation.get(id) ?? [];
        if (list.length < perConversation) list.push(toMatch(row, id));
        byConversation.set(id, list);
      }
      for (const count of counts) {
        groups.push({
          conversationId: count.id,
          total: Number(count.total),
          latestAt: Number(count.latest),
          matches: byConversation.get(count.id) ?? [],
        });
      }
    }

    const files = this.db
      .prepare(
        `SELECT message_id AS messageId, conversation_id AS conversationId, name,
                artifact_id AS artifactId, mime_type AS mimeType, size, created_at AS createdAt
         FROM search_files
         WHERE name LIKE ? ESCAPE '\\' AND conversation_id IN (${placeholders})
         ORDER BY created_at DESC, message_id DESC LIMIT ?`,
      )
      .all(like, ...conversationIds, input.maxFiles ?? 50) as {
      messageId: string;
      conversationId: string;
      name: string;
      artifactId?: string | null;
      mimeType?: string | null;
      size?: number | null;
      createdAt: number;
    }[];
    return {
      groups,
      files: files.map((file) => ({
        messageId: String(file.messageId),
        conversationId: String(file.conversationId),
        name: String(file.name),
        ...(file.artifactId ? { artifactId: String(file.artifactId) } : {}),
        ...(file.mimeType ? { mimeType: String(file.mimeType) } : {}),
        ...(file.size !== null && file.size !== undefined ? { size: Number(file.size) } : {}),
        createdAt: Number(file.createdAt),
      })),
    };
  }

  listSpaces(): ProductSpace[] {
    return [
      { id: DEFAULT_SPACE_ID, name: "本机", createdAt: 0 },
      ...this.list<ProductSpace>("spaces", -1).sort(
        (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
      ),
    ];
  }

  createSpace(name: string): ProductSpace {
    const normalized = name.trim();
    if (!normalized || normalized.length > 60) throw new Error("分组名称需要为 1–60 个字符");
    if (this.listSpaces().some((space) => space.name === normalized))
      throw new Error("已存在同名分组");
    return this.put("spaces", { id: randomUUID(), name: normalized, createdAt: Date.now() });
  }

  renameSpace(id: string, name: string): ProductSpace {
    if (id === DEFAULT_SPACE_ID) throw new Error("默认分组不能重命名");
    const current = this.get<ProductSpace>("spaces", id);
    if (!current) throw new Error("分组不存在");
    const normalized = name.trim();
    if (!normalized || normalized.length > 60) throw new Error("分组名称需要为 1–60 个字符");
    if (this.listSpaces().some((space) => space.id !== id && space.name === normalized))
      throw new Error("已存在同名分组");
    return this.put("spaces", { ...current, name: normalized });
  }

  removeSpace(id: string): void {
    if (id === DEFAULT_SPACE_ID) throw new Error("默认分组不能删除");
    if (!this.get<ProductSpace>("spaces", id)) throw new Error("分组不存在");
    this.transaction(() => {
      // A group is only a grouping: its Bots return to the ungrouped list untouched.
      for (const bot of this.list<Bot>("bots", -1).filter(
        (entry) => (entry.spaceId ?? DEFAULT_SPACE_ID) === id,
      )) {
        this.put("bots", {
          ...bot,
          spaceId: DEFAULT_SPACE_ID,
          sectionId: undefined,
        });
      }
      for (const conversation of this.list<Conversation>("conversations", -1).filter(
        (entry) => (entry.spaceId ?? DEFAULT_SPACE_ID) === id,
      )) {
        this.put("conversations", { ...conversation, spaceId: DEFAULT_SPACE_ID });
      }
      for (const section of this.list<BotSection>("botSections", -1).filter(
        (entry) => (entry.spaceId ?? DEFAULT_SPACE_ID) === id,
      )) {
        this.put("botSections", { ...section, spaceId: DEFAULT_SPACE_ID });
      }
      this.db.prepare("DELETE FROM records WHERE kind='spaces' AND id=?").run(id);
      this.recordEvent("spaces.removed", id, { id, movedTo: DEFAULT_SPACE_ID });
    });
  }

  spaceIdForBot(botId: string): string {
    const bot = this.get<Bot>("bots", botId);
    if (!bot) throw new Error("Unknown Bot");
    return bot.spaceId ?? DEFAULT_SPACE_ID;
  }

  transaction<T>(work: () => T): T {
    if (this.transactionEvents) return work();
    this.db.exec("BEGIN IMMEDIATE");
    this.transactionEvents = [];
    let result: T;
    let events: ProductEvent[];
    try {
      result = work();
      this.db.exec("COMMIT");
      events = this.transactionEvents;
      this.transactionEvents = undefined;
    } catch (error) {
      this.db.exec("ROLLBACK");
      this.transactionEvents = undefined;
      throw error;
    }
    // Subscriber errors happen after durability. They must never attempt to
    // roll back an already committed transaction or erase its event receipt.
    for (const event of events) this.emit("event", event);
    return result;
  }

  get<T>(kind: string, id: string): T | undefined {
    const row = this.db.prepare("SELECT data FROM records WHERE kind=? AND id=?").get(kind, id);
    if (row) return JSON.parse(String(row.data)) as T;
    const ownerId = kind === "messages" ? replyPartOwner(id) : undefined;
    if (!ownerId) return undefined;
    const owner = this.get<Message>("messages", ownerId);
    return owner
      ? (interruptedReplyParts(owner).find((part) => part.id === id) as T | undefined)
      : undefined;
  }

  list<T>(kind: string, limit = 1000): T[] {
    return this.db
      .prepare(
        "SELECT data FROM records WHERE kind=? AND (kind != 'bots' OR json_extract(data,'$.removedAt') IS NULL) ORDER BY created_at,id LIMIT ?",
      )
      .all(kind, limit)
      .map((row) => JSON.parse(String(row.data)) as T);
  }

  /** Rows of one kind whose id starts with a prefix, for example `model-request:` receipts. */
  listWithIdPrefix<T>(kind: string, prefix: string): T[] {
    const escaped = prefix.replace(/[\\%_]/g, "\\$&");
    return this.db
      .prepare(
        "SELECT data FROM records WHERE kind=? AND id LIKE ? ESCAPE '\\' ORDER BY created_at,id",
      )
      .all(kind, `${escaped}%`)
      .map((row) => JSON.parse(String(row.data)) as T);
  }

  /**
   * A bounded page of the newest rows, still returned in their original order. A cap on a
   * list that keeps growing has to drop the oldest rows: `list` walks from the beginning,
   * so once a kind passes its limit its newest rows never arrive at all.
   */
  listNewest<T>(kind: string, limit = 200): T[] {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Invalid row page size");
    return this.db
      .prepare(
        `SELECT data FROM (
           SELECT data, created_at, id FROM records WHERE kind=?
             AND (kind != 'bots' OR json_extract(data,'$.removedAt') IS NULL)
           ORDER BY created_at DESC, id DESC LIMIT ?
         ) ORDER BY created_at, id`,
      )
      .all(kind, limit)
      .map((row) => JSON.parse(String(row.data)) as T);
  }

  /**
   * The tasks a live snapshot acts on: everything still active, plus each conversation's
   * newest task so a session row can say what just happened. History is paged separately —
   * a snapshot that carried a page of tasks either missed today's run or resent megabytes.
   */
  snapshotTasks(): Task[] {
    return this.db
      .prepare(
        `SELECT data FROM records WHERE kind='tasks' AND (
           json_extract(data,'$.status') IN ('queued','running','waiting','stopping')
           OR id IN (
             SELECT id FROM (
               SELECT id, row_number() OVER (
                 PARTITION BY json_extract(data,'$.conversationId')
                 ORDER BY created_at DESC, id DESC
               ) AS position
               FROM records WHERE kind='tasks'
             ) WHERE position=1
           )
         ) ORDER BY created_at, id`,
      )
      .all()
      .map((row) => JSON.parse(String(row.data)) as Task);
  }

  /** Runs still in flight: the only ones a live snapshot has to carry. */
  activeRuns(): Run[] {
    return this.db
      .prepare(
        `SELECT data FROM records WHERE kind='runs'
         AND json_extract(data,'$.state') IN ('queued','running','waiting','stopping')
         ORDER BY created_at, id`,
      )
      .all()
      .map((row) => JSON.parse(String(row.data)) as Run);
  }

  /** Tasks still in flight, in any conversation: what the sidebar's Bot status reads. */
  activeTasks(): Task[] {
    return this.db
      .prepare(
        `SELECT data FROM records WHERE kind='tasks'
         AND json_extract(data,'$.status') IN ('queued','running','waiting','stopping')
         ORDER BY created_at, id`,
      )
      .all()
      .map((row) => JSON.parse(String(row.data)) as Task);
  }

  /** A page of the newest runs with the tasks they belong to, for the history list. */
  runsPage(limit = 200): { runs: Run[]; tasks: Task[] } {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Invalid run page size");
    const runs = this.db
      .prepare(
        `SELECT data FROM (
           SELECT data, created_at, id FROM records WHERE kind='runs'
           ORDER BY created_at DESC, id DESC LIMIT ?
         ) ORDER BY created_at, id`,
      )
      .all(limit)
      .map((row) => JSON.parse(String(row.data)) as Run);
    const taskIds = [...new Set(runs.map((run) => run.taskId))];
    if (taskIds.length === 0) return { runs, tasks: [] };
    const tasks = this.db
      .prepare(
        `SELECT data FROM records WHERE kind='tasks' AND id IN (${taskIds.map(() => "?").join(",")})`,
      )
      .all(...taskIds)
      .map((row) => JSON.parse(String(row.data)) as Task);
    return { runs, tasks };
  }

  artifactPage(botId: string, before?: string, limit = 50): { files: Artifact[]; next?: string } {
    if (!this.get<Bot>("bots", botId)) throw new Error("Unknown Bot");
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error("Invalid file page size");
    const cursor = before
      ? this.db
          .prepare(`SELECT id,created_at FROM records
      WHERE kind='artifacts' AND id=? AND json_extract(data,'$.botId')=?`)
          .get(before, botId)
      : undefined;
    if (before && !cursor) throw new Error("Invalid file cursor");
    const rows = cursor
      ? this.db
          .prepare(`SELECT id,data FROM records WHERE kind='artifacts' AND json_extract(data,'$.botId')=?
          AND (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT ?`)
          .all(botId, cursor.created_at!, cursor.created_at!, cursor.id!, limit + 1)
      : this.db
          .prepare(`SELECT id,data FROM records WHERE kind='artifacts' AND json_extract(data,'$.botId')=?
          ORDER BY created_at DESC,id DESC LIMIT ?`)
          .all(botId, limit + 1);
    const page = rows.slice(0, limit);
    return {
      files: page.map((row) => JSON.parse(String(row.data)) as Artifact),
      ...(rows.length > limit ? { next: String(page.at(-1)!.id) } : {}),
    };
  }

  find<T>(
    kind: string,
    field:
      | "conversationId"
      | "taskId"
      | "sessionKey"
      | "parentTaskId"
      | "routineId"
      | "groupId"
      | "memberId"
      | "inviteId"
      | "clientMsgId"
      | "groupSubmissionId"
      | "codeHash"
      | "tokenHash",
    value: string,
  ): T[] {
    if (!/^[a-zA-Z]+$/.test(field)) throw new Error("Invalid lookup field");
    return this.db
      .prepare(
        `SELECT data FROM records WHERE kind=? AND json_extract(data,'$.${field}')=? ORDER BY created_at,id`,
      )
      .all(kind, value)
      .map((row) => JSON.parse(String(row.data)) as T);
  }

  /** First-class independent tasks, queried by origin rather than loading all task rows. */
  backgroundTasks(botId: string, originConversationId?: string): Task[] {
    const rows = originConversationId
      ? this.db.prepare(`SELECT data FROM records WHERE kind='tasks' AND json_extract(data,'$.botId')=?
          AND json_extract(data,'$.backgroundTask.originConversationId')=? ORDER BY updated_at DESC,id`).all(botId, originConversationId)
      : this.db.prepare(`SELECT data FROM records WHERE kind='tasks' AND json_extract(data,'$.botId')=?
          AND json_extract(data,'$.backgroundTask.originConversationId') IS NOT NULL ORDER BY updated_at DESC,id`).all(botId);
    return rows.map((row) => JSON.parse(String(row.data)) as Task);
  }

  /** Native background helpers: the only tasks that carry a delegation receipt. */
  delegatedTasks(): Task[] {
    return this.db
      .prepare(
        `SELECT data FROM records WHERE kind='tasks' AND id GLOB 'native-delegation:*'
         ORDER BY created_at,id`,
      )
      .all()
      .map((row) => JSON.parse(String(row.data)) as Task);
  }

  /** Tool invocations per native tool name since a timestamp. One `start` block per call. */
  toolInvocationsSince(since: number): Map<string, number> {
    const uses = new Map<string, number>();
    const rows = this.db
      .prepare(`SELECT json_extract(block.value,'$.name') AS name, count(*) AS uses
      FROM records, json_each(records.data,'$.blocks') AS block
      WHERE records.kind='messages'
        AND json_extract(block.value,'$.kind')='tool'
        AND json_extract(block.value,'$.phase')='start'
        AND records.created_at>=?
      GROUP BY name`)
      .all(since);
    for (const row of rows) {
      const name = typeof row.name === "string" ? row.name : "";
      if (name) uses.set(name, Number(row.uses));
    }
    return uses;
  }

  tasksWithProcesses(): Task[] {
    // Resource cleanup must not inherit the UI inventory's pagination limit.
    return this.db
      .prepare(`SELECT data FROM records
      WHERE kind='tasks' AND json_array_length(json_extract(data,'$.processes'))>0
      ORDER BY created_at,id`)
      .all()
      .map((row) => JSON.parse(String(row.data)) as Task);
  }

  /**
   * Whether work a settings change could disturb is still underway. Only a process the kernel
   * confirms is running (or stopping) counts: `unavailable` and `unknown` mean we lost the
   * handle, and older releases left those records behind on tasks that long since finished.
   * Counting them blocks every settings change forever, and the user can neither wait them out
   * nor stop them, so they must not hold the gate.
   */
  hasUnfinishedWork(): boolean {
    return Boolean(
      this.db
        .prepare(`SELECT 1 FROM records
      WHERE kind='tasks' AND (
        json_extract(data,'$.status') IN ('queued','running','waiting','stopping')
        OR EXISTS (SELECT 1 FROM json_each(records.data,'$.processes') AS process
          WHERE json_extract(process.value,'$.status') IN ('running','stopping'))
      ) LIMIT 1`)
        .get(),
    );
  }

  /**
   * Whether a turn or task is still underway. Stricter than `hasUnfinishedWork`, which also
   * counts process records: older releases left processes without a status behind on tasks
   * that had already finished, and those can never settle. A caller that keeps the computer
   * awake must not trust them, or it never lets the computer sleep again.
   */
  workInFlight(): boolean {
    return Boolean(
      this.db
        .prepare(`SELECT 1 FROM records
      WHERE kind='tasks' AND json_extract(data,'$.status') IN ('queued','running','waiting','stopping')
      LIMIT 1`)
        .get(),
    );
  }

  /** Whether any submission is still waiting for kernel acceptance. */
  hasPendingSubmissions(): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM records WHERE kind='submissions'
           AND json_extract(data,'$.state')='pending' LIMIT 1`,
        )
        .get(),
    );
  }

  /** Every submission still awaiting kernel acceptance; recovery must not stop at the list page cap. */
  pendingSubmissions(): SubmissionRecord[] {
    return this.db
      .prepare(
        `SELECT data FROM records WHERE kind='submissions'
         AND json_extract(data,'$.state')='pending' ORDER BY created_at,id`,
      )
      .all()
      .map((row) => JSON.parse(String(row.data)) as SubmissionRecord);
  }

  /** Every session key owned by stored submissions or runs, for startup recovery. */
  sessionKeys(unfinishedOnly = false): string[] {
    const scope = unfinishedOnly ? `AND (
      (kind='submissions' AND json_extract(data,'$.state')='pending') OR
      (kind='runs' AND json_extract(data,'$.state') IN ('queued','running','waiting','stopping','interrupted'))
    )` : "";
    return this.db
      .prepare(
        `SELECT DISTINCT json_extract(data,'$.sessionKey') AS sessionKey FROM records
         WHERE kind IN ('submissions','runs') AND json_extract(data,'$.sessionKey') IS NOT NULL ${scope}`,
      )
      .all()
      .map((row) => String(row.sessionKey));
  }

  /** Timestamp of the most recent reader-visible user message anywhere, if any. */
  latestUserMessageAt(): number | undefined {
    const row = this.db
      .prepare(
        `SELECT MAX(CAST(json_extract(data,'$.createdAt') AS INTEGER)) AS latest FROM records
         WHERE kind='messages'
           AND json_extract(data,'$.role')='user'
           AND COALESCE(json_extract(data,'$.silent'),0)=0`,
      )
      .get();
    return typeof row?.latest === "number" ? row.latest : undefined;
  }

  memoryRecoveryReviews<T>(botId: string): T[] {
    return this.db
      .prepare(`SELECT data FROM records
      WHERE kind='settings' AND json_extract(data,'$.botId')=?
        AND json_extract(data,'$.recovery.scope')='kernel-and-selected-workspace'
      ORDER BY updated_at DESC,id LIMIT 50`)
      .all(botId)
      .map((row) => JSON.parse(String(row.data)) as T);
  }

  pendingMemoryReviews<T>(): T[] {
    return this.db
      .prepare(`SELECT data FROM records
      WHERE kind='settings' AND id LIKE 'memory-forget-%'
        AND json_extract(data,'$.report.dryRun')=1
        AND json_extract(data,'$.outcome') IS NULL
      ORDER BY created_at,id`)
      .all()
      .map((row) => JSON.parse(String(row.data)) as T);
  }

  put<T extends { id: string }>(kind: string, value: T, eventType = `${kind}.changed`): T {
    if (!allowedKinds.has(kind)) throw new Error("Invalid product record kind");
    const record =
      kind === "messages"
        ? (this.stampTurnSeq(value as unknown as Message) as unknown as T)
        : value;
    return this.transaction(() => {
      const now = Date.now();
      const result = this.db
        .prepare(`INSERT INTO records(kind,id,data,created_at,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at
        WHERE records.data<>excluded.data`)
        .run(kind, record.id, JSON.stringify(record), now, now);
      if (!result.changes) return record;
      this.notePreviewChange(kind, record);
      if (kind === "messages") this.indexMessage(record as unknown as Message);
      // Voice credentials and invite/token hashes share the local database's protection,
      // never its public event journal. As with native model settings, clients receive
      // metadata only.
      const privateRecord =
        kind === "voiceCredentials" ||
        kind === "skydiveModel" ||
        kind === "voiceDictation" ||
        kind === "voiceCallConfig" ||
        // Keys switched off in the web search settings stay here while out of the kernel config.
        kind === "webSearch" ||
        kind === "groupTokens" ||
        kind === "groupInvites" ||
        // Maps can be megabytes and the Feishu key is a secret: neither belongs in the event journal.
        kind === "warehouseMaps" ||
        kind === "warehouseOrganizes" ||
        (kind === "settings" && (record as { id?: unknown }).id === "warehouse");
      const groupId = (record as unknown as { groupId?: unknown }).groupId;
      this.recordEvent(
        eventType,
        record.id,
        privateRecord
          ? { id: record.id, ...(typeof groupId === "string" ? { groupId } : {}) }
          : record,
        privateRecord ? undefined : kind,
      );
      // A reply the reader has not acknowledged yet is unread from the moment it exists,
      // so the sidebar dot and the "New" divider come from the stored boundary.
      if (kind === "messages") this.noteArrival(record as unknown as Message);
      return record;
    });
  }

  /** Stamps the owning turn onto a message so every live event, snapshot and stored row agrees. */
  private stampTurnSeq(message: Message): Message {
    if (message.turnSeq !== undefined || !message.taskId) return message;
    const turnSeq = this.get<Task>("tasks", message.taskId)?.turnSeq;
    return turnSeq === undefined ? message : { ...message, turnSeq };
  }

  /** Next turn number of a conversation; call inside the transaction that creates the task. */
  nextTurnSeq(conversationId: string): number {
    const row = this.db
      .prepare(
        `SELECT MAX(CAST(json_extract(data,'$.turnSeq') AS INTEGER)) AS seq FROM records
         WHERE kind='tasks' AND json_extract(data,'$.conversationId')=?
           AND json_extract(data,'$.turnSeq') IS NOT NULL`,
      )
      .get(conversationId) as { seq?: number | null } | undefined;
    const current = typeof row?.seq === "number" && Number.isFinite(row.seq) ? row.seq : 0;
    return current + 1;
  }

  /** The turn a steering input joins: the live turn of that Bot in this conversation, else the newest open one. */
  private activeTurnSeq(conversationId: string, botId: string): number | undefined {
    const open = this.find<Task>("tasks", "conversationId", conversationId).filter(
      (task) =>
        task.botId === botId &&
        task.turnSeq !== undefined &&
        !["completed", "failed", "cancelled"].includes(task.status),
    );
    const live = open.filter((task) => ["running", "waiting"].includes(task.status));
    const pool = live.length ? live : open;
    return pool.sort((a, b) => (b.turnSeq ?? 0) - (a.turnSeq ?? 0) || b.createdAt - a.createdAt)[0]
      ?.turnSeq;
  }

  /** Notes whatever preview inputs this write touched, and nothing else. */
  private notePreviewChange(kind: string, value: unknown): void {
    if (kind === "artifacts") {
      this.artifactRevision += 1;
      return;
    }
    if (kind !== "messages" && kind !== "tasks") return;
    const conversationId = (value as { conversationId?: unknown } | null | undefined)
      ?.conversationId;
    if (typeof conversationId === "string") {
      this.previewRevisions.set(conversationId, (this.previewRevisions.get(conversationId) ?? 0) + 1);
    } else {
      this.previewStructureRevision += 1;
    }
  }

  /** Drop one row outright, as when a reader takes a verdict back. */
  remove(kind: string, id: string, details?: Record<string, unknown>): boolean {
    if (!allowedKinds.has(kind)) throw new Error("Invalid product record kind");
    return this.transaction(() => {
      const existing =
        kind === "messages" || kind === "tasks" || kind === "artifacts"
          ? this.get<{ conversationId?: string }>(kind, id)
          : undefined;
      const result = this.db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(kind, id);
      if (!result.changes) return false;
      if (existing) this.notePreviewChange(kind, existing);
      else if (kind === "conversations" || kind === "messages" || kind === "tasks" || kind === "artifacts")
        this.previewStructureRevision += 1;
      if (kind === "messages") this.removeMessageFromSearch(id);
      this.recordEvent(`${kind}.removed`, id, { id, ...details }, kind);
      return true;
    });
  }

  /** Mark a conversation unread when a message arrives past its read boundary. */
  private noteArrival(message: Message): void {
    if (
      message.role !== "assistant" ||
      // Taking a reply out of the transcript is not an arrival.
      message.removedAt !== undefined ||
      !message.conversationId ||
      !hasReplyContent(message.blocks, message.silent)
    )
      return;
    if (
      !message.final &&
      this.get<Task>("tasks", message.taskId ?? "")?.routine &&
      !hasReplyContent(message.blocks.filter((block) => block.kind !== "text"))
    )
      return;
    const read = this.readState(message.conversationId);
    if (read.unread) return;
    this.put("readState", { ...read, unread: true, updatedAt: Date.now() }, "readState.changed");
  }

  recordEvent(type: string, entityId: string, data: unknown, recordKind?: string): ProductEvent {
    return this.transaction(() => {
      const now = Date.now();
      const result = this.db
        .prepare("INSERT INTO events(type,entity_id,data,created_at,record_kind) VALUES(?,?,?,?,?)")
        .run(
          type,
          entityId,
          JSON.stringify(recordKind ? { id: entityId } : data),
          now,
          recordKind ?? null,
        );
      const event: ProductEvent = {
        cursor: Number(result.lastInsertRowid),
        type,
        entityId,
        data,
        createdAt: now,
      };
      this.transactionEvents?.push(event);
      // Bound the replay journal as it grows, never on startup or with a polling timer.
      if (event.cursor % 512 === 0) this.pruneEvents();
      return event;
    });
  }

  acceptEngineFrame(identity: string): boolean {
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO engine_receipts(identity,received_at) VALUES(?,?)")
        .run(identity, Date.now()).changes > 0
    );
  }

  retainUnassociatedFrame(
    identity: string,
    runId: string,
    generation: number,
    frame: unknown,
  ): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO pending_engine_frames(identity,run_id,generation,frame,received_at)
      VALUES(?,?,?,?,?)`)
      .run(identity, runId, generation, JSON.stringify(frame), Date.now());
  }

  pendingFrames<T>(runId: string): { identity: string; generation: number; frame: T }[] {
    return this.db
      .prepare(`SELECT identity,generation,frame FROM pending_engine_frames
      WHERE run_id=? AND associated=0 ORDER BY received_at,rowid`)
      .all(runId)
      .map((row) => ({
        identity: String(row.identity),
        generation: Number(row.generation),
        frame: JSON.parse(String(row.frame)) as T,
      }));
  }

  associatePendingFrame(identity: string): void {
    this.db.prepare("UPDATE pending_engine_frames SET associated=1 WHERE identity=?").run(identity);
  }

  eventsAfter(cursor: number, limit = 500): ProductEvent[] {
    const result: ProductEvent[] = [];
    let bytes = 0;
    // Replay needs the newest state of each changed record, not every streamed
    // snapshot. Bound each read by bytes too, so long replies cannot fill memory.
    const rows = this.db
      .prepare(`SELECT e.cursor,e.type,e.entity_id,coalesce(r.data,e.data) AS data,e.created_at
        FROM events e LEFT JOIN records r ON r.kind=e.record_kind AND r.id=e.entity_id
        WHERE e.cursor>? AND (e.record_kind IS NULL OR (r.id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM events newer WHERE newer.record_kind=e.record_kind
            AND newer.entity_id=e.entity_id AND newer.cursor>e.cursor
        ))) ORDER BY e.cursor LIMIT ?`)
      .iterate(cursor, limit);
    for (const row of rows) {
      const size = Buffer.byteLength(String(row.data));
      if (result.length && bytes + size > 512 * 1024) break;
      result.push({
        cursor: Number(row.cursor),
        type: String(row.type),
        entityId: String(row.entity_id),
        data: JSON.parse(String(row.data)),
        createdAt: Number(row.created_at),
      });
      bytes += size;
    }
    return result;
  }

  cursor(): number {
    return Number(
      this.db.prepare("SELECT seq AS value FROM sqlite_sequence WHERE name='events'").get()
        ?.value ?? 0,
    );
  }

  eventFloor(): number {
    return Number(
      this.db.prepare("SELECT pruned_through FROM event_journal_state WHERE id=1").get()!
        .pruned_through,
    );
  }

  /** Only the disposable SSE journal is trimmed; records own conversations and results. */
  pruneEvents(options: Partial<typeof eventRetention> & { now?: number } = {}): {
    removed: number;
    floor: number;
  } {
    const { maxAgeMs, maxEntries, maxBytes } = { ...eventRetention, ...options };
    const now = options.now ?? Date.now();
    return this.transaction(() => {
      const age = Number(
        this.db
          .prepare("SELECT coalesce(max(cursor),0) AS value FROM events WHERE created_at<?")
          .get(now - maxAgeMs)!.value,
      );
      const count = Number(
        this.db
          .prepare("SELECT cursor AS value FROM events ORDER BY cursor DESC LIMIT 1 OFFSET ?")
          .get(maxEntries)?.value ?? 0,
      );
      const first = Math.max(age, count);
      const bytes = Number(
        this.db
          .prepare(`SELECT coalesce(max(cursor),0) AS value FROM (
        SELECT cursor,sum(length(CAST(data AS BLOB))+length(type)+length(entity_id)+64)
          OVER (ORDER BY cursor DESC) AS size FROM events WHERE cursor>?
      ) WHERE size>?`)
          .get(first, maxBytes)!.value,
      );
      const floor = Math.max(this.eventFloor(), first, bytes);
      const removed = Number(
        this.db.prepare("DELETE FROM events WHERE cursor<=?").run(floor).changes,
      );
      this.db.prepare("UPDATE event_journal_state SET pruned_through=? WHERE id=1").run(floor);
      return { removed, floor };
    });
  }

  /** Explicit maintenance for older full snapshots, after a verified operator backup. */
  compactEventSnapshots(): number {
    return this.transaction(() =>
      Number(
        this.db
          .prepare(`UPDATE events SET
      record_kind=CASE WHEN type IN ('messages.delivered') THEN 'messages'
        WHEN type='migration.changed' THEN 'settings' ELSE substr(type,1,length(type)-8) END,
      data=json_object('id',entity_id)
      WHERE record_kind IS NULL AND type NOT IN ('voiceCredentials.changed','voiceDictation.changed','voiceCallConfig.changed') AND EXISTS (
        SELECT 1 FROM records r WHERE r.id=events.entity_id AND r.kind=
          CASE WHEN type IN ('messages.delivered') THEN 'messages'
            WHEN type='migration.changed' THEN 'settings' ELSE substr(type,1,length(type)-8) END
      ) AND (type LIKE '%.changed' OR type='messages.delivered')`)
          .run().changes,
      ),
    );
  }

  createBot(input: Pick<Bot, "name"> & Partial<Omit<Bot, "createdAt">>): Bot {
    if (!input.name.trim() || input.name.length > 80)
      throw new Error("A Bot name must contain 1–80 characters");
    const id = input.id ?? randomUUID();
    const spaceId = input.spaceId ?? DEFAULT_SPACE_ID;
    if (!this.listSpaces().some((space) => space.id === spaceId)) throw new Error("Unknown space");
    const agentId = input.agentId ?? `bot-${id.replaceAll("-", "")}`;
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(agentId)) throw new Error("Invalid agent identifier");
    if (
      this.db
        .prepare(
          "SELECT id FROM records WHERE kind='bots' AND json_extract(data,'$.agentId')=? AND id != ?",
        )
        .get(agentId, id)
    ) {
      throw new Error("This engine agent already belongs to another Bot");
    }
    const order = this.list<Bot>("bots")
      .filter((bot) => (bot.spaceId ?? DEFAULT_SPACE_ID) === spaceId)
      .map((bot) => bot.position ?? 0);
    return this.put("bots", {
      id,
      spaceId,
      agentId,
      name: input.name.trim(),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.personaId !== undefined ? { personaId: input.personaId } : {}),
      description: input.description ?? "",
      identity: input.identity ?? "",
      color: input.color ?? "teal",
      createdAt: Date.now(),
      // Absent fields stay absent for records written before avatars and sections existed.
      ...(input.avatarSet !== undefined ? { avatarSet: input.avatarSet } : {}),
      pinned: input.pinned ?? false,
      position: input.position ?? (order.length ? Math.max(...order) + 1 : 0),
      ...(input.sectionId !== undefined ? { sectionId: input.sectionId } : {}),
      ...(input.spawnKey !== undefined ? { spawnKey: input.spawnKey } : {}),
      notifyOnFinish: input.notifyOnFinish ?? true,
    });
  }

  /** Metadata a user can change from the panorama and the sidebar. */
  updateBot(
    id: string,
    patch: {
      name?: string;
      description?: string;
      identity?: string;
      color?: string;
      avatarSet?: string | null;
      pinned?: boolean;
      sectionId?: string | null;
      spaceId?: string;
      archivedAt?: number | null;
      notifyOnFinish?: boolean;
      autoSpeak?: boolean;
      voiceId?: string | null;
    },
  ): Bot {
    const bot = this.get<Bot>("bots", id);
    if (!bot) throw new Error("Unknown Bot");
    if (patch.name !== undefined && (!patch.name.trim() || patch.name.length > 80)) {
      throw new Error("A Bot name must contain 1–80 characters");
    }
    if (patch.spaceId !== undefined) {
      if (!this.listSpaces().some((space) => space.id === patch.spaceId))
        throw new Error("分组不存在");
    }
    if (patch.sectionId) {
      const section = this.get<BotSection>("botSections", patch.sectionId);
      if (!section || (section.spaceId ?? DEFAULT_SPACE_ID) !== this.spaceIdForBot(id))
        throw new Error("Unknown Bot section");
    }
    const { avatarSet, sectionId, spaceId, ...rest } = patch;
    const previousSpace = bot.spaceId ?? DEFAULT_SPACE_ID;
    const update = () =>
      this.put("bots", {
        ...bot,
        ...(rest.name !== undefined ? { name: rest.name.trim() } : {}),
        ...(rest.description !== undefined ? { description: rest.description } : {}),
        ...(rest.voiceId !== undefined ? { voiceId: rest.voiceId ?? undefined } : {}),
        ...(rest.identity !== undefined ? { identity: rest.identity } : {}),
        ...(rest.color !== undefined ? { color: rest.color } : {}),
        ...(rest.pinned !== undefined ? { pinned: rest.pinned } : {}),
        ...(rest.notifyOnFinish !== undefined ? { notifyOnFinish: rest.notifyOnFinish } : {}),
        ...(rest.autoSpeak !== undefined ? { autoSpeak: rest.autoSpeak } : {}),
        ...(rest.archivedAt !== undefined ? { archivedAt: rest.archivedAt ?? undefined } : {}),
        // An explicit null clears the value; undefined leaves the record untouched.
        ...(avatarSet === null
          ? { avatarSet: undefined }
          : avatarSet === undefined
            ? {}
            : { avatarSet }),
        ...(sectionId === null
          ? { sectionId: undefined }
          : sectionId === undefined
            ? {}
            : { sectionId }),
        // Sections belong to one group, so moving a Bot to another group drops its old section.
        ...(spaceId !== undefined ? { spaceId, sectionId: undefined } : {}),
      });
    if (spaceId === undefined || spaceId === previousSpace) return update();
    // A Bot's private chats travel with it so its history stays inside its new group.
    return this.transaction(() => {
      const saved = update();
      for (const conversation of this.list<Conversation>("conversations", -1)) {
        if (
          conversation.kind !== "private" ||
          !(conversation.botIds ?? []).includes(id) ||
          (conversation.spaceId ?? DEFAULT_SPACE_ID) !== previousSpace
        ) {
          continue;
        }
        this.put("conversations", { ...conversation, spaceId });
      }
      return saved;
    });
  }

  /** 1.0 destroyBot semantics: purge owned history, keep child Bots and unrelated members. */
  purgeBotData(botId: string): { records: number; events: number } {
    const bot = this.get<Bot>("bots", botId);
    if (!bot) return { records: 0, events: 0 };
    const rows = this.db
      .prepare("SELECT kind,id,data FROM records")
      .all()
      .map((row) => ({
        kind: String(row.kind),
        id: String(row.id),
        data: JSON.parse(String(row.data)) as Record<string, any>,
      }));
    const chats = new Set(
      rows
        .filter(
          (row) =>
            row.kind === "conversations" &&
            row.data.kind === "private" &&
            row.data.botIds?.includes(botId),
        )
        .map((row) => row.id),
    );
    const tasks = new Set(
      rows.filter((row) => row.kind === "tasks" && row.data.botId === botId).map((row) => row.id),
    );
    const runs = new Set(
      rows.filter((row) => row.kind === "runs" && tasks.has(row.data.taskId)).map((row) => row.id),
    );
    const routines = new Set(
      rows
        .filter((row) => row.kind === "routines" && row.data.botId === botId)
        .map((row) => row.id),
    );
    const selected = rows.filter((row) =>
      row.kind === "bots"
        ? row.id === botId
        : row.kind === "conversations"
          ? chats.has(row.id)
          : row.data.botId === botId ||
            tasks.has(row.data.taskId) ||
            runs.has(row.data.runId) ||
            routines.has(row.data.routineId) ||
            chats.has(row.data.conversationId) ||
            (row.kind === "contextShares" &&
              (chats.has(row.data.sourceConversationId) ||
                chats.has(row.data.destinationConversationId))) ||
            (row.kind === "settings" &&
              [`bot-removal:${botId}`, `exclusive-capability-audit:${botId}`].includes(row.id)),
    );
    return this.transaction(() => {
      this.db.exec("PRAGMA secure_delete=ON");
      for (const chat of rows.filter(
        (row) =>
          row.kind === "conversations" &&
          row.data.kind === "group" &&
          row.data.botIds?.includes(botId),
      ))
        this.put("conversations", {
          ...chat.data,
          id: chat.id,
          botIds: chat.data.botIds.filter((id: string) => id !== botId),
        });
      let events = 0;
      for (const row of selected) {
        this.db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(row.kind, row.id);
        if (row.kind === "messages") this.removeMessageFromSearch(row.id);
        events += Number(
          this.db.prepare("DELETE FROM events WHERE entity_id=?").run(row.id).changes,
        );
      }
      this.previewStructureRevision += 1;
      for (const chat of chats) {
        this.db.prepare("DELETE FROM search_messages WHERE conversation_id=?").run(chat);
        this.db.prepare("DELETE FROM search_files WHERE conversation_id=?").run(chat);
      }
      for (const id of runs)
        this.db.prepare("DELETE FROM pending_engine_frames WHERE run_id=?").run(id);
      this.recordEvent("bots.removed", botId, { id: botId });
      return { records: selected.length, events };
    });
  }

  /**
   * Destroy one conversation outright: its transcript, the tasks and runs it owns, and every
   * per-conversation record (reads, feedback, interactions, shares) leave the database with
   * it. Nothing is left behind for a list to restore.
   */
  deleteConversation(id: string): boolean {
    const target = this.get<Conversation>("conversations", id);
    if (target?.goalId) throw new Error("项目群会话不可删除");
    const rows = this.db
      .prepare("SELECT kind,id,data FROM records")
      .all()
      .map((row) => ({
        kind: String(row.kind),
        id: String(row.id),
        data: JSON.parse(String(row.data)) as Record<string, any>,
      }));
    if (!rows.some((row) => row.kind === "conversations" && row.id === id)) return false;
    const tasks = new Set(
      rows
        .filter((row) => row.kind === "tasks" && row.data.conversationId === id)
        .map((row) => row.id),
    );
    const runs = new Set(
      rows.filter((row) => row.kind === "runs" && tasks.has(row.data.taskId)).map((row) => row.id),
    );
    const selected = rows.filter(
      (row) =>
        (row.kind === "conversations" && row.id === id) ||
        row.data.conversationId === id ||
        row.data.sourceConversationId === id ||
        row.data.destinationConversationId === id ||
        tasks.has(row.data.taskId) ||
        runs.has(row.data.runId),
    );
    return this.transaction(() => {
      this.db.exec("PRAGMA secure_delete=ON");
      for (const row of selected) {
        this.db.prepare("DELETE FROM records WHERE kind=? AND id=?").run(row.kind, row.id);
        if (row.kind === "messages") this.removeMessageFromSearch(row.id);
        this.db.prepare("DELETE FROM events WHERE entity_id=?").run(row.id);
      }
      this.previewStructureRevision += 1;
      this.db.prepare("DELETE FROM search_messages WHERE conversation_id=?").run(id);
      this.db.prepare("DELETE FROM search_files WHERE conversation_id=?").run(id);
      for (const runId of runs)
        this.db.prepare("DELETE FROM pending_engine_frames WHERE run_id=?").run(runId);
      this.recordEvent("conversations.removed", id, { id }, "conversations");
      return true;
    });
  }

  /** Applies one explicit order; positions follow the array, unknown ids are rejected. */
  reorderBots(ids: string[], spaceId?: string): Bot[] {
    const unique = [...new Set(ids)];
    if (unique.length !== ids.length) throw new Error("An order cannot repeat a Bot");
    const known = new Set(
      this.list<Bot>("bots")
        .filter((bot) => spaceId === undefined || (bot.spaceId ?? DEFAULT_SPACE_ID) === spaceId)
        .map((bot) => bot.id),
    );
    for (const id of unique) if (!known.has(id)) throw new Error("Unknown Bot in order");
    return this.transaction(() =>
      unique.map((id, position) => this.put("bots", { ...this.get<Bot>("bots", id)!, position })),
    );
  }

  createBotSection(name: string): BotSection {
    return this.createSpaceBotSection(DEFAULT_SPACE_ID, name);
  }

  createSpaceBotSection(spaceId: string, name: string): BotSection {
    if (!this.listSpaces().some((space) => space.id === spaceId)) throw new Error("Unknown space");
    if (!name.trim() || name.length > 40)
      throw new Error("A section name must contain 1–40 characters");
    const existing = this.list<BotSection>("botSections").filter(
      (section) => (section.spaceId ?? DEFAULT_SPACE_ID) === spaceId,
    );
    if (existing.some((section) => section.name === name.trim()))
      throw new Error("This section already exists");
    return this.put("botSections", {
      id: randomUUID(),
      name: name.trim(),
      position: existing.length ? Math.max(...existing.map((s) => s.position)) + 1 : 0,
      createdAt: Date.now(),
      spaceId,
    });
  }

  updateBotSection(id: string, patch: { name?: string; position?: number }): BotSection {
    const section = this.get<BotSection>("botSections", id);
    if (!section) throw new Error("Unknown Bot section");
    if (patch.name !== undefined && (!patch.name.trim() || patch.name.length > 40)) {
      throw new Error("A section name must contain 1–40 characters");
    }
    return this.put("botSections", {
      ...section,
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.position !== undefined ? { position: patch.position } : {}),
    });
  }

  /** Deleting a section never deletes Bots; they return to the unsectioned list. */
  deleteBotSection(id: string): void {
    const section = this.get<BotSection>("botSections", id);
    if (!section) throw new Error("Unknown Bot section");
    this.transaction(() => {
      for (const bot of this.list<Bot>("bots").filter((entry) => entry.sectionId === id)) {
        this.put("bots", { ...bot, sectionId: undefined });
      }
      for (const group of this.list<Conversation>("conversations").filter(
        (entry) => entry.sectionId === id,
      )) {
        this.put("conversations", { ...group, sectionId: undefined });
      }
      // The section record itself is archived rather than dropped, so a mistaken
      // removal can be undone from the journal.
      this.put("botSections", { ...section, name: `${section.name}（已移除）`, position: -1 });
    });
  }

  /**
   * `id` is an idempotency key when the caller supplies one: a retried creation with
   * the same key reuses the existing conversation instead of opening another session.
   */
  createConversation(
    kind: Conversation["kind"],
    botIds: string[],
    title: string,
    id?: string,
  ): Conversation {
    if (kind !== "private" && kind !== "group") throw new Error("Invalid conversation kind");
    const unique = [...new Set(botIds)];
    if (unique.length === 0 || (kind === "private" && unique.length !== 1))
      throw new Error("Invalid conversation members");
    const spaces = new Set(unique.map((botId) => this.spaceIdForBot(botId)));
    if (spaces.size !== 1) throw new Error("Conversation members must belong to one space");
    const spaceId = [...spaces][0]!;
    if (id) {
      const existing = this.get<Conversation>("conversations", id);
      if (existing) {
        if (existing.kind !== kind || JSON.stringify(existing.botIds) !== JSON.stringify(unique)) {
          throw new Error("Conversation identity conflicts with existing members");
        }
        return existing;
      }
    }
    return this.put("conversations", {
      ...(id ? { id } : { id: randomUUID() }),
      spaceId,
      kind,
      botIds: unique,
      title: title.slice(0, 160),
      createdAt: Date.now(),
    });
  }

  privateConversation(botId: string): Conversation {
    const privateOnes = this.list<Conversation>("conversations", -1).filter(
      (conversation) =>
        conversation.kind === "private" &&
        conversation.botIds[0] === botId &&
        conversation.helperFor === undefined &&
        conversation.backgroundTaskFor === undefined &&
        conversation.routineFor === undefined &&
        conversation.feedbackTicketFor === undefined &&
        conversation.upvoteFor === undefined &&
        conversation.designReviewFor === undefined,
    );
    // The home thread is marked; older records without the mark adopt their oldest
    // private conversation. Picking by id alone would hand back a task session,
    // because two conversations created in the same millisecond sort by id.
    const marked = privateOnes.find((conversation) => conversation.main === true);
    if (marked) return marked;
    const existing = privateOnes[0];
    if (existing)
      return this.put("conversations", { ...existing, main: true }, "conversations.main");
    const bot = this.get<Bot>("bots", botId);
    if (!bot) throw new Error("Unknown Bot");
    const created = this.createConversation("private", [botId], bot.name);
    return this.put("conversations", { ...created, main: true }, "conversations.main");
  }

  engineSessionKey(
    conversationId: string,
    botId: string,
    options: { allowArchived?: boolean } = {},
  ): string {
    const conversation = this.get<Conversation>("conversations", conversationId);
    const bot = this.get<Bot>("bots", botId);
    if (!conversation?.botIds.includes(botId) || !bot)
      throw new Error("Bot is not a conversation member");
    if (bot.archivedAt !== undefined && !options.allowArchived)
      throw new Error("请先恢复已归档的 Bot");
    if (conversation.kind === "group" && conversation.sharedGroupId) {
      const group = this.get<SharedGroup>("sharedGroups", conversation.sharedGroupId);
      if (!group) throw new Error("Unknown shared group");
      const epoch = group.contextEpoch ?? 0;
      return sharedSessionKey(bot.agentId, group.id, botId, epoch);
    }
    return conversation.kind === "group"
      ? `agent:${bot.agentId}:livingbot:group:${conversation.id}`
      : `agent:${bot.agentId}:explicit:livingbot-${conversation.id}`;
  }

  /** The engine agent that owns this conversation-member's native session. */
  engineAgentId(conversationId: string, botId: string): string {
    const conversation = this.get<Conversation>("conversations", conversationId);
    const bot = this.get<Bot>("bots", botId);
    if (!conversation?.botIds.includes(botId) || !bot)
      throw new Error("Bot is not a conversation member");
    // Shared groups run the Bot's own agent, so every conversation kind maps to bot.agentId.
    return bot.agentId;
  }

  messages(
    conversationId: string,
    context: TranscriptContext = this.transcriptContext(),
  ): Message[] {
    const records = this.find<Message>("messages", "conversationId", conversationId);
    const inputs = new Set(
      records.filter((message) => message.role === "user").map((message) => message.id),
    );
    return this.shapeMessages(records, inputs, context);
  }

  /**
   * Visible messages of the given tasks, grouped by conversation. Reads only the rows
   * carrying one of these task ids through their index, instead of loading whole
   * conversations to throw most of their history away again.
   */
  messagesForTasks(taskIds: readonly string[]): Map<string, Message[]> {
    const shaped = new Map<string, Message[]>();
    const ids = [...new Set(taskIds)];
    if (ids.length === 0) return shaped;
    const context = this.transcriptContext();
    const rows: Message[] = [];
    // Stay well below SQLite's bound-parameter limit while keeping one query per chunk.
    for (let start = 0; start < ids.length; start += 400) {
      const chunk = ids.slice(start, start + 400);
      const records = this.db
        .prepare(
          `SELECT data FROM records WHERE kind='messages'
           AND json_extract(data,'$.taskId') IN (${chunk.map(() => "?").join(",")})
           ORDER BY created_at, id`,
        )
        .all(...chunk)
        .map((row) => JSON.parse(String(row.data)) as Message);
      rows.push(...records);
    }
    const byConversation = new Map<string, Message[]>();
    for (const message of rows) {
      const list = byConversation.get(message.conversationId);
      if (list) list.push(message);
      else byConversation.set(message.conversationId, [message]);
    }
    for (const [conversationId, records] of byConversation) {
      const inputs = new Set(
        records.filter((message) => message.role === "user").map((message) => message.id),
      );
      // A cut reply's user message may belong to an earlier task of the same conversation.
      for (const message of records) {
        for (const cut of message.interruptions ?? []) {
          const referenced = this.get<Message>("messages", cut.afterMessageId);
          if (referenced?.conversationId === conversationId && referenced.role === "user") {
            inputs.add(referenced.id);
          }
        }
      }
      shaped.set(conversationId, this.shapeMessages(records, inputs, context));
    }
    return shaped;
  }

  /**
   * A `seq`-ordered slice of one conversation's visible messages. Shared-group messages carry
   * a stable `seq`; the SQL range narrows the rows through the expression index before the
   * usual transcript filters run.
   */
  messagesBySeq(
    conversationId: string,
    range: { afterSeq?: number; beforeSeq?: number; limit?: number; newestFirst?: boolean },
    context: TranscriptContext = this.transcriptContext(),
  ): Message[] {
    const clauses = ["kind='messages'", "json_extract(data,'$.conversationId')=?"];
    const params: (string | number)[] = [conversationId];
    const clearedAt = this.get<Conversation>("conversations", conversationId)?.clearedAt;
    if (clearedAt !== undefined) {
      clauses.push("CAST(json_extract(data,'$.createdAt') AS INTEGER) > ?");
      params.push(clearedAt);
    }
    if (range.afterSeq !== undefined) {
      clauses.push("CAST(json_extract(data,'$.seq') AS INTEGER) > ?");
      params.push(range.afterSeq);
    }
    if (range.beforeSeq !== undefined) {
      clauses.push("CAST(json_extract(data,'$.seq') AS INTEGER) < ?");
      params.push(range.beforeSeq);
    }
    const order = range.newestFirst ? "DESC" : "ASC";
    const limit = range.limit === undefined ? -1 : Math.max(1, Math.trunc(range.limit));
    const rows = this.db
      .prepare(
        `SELECT data FROM records WHERE ${clauses.join(" AND ")}
         ORDER BY CAST(json_extract(data,'$.seq') AS INTEGER) ${order}, id ${order} LIMIT ?`,
      )
      .all(...params, limit);
    const records = rows.map((row) => JSON.parse(String(row.data)) as Message);
    const inputRows = this.db
      .prepare(
        `SELECT json_extract(data,'$.id') AS id FROM records
         WHERE kind='messages' AND json_extract(data,'$.conversationId')=?
           AND json_extract(data,'$.role')='user'`,
      )
      .all(conversationId);
    const inputs = new Set(inputRows.map((row) => String(row.id)));
    // Rows already arrive in `seq` order; the transcript filters must not re-sort them.
    return this.shapeMessages(records, inputs, context, true);
  }

  /** Raw message rows of one conversation that still have no stable `seq`. */
  messagesMissingSeq(conversationId: string): Message[] {
    return this.db
      .prepare(
        `SELECT data FROM records WHERE kind='messages'
           AND json_extract(data,'$.conversationId')=?
           AND json_extract(data,'$.seq') IS NULL
         ORDER BY created_at, id`,
      )
      .all(conversationId)
      .map((row) => JSON.parse(String(row.data)) as Message);
  }

  /** Highest stable `seq` stored on any message of the conversation, if any. */
  maxMessageSeq(conversationId: string): number | undefined {
    const row = this.db
      .prepare(
        `SELECT MAX(CAST(json_extract(data,'$.seq') AS INTEGER)) AS seq FROM records
         WHERE kind='messages' AND json_extract(data,'$.conversationId')=?
           AND json_extract(data,'$.seq') IS NOT NULL`,
      )
      .get(conversationId) as { seq?: number | null } | undefined;
    if (!row || row.seq === null || row.seq === undefined) return undefined;
    const seq = Number(row.seq);
    return Number.isFinite(seq) ? seq : undefined;
  }

  /**
   * Advance a shared group's sequence watermark without emitting an event. Called for every
   * group message, so it must not show up in the live event stream as a group update.
   */
  setGroupMessageSeq(groupId: string, seq: number): void {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE records SET data=json_set(data,'$.messageSeq',?), updated_at=?
         WHERE kind='sharedGroups' AND id=?
           AND (json_extract(data,'$.messageSeq') IS NULL
             OR CAST(json_extract(data,'$.messageSeq') AS INTEGER) < ?)`,
      )
      .run(seq, now, groupId, seq);
  }

  /**
   * Stamp stable sequence numbers onto shared-group messages. Written directly so backfilling
   * old transcripts does not replay arrival events. Returns the number of rows stamped.
   */
  assignMessageSeq(conversationId: string, assignments: { id: string; seq: number }[]): number {
    if (!assignments.length) return 0;
    return this.transaction(() => {
      const statement = this.db.prepare(
        `UPDATE records SET data=json_set(data,'$.seq',?), updated_at=?
         WHERE kind='messages' AND id=? AND json_extract(data,'$.conversationId')=?
           AND json_extract(data,'$.seq') IS NULL`,
      );
      let changed = 0;
      const now = Date.now();
      for (const assignment of assignments) {
        changed += Number(
          statement.run(assignment.seq, now, assignment.id, conversationId).changes,
        );
      }
      if (changed) this.previewRevisions.set(conversationId, (this.previewRevisions.get(conversationId) ?? 0) + 1);
      return changed;
    });
  }

  private shapeMessages(
    records: Message[],
    inputs: Set<string>,
    context: TranscriptContext,
    ordered = false,
  ): Message[] {
    const shaped = deliveredMessages(records, context.artifacts)
      // A reply keeps saying what produced it, so a routine's answer is never read as a
      // turn's reply — including messages stored before the marker was written.
      .map((message) => {
        const task = message.taskId ? context.task(message.taskId) : undefined;
        const turnSeq = message.turnSeq ?? task?.turnSeq;
        if (turnSeq === message.turnSeq && !(message.routine === undefined && task?.routine)) return message;
        return {
          ...message,
          ...(message.routine === undefined && task?.routine ? { routine: true } : {}),
          ...(turnSeq !== undefined ? { turnSeq } : {}),
        };
      })
      // A retried turn's replies stay stored as evidence but no longer belong to the
      // transcript the reader sees.
      .filter((message) => message.removedAt === undefined)
      .flatMap((message) =>
        interruptedReplyParts(
          message.interruptions
            ? {
                ...message,
                interruptions: message.interruptions?.filter((cut) =>
                  inputs.has(cut.afterMessageId),
                ),
              }
            : message,
        ),
      )
      .filter((message) => !isQuietAssistantMessage(message));
    return ordered
      ? shaped
      : sortTranscriptRows(shaped);
  }

  /**
   * The rows a transcript filter needs, read once for a pass over many conversations.
   * Filtering one conversation per call re-read every artifact and task for each of them.
   */
  private transcriptContext(): TranscriptContext {
    const artifacts = this.list<Artifact>("artifacts", -1);
    const tasks = new Map<string, Task | undefined>();
    return {
      artifacts,
      task: (id) => {
        if (!tasks.has(id)) tasks.set(id, this.get<Task>("tasks", id));
        return tasks.get(id);
      },
    };
  }

  /** Messages still in view: a cleared conversation starts empty without losing history. */
  visibleMessages(
    conversationId: string,
    context: TranscriptContext = this.transcriptContext(),
  ): Message[] {
    const clearedAt = this.get<Conversation>("conversations", conversationId)?.clearedAt;
    const history = this.messages(conversationId, context);
    return clearedAt === undefined
      ? history
      : history.filter((message) => message.createdAt > clearedAt);
  }

  /** Hide the current transcript from view; the rows stay for a later recovery. */
  clearConversation(conversationId: string): Conversation {
    const conversation = this.get<Conversation>("conversations", conversationId);
    if (!conversation) throw new Error("Unknown conversation");
    if (conversation.goalId) throw new Error("项目群会话不可清空");
    return this.put(
      "conversations",
      { ...conversation, clearedAt: Date.now() },
      "conversations.cleared",
    );
  }

  attachment(id: string, botId: string, conversationId: string): Artifact {
    this.engineSessionKey(conversationId, botId);
    const conversation = this.get<Conversation>("conversations", conversationId)!;
    const file = this.get<Artifact>("artifacts", id);
    if (
      !file ||
      file.origin !== "attachment" ||
      file.conversationId !== conversationId ||
      (file.botId !== botId &&
        (conversation.kind !== "group" || !conversation.botIds.includes(file.botId)))
    ) {
      throw new Error("File does not belong to this Bot conversation");
    }
    return file;
  }

  beginGroup(input: GroupInput): { task: Task; submission: SubmissionRecord }[] {
    return this.transaction(() => {
      const conversation = this.get<Conversation>("conversations", input.conversationId);
      if (
        conversation?.kind !== "group" ||
        conversation.archivedAt !== undefined ||
        !input.botIds.length ||
        input.botIds.length > 32 ||
        new Set(input.botIds).size !== input.botIds.length ||
        input.botIds.some((id) => !conversation.botIds.includes(id))
      )
        throw new Error("Invalid group recipients");
      const normalized = {
        id: `group-input:${input.submissionId}`,
        conversationId: input.conversationId,
        botIds: [...input.botIds].sort(),
        message: input.message,
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
        ...(input.replyQuote ? { replyQuote: input.replyQuote } : {}),
        attachmentIds: input.attachmentIds ?? [],
        ...(input.contextSourceIds?.length ? { contextSourceIds: input.contextSourceIds } : {}),
        ...(input.contextSources?.length ? { contextSources: input.contextSources } : {}),
        ...(input.botMentions?.length ? { botMentions: input.botMentions } : {}),
        ...(input.mentionRefs?.length ? { mentionRefs: input.mentionRefs } : {}),
        ...(input.queueMode === "steer" ? { queueMode: input.queueMode } : {}),
      };
      const previous = this.get<typeof normalized>("settings", normalized.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(normalized))
        throw new Error("Group input identity conflicts with existing content");
      this.takeQueuedMessage(input.submissionId, {
        conversationId: input.conversationId,
        message: input.message,
        botIds: input.botIds,
      });
      if (!previous) this.put("settings", normalized, "group-input.recorded");
      // One group message is one turn: every recipient's answer belongs to it.
      const turnSeq = this.nextTurnSeq(input.conversationId);
      return normalized.botIds.map((botId) =>
        this.beginSubmission({
          submissionId: `group:${createHash("sha256")
            .update(JSON.stringify([input.submissionId, botId]))
            .digest("hex")}`,
          conversationId: input.conversationId,
          botId,
          message: input.message,
          replyToMessageId: input.replyToMessageId,
          replyQuote: input.replyQuote,
          attachmentIds: input.attachmentIds,
          contextSourceIds: input.contextSourceIds,
          contextSources: input.contextSources,
          botMentions: input.botMentions,
          mentionRefs: input.mentionRefs,
          groupSubmissionId: input.submissionId,
          queueMode: input.queueMode,
          turnSeq,
        }),
      );
    });
  }

  /**
   * A group message that names nobody: it stays in the room as chat and wakes no Bot.
   * The id and nonce match the regular group input, so a resend is the same row.
   */
  recordGroupOnly(
    input: Pick<
      GroupInput,
      | "submissionId"
      | "conversationId"
      | "message"
      | "replyToMessageId"
      | "replyQuote"
      | "contextSources"
      | "botMentions"
      | "mentionRefs"
    >,
  ): Message {
    return this.transaction(() => {
      const conversation = this.get<Conversation>("conversations", input.conversationId);
      if (conversation?.kind !== "group" || conversation.archivedAt !== undefined)
        throw new Error("Invalid group recipients");
      const id = `group-input:${input.submissionId}`;
      this.takeQueuedMessage(input.submissionId, {
        conversationId: input.conversationId,
        message: input.message,
      });
      const existing = this.get<Message>("messages", id);
      if (existing) return existing;
      const history = this.find<Message>("messages", "conversationId", input.conversationId);
      const now = Math.max(Date.now(), ...history.map((message) => message.createdAt + 1));
      return this.put<Message>("messages", {
        id,
        conversationId: input.conversationId,
        role: "user",
        blocks: [{ id: "text", kind: "text", text: input.message }],
        ...(input.contextSources?.length ? { contextSources: input.contextSources } : {}),
        ...(input.botMentions?.length ? { botMentions: input.botMentions } : {}),
        ...(input.mentionRefs?.length ? { mentionRefs: input.mentionRefs } : {}),
        clientNonce: input.submissionId,
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
        ...(input.replyQuote ? { replyQuote: input.replyQuote } : {}),
        turnSeq: this.nextTurnSeq(input.conversationId),
        final: true,
        createdAt: now,
        updatedAt: now,
      });
    });
  }

  /** The hidden conversation where a Bot wakes on letters that peer Bots wrote to it. */
  peerInboxConversation(botId: string): Conversation {
    const existing = this.list<Conversation>("conversations", -1).find(
      (conversation) =>
        conversation.kind === "private" &&
        conversation.botIds[0] === botId &&
        conversation.peerInboxFor === botId,
    );
    if (existing) return existing;
    if (!this.get<Bot>("bots", botId)) throw new Error("Unknown Bot");
    const main = this.privateConversation(botId);
    const id = `${main.id}-peers`;
    const created = this.get<Conversation>("conversations", id) ??
      this.createConversation("private", [botId], "伙伴来信", id);
    return this.put("conversations", { ...created, peerInboxFor: botId }, "conversations.main");
  }

  /**
   * Drops the waiting row a submission came from, in the same transaction that writes its
   * message. The strip and the transcript therefore change together, however long the kernel
   * takes to accept the turn afterwards.
   */
  private takeQueuedMessage(
    id: string,
    match: { conversationId: string; message: string; botId?: string; botIds?: string[] },
  ): void {
    const queued = this.get<QueuedMessage>("queuedMessages", id);
    if (!queued || queued.conversationId !== match.conversationId || queued.text !== match.message)
      return;
    if (match.botId !== undefined && queued.botId !== match.botId) return;
    if (match.botIds) {
      const waiting = [...queued.botIds].sort();
      const expected = [...match.botIds].sort();
      if (waiting.length !== expected.length || waiting.some((botId, index) => botId !== expected[index]))
        return;
    }
    this.remove("queuedMessages", id, { conversationId: match.conversationId });
  }

  beginSubmission(input: {
    submissionId: string;
    conversationId: string;
    botId: string;
    message: string;
    replyToMessageId?: string;
    replyQuote?: string;
    hiddenInput?: boolean;
    voicePlayback?: SubmissionRecord["voicePlayback"];
    reportConversationId?: string;
    backgroundTask?: Task["backgroundTask"];
    title?: string;
    parentTaskId?: string;
    fileBatchId?: string;
    attachmentIds?: string[];
    contextSourceIds?: string[];
    /** Snapshot of the picked sources' display names for the user message bubble. */
    contextSources?: ContextSourceRef[];
    /** Bots the user named with @ on this message, for the bubble's mention styling. */
    botMentions?: { id: string; name: string }[];
    /** Non-Bot references the user named with @, for the bubble's mention pills. */
    mentionRefs?: MentionRef[];
    groupSubmissionId?: string;
    originBotId?: string;
    peerLetterId?: string;
    peerReply?: "request" | "answer";
    rootRequestId?: string;
    queueMode?: "followup" | "steer";
    idleReviewId?: string;
    feedbackTicketId?: string;
    feedbackTicketRole?: "owner" | "reviewer";
    /** An up-vote tidy-up turn: which up-vote record it works on. */
    upvoteId?: string;
    /** A dashboard design review turn: which review and which side of it the Bot plays. */
    designReviewId?: string;
    designReviewRole?: "owner" | "reviewer" | "builder";
    /** Set by a group batch so every recipient answers inside the same turn. */
    turnSeq?: number;
    /** Goal-mode attribution; absent fields are derived from the conversation's `goalId`. */
    goalId?: string;
    goalTaskId?: string;
  }): { task: Task; submission: SubmissionRecord; duplicate: boolean } {
    if (
      (!input.message.trim() && !input.attachmentIds?.length && !input.contextSourceIds?.length) ||
      input.message.length > 500_000
    )
      throw new Error("Invalid message length");
    if (
      input.queueMode !== undefined &&
      input.queueMode !== "followup" &&
      input.queueMode !== "steer"
    ) {
      throw new Error("Invalid input mode");
    }
    return this.transaction(() => {
      this.takeQueuedMessage(input.submissionId, {
        conversationId: input.conversationId,
        message: input.message,
        botId: input.botId,
      });
      const existing = this.get<SubmissionRecord>("submissions", input.submissionId);
      const sessionKey = this.engineSessionKey(input.conversationId, input.botId);
      const parent = input.replyToMessageId
        ? this.get<Message>("messages", input.replyToMessageId)
        : undefined;
      if (parent && parent.conversationId !== input.conversationId)
        throw new Error("Reply belongs to another conversation");
      if (input.replyQuote && (!input.replyToMessageId || input.replyQuote.length > 2000))
        throw new Error("Invalid reply quote");
      if (input.voicePlayback) {
        const reference = this.get<Message>("messages", input.voicePlayback.messageId);
        if (
          typeof input.voicePlayback.heardText !== "string" ||
          input.voicePlayback.heardText.length > 8000 ||
          reference?.role !== "assistant" ||
          reference.conversationId !== input.conversationId
        )
          throw new Error("Invalid voice playback receipt");
      }
      if (existing) {
        if (
          existing.replyToMessageId !== input.replyToMessageId ||
          existing.replyQuote !== input.replyQuote
        )
          throw new Error("Submission identity conflicts with existing reply");
        if (JSON.stringify(existing.voicePlayback) !== JSON.stringify(input.voicePlayback))
          throw new Error("Submission voice playback conflicts");
        if (Boolean(existing.hiddenInput) !== Boolean(input.hiddenInput))
          throw new Error("Submission input visibility conflicts");
        if (existing.sessionKey !== sessionKey || existing.message !== input.message)
          throw new Error("Submission identity conflicts with existing content");
        if ((existing.queueMode ?? "followup") !== (input.queueMode ?? "followup"))
          throw new Error("Submission identity conflicts with existing input mode");
        if (
          JSON.stringify(existing.attachmentIds ?? []) !== JSON.stringify(input.attachmentIds ?? [])
        ) {
          throw new Error("Submission identity conflicts with existing files");
        }
        if (
          JSON.stringify(existing.contextSourceIds ?? []) !==
          JSON.stringify(input.contextSourceIds ?? [])
        ) {
          throw new Error("Submission identity conflicts with existing context sources");
        }
        const task = this.get<Task>("tasks", existing.taskId);
        if (!task) throw new Error("Missing submission task");
        if (
          (existing.initialReportConversationId ?? task.reportConversationId) !==
            (input.reportConversationId ?? input.conversationId) ||
          existing.groupSubmissionId !== input.groupSubmissionId ||
          existing.originBotId !== input.originBotId ||
          existing.peerLetterId !== input.peerLetterId ||
          existing.peerReply !== input.peerReply ||
          task.parentTaskId !== input.parentTaskId ||
          JSON.stringify(task.backgroundTask) !== JSON.stringify(input.backgroundTask) ||
          task.fileBatchId !== input.fileBatchId
        )
          throw new Error("Submission identity conflicts with existing routing");
        return { task, submission: existing, duplicate: true };
      }
      const reportConversationId = input.reportConversationId ?? input.conversationId;
      const reportConversation = this.get<Conversation>("conversations", reportConversationId);
      if (!reportConversation?.botIds.includes(input.botId))
        throw new Error("Invalid report destination");
      // Every run inside a project group belongs to its goal: user chatter wakes the super admin
      // as supervisor spend, executor turns attribute to their task.
      const goalId = input.goalId ?? this.get<Conversation>("conversations", input.conversationId)?.goalId;
      const goal = goalId ? this.goalForRun(goalId, input.botId, input.goalTaskId) : undefined;
      if (input.originBotId) {
        const parent = input.parentTaskId ? this.get<Task>("tasks", input.parentTaskId) : undefined;
        if (
          !parent ||
          parent.botId !== input.originBotId ||
          parent.conversationId !== input.conversationId ||
          this.get<Conversation>("conversations", input.conversationId)?.kind !== "group"
        ) {
          throw new Error("Invalid assignment origin");
        }
        this.engineSessionKey(input.conversationId, input.originBotId);
      }
      const history = this.find<Message>("messages", "conversationId", input.conversationId);
      // Leave a timestamp between consecutive inputs for each continued reply,
      // including two inputs accepted in the same millisecond.
      const now = Math.max(
        Date.now(),
        ...history.map((message) =>
          Math.max(message.createdAt + 1, (message.interruptions?.at(-1)?.createdAt ?? 0) + 2),
        ),
      );
      const turnSeq =
        input.turnSeq ??
        (input.parentTaskId
          ? this.get<Task>("tasks", input.parentTaskId)?.turnSeq
          : input.queueMode === "steer"
            ? (this.activeTurnSeq(input.conversationId, input.botId) ??
              this.nextTurnSeq(input.conversationId))
            : this.nextTurnSeq(input.conversationId));
      const task: Task = {
        id: randomUUID(),
        botId: input.botId,
        conversationId: input.conversationId,
        reportConversationId,
        title: input.title?.trim().slice(0, 100) || (input.hiddenInput
          ? input.feedbackTicketId
            ? input.feedbackTicketRole === "reviewer"
              ? "反馈复核"
              : "反馈处理"
            : input.upvoteId
              ? "点赞整理"
              : input.designReviewId
              ? input.designReviewRole === "reviewer"
                ? "设计方案评审"
                : input.designReviewRole === "builder"
                  ? "看板组件制作"
                  : "设计方案修改"
            : input.submissionId.startsWith("call-wrapup:")
            ? "通话收尾"
            : input.submissionId.startsWith("idle-review:")
                ? "空闲复盘"
                : input.submissionId.startsWith("warehouse-organize:")
                  ? "整理资料仓库"
                  : input.submissionId.startsWith("peer-letter:")
                    ? "伙伴来信"
                    : input.submissionId.startsWith("peer-answer:")
                      ? "伙伴回信"
                      : "开场引导"
          : input.message.slice(0, 100)),
        status: "queued",
        ...(turnSeq !== undefined ? { turnSeq } : {}),
        createdAt: now,
        updatedAt: now,
        ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
        ...(input.backgroundTask ? { backgroundTask: input.backgroundTask } : {}),
        ...(input.fileBatchId ? { fileBatchId: input.fileBatchId } : {}),
        ...(input.idleReviewId ? { idleReview: { reviewId: input.idleReviewId } } : {}),
        ...(input.feedbackTicketId
          ? {
              feedbackTicket: {
                ticketId: input.feedbackTicketId,
                role: input.feedbackTicketRole ?? "owner",
              },
            }
          : {}),
        ...(input.upvoteId ? { upvote: { recordId: input.upvoteId } } : {}),
        ...(input.designReviewId
          ? {
              designReview: {
                ticketId: input.designReviewId,
                role: input.designReviewRole ?? "owner",
              },
            }
          : {}),
        ...(goal ? { goal } : {}),
      };
      const submission: SubmissionRecord = {
        id: input.submissionId,
        taskId: task.id,
        sessionKey,
        message: input.message,
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
        ...(input.replyQuote ? { replyQuote: input.replyQuote } : {}),
        state: "pending",
        createdAt: now,
        initialReportConversationId: reportConversationId,
        ...(input.hiddenInput ? { hiddenInput: true } : {}),
        ...(input.voicePlayback ? { voicePlayback: input.voicePlayback } : {}),
        ...(input.queueMode ? { queueMode: input.queueMode } : {}),
        ...(input.groupSubmissionId ? { groupSubmissionId: input.groupSubmissionId } : {}),
        ...(input.originBotId ? { originBotId: input.originBotId } : {}),
        ...(input.peerLetterId ? { peerLetterId: input.peerLetterId } : {}),
        ...(input.peerReply ? { peerReply: input.peerReply } : {}),
        ...(input.rootRequestId ? { rootRequestId: input.rootRequestId } : {}),
        ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
        ...(input.contextSourceIds?.length ? { contextSourceIds: input.contextSourceIds } : {}),
      };
      this.put("tasks", task);
      this.put("submissions", submission);
      const messageId = input.groupSubmissionId
        ? `group-input:${input.groupSubmissionId}`
        : `input:${input.submissionId}`;
      if (!input.hiddenInput && !input.originBotId && !this.get("messages", messageId)) {
        const runs = this.find<Task>("tasks", "conversationId", input.conversationId)
          .filter((owner) => !["completed", "failed", "cancelled"].includes(owner.status))
          .flatMap((owner) => this.find<Run>("runs", "taskId", owner.id));
        for (const run of runs) {
          if (!["queued", "running", "waiting", "interrupted"].includes(run.state)) continue;
          const owner = this.get<Task>("tasks", run.taskId);
          if (owner?.conversationId !== input.conversationId) continue;
          const id = `engine:${run.id}`;
          const reply = this.get<Message>("messages", id) ?? {
            id,
            conversationId: owner.conversationId,
            botId: owner.botId,
            role: "assistant" as const,
            taskId: owner.id,
            runId: run.id,
            blocks: [],
            final: false,
            ...(owner.routine ? { routine: true } : {}),
            createdAt: now - 1,
            updatedAt: now,
          };
          if (reply.final) continue;
          this.put<Message>("messages", {
            ...reply,
            updatedAt: now,
            interruptions: [
              ...(reply.interruptions ?? []),
              {
                afterMessageId: messageId,
                createdAt: now,
                blocks: reply.blocks,
              },
            ],
          });
        }
      }
      if (!input.hiddenInput && !this.get("messages", messageId))
        this.put<Message>("messages", {
          id: messageId,
          conversationId: input.conversationId,
          role: input.originBotId ? "assistant" : "user",
          ...(input.originBotId ? { botId: input.originBotId } : {}),
          ...(!input.groupSubmissionId ? { taskId: task.id } : {}),
          blocks: [
            ...(input.message
              ? [
                  {
                    id: "text",
                    kind: "text" as const,
                    text: input.message,
                    ...(input.voicePlayback ? { voicePlayback: input.voicePlayback } : {}),
                  },
                ]
              : []),
            ...(input.attachmentIds ?? []).map((id) => {
              const file = this.attachment(id, input.botId, input.conversationId);
              return {
                id,
                kind: "file" as const,
                artifactId: id,
                name: file.name,
                mediaType: file.mediaType,
              };
            }),
          ],
          ...(input.originBotId
            ? {}
            : { clientNonce: input.groupSubmissionId ?? input.submissionId }),
          ...(input.contextSources?.length ? { contextSources: input.contextSources } : {}),
          ...(input.botMentions?.length ? { botMentions: input.botMentions } : {}),
          ...(input.mentionRefs?.length ? { mentionRefs: input.mentionRefs } : {}),
          ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
          ...(input.replyQuote ? { replyQuote: input.replyQuote } : {}),
          ...(turnSeq !== undefined ? { turnSeq } : {}),
          final: true,
          createdAt: now,
          updatedAt: now,
        });
      return { task, submission, duplicate: false };
    });
  }

  beginContinuation(
    taskId: string,
    submissionId: string,
    sessionId: string,
    expectedLeafEntryId: string | null,
  ): SubmissionRecord {
    return this.transaction(() => {
      const existing = this.get<SubmissionRecord>("submissions", submissionId);
      if (existing) {
        if (existing.taskId !== taskId || !existing.continuationOf)
          throw new Error("Continuation identity conflicts with existing work");
        return existing;
      }
      const task = this.get<Task>("tasks", taskId);
      if (
        !task ||
        !["interrupted", "failed"].includes(task.status) ||
        task.stopRequestedAt !== undefined ||
        task.delegation
      ) {
        throw new Error("This task cannot be continued");
      }
      for (
        let ancestor = task.parentTaskId ? this.get<Task>("tasks", task.parentTaskId) : undefined;
        ancestor;
        ancestor = ancestor.parentTaskId
          ? this.get<Task>("tasks", ancestor.parentTaskId)
          : undefined
      ) {
        if (ancestor.stopRequestedAt !== undefined) throw new Error("The parent task was stopped");
      }
      const source = this.find<SubmissionRecord>("submissions", "taskId", taskId).find(
        (input) => !input.continuationOf,
      );
      if (!source || !sessionId) throw new Error("Missing original task or native session");
      const sessionKey = this.engineSessionKey(task.conversationId, task.botId);
      if (source.sessionKey !== sessionKey) throw new Error("The task session changed");
      this.engineSessionKey(task.reportConversationId, task.botId);
      const now = Date.now();
      const submission: SubmissionRecord = {
        id: submissionId,
        taskId,
        sessionKey,
        sessionId,
        expectedLeafEntryId,
        continuationOf: source.id,
        message: task.fileBatchId
          ? `继续这项工作。\n\n原始任务：\n${source.message}`
          : "继续这项工作。",
        attachmentIds: source.attachmentIds,
        state: "pending",
        createdAt: now,
        initialReportConversationId: task.reportConversationId,
        queueMode: "followup",
      };
      this.put("submissions", submission);
      this.put("tasks", {
        ...task,
        status: "queued",
        error: undefined,
        continuationSubmissionId: submissionId,
        updatedAt: now,
      });
      this.put<Message>("messages", {
        id: `input:${submissionId}`,
        clientNonce: submissionId,
        conversationId: task.conversationId,
        taskId,
        role: "user",
        blocks: [{ id: "text", kind: "text", text: submission.message }],
        final: true,
        createdAt: now,
        updatedAt: now,
      });
      return submission;
    });
  }

  /**
   * A retry answers the newest question again: the replies that turn produced leave the
   * transcript and a fresh queued task says the same words. Only the latest turn, and only
   * while nothing is working, so no reply a reader already has behind a newer question moves.
   */
  beginTurnRetry(input: {
    conversationId: string;
    botId: string;
    messageId: string;
    submissionId: string;
  }): { submission: SubmissionRecord; task: Task; messageId: string } {
    return this.transaction(() => {
      const conversation = this.get<Conversation>("conversations", input.conversationId);
      if (conversation?.kind !== "private" || !conversation.botIds.includes(input.botId))
        throw new Error("只有 Bot 自己的会话可以重试这一轮");
      const sessionKey = this.engineSessionKey(input.conversationId, input.botId);
      const history = this.messages(input.conversationId);
      const source = history.find((message) => message.id === input.messageId);
      if (!source) throw new Error("找不到这条消息");
      // A reply carries the task that produced it, so its turn is found by that identity
      // rather than by scanning back through the transcript for the nearest question.
      const turnTask = source.taskId ? this.get<Task>("tasks", source.taskId) : undefined;
      // A routine's reply answers its schedule instead of a question, so it has no turn here.
      if (turnTask?.routine) throw new Error("这一轮没有可以重试的提问");
      const question =
        source.role === "user"
          ? source
          : ((source.taskId
              ? history.find(
                  (message) => message.role === "user" && message.taskId === source.taskId,
                )
              : undefined) ??
            history.findLast(
              (message) => message.role === "user" && message.createdAt <= source.createdAt,
            ));
      if (!question) throw new Error("这一轮没有可以重试的提问");
      if (
        history.some((message) => message.role === "user" && message.createdAt > question.createdAt)
      )
        throw new Error("只能重试最新一轮对话");
      if (
        this.find<Task>("tasks", "conversationId", input.conversationId).some((task) =>
          ["queued", "running", "waiting", "stopping"].includes(task.status),
        )
      )
        throw new Error("本轮还在生成，请先停止再重试");
      const previous = this.currentSubmission(question);
      if (!previous) throw new Error("这一轮没有可以重试的回答");
      // A continuation answers in the original request's words, so a retry of one quotes that.
      const prompt = previous.continuationOf
        ? (this.get<SubmissionRecord>("submissions", previous.continuationOf) ?? previous)
        : previous;
      const previousTask = question.taskId ? this.get<Task>("tasks", question.taskId) : undefined;
      const now = Math.max(Date.now(), question.createdAt + 1);
      // Only this turn's replies leave the transcript. Work another task finished in
      // between — a routine's review, for instance — belongs to no question here.
      for (const reply of history) {
        if (reply.role !== "assistant") continue;
        const sameTurn = question.taskId
          ? reply.taskId === question.taskId
          : reply.createdAt > question.createdAt;
        if (!sameTurn) continue;
        this.put<Message>("messages", { ...reply, removedAt: now, updatedAt: now });
      }
      const reportConversationId = previousTask?.reportConversationId ?? input.conversationId;
      const task: Task = {
        id: randomUUID(),
        botId: input.botId,
        conversationId: input.conversationId,
        reportConversationId,
        title: previousTask?.title || prompt.message.slice(0, 100),
        status: "queued",
        ...(previousTask?.turnSeq !== undefined ? { turnSeq: previousTask.turnSeq } : {}),
        createdAt: now,
        updatedAt: now,
      };
      this.put("tasks", task);
      const submission: SubmissionRecord = {
        id: input.submissionId,
        taskId: task.id,
        sessionKey,
        message: prompt.message,
        ...(prompt.attachmentIds?.length ? { attachmentIds: prompt.attachmentIds } : {}),
        state: "pending",
        createdAt: now,
        initialReportConversationId: reportConversationId,
        // A retry answers again after the turn has finished; it never steers a live run.
        queueMode: "followup",
      };
      this.put("submissions", submission);
      // The retried turn answers under a new dispatch, so this question now speaks through it —
      // which is also the identity a later rewrite has to find in the native transcript.
      this.put<Message>("messages", { ...question, clientNonce: submission.id, updatedAt: now });
      return { submission, task, messageId: question.id };
    });
  }

  /**
   * Editing a question starts the conversation over from it: everything the transcript shows
   * after those words leaves the view, the question itself keeps its place saying the new
   * words, and a fresh turn answers them. The native transcript is cut by the caller first, so
   * this only mirrors on the product side what already happened to the session.
   *
   * Whether this question can be rewritten at all is answered by `editableTurn`, which runs
   * before the cut: a refused edit never leaves the transcript and the model's own history
   * disagreeing. The question itself comes back because a rewritten turn is dispatched under a
   * newer identity than the one that first asked.
   */
  editableTurn(input: { conversationId: string; botId: string; messageId: string }): Message {
    return this.turnToEdit(input).question;
  }

  /**
   * The dispatch that currently speaks for this question. A rewritten question keeps its bubble
   * but answers under a new submission, so the newest one is the identity the kernel knows.
   */
  private currentSubmission(question: Message): SubmissionRecord | undefined {
    const id =
      question.clientNonce ?? (question.id.startsWith("input:") ? question.id.slice(6) : undefined);
    return id ? this.get<SubmissionRecord>("submissions", id) : undefined;
  }

  private turnToEdit(input: { conversationId: string; botId: string; messageId: string }): {
    previous: SubmissionRecord;
    question: Message;
    history: Message[];
  } {
    const conversation = this.get<Conversation>("conversations", input.conversationId);
    if (conversation?.kind !== "private" || !conversation.botIds.includes(input.botId))
      throw new Error("只有 Bot 自己的会话可以改写这一轮");
    if (!input.messageId.startsWith("input:")) throw new Error("只能改写自己提过的问题");
    const history = this.messages(input.conversationId);
    const question = history.find((message) => message.id === input.messageId);
    if (!question || question.role !== "user") throw new Error("只能改写自己提过的问题");
    const previous = this.currentSubmission(question);
    if (!previous) throw new Error("这条消息没有可以改写的提问");
    if (
      this.find<Task>("tasks", "conversationId", input.conversationId).some((task) =>
        ["queued", "running", "waiting", "stopping"].includes(task.status),
      )
    )
      throw new Error("本轮还在生成，请先停止再改写");
    return { previous, question, history };
  }

  beginTurnEdit(input: {
    conversationId: string;
    botId: string;
    messageId: string;
    text: string;
    submissionId: string;
    sessionId?: string;
    expectedLeafEntryId?: string | null;
  }): { submission: SubmissionRecord; task: Task; messageId: string; retiredTaskIds: string[] } {
    return this.transaction(() => {
      const text = input.text.trim();
      if (!text) throw new Error("改写后的内容不能为空");
      const { previous, question, history } = this.turnToEdit(input);
      const sessionKey = this.engineSessionKey(input.conversationId, input.botId);
      // Everything after the question goes: later questions belong to a conversation this
      // edit replaces, so leaving them would put words after an answer that no longer exists.
      const after = history.slice(history.indexOf(question) + 1);
      const now = Math.max(Date.now(), question.createdAt + 1);
      const retiredTaskIds = [
        ...new Set([
          ...(question.taskId ? [question.taskId] : []),
          ...after.flatMap((message) => (message.taskId ? [message.taskId] : [])),
        ]),
      ];
      for (const message of after)
        this.put<Message>("messages", { ...message, removedAt: now, updatedAt: now });
      const previousTask = question.taskId ? this.get<Task>("tasks", question.taskId) : undefined;
      const reportConversationId = previousTask?.reportConversationId ?? input.conversationId;
      const task: Task = {
        id: randomUUID(),
        botId: input.botId,
        conversationId: input.conversationId,
        reportConversationId,
        title: text.slice(0, 100),
        status: "queued",
        ...(previousTask?.turnSeq !== undefined ? { turnSeq: previousTask.turnSeq } : {}),
        createdAt: now,
        updatedAt: now,
      };
      this.put("tasks", task);
      const submission: SubmissionRecord = {
        id: input.submissionId,
        taskId: task.id,
        sessionKey,
        message: text,
        ...(previous.attachmentIds?.length ? { attachmentIds: previous.attachmentIds } : {}),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        ...(input.expectedLeafEntryId !== undefined
          ? { expectedLeafEntryId: input.expectedLeafEntryId }
          : {}),
        state: "pending",
        createdAt: now,
        initialReportConversationId: reportConversationId,
        // The edited turn answers after the cut; it never steers a live run.
        queueMode: "followup",
      };
      this.put("submissions", submission);
      // The question keeps its identity, so a reader sees the words change in place rather
      // than a new bubble appear where the old one was.
      this.put<Message>("messages", {
        ...question,
        taskId: task.id,
        clientNonce: submission.id,
        blocks: editedBlocks(question.blocks, text),
        updatedAt: now,
      });
      // The opening question names the session, so a rewritten opening would leave the tab
      // describing words nobody said.
      this.followOpeningQuestion(input.conversationId, history, question, text);
      return { submission, task, messageId: question.id, retiredTaskIds };
    });
  }

  /** A session is named after the words that opened it. A rewritten opening keeps that name
   * made of words nobody said, so it follows them — but only while the name is still that
   * derivation. A name the reader chose is theirs and never changes behind them. */
  private followOpeningQuestion(
    conversationId: string,
    history: Message[],
    question: Message,
    text: string,
  ): void {
    const conversation = this.get<Conversation>("conversations", conversationId);
    if (!conversation) return;
    const opening = history.find((message) => message.role === "user");
    if (opening?.id !== question.id) return;
    const derived = messagePreviewText(question).slice(0, 100);
    const name = conversation.title.trim();
    if (name && name !== "新会话" && name !== derived) return;
    this.put("conversations", {
      ...conversation,
      title: text.trim().slice(0, 100),
      updatedAt: Date.now(),
    });
  }

  acceptSubmission(id: string, runId: string, generation = 0): void {
    this.transaction(() => {
      const submission = this.get<SubmissionRecord>("submissions", id);
      if (!submission) throw new Error("Unknown submission");
      if (submission.engineRunId && submission.engineRunId !== runId)
        throw new Error("Engine receipt changed run identity");
      const existingRun = this.get<Run>("runs", runId);
      if (
        existingRun &&
        (existingRun.taskId !== submission.taskId ||
          existingRun.sessionKey !== submission.sessionKey)
      ) {
        throw new Error("Engine receipt conflicts with an existing run owner");
      }
      this.put("submissions", { ...submission, state: "accepted", engineRunId: runId });
      this.ensureRun(runId, submission.sessionKey, generation, submission.taskId);
      const task = this.get<Task>("tasks", submission.taskId);
      if (task?.fileBatchId) {
        const batch = this.get<FileBatch>("fileBatches", task.fileBatchId);
        const item = batch?.items.find((entry) => entry.taskId === task.id);
        if (batch && item && !item.accepted)
          this.put<FileBatch>(
            "fileBatches",
            {
              ...batch,
              items: batch.items.map((entry) =>
                entry.taskId === task.id ? { ...entry, accepted: true } : entry,
              ),
            },
            "fileBatches.changed",
          );
      }
      if (task?.continuationSubmissionId === id) {
        this.put("tasks", { ...task, continuationSubmissionId: undefined, updatedAt: Date.now() });
      }
    });
  }

  ensureRun(
    runId: string,
    sessionKey: string,
    generation: number,
    explicitTaskId?: string,
  ): Run | undefined {
    const existing = this.get<Run>("runs", runId);
    if (existing) return existing;
    const submissions = this.find<SubmissionRecord>("submissions", "sessionKey", sessionKey);
    const matching = submissions.find(
      (submission) => submission.engineRunId === runId || submission.id === runId,
    );
    const interrupted = [
      ...new Set([
        ...submissions.map((submission) => submission.taskId),
        ...this.find<Run>("runs", "sessionKey", sessionKey).map((run) => run.taskId),
      ]),
    ]
      .map((taskId) => this.get<Task>("tasks", taskId))
      // Scheduled invocations are rebound only by their host job/run identity.
      // A later recurrence in the same session cannot resume the old task.
      .filter((task): task is Task => task?.status === "interrupted" && !task.routine);
    // Native restart continuation has a new run ID. Only associate it when
    // exactly one interrupted task owns the same physical/logical session.
    // Choosing the most recently queued task silently misroutes older work.
    const taskId =
      explicitTaskId ??
      matching?.taskId ??
      (interrupted.length === 1 ? interrupted[0]!.id : undefined);
    if (!taskId) return undefined;
    const run: Run = {
      id: runId,
      taskId,
      sessionKey,
      generation,
      state: "queued",
      lastSequence: -1,
      createdAt: Date.now(),
      ...(matching?.id.startsWith("call:") ? { clientNonce: matching.id } : {}),
    };
    return this.put("runs", run);
  }

  /**
   * A native turn the kernel started on its own (for example resuming after a restart or a
   * background tool receipt) has no submission, so `ensureRun` cannot place it. When its
   * session belongs to an ordinary, visible, idle Bot conversation, adopt the run under a
   * marked continuation task so its reply, questions and approvals reach the reader instead
   * of being retained forever. Delegated helper sessions claim their task first, scheduled
   * runs belong to their host job, and a conversation already holding unfinished work keeps
   * its owner; every other session stays unassociated.
   */
  adoptContinuation(runId: string, sessionKey: string, generation: number, originAt?: number): Run | undefined {
    if (!runId || runId.startsWith("cron-slot-v1.") || runId.includes(":cron-slot-v1.")) return undefined;
    // A reconnect replays old final chat frames from earlier runs. Only a freshly produced
    // frame may open a continuation turn; a historical reply must not be replayed as new work.
    if (originAt !== undefined && Number.isFinite(originAt) && Date.now() - originAt > continuationFrameWindowMs) {
      return undefined;
    }
    return this.transaction(() => {
      const existing = this.get<Run>("runs", runId);
      if (existing) return existing;
      const owner = this.resolveSessionOwner(sessionKey);
      if (!owner) return undefined;
      const busy = this.find<Task>("tasks", "conversationId", owner.conversationId)
        .some((task) => task.botId === owner.botId && unfinished.has(task.status));
      if (busy) return undefined;
      const taskId = `continuation:${runId}`;
      // A task without its run is an inconsistent leftover; never rebuild over it.
      if (this.get<Task>("tasks", taskId)) return undefined;
      const now = Date.now();
      this.put("tasks", {
        id: taskId,
        botId: owner.botId,
        conversationId: owner.conversationId,
        reportConversationId: owner.conversationId,
        title: "继续处理",
        status: "running",
        turnSeq: this.nextTurnSeq(owner.conversationId),
        createdAt: now,
        updatedAt: now,
        continuation: { source: "kernel" },
      });
      const run: Run = {
        id: runId,
        taskId,
        sessionKey,
        generation,
        state: "running",
        lastSequence: -1,
        createdAt: now,
      };
      this.recordEvent("task.continuation", taskId, {
        runId, sessionKey, generation,
        conversationId: owner.conversationId, botId: owner.botId,
      });
      return this.put("runs", run);
    });
  }

  /** Which product conversation and Bot a native session key belongs to, or nothing when it is not plainly owned. */
  resolveSessionOwner(sessionKey: string): { conversationId: string; botId: string } | undefined {
    const shared = parseSharedSessionKey(sessionKey);
    if (shared) {
      const group = this.get<SharedGroup>("sharedGroups", shared.groupId);
      const conversation = group ? this.get<Conversation>("conversations", group.conversationId) : undefined;
      const bot = this.get<Bot>("bots", shared.botId);
      if (!group || !conversation || !bot || (group.contextEpoch ?? 0) !== shared.epoch) return undefined;
      if (conversation.kind !== "group" || conversation.sharedGroupId !== group.id ||
        !group.botIds.includes(bot.id) || !conversation.botIds.includes(bot.id)) return undefined;
      return this.visibleSessionOwner(conversation, bot, shared.agentId);
    }
    const explicit = /^agent:([^:\s]+):explicit:livingbot-(.+)$/.exec(sessionKey);
    const grouped = explicit ? undefined : /^agent:([^:\s]+):livingbot:group:([^:\s]+)$/.exec(sessionKey);
    const match = explicit ?? grouped;
    if (!match) return undefined;
    const conversation = this.get<Conversation>("conversations", match[2]!);
    if (!conversation || conversation.kind !== (explicit ? "private" : "group")) return undefined;
    if (!explicit && conversation.sharedGroupId) return undefined;
    const bot = conversation.botIds
      .map((id) => this.get<Bot>("bots", id))
      .find((candidate): candidate is Bot => candidate?.agentId === match[1]);
    return bot ? this.visibleSessionOwner(conversation, bot, match[1]!) : undefined;
  }

  /** Only visible, active conversations of an active Bot may take over a native turn by session key. */
  private visibleSessionOwner(
    conversation: Conversation,
    bot: Bot,
    agentId: string,
  ): { conversationId: string; botId: string } | undefined {
    if (
      bot.agentId !== agentId ||
      bot.archivedAt !== undefined ||
      bot.removedAt !== undefined ||
      conversation.archivedAt !== undefined ||
      conversation.helperFor !== undefined ||
      conversation.backgroundTaskFor !== undefined ||
      conversation.routineFor !== undefined ||
      conversation.peerInboxFor !== undefined ||
      conversation.feedbackTicketFor !== undefined ||
      conversation.upvoteFor !== undefined ||
      conversation.designReviewFor !== undefined
    )
      return undefined;
    return { conversationId: conversation.id, botId: bot.id };
  }

  updateTask(id: string, status: TaskStatus, error?: string): void {
    const task = this.get<Task>("tasks", id);
    if (!task || (terminal.has(task.status) && task.status !== status)) return;
    this.put("tasks", {
      ...task,
      status:
        task.stopRequestedAt !== undefined && ["queued", "running", "waiting"].includes(status)
          ? "stopping"
          : status,
      updatedAt: Date.now(),
      ...(error ? { error } : {}),
    });
    if (status === "running") this.markPeerLetterProcessing(id);
  }

  /** A peer letter's wake turn began: the sender's card can say the receiver is working on it. */
  private markPeerLetterProcessing(taskId: string): void {
    for (const letter of this.list<PeerLetter>("peerLetters", -1)) {
      if (letter.wakeTaskId !== taskId || letter.status !== "sent" || letter.processingAt !== undefined) continue;
      this.put("peerLetters", { ...letter, processingAt: Date.now(), updatedAt: Date.now() });
    }
  }

  notifyResult(taskId: string, runId: string, messageId: string): ResultNotification | undefined {
    return this.transaction(() => {
      const id = `result:${runId}`;
      const existing = this.get<ResultNotification>("notifications", id);
      if (existing) return existing;
      const task = this.get<Task>("tasks", taskId);
      const run = this.get<Run>("runs", runId);
      const message = this.get<Message>("messages", messageId);
      if (
        !task ||
        !run ||
        run.taskId !== task.id ||
        !message?.final ||
        !hasReplyContent(message.blocks, message.silent) ||
        message.role !== "assistant" ||
        message.taskId !== task.id ||
        message.runId !== run.id ||
        message.botId !== task.botId ||
        message.conversationId !== task.reportConversationId ||
        task.inputDisposition === "steered" ||
        !["completed", "failed"].includes(run.state)
      )
        return undefined;
      if (
        task.routine &&
        run.state === "completed" &&
        this.get<{ runId: string }>("settings", `automation-result:${task.routine.occurrenceId}`)
          ?.runId !== runId
      )
        return undefined;
      return this.put<ResultNotification>("notifications", {
        id,
        taskId: task.id,
        runId,
        botId: task.botId,
        conversationId: message.conversationId,
        messageId,
        outcome: run.state as ResultNotification["outcome"],
        createdAt: Date.now(),
      });
    });
  }

  readNotification(id: string): ResultNotification {
    return this.transaction(() => {
      const notification = this.get<ResultNotification>("notifications", id);
      if (!notification) throw new Error("Unknown notification");
      return notification.readAt !== undefined
        ? notification
        : this.put("notifications", { ...notification, readAt: Date.now() });
    });
  }

  /** Completed and removed to-dos are kept for three days, then dropped so the list never piles up. */
  static readonly SCRATCHPAD_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;

  purgeScratchpad(botId: string, now = Date.now()): number {
    const cutoff = now - WorkbenchStore.SCRATCHPAD_RETENTION_MS;
    const stale = this.list<ScratchpadItem>("scratchpad", -1).filter((item) => {
      if (item.botId !== botId) return false;
      // Project to-dos belong to their goal: the global board's retention never touches them.
      if (item.goalId !== undefined) return false;
      if (item.removedAt !== undefined) return Date.parse(item.removedAt) <= cutoff;
      return item.status === "done" && Date.parse(item.updatedAt) <= cutoff;
    });
    for (const item of stale) this.remove("scratchpad", item.id, { reason: "auto-purge" });
    return stale.length;
  }

  clearScratchpadDone(botId: string): number {
    if (!this.get<Bot>("bots", botId)) throw new Error("Unknown Bot");
    const done = this.list<ScratchpadItem>("scratchpad", -1).filter(
      (item) => item.botId === botId && !item.removedAt && item.status === "done" && item.goalId === undefined,
    );
    for (const item of done) this.remove("scratchpad", item.id, { reason: "cleared" });
    return done.length;
  }

  listScratchpad(botId: string, includeDone = false): ScratchpadItem[] {
    if (!this.get<Bot>("bots", botId)) throw new Error("Unknown Bot");
    this.purgeScratchpad(botId);
    const rank = (quadrant: ScratchpadItem["quadrant"]) =>
      Math.max(0, SCRATCHPAD_QUADRANTS.indexOf(quadrant ?? DEFAULT_SCRATCHPAD_QUADRANT));
    const items = this.list<ScratchpadItem>("scratchpad", -1).filter(
      (item) =>
        item.botId === botId &&
        !item.removedAt &&
        item.goalId === undefined &&
        (includeDone || item.status !== "done"),
    );
    const open = items
      .filter((item) => item.status !== "done")
      .sort(
        (a, b) =>
          rank(a.quadrant) - rank(b.quadrant) ||
          b.createdAt.localeCompare(a.createdAt) ||
          b.id.localeCompare(a.id),
      );
    const done = items
      .filter((item) => item.status === "done")
      .sort(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt),
      );
    return includeDone ? [...open, ...done] : open;
  }

  saveScratchpad(item: ScratchpadItem): ScratchpadItem {
    if (!this.get<Bot>("bots", item.botId)) throw new Error("Unknown Bot");
    return this.put("scratchpad", item);
  }

  updateScratchpad(
    botId: string,
    id: string,
    changes: Partial<
      Pick<ScratchpadItem, "title" | "status" | "notes" | "quadrant" | "source" | "sourceRef">
    >,
  ): ScratchpadItem {
    const current = this.get<ScratchpadItem>("scratchpad", id);
    if (!current || current.botId !== botId || current.removedAt)
      throw new Error("To-do not found");
    return this.saveScratchpad({ ...current, ...changes, updatedAt: new Date().toISOString() });
  }

  removeScratchpad(botId: string, id: string): void {
    const current = this.get<ScratchpadItem>("scratchpad", id);
    if (!current || current.botId !== botId || current.removedAt)
      throw new Error("To-do not found");
    this.saveScratchpad({
      ...current,
      removedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  /**
   * Activity is written without a product event: the UI is refreshed by `scratchpad.changed`,
   * and this journal exists only so the Bot can be told what the user did since its last turn.
   */
  appendScratchpadActivity(entry: ScratchpadActivity): void {
    this.transaction(() => {
      const now = Date.now();
      this.db
        .prepare(
          `INSERT INTO records(kind,id,data,created_at,updated_at) VALUES(?,?,?,?,?)
           ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
        )
        .run("scratchpadActivity", entry.id, JSON.stringify(entry), now, now);
      this.db
        .prepare(
          `DELETE FROM records WHERE kind='scratchpadActivity'
             AND json_extract(data,'$.botId')=?
             AND id NOT IN (
               SELECT id FROM records WHERE kind='scratchpadActivity'
                 AND json_extract(data,'$.botId')=?
               ORDER BY created_at DESC, id DESC LIMIT 400
             )`,
        )
        .run(entry.botId, entry.botId);
    });
  }

  listScratchpadActivity(botId: string): ScratchpadActivity[] {
    return this.db
      .prepare(
        `SELECT data FROM records WHERE kind='scratchpadActivity'
           AND json_extract(data,'$.botId')=? ORDER BY created_at,id`,
      )
      .all(botId)
      .map((row) => JSON.parse(String(row.data)) as ScratchpadActivity);
  }

  scratchpadCursor(botId: string): string | undefined {
    const row = this.db
      .prepare(
        "SELECT json_extract(data,'$.lastActivityId') AS last FROM records WHERE kind='scratchpadCursor' AND id=?",
      )
      .get(botId) as { last?: string } | undefined;
    return row?.last ?? undefined;
  }

  setScratchpadCursor(botId: string, lastActivityId: string): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO records(kind,id,data,created_at,updated_at) VALUES(?,?,?,?,?)
         ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at`,
      )
      .run(
        "scratchpadCursor",
        botId,
        JSON.stringify({ botId, lastActivityId, updatedAt: new Date(now).toISOString() }),
        now,
        now,
      );
  }

  /** Messages waiting in a conversation's composer queue, in delivery order. */
  queueFor(conversationId: string): QueuedMessage[] {
    return this.find<QueuedMessage>("queuedMessages", "conversationId", conversationId).sort(
      (left, right) =>
        left.position - right.position ||
        left.createdAt - right.createdAt ||
        left.id.localeCompare(right.id),
    );
  }

  queuePaused(conversationId: string): boolean {
    return (
      this.get<{ paused?: boolean }>("settings", `queue-pause:${conversationId}`)?.paused === true
    );
  }

  /* ------------------------------ 目标模式（Goal Mode） ------------------------------ */

  /** A Bot is the supervisor only when its agent id is the fixed super-admin identity. */
  isSuperAdmin(botId: string): boolean {
    return this.get<Bot>("bots", botId)?.agentId === SUPER_ADMIN_AGENT_ID;
  }

  /** Which goal a run belongs to, derived from the project conversation and the speaking Bot. */
  private goalForRun(goalId: string, botId: string, preferredTaskId?: string): Task["goal"] | undefined {
    if (!this.get<Goal>("goals", goalId)) return undefined;
    const role = this.isSuperAdmin(botId) ? "supervisor" : "executor";
    let goalTaskId = preferredTaskId;
    if (!goalTaskId && role === "executor") {
      goalTaskId = this.list<GoalTask>("goalTasks", -1).find(
        (task) =>
          task.goalId === goalId &&
          task.assigneeBotId === botId &&
          task.status !== "done" &&
          task.status !== "cancelled",
      )?.id;
    }
    return { goalId, role, ...(goalTaskId !== undefined ? { goalTaskId } : {}) };
  }

  /** Create a goal together with its project group: one goal, one group, strictly 1:1. */
  createGoal(input: {
    id?: string;
    title: string;
    intent: string;
    supervisorBotId: string;
    conversationId?: string;
    createdAt?: number;
    supersedesId?: string;
  }): { goal: Goal; conversation: Conversation } {
    return this.transaction(() => {
      const supervisor = this.get<Bot>("bots", input.supervisorBotId);
      if (!supervisor) throw new Error("Unknown supervisor Bot");
      if (supervisor.agentId !== SUPER_ADMIN_AGENT_ID)
        throw new Error("Only the super admin can supervise a goal");
      const title = input.title.trim().slice(0, 160);
      if (!title) throw new Error("Goal title is required");
      if (!input.intent.trim()) throw new Error("Goal intent is required");
      const at = input.createdAt ?? Date.now();
      const id = input.id ?? randomUUID();
      if (this.get<Goal>("goals", id)) throw new Error("Goal already exists");
      const conversationId = input.conversationId ?? randomUUID();
      if (this.get<Conversation>("conversations", conversationId))
        throw new Error("Conversation already exists");
      if (this.list<Goal>("goals", -1).some((goal) => goal.conversationId === conversationId))
        throw new Error("Conversation already belongs to another goal");
      const conversation: Conversation = {
        id: conversationId,
        spaceId: supervisor.spaceId ?? DEFAULT_SPACE_ID,
        kind: "group",
        title,
        botIds: [input.supervisorBotId],
        createdAt: at,
        goalId: id,
      };
      const goal = newGoal({
        id,
        title,
        intent: input.intent,
        conversationId,
        createdAt: at,
        ...(input.supersedesId !== undefined ? { supersedesId: input.supersedesId } : {}),
      });
      this.put("conversations", conversation);
      this.put("goals", goal);
      return { goal, conversation };
    });
  }

  goal(id: string): Goal | undefined {
    return this.get<Goal>("goals", id);
  }

  listGoals(): Goal[] {
    return this.list<Goal>("goals", -1).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  }

  goalByConversation(conversationId: string): Goal | undefined {
    const id = this.get<Conversation>("conversations", conversationId)?.goalId;
    return id ? this.get<Goal>("goals", id) : undefined;
  }

  /** Persist a goal state change; the project group link stays fixed and its title follows the goal. */
  saveGoal(goal: Goal): Goal {
    return this.transaction(() => {
      const current = this.get<Goal>("goals", goal.id);
      if (!current) throw new Error("Unknown goal");
      if (current.conversationId !== goal.conversationId)
        throw new Error("A goal's conversation cannot change");
      const conversation = this.get<Conversation>("conversations", goal.conversationId);
      if (!conversation || conversation.goalId !== goal.id)
        throw new Error("Goal conversation link is broken");
      const other = this.list<Goal>("goals", -1).find(
        (item) => item.id !== goal.id && item.conversationId === goal.conversationId,
      );
      if (other) throw new Error("Conversation already belongs to another goal");
      const title = goal.title.trim().slice(0, 160);
      if (!title) throw new Error("Goal title is required");
      const saved = this.put("goals", { ...goal, title });
      if (conversation.title !== title)
        this.put("conversations", { ...conversation, title, updatedAt: Date.now() });
      return saved;
    });
  }

  /** Renaming the project group is renaming the goal. */
  renameGoal(goalId: string, title: string, at = Date.now()): Goal {
    const trimmed = title.trim();
    if (!trimmed || trimmed.length > 160) throw new Error("Invalid goal title");
    const goal = this.get<Goal>("goals", goalId);
    if (!goal) throw new Error("Unknown goal");
    return this.saveGoal({ ...goal, title: trimmed, updatedAt: at });
  }

  /** Project to-dos: visible only inside the goal's project group and goal page, never auto-purged. */
  listGoalScratchpad(goalId: string, includeDone = false): ScratchpadItem[] {
    return this.list<ScratchpadItem>("scratchpad", -1)
      .filter(
        (item) =>
          item.goalId === goalId &&
          !item.removedAt &&
          (includeDone || item.status !== "done"),
      )
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      );
  }

  saveGoalBrief(brief: GoalBrief): GoalBrief {
    const goal = this.get<Goal>("goals", brief.goalId);
    if (!goal) throw new Error("Unknown goal");
    const conflicting = this.list<GoalBrief>("goalBriefs", -1).find(
      (item) => item.goalId === brief.goalId && item.version === brief.version && item.id !== brief.id,
    );
    if (conflicting) throw new Error("Goal brief version already exists");
    return this.put("goalBriefs", brief);
  }

  goalBrief(id: string): GoalBrief | undefined {
    return this.get<GoalBrief>("goalBriefs", id);
  }

  goalBriefs(goalId: string): GoalBrief[] {
    return this.list<GoalBrief>("goalBriefs", -1)
      .filter((brief) => brief.goalId === goalId)
      .sort((a, b) => a.version - b.version);
  }

  currentGoalBrief(goalId: string): GoalBrief | undefined {
    return this.goalBriefs(goalId).at(-1);
  }

  saveGoalDraft(draft: GoalDraft): GoalDraft {
    return this.put("goalDrafts", draft);
  }

  goalDraft(id: string): GoalDraft | undefined {
    return this.get<GoalDraft>("goalDrafts", id);
  }

  goalDrafts(conversationId?: string): GoalDraft[] {
    return this.list<GoalDraft>("goalDrafts", -1)
      .filter((draft) => !conversationId || draft.conversationId === conversationId)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  saveGoalTask(task: GoalTask): GoalTask {
    if (!this.get<Goal>("goals", task.goalId)) throw new Error("Unknown goal");
    return this.put("goalTasks", task);
  }

  goalTask(id: string): GoalTask | undefined {
    return this.get<GoalTask>("goalTasks", id);
  }

  goalTasks(goalId: string): GoalTask[] {
    return this.list<GoalTask>("goalTasks", -1)
      .filter((task) => task.goalId === goalId)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  listGoalTasks(): GoalTask[] {
    return this.list<GoalTask>("goalTasks", -1);
  }

  saveGoalPlan(plan: GoalPlan): GoalPlan {
    const task = this.get<GoalTask>("goalTasks", plan.taskId);
    if (!task || task.goalId !== plan.goalId)
      throw new Error("Plan does not belong to a task of this goal");
    const conflicting = this.list<GoalPlan>("goalPlans", -1).find(
      (item) => item.taskId === plan.taskId && item.version === plan.version && item.id !== plan.id,
    );
    if (conflicting) throw new Error("Plan version already exists");
    return this.put("goalPlans", plan);
  }

  goalPlan(id: string): GoalPlan | undefined {
    return this.get<GoalPlan>("goalPlans", id);
  }

  goalPlans(goalId: string): GoalPlan[] {
    return this.list<GoalPlan>("goalPlans", -1)
      .filter((plan) => plan.goalId === goalId)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  goalPlansForTask(taskId: string): GoalPlan[] {
    return this.list<GoalPlan>("goalPlans", -1)
      .filter((plan) => plan.taskId === taskId)
      .sort((a, b) => a.version - b.version);
  }

  saveGoalAction(action: GoalAction): GoalAction {
    const task = this.get<GoalTask>("goalTasks", action.taskId);
    if (!task || task.goalId !== action.goalId)
      throw new Error("Action does not belong to a task of this goal");
    return this.put("goalActions", action);
  }

  goalAction(id: string): GoalAction | undefined {
    return this.get<GoalAction>("goalActions", id);
  }

  goalActions(goalId: string): GoalAction[] {
    return this.list<GoalAction>("goalActions", -1)
      .filter((action) => action.goalId === goalId)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  pendingGoalActions(goalId: string): GoalAction[] {
    return this.goalActions(goalId).filter((action) => action.state === "pending");
  }

  saveGoalTicket(ticket: GoalActionTicket): GoalActionTicket {
    return this.put("goalTickets", ticket);
  }

  goalTicket(id: string): GoalActionTicket | undefined {
    return this.get<GoalActionTicket>("goalTickets", id);
  }

  goalTickets(goalId: string): GoalActionTicket[] {
    return this.list<GoalActionTicket>("goalTickets", -1).filter((ticket) => ticket.goalId === goalId);
  }

  saveGoalReservation(reservation: GoalReservation): GoalReservation {
    return this.put("goalReservations", reservation);
  }

  goalReservations(goalId: string): GoalReservation[] {
    return this.list<GoalReservation>("goalReservations", -1).filter(
      (reservation) => reservation.goalId === goalId,
    );
  }

  listGoalReservations(): GoalReservation[] {
    return this.list<GoalReservation>("goalReservations", -1);
  }

  /** Release every open hold whose run is not in the live set (crash/restart recovery). */
  releaseOrphanGoalReservations(liveRunIds: ReadonlySet<string>, at = Date.now()): GoalReservation[] {
    return this.transaction(() => {
      const released: GoalReservation[] = [];
      for (const hold of this.list<GoalReservation>("goalReservations", -1)) {
        if (hold.settledAt !== undefined || hold.releasedAt !== undefined) continue;
        if (hold.runId && liveRunIds.has(hold.runId)) continue;
        released.push(this.put("goalReservations", { ...hold, releasedAt: at }));
      }
      return released;
    });
  }

  saveGoalEvidence(evidence: GoalEvidence): GoalEvidence {
    return this.put("goalEvidence", evidence);
  }

  goalEvidence(taskId: string): GoalEvidence[] {
    return this.list<GoalEvidence>("goalEvidence", -1)
      .filter((evidence) => evidence.taskId === taskId)
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  goalEvidenceForGoal(goalId: string): GoalEvidence[] {
    return this.list<GoalEvidence>("goalEvidence", -1)
      .filter((evidence) => evidence.goalId === goalId)
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  saveGoalAcceptance(acceptance: GoalAcceptance): GoalAcceptance {
    return this.put("goalAcceptances", acceptance);
  }

  goalAcceptances(taskId: string): GoalAcceptance[] {
    return this.list<GoalAcceptance>("goalAcceptances", -1)
      .filter((acceptance) => acceptance.taskId === taskId)
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  saveGoalRecruitment(recruitment: GoalRecruitment): GoalRecruitment {
    return this.put("goalRecruitments", recruitment);
  }

  goalRecruitments(goalId: string): GoalRecruitment[] {
    return this.list<GoalRecruitment>("goalRecruitments", -1).filter(
      (recruitment) => recruitment.goalId === goalId,
    );
  }

  saveGoalReport(report: GoalReport): GoalReport {
    return this.put("goalReports", report);
  }

  goalReports(goalId: string): GoalReport[] {
    return this.list<GoalReport>("goalReports", -1)
      .filter((report) => report.goalId === goalId)
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  /** Idempotent ledger upsert keyed by run id: replays update the same row, never add one. */
  recordRunUsage(usage: RunUsage): GoalLedgerEntry {
    const existing = this.get<GoalLedgerEntry>("goalLedger", usage.runId);
    return this.put("goalLedger", mergeLedgerEntry(existing, { ...usage, id: usage.runId }));
  }

  goalLedger(goalId?: string): GoalLedgerEntry[] {
    const entries = this.list<GoalLedgerEntry>("goalLedger", -1).sort((a, b) => a.at - b.at);
    return goalId === undefined ? entries : entries.filter((entry) => entry.goalId === goalId);
  }

  listGoalLedger(): GoalLedgerEntry[] {
    return this.list<GoalLedgerEntry>("goalLedger", -1);
  }

  recordGoalDecision(decision: GoalDecision): GoalDecision {
    return this.put("goalDecisions", decision);
  }

  goalDecisions(goalId: string): GoalDecision[] {
    return this.list<GoalDecision>("goalDecisions", -1)
      .filter((decision) => decision.goalId === goalId)
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }

  listGoalDecisions(): GoalDecision[] {
    return this.list<GoalDecision>("goalDecisions", -1).sort((a, b) => a.at - b.at);
  }

  listGoalPreferences(): ApprovalPreference[] {
    return this.list<ApprovalPreference>("goalPreferences", -1).sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    );
  }

  saveGoalPreference(preference: ApprovalPreference): ApprovalPreference {
    return this.put("goalPreferences", preference);
  }

  goalPreferencesEnabled(): boolean {
    return this.get<{ enabled: boolean }>("settings", "goal-preferences")?.enabled === true;
  }

  setGoalPreferencesEnabled(enabled: boolean): void {
    this.put<{ id: string; enabled: boolean; updatedAt: number }>(
      "settings",
      { id: "goal-preferences", enabled, updatedAt: Date.now() },
      "goalPreferences.changed",
    );
  }

  /** A card is a `role: "system"` message row pointing at its record; the project group renders it. */
  appendGoalCardMessage(input: {
    conversationId: string;
    cardType: GoalCardType;
    cardId: string;
    botId?: string;
    at?: number;
  }): Message {
    return this.transaction(() => {
      const conversation = this.get<Conversation>("conversations", input.conversationId);
      if (!conversation) throw new Error("Unknown conversation");
      const id = `goal-card:${input.cardType}:${input.cardId}`;
      const existing = this.get<Message>("messages", id);
      if (existing && existing.cardType === input.cardType && existing.cardId === input.cardId)
        return existing;
      const history = this.find<Message>("messages", "conversationId", input.conversationId);
      const now = Math.max(input.at ?? Date.now(), ...history.map((message) => message.createdAt + 1));
      return this.put<Message>("messages", {
        id,
        conversationId: input.conversationId,
        ...(input.botId ? { botId: input.botId } : {}),
        role: "system",
        blocks: [],
        cardType: input.cardType,
        cardId: input.cardId,
        final: true,
        createdAt: now,
        updatedAt: now,
      });
    });
  }

  snapshot(): Snapshot {
    const latest = this.latestConversationState();
    return {
      bots: this.list<Bot>("bots"),
      // A feedback ticket's or design review's internal conversation is an
      // execution detail, never a chat row.
      conversations: this.list<Conversation>("conversations").filter(
        (conversation) =>
          conversation.feedbackTicketFor === undefined &&
          conversation.upvoteFor === undefined &&
          conversation.designReviewFor === undefined,
      ),
      tasks: this.snapshotTasks(),
      cursor: this.cursor(),
      interactions: this.list<Interaction>("interactions"),
      // Only recent results matter for a click-through or a toast; the archive is not a
      // live state, and a cap on it must keep today's rows.
      notifications: this.listNewest<ResultNotification>("notifications", 200),
      fileBatches: this.list<FileBatch>("fileBatches"),
      // Read boundaries and emoji replies are product rows the sidebar and transcript
      // render; the snapshot carries them so a refresh shows the same state.
      readState: this.list<ReadState>("readState"),
      feedback: this.list<StoredFeedback>("feedback"),
      ...latest,
      peerLetters: this.listNewest<PeerLetter>("peerLetters", 300),
    };
  }

  /** Newest message seq, preview and last reply per conversation, without the rest of a snapshot. */
  latestConversationState(cachedOnly = false): {
    lastMessageSeq: Record<string, number>;
    lastMessages: Record<string, LastMessagePreview>;
    lastReplyAt: Record<string, number>;
  } {
    const latest = this.latestPerConversation(cachedOnly);
    const lastMessageSeq: Record<string, number> = {};
    const lastMessages: Record<string, LastMessagePreview> = {};
    const lastReplyAt: Record<string, number> = {};
    for (const [conversationId, row] of Object.entries(latest)) {
      lastMessageSeq[conversationId] = row.seq;
      if (row.message) {
        lastMessages[conversationId] = {
          role: row.message.role,
          text: messagePreviewText(row.message),
          createdAt: row.message.createdAt,
        };
      }
      if (row.lastReplyAt !== undefined) lastReplyAt[conversationId] = row.lastReplyAt;
    }
    return { lastMessageSeq, lastMessages, lastReplyAt };
  }

  /**
   * The newest visible message of each conversation, read once for the sidebar's rows. A
   * live turn rewrites one transcript over and over; re-filtering every conversation's whole
   * history for a one-line preview is the snapshot's dominant cost, so a conversation whose
   * own rows are unchanged reuses its row. Every input to the row is in the key.
   */
  /** Everything a conversation's sidebar preview is derived from, as O(1) revision counters. */
  private previewKey(conversation: Conversation): string {
    return [
      this.previewRevisions.get(conversation.id) ?? 0,
      this.artifactRevision,
      this.previewStructureRevision,
      conversation.clearedAt ?? "",
    ].join("|");
  }

  private readPreviewRow(
    conversation: Conversation,
    context: TranscriptContext,
  ): { seq: number; message?: Message; lastReplyAt?: number } {
    const visible = this.visibleMessages(conversation.id, context);
    const lastReplyAt = visible.findLast((message) => message.role === "assistant")?.createdAt;
    return {
      seq: visible.length - 1,
      // Empty lifecycle/tool records must not erase the last readable message.
      message: visible.findLast((message) => Boolean(messagePreviewText(message))),
      ...(lastReplyAt !== undefined ? { lastReplyAt } : {}),
    };
  }

  /**
   * Fills the preview cache one short time slice at a time. The first snapshot after
   * a start would otherwise shape every transcript in one blocking call; the boot
   * window can get there first while the kernel is still starting.
   */
  warmPreviews(budgetMs = 12): boolean {
    const conversations = this.list<Conversation>("conversations", -1);
    const started = performance.now();
    let context: TranscriptContext | undefined;
    for (const conversation of conversations) {
      if (performance.now() - started > budgetMs) return false;
      const key = this.previewKey(conversation);
      if (this.latestRows.get(conversation.id)?.key === key) continue;
      context ??= this.transcriptContext();
      this.latestRows.set(conversation.id, {
        key,
        row: this.readPreviewRow(conversation, context),
      });
    }
    return true;
  }

  private latestPerConversation(cachedOnly = false): Record<
    string,
    { seq: number; message?: Message; lastReplyAt?: number }
  > {
    // Read lazily: a snapshot where every conversation is still cached should not even
    // list the artifacts the transcript filter would have needed.
    let context: TranscriptContext | undefined;
    const latest: Record<string, { seq: number; message?: Message; lastReplyAt?: number }> = {};
    const seen = new Set<string>();
    for (const conversation of this.list<Conversation>("conversations", -1)) {
      seen.add(conversation.id);
      const key = this.previewKey(conversation);
      const cached = this.latestRows.get(conversation.id);
      if (cached?.key === key) {
        latest[conversation.id] = cached.row;
        continue;
      }
      if (cachedOnly) continue;
      context ??= this.transcriptContext();
      const row = this.readPreviewRow(conversation, context);
      this.latestRows.set(conversation.id, { key, row });
      latest[conversation.id] = row;
    }
    for (const id of this.latestRows.keys()) if (!seen.has(id)) this.latestRows.delete(id);
    return latest;
  }

  /** The seq of each conversation's newest visible message: -1 when it has none. */
  lastMessageSeqs(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const [conversationId, row] of Object.entries(this.latestPerConversation())) {
      counts[conversationId] = row.seq;
    }
    return counts;
  }

  /** The read boundary of one conversation, defaulting to "nothing read yet". */
  readState(conversationId: string): ReadState {
    return (
      this.get<ReadState>("readState", `read:${conversationId}`) ?? {
        id: `read:${conversationId}`,
        conversationId,
        lastReadSeq: -1,
        unread: false,
      }
    );
  }

  /** Latest message seq in a conversation; -1 when it has none. */
  lastMessageSeq(conversationId: string): number {
    return this.visibleMessages(conversationId).length - 1;
  }

  /** Mark every message up to the current boundary read and report the old boundary. */
  markRead(conversationId: string): { unreadAfterSeq: number | null } {
    return this.transaction(() => {
      const current = this.readState(conversationId);
      const latest = this.lastMessageSeq(conversationId);
      if (!current.unread && current.lastReadSeq >= latest) return { unreadAfterSeq: null };
      const unreadAfterSeq =
        current.unread && current.lastReadSeq < latest ? current.lastReadSeq : null;
      this.put("readState", {
        ...current,
        lastReadSeq: latest,
        unread: false,
        updatedAt: Date.now(),
      });
      return { unreadAfterSeq };
    });
  }

  /** Mark unread from a message (boundary moves to just before it) or from the end. */
  markUnread(conversationId: string, messageId?: string): void {
    this.transaction(() => {
      const current = this.readState(conversationId);
      if (!messageId) {
        this.put("readState", { ...current, unread: true, updatedAt: Date.now() });
        return;
      }
      const history = this.messages(conversationId);
      const index = history.findIndex((message) => message.id === messageId);
      if (index < 0) throw new Error("Message does not belong to this conversation");
      this.put("readState", {
        ...current,
        lastReadSeq: index - 1,
        unread: true,
        updatedAt: Date.now(),
      });
    });
  }

  setUnreadState(conversationId: string, unread: boolean): void {
    this.transaction(() => {
      const current = this.readState(conversationId);
      if (current.unread === unread) return;
      this.put("readState", { ...current, unread, updatedAt: Date.now() });
    });
  }

  engineIdentity(generation: number, event: string, payload: Record<string, unknown>): string {
    const stable = JSON.stringify([generation, event, payload.runId, payload.seq, payload]);
    return createHash("sha256").update(stable).digest("hex");
  }

  artifact(id: string): Artifact | undefined {
    return this.get<Artifact>("artifacts", id);
  }
}
