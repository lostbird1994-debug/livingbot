export const fileLimits = { bytes: 100 * 1024 * 1024, attachments: 10 } as const;

export type Bot = {
  id: string;
  /** Product workspace; absent on legacy records, which belong to `local`. */
  spaceId?: string;
  agentId: string;
  name: string;
  /** "work" (default) or "companion"; fixed when the Bot is created. */
  kind?: "work" | "companion";
  /** Companion persona template the Bot was seeded from. */
  personaId?: string;
  description: string;
  identity: string;
  color: string;
  createdAt: number;
  /** Which avatar set the Bot wears; absent means the default artwork. */
  avatarSet?: string;
  /** Pinned Bots come first in the panorama and the sidebar. */
  pinned?: boolean;
  /** Manual order inside its section; older records without it sort last. */
  position?: number;
  /** Section (folder) this Bot belongs to; absent means the unsectioned list. */
  sectionId?: string;
  archivedAt?: number;
  /** Recoverably removed; source files and history are retained. */
  removedAt?: number;
  spawnKey?: string;
  notifyOnFinish?: boolean;
  autoSpeak?: boolean;
  voiceId?: string;
};

/** A sidebar/panorama section. Order is explicit so a rename never reshuffles. */
export type BotSection = {
  id: string;
  name: string;
  position: number;
  createdAt: number;
  spaceId?: string;
};

export type ScratchpadQuadrant =
  | "urgent-important"
  | "important-not-urgent"
  | "urgent-not-important"
  | "not-urgent-not-important";

/** Mirrors SCRATCHPAD_QUADRANTS in `@livingbot/contracts`; the order is the display order. */
export const SCRATCHPAD_QUADRANTS: readonly ScratchpadQuadrant[] = [
  "urgent-important",
  "important-not-urgent",
  "urgent-not-important",
  "not-urgent-not-important",
];
export const DEFAULT_SCRATCHPAD_QUADRANT: ScratchpadQuadrant = "not-urgent-not-important";

export type ScratchpadItem = {
  id: string;
  botId: string;
  title: string;
  status: "open" | "parked" | "done";
  notes: string;
  createdAt: string;
  updatedAt: string;
  /** Eisenhower quadrant; absent on items recorded before quadrants existed. */
  quadrant?: ScratchpadQuadrant;
  /** Where the item came from, for example the name of the routine that raised it. */
  source?: string;
  /** The external side's own identifier for this item; also the key that keeps repeats from duplicating it. */
  sourceRef?: string;
  removedAt?: string;
  /** Project to-do: visible only inside the goal's project group and goal page, never in the global board. */
  goalId?: string;
  goalTaskId?: string;
};

/** One recorded change to a to-do, attributed to the side that made it. */
export type ScratchpadActivity = {
  id: string;
  botId: string;
  itemId: string;
  title: string;
  action: "added" | "completed" | "reopened" | "updated" | "removed";
  actor: "user" | "bot";
  at: string;
  sourceRef?: string;
};

/** How far a Bot has been told about changes to its to-dos. */
export type ScratchpadCursor = {
  botId: string;
  lastActivityId: string;
  updatedAt: string;
};

export type Conversation = {
  id: string;
  /** Product workspace; absent on legacy records, which belong to `local`. */
  spaceId?: string;
  kind: "private" | "group";
  title: string;
  botIds: string[];
  createdAt: number;
  /** Archived groups keep their messages but leave the navigation. */
  archivedAt?: number;
  /** Transcript cleared at this time; earlier messages stay stored but out of view. */
  clearedAt?: number;
  /** The Bot's own conversation. Task sessions are private too, but never the home one. */
  main?: boolean;
  /** The Bot's hidden conversation for its built-in sub-agent helpers. */
  helperFor?: string;
  /** Hidden execution conversation for an independent background task. */
  backgroundTaskFor?: { originConversationId: string; submissionId: string };
  /** Hidden execution conversation for a system-owned routine. */
  routineFor?: string;
  pinned?: boolean;
  sectionId?: string;
  updatedAt?: number;
  /** Present when this group is a cross-machine shared group hosted on this install. */
  sharedGroupId?: string;
  /** The hidden inbox a Bot wakes in when a peer Bot writes to it; never shown in navigation. */
  peerInboxFor?: string;
  /** Hidden conversation for one down-vote feedback ticket; never shown in navigation. */
  feedbackTicketFor?: string;
  /** Hidden conversation for one up-vote tidy-up job; never shown in navigation. */
  upvoteFor?: string;
  /** Hidden conversation for one dashboard design review ticket; never shown in navigation. */
  designReviewFor?: string;
  /** 资料仓库来源 ids the user pinned in this private conversation's composer as its context. */
  contextSourceIds?: string[];
  /** Per-conversation web search switch. Absent means the default (on once a provider is configured). */
  webSearch?: boolean;
  /** Project group: 1:1 with `Goal.conversationId`; listed under the sidebar's projects section. */
  goalId?: string;
};

export type PeerLetterType = "question" | "handoff";
export type PeerLetterStatus = "sent" | "answered" | "failed" | "cancelled";
/** Why a Bot wrote to another Bot: a @ in a group reply, or the explicit tool in any chat. */
export type PeerLetterSource = "tool" | "group-mention" | "feedback-ticket";

/**
 * A letter one Bot sends another: it wakes the receiver for one turn and the reply comes back
 * as `answer`. Letters are product records, not conversations: the room shows a line, the
 * receiver runs in its own hidden inbox (or the group it shares with the sender).
 */
export type PeerLetter = {
  id: string;
  fromBotId: string;
  fromBotName: string;
  toBotId: string;
  toBotName: string;
  type: PeerLetterType;
  subject: string;
  body: string;
  /** The conversation whose reader sees the line and the answer card. */
  roomId: string;
  /** The human message that started the chain (submission id); stops and limits follow it. */
  rootRequestId: string;
  source: PeerLetterSource;
  /** Group replies: the message whose text contained the @ that made this letter. */
  anchorMessageId?: string;
  parentLetterId?: string;
  hop: number;
  answer?: { text: string; byBotId: string; answeredAt: number };
  wakeTaskId?: string;
  /** When the receiver's turn actually started running (absent while it is still queued). */
  processingAt?: number;
  /** Why the receiver's turn ended without an answer, when it failed. */
  failure?: string;
  /** When the sender's owner withdrew the letter (status becomes cancelled). */
  withdrawnAt?: number;
  operationId: string;
  status: PeerLetterStatus;
  createdAt: number;
  updatedAt: number;
};

export type ProductSpace = {
  id: string;
  name: string;
  createdAt: number;
};

export type TaskStatus =
  | "queued"
  | "running"
  | "waiting"
  | "stopping"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export type Task = {
  id: string;
  botId: string;
  conversationId: string;
  reportConversationId: string;
  parentTaskId?: string;
  /** A first-class independent task, distinct from a delegated child task. */
  backgroundTask?: { originConversationId: string; source: "bot" | "routine" };
  fileBatchId?: string;
  delegation?: {
    executor: string;
    sessionKey: string;
    parentRunId: string;
    toolCallId: string;
  };
  title: string;
  status: TaskStatus;
  /** Conversation-scoped turn number; a question and everything it produced share one. */
  turnSeq?: number;
  createdAt: number;
  updatedAt: number;
  error?: string;
  stopRequestedAt?: number;
  inputDisposition?: "steered";
  continuationSubmissionId?: string;
  routine?: { id: string; jobId: string; sessionId: string; occurrenceId: string; runId: string };
  /** Messages bound to a scheduled daily review, fixed when the native run starts. */
  dailyReview?: DailyReviewBatch;
  /** Marks a super-admin review run started by the idle detector. */
  idleReview?: { reviewId: string };
  /** Marks a turn that belongs to a down-vote feedback ticket and which side it plays. */
  feedbackTicket?: { ticketId: string; role: "owner" | "reviewer" };
  /** Marks a hidden turn that tidies up one up-vote record (skill or preference). */
  upvote?: { recordId: string };
  /** Marks a turn that belongs to a dashboard design review: designer, reviewer, or the resumed builder. */
  designReview?: { ticketId: string; role: "owner" | "reviewer" | "builder" };
  /** Marks a native turn the kernel started on its own, with no submission or delegation behind it. */
  continuation?: { source: "kernel"; reason?: string };
  /** Marks a turn that belongs to a goal: its supervisor (CEO) or the executor on one task. */
  goal?: { goalId: string; goalTaskId?: string; role: "supervisor" | "executor" };
  processes?: TaskProcess[];
};

export type DailyReviewPoint = { at: number; id: string };
export type DailyReviewBatch = {
  routineId: string;
  botId: string;
  /** The last reviewed message; null until the first successful review. */
  from: DailyReviewPoint | null;
  /** The last message this batch covers; null when there was nothing new. */
  to: DailyReviewPoint | null;
  messageIds: string[];
  truncated: boolean;
};

export type TaskProcess = {
  id: string;
  runId: string;
  sessionKey: string;
  toolCallId: string;
  processId: string;
  startedAt: number;
  instanceId?: string;
  nativeSessionId?: string;
  canStop?: boolean;
  foreground?: boolean;
  status: "unknown" | "running" | "stopping" | "completed" | "failed" | "killed" | "unavailable";
  stopError?: string;
  errorKind?: "observation" | "stop";
  exitCode?: number | null;
  exitSignal?: string | number | null;
  exitReason?: string;
};

export type VoicePlaybackReceipt = { messageId: string; heardText: string };
export type Block = (
  | { id: string; kind: "text" | "reasoning"; text: string; voicePlayback?: VoicePlaybackReceipt }
  | {
      id: string;
      kind: "tool";
      name: string;
      title: string;
      phase: string;
      detail?: string;
      parentId?: string;
    }
  | {
      id: string;
      kind: "approval" | "question" | "plugin-approval";
      requestId: string;
      title: string;
      payload: Record<string, unknown>;
    }
  | { id: string; kind: "file"; artifactId: string; name: string; mediaType: string }
  | {
      id: string;
      kind: "voice_call";
      callId: string;
      title: string;
      farewell: string;
      durationSeconds?: number;
      /** Everything that was said on the call, kept so the card can open it after hang-up. */
      transcript?: { role: "user" | "bot"; text: string }[];
    }
  | {
      id: string;
      kind: "voice_task";
      /** Where the task came from: a voice call (default) or MiniSkydive's deep path. */
      source?: "voice" | "skydive";
      taskId: string;
      title: string;
      status: "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled";
      durationSeconds?: number;
      latest?: string;
      steps?: string[];
      result?: string;
      error?: string;
      files?: string[];
      /** Failed tasks can be retried from the card. */
      retryable?: boolean;
      /** The files the task produced, as LivingBot artifacts the reader can open. */
      attachments?: { artifactId: string; name: string; mediaType: string }[];
      /** A pending decision this task needs from the user. */
      permission?: { id: string; summary: string; title?: string };
      /** A pending question this task needs answered. */
      question?: {
        id: string;
        prompt: string;
        url?: string;
        options?: { id: string; label: string; value?: string }[];
        allowText?: boolean;
      };
    }
  | {
      id: string;
      kind: "call_request";
      callId: string;
      reason: string;
      opening: string;
      status: "ringing" | "answered" | "declined" | "missed";
      expiresAt: string;
      durationSeconds?: number;
    }
  | { id: string; kind: "widget"; title: string; docId: string; sessionKey: string }
  | { id: string; kind: "figure"; title: string; ref: string }
  | {
      id: string;
      kind: "file_change";
      path: string;
      backup?: string;
      before: string;
      after: string;
    }
) & { native?: { messageId: string; seq?: number } };

export type ContextSourceRef = {
  id: string;
  title: string;
  kind?: string;
};

/** A non-Bot object the composer picked with @ (a routine, connector, file, output…). */
export type MentionRef = {
  kind: "routine" | "connector" | "file" | "artifact" | "everyone";
  id?: string;
  name: string;
  /** Workspace file chips: whether the referenced path is a file or a folder. */
  fileKind?: "file" | "dir";
  /** Output (产出) chips: MIME type used to pick the file-type icon. */
  mimeType?: string;
};

export type Message = {
  id: string;
  conversationId: string;
  botId?: string;
  role: "user" | "assistant" | "system";
  taskId?: string;
  /** Conversation-scoped turn number; messages of one turn always sort together. */
  turnSeq?: number;
  runId?: string;
  blocks: Block[];
  /** 资料仓库 sources this user message was sent with, so its bubble can still name them. */
  contextSources?: ContextSourceRef[];
  /** Bots this user message named with @, so its bubble can draw them as mentions. */
  botMentions?: { id: string; name: string }[];
  /** Non-Bot references it named with @, so its bubble can mark them as pills. */
  mentionRefs?: MentionRef[];
  final: boolean;
  /** Native whole-reply silence; execution evidence remains stored. */
  silent?: boolean;
  createdAt: number;
  updatedAt: number;
  /** A reply answers this message; the transcript renders the quote above it. */
  replyToMessageId?: string;
  replyQuote?: string;
  clientNonce?: string;
  /** The short name this turn shows in the chat's margin, on the message that opened it. */
  turnTitle?: string;
  /** Durable display boundaries; the native run and its full blocks remain authoritative. */
  interruptions?: { afterMessageId: string; createdAt: number; blocks: Block[] }[];
  /** Exact durable final model-message receipt, distinct from the delivery summary. */
  nativeFinalMessageId?: string;
  /** The reply answers a routine's schedule rather than a question; retrying it runs that routine again. */
  routine?: boolean;
  /** A retried turn's replies leave the transcript while the native evidence stays stored. */
  removedAt?: number;
  /** Who spoke, for shared-group messages. Local chat records may omit this. */
  author?: MessageAuthor;
  /** Idempotency key from a remote group member's client. */
  clientMsgId?: string;
  /** Stable per-conversation sequence for shared-group messages; never reassigned. */
  seq?: number;
  /** Structured diagram delivered with a feedback-ticket result (rendered by the client). */
  feedbackCard?: FeedbackOutcomeCard;
  /** Goal card message row: the card kind and the record id it points at. */
  cardType?: GoalCardType;
  cardId?: string;
};

export type GoalCardType = "brief" | "plan" | "action" | "acceptance" | "recruitment" | "escalation" | "budget" | "report" | "draft" | "opened";

export type MessageAuthor = {
  kind: "owner" | "member" | "bot" | "system";
  memberId?: string;
  botId?: string;
  name: string;
};

export type Ability = {
  id: string;
  name: string;
  description: string;
  kind: "method" | "service" | "connector" | "tool" | "executor";
  source: string;
  version: string;
  permissions: string[];
  botIds: string[];
  state: "available" | "enabled" | "needs-authorization" | "disabled";
  configuration?: Record<string, unknown>;
  /** Tool invocations in the last 30 days; absent when the ability ran no tools. */
  recentUses?: number;
  access?: Record<
    string,
    { enabled: boolean; ready: boolean; manageable: boolean; reason?: string }
  >;
};

export type Artifact = {
  id: string;
  botId: string;
  taskId?: string;
  conversationId: string;
  name: string;
  path: string;
  mediaType: string;
  bytes: number;
  digest: string;
  createdAt: number;
  origin?: "attachment" | "delivery";
  sourcePath?: string;
  supersedesId?: string;
  trashedAt?: number;
  recoveryPath?: string;
  /** A version a later delivery replaced: out of the workspace, still readable as a receipt. */
  replacedAt?: number;
  replacedPath?: string;
};

export type FilePage = {
  files: Omit<Artifact, "path">[];
  next?: string;
};

export type ProductEvent = {
  cursor: number;
  type: string;
  entityId: string;
  data: unknown;
  createdAt: number;
};

export type ResultNotification = {
  id: string;
  taskId: string;
  runId: string;
  botId: string;
  conversationId: string;
  messageId: string;
  outcome: "completed" | "failed";
  createdAt: number;
  readAt?: number;
};

export type Run = {
  id: string;
  clientNonce?: string;
  taskId: string;
  sessionKey: string;
  generation: number;
  state: TaskStatus;
  lastSequence: number;
  createdAt: number;
  endedAt?: number;
  kernelExit?: { code: number | null; signal: string | null };
};

export type SubmissionRecord = {
  id: string;
  taskId: string;
  sessionKey: string;
  message: string;
  replyToMessageId?: string;
  replyQuote?: string;
  /** Creation/onboarding prompt, retained for recovery but never a user utterance. */
  hiddenInput?: boolean;
  voicePlayback?: VoicePlaybackReceipt;
  state: "pending" | "accepted" | "rejected";
  engineRunId?: string;
  createdAt: number;
  attachmentIds?: string[];
  /** 资料仓库 sources this turn was sent with; they apply only to this turn. */
  contextSourceIds?: string[];
  groupSubmissionId?: string;
  initialReportConversationId?: string;
  originBotId?: string;
  /** The peer letter this turn carries: `request` answers the sender, `answer` is the sender reading it back. */
  peerLetterId?: string;
  peerReply?: "request" | "answer";
  /** The human request the chain belongs to; a stop recorded for it cuts every later link. */
  rootRequestId?: string;
  queueMode?: "followup" | "steer";
  continuationOf?: string;
  sessionId?: string;
  expectedLeafEntryId?: string | null;
};

export type GroupAssignment = { botId: string; message: string; report?: "group" | "private" };

export type GroupInput = {
  submissionId: string;
  conversationId: string;
  botIds: string[];
  message: string;
  replyToMessageId?: string;
  replyQuote?: string;
  attachmentIds?: string[];
  /** 资料仓库 sources picked in the composer for this one turn. */
  contextSourceIds?: string[];
  /** Display names of those sources, kept on the one visible group input. */
  contextSources?: ContextSourceRef[];
  /** Bots the composer named with @ on this message. */
  botMentions?: { id: string; name: string }[];
  /** Non-Bot references the composer named with @ on this message. */
  mentionRefs?: MentionRef[];
  queueMode?: "followup" | "steer";
};

export type GroupReceipt = {
  /** `runId` is the run the recipient's task started, known once it accepted the input. */
  outcomes: { botId: string; task: Task; accepted: boolean; runId?: string; error?: string }[];
};

/** Attachment carried by a message waiting in the composer's queue. */
export type QueuedAttachment = {
  /** Uploaded artifact id; the bytes stay in the workspace store until the message is sent. */
  id: string;
  name: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
};

/**
 * A message the reader sent while the conversation was busy. It waits outside the transcript
 * and the native queue until the current turn settles, then enters the ordinary send flow.
 */
export type QueuedMessage = {
  /** Client nonce: also the submission identity used once it is dispatched. */
  id: string;
  conversationId: string;
  /** Single chat recipient; for a group, the first recipient (see botIds). */
  botId: string;
  /** Every recipient the message wakes. Single chat has exactly one. */
  botIds: string[];
  text: string;
  /** Structured mention chips carried by the original composer send. */
  mentions?: unknown[];
  replyToMessageId?: string;
  replyQuote?: string;
  attachmentIds?: string[];
  /** 资料仓库 sources picked with this message, applied when it is dispatched. */
  contextSourceIds?: string[];
  /** Display names of those sources, so the message bubble can show them once delivered. */
  contextSources?: ContextSourceRef[];
  /** Bots this message named with @, kept for the delivered bubble's mention styling. */
  botMentions?: { id: string; name: string }[];
  /** Non-Bot references it named with @, kept for the delivered bubble's pills. */
  mentionRefs?: MentionRef[];
  attachments?: QueuedAttachment[];
  imageHandling?: "confirm" | "file";
  /** Raw composer draft and bindings, restored when the reader takes the message back. */
  draftText?: string;
  draftBindings?: unknown[];
  /** Delivery order within the conversation; lower goes first. */
  position: number;
  /** Why the last delivery attempt failed; the row stays visible with this until acted on. */
  error?: string;
  failedAt?: number;
  createdAt: number;
  updatedAt?: number;
};

export type QueueState = {
  items: QueuedMessage[];
  paused: boolean;
};

export type FileBatchInput = {
  id: string;
  botId: string;
  conversationId: string;
  instruction: string;
  attachmentIds: string[];
};

export type FileBatch = FileBatchInput & {
  createdAt: number;
  items: {
    attachmentId: string;
    name: string;
    submissionId: string;
    taskId: string;
    accepted?: boolean;
    retries?: number;
  }[];
};

export type FileBatchReceipt = GroupReceipt & { batch: FileBatch };

export type ContextShare = {
  id: string;
  sourceConversationId: string;
  destinationConversationId: string;
  messageIds: string[];
  createdAt: number;
  revokedAt?: number;
};

export type ContextPassage = {
  messageId: string;
  conversationId: string;
  conversationTitle: string;
  scope: "private" | "group" | "shared";
  role: Message["role"];
  botId?: string;
  botName?: string;
  text: string;
  createdAt: number;
};

export type Snapshot = {
  bots: Bot[];
  conversations: Conversation[];
  tasks: Task[];
  interactions: Interaction[];
  notifications: ResultNotification[];
  fileBatches: FileBatch[];
  cursor: number;
  /** Per-conversation read boundary, so the sidebar and transcript agree after a refresh. */
  readState: ReadState[];
  /** User emoji replies, kept as rows beside the message they answer. */
  feedback: StoredFeedback[];
  /** Newest message seq per conversation, so an unread dot can be derived without loading messages. */
  lastMessageSeq: Record<string, number>;
  /** Newest message per conversation, so a sidebar row can preview it without loading the thread. */
  lastMessages: Record<string, LastMessagePreview>;
  /** Newest assistant reply per conversation, so the sidebar can order Bots by last reply. */
  lastReplyAt?: Record<string, number>;
  /** Bot-to-Bot letters, so peer lines and answer cards survive a refresh. */
  peerLetters?: PeerLetter[];
};

/** A conversation's newest visible message, reduced to what a sidebar row shows. */
export type LastMessagePreview = {
  role: Message["role"];
  /** The message's own text: the first non-empty text blocks, joined as one line. */
  text: string;
  createdAt: number;
};

export type ReadState = {
  id: string;
  conversationId: string;
  lastReadSeq: number;
  unread: boolean;
  updatedAt?: number;
};

/**
 * The reasons a down vote may blame. Mirrors `FEEDBACK_REASONS` in `@livingbot/contracts`;
 * this package deliberately keeps its own copy instead of depending on the contract graph
 * (zod and the whole RPC surface) for eight strings. The local service validates against
 * this list, so a new reason has to be added here too or local mode rejects it outright.
 */
export const FEEDBACK_REASON_CODES = [
  "misunderstood_question",
  "wrong_context",
  "vague_answer",
  "unprofessional",
  "too_slow",
  "repeated_mistake",
  "forgot",
  "other",
  // Retired codes stay accepted so earlier stored verdicts still read back.
  "code_error",
  "code_format",
] as const;

export type FeedbackReasonCode = (typeof FEEDBACK_REASON_CODES)[number];

/** Mirrors `FEEDBACK_NOTE_MAX_LENGTH` in `@livingbot/contracts`. */
export const FEEDBACK_NOTE_MAX_LENGTH = 2000;

/** What the reader meant by an up vote: plain praise, a reusable method, or a personal taste. */
export const UPVOTE_INTENTS = ["praise", "method", "preference"] as const;
export type UpvoteIntent = (typeof UPVOTE_INTENTS)[number];

/** One reader's quality verdict on a bot reply, kept beside the transcript, not in it. */
export type StoredFeedback = {
  id: string;
  conversationId: string;
  messageId: string;
  sentiment: "up" | "down";
  reasons: FeedbackReasonCode[];
  note?: string;
  /** Up votes only: what the reader asked to remember; absent means plain praise. */
  intent?: UpvoteIntent;
  createdAt: number;
  updatedAt: number;
};

// ---- Up-vote records (点赞记录) ----

export type UpvoteStatus = "pending" | "processing" | "done" | "failed" | "withdrawn" | "removed";

export type UpvoteOutcome = {
  kind: "skill" | "memory";
  /** One plain-language line for the reader (no paths, file names or internal terms). */
  summary: string;
  skillName?: string;
  /** Workspace-relative files changed through the dedicated write entry. */
  files: string[];
  /** Snapshot ids of those changes (the record's change ids). */
  snapshotIds: string[];
};

/** A reader's up vote on one bot reply, plus what the Bot tidied up from it. */
export type UpvoteRecord = {
  id: string;
  messageId: string;
  conversationId: string;
  botId: string;
  botName: string;
  /** Snapshot of the up-voted reply text (for the list row and the tidy-up job). */
  messageText: string;
  intent: UpvoteIntent;
  note?: string;
  status: UpvoteStatus;
  outcome?: UpvoteOutcome;
  /** Plain-language reason the tidy-up could not finish. */
  failure?: string;
  internalConversationId?: string;
  /** Files the Bot changed through the dedicated write entry, with the pre-change snapshot. */
  changes: FeedbackTicketChange[];
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  withdrawnAt?: number;
};

/** One row in the up-vote list (no file contents; details load on demand). */
export type UpvoteListRow = {
  id: string;
  messageId: string;
  conversationId: string;
  botId: string;
  botName: string;
  botColor?: string;
  messageExcerpt: string;
  intent: UpvoteIntent;
  note?: string;
  status: UpvoteStatus;
  outcome?: {
    kind: "skill" | "memory";
    summary: string;
    skillName?: string;
    files: string[];
  };
  failure?: string;
  /** True when the record changed files that can still be restored. */
  canUndo?: boolean;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  withdrawnAt?: number;
};

// ---- Down-vote feedback tickets (点踩反馈处理单) ----

/** A small structured diagram attached to what the user is told; drawn by the client. */
export type FeedbackViz =
  | {
      kind: "compare";
      title?: string;
      before: { label: string; value: string };
      after: { label: string; value: string };
    }
  | { kind: "steps"; title?: string; steps: string[] }
  | {
      kind: "checklist";
      title?: string;
      items: { text: string; result: "pass" | "fail" | "skip"; detail?: string }[];
    };

export type FeedbackOutcomeCard = { ticketId: string; viz?: FeedbackViz };

/** What the owner Bot or the super admin declares with each letter; the system only reads this field. */
export type FeedbackVerdict =
  | "提出方案"
  | "申请无法根因修复"
  | "声明无法安全复验"
  | "提交验证"
  | "需修改"
  | "同意"
  | "同意（无法根因修复）"
  | "同意（无法安全复验）"
  | "确认改动"
  | "验证通过"
  | "验证不通过";

export const OWNER_FEEDBACK_VERDICTS = [
  "提出方案",
  "申请无法根因修复",
  "声明无法安全复验",
  "提交验证",
] as const satisfies readonly FeedbackVerdict[];
export const ADMIN_FEEDBACK_VERDICTS = [
  "需修改",
  "同意",
  "同意（无法根因修复）",
  "同意（无法安全复验）",
  "确认改动",
  "验证通过",
  "验证不通过",
] as const satisfies readonly FeedbackVerdict[];
export const FEEDBACK_VERDICTS = [...OWNER_FEEDBACK_VERDICTS, ...ADMIN_FEEDBACK_VERDICTS] as const;

export type FeedbackLetter = {
  id: string;
  ticketId: string;
  role: "owner" | "reviewer";
  fromBotId: string;
  fromBotName: string;
  toBotId: string;
  toBotName: string;
  verdict: FeedbackVerdict;
  subject: string;
  body: string;
  round: number;
  createdAt: number;
};

export type FeedbackTicketStage = "discussion" | "fixing" | "verifying" | "delivering" | "closed";

export type FeedbackTicketOutcome =
  | "resolved"
  | "not_root_fixable"
  | "unverifiable"
  | "unresolved"
  | "no_agreement"
  /** The reader withdrew the down vote before the ticket finished; its work was stopped. */
  | "withdrawn";

export type FeedbackTicketChange = {
  id: string;
  /** Workspace-relative path of the file the Bot changed through the dedicated write tool. */
  path: string;
  /** Content before this ticket first touched the file; null when the file was created. */
  before: string | null;
  after: string;
  changedAt: number;
  undone?: boolean;
  undoneAt?: number;
};

export type FeedbackTicketLogEntry = {
  at: number;
  text: string;
  tone?: "info" | "ok" | "warn";
};

export type FeedbackOutcomeMessage = {
  text: string;
  viz?: FeedbackViz;
  updatedAt: number;
  messageId?: string;
};

export type FeedbackTicket = {
  id: string;
  messageId: string;
  conversationId: string;
  botId: string;
  botName: string;
  /** The Bot's avatar colour, filled in on read so the record wears the same face as the chat. */
  botColor?: string;
  adminBotId: string;
  adminBotName: string;
  /** No second person reviewed this ticket (the downvoted Bot is the super admin itself). */
  noSecondReview?: boolean;
  reasons: FeedbackReasonCode[];
  note?: string;
  stage: FeedbackTicketStage;
  /** Set once the outcome is determined (before the final message is written). */
  outcome?: FeedbackTicketOutcome;
  /** Which side the system is waiting for; absent once closed. */
  awaiting?: "owner" | "reviewer";
  /** Proposal letters sent by the owner; one Bot letter plus one admin reply = one round. */
  round: number;
  reworkCount: number;
  /** Super admin agreed the verification cannot be re-run safely. */
  allowUnverified?: boolean;
  internalConversationId: string;
  plan?: string;
  evidenceDir?: string;
  changes: FeedbackTicketChange[];
  log: FeedbackTicketLogEntry[];
  delivery?: FeedbackOutcomeMessage;
  notice?: FeedbackOutcomeMessage;
  deliveredMessageId?: string;
  dismissedAt?: number;
  reopenCount?: number;
  /** Note the user added while the reviewer was reading; shown in the owner's next turn. */
  pendingUserUpdate?: { reasons: FeedbackReasonCode[]; note?: string; at: number };
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
};

/** What either side declares with a design-review letter; the system advances only on this field. */
export type DesignReviewVerdict = "提交方案" | "同意" | "需修改";
export const DESIGNER_DESIGN_VERDICTS = ["提交方案"] as const satisfies readonly DesignReviewVerdict[];
export const ADMIN_DESIGN_VERDICTS = ["同意", "需修改"] as const satisfies readonly DesignReviewVerdict[];
export const DESIGN_REVIEW_VERDICTS = [
  ...DESIGNER_DESIGN_VERDICTS,
  ...ADMIN_DESIGN_VERDICTS,
] as const;

export type DesignReviewLetter = {
  id: string;
  ticketId: string;
  role: "owner" | "reviewer";
  fromBotId: string;
  fromBotName: string;
  toBotId: string;
  toBotName: string;
  verdict: DesignReviewVerdict;
  subject: string;
  body: string;
  round: number;
  createdAt: number;
};

export type DesignReviewStage = "reviewing" | "revising" | "finalized";

export type DesignReviewLogEntry = {
  at: number;
  text: string;
  tone?: "info" | "ok" | "warn";
};

export type DesignReview = {
  id: string;
  /** The user conversation where the dashboard was requested and where building resumes. */
  conversationId: string;
  botId: string;
  botName: string;
  /** The Bot's avatar colour, filled in on read so the record wears the same face as the chat. */
  botColor?: string;
  adminBotId: string;
  adminBotName: string;
  /** The designer itself is the super admin: review is skipped and the plan is final at once. */
  noSecondReview?: boolean;
  title: string;
  /** Latest user request in the original conversation, captured at submission for the reviewer. */
  request?: string;
  stage: DesignReviewStage;
  /** Which side the system is waiting for; absent once finalized. */
  awaiting?: "owner" | "reviewer";
  /** Proposal rounds submitted so far (1..maxRounds). */
  round: number;
  maxRounds: number;
  internalConversationId: string;
  /** Latest submitted text plan and static preview HTML. */
  plan: string;
  previewHtml: string;
  /** The review budget ran out while the reviewer still asked for changes; the last plan is final. */
  forced?: boolean;
  finalizedAt?: number;
  dismissedAt?: number;
  log: DesignReviewLogEntry[];
  createdAt: number;
  updatedAt: number;
};

export type QuestionField = {
  id: string;
  header: string;
  question: string;
  options: { label: string; value: string; description?: string }[];
  multiSelect: boolean;
  allowOther: boolean;
};

export type Interaction = {
  id: string;
  engineId: string;
  kind: "question" | "approval" | "plugin-approval";
  taskId: string;
  conversationId: string;
  sessionKey: string;
  runId: string;
  generation: number;
  title: string;
  /** Public input metadata only. Values travel through the credential endpoint. */
  secureInput?: {
    name: string;
    allowedHosts: string[];
    connection?: {
      name: string;
      target: "env" | "headers";
      fields: { key: string; label: string }[];
    };
  };
  resolutionId?: string;
  /**
   * Account sign-in of one shared connection, performed by the user in the chat
   * card. It never carries credentials: the card starts the native sign-in.
   */
  signIn?: { name: string };
  /** Display-only fields from the native exec approval request, never authorization inputs. */
  approval?: {
    taskTitle?: string;
    command?: string;
    host?: string;
    cwd?: string;
    warningText?: string;
    commandAnalysis?: {
      commandCount?: number;
      nestedCommandCount?: number;
      riskKinds: string[];
      warningLines: string[];
    };
  };
  /** Display-only fields from a shared-group (plugin) approval request. */
  pluginApproval?: {
    title: string;
    description: string;
    severity?: "info" | "warning" | "critical";
    scope?: string;
    toolName?: string;
    groupTitle?: string;
    botName?: string;
    /** True only for approvals that came from a shared-group session. */
    sharedGroup?: boolean;
  };
  questions: QuestionField[];
  decisions: ("allow-once" | "allow-always" | "deny")[];
  status: "pending" | "answering" | "answered" | "cancelled" | "expired" | "unavailable";
  createdAt: number;
  expiresAt: number;
  answer?: {
    answers?: Record<string, string[]>;
    decision?: "allow-once" | "allow-always" | "deny";
  };
};

export type InteractionAnswer =
  | { resolutionId: string; answers: Record<string, string[]> }
  | { resolutionId: string; decision: "allow-once" | "allow-always" | "deny" }
  | { resolutionId: string; cancel: true };

// ---- Run insights (运行看板) ----

/** Which runs the board counts: all, ordinary conversations, routines, or delegated work. */
export type InsightsSource = "all" | "chat" | "routine" | "delegation";

export type InsightsRunOutcome = "completed" | "failed" | "cancelled" | "interrupted" | "active";

export type InsightsTokenSummary = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  calls: number;
  /** Reported cost; stays 0 with priced=false when the provider recorded no pricing. */
  cost: number;
  priced: boolean;
};

export type InsightsModelSummary = {
  calls: number;
  failed: number;
  durationP50Ms: number | null;
  ttfbP50Ms: number | null;
};

export type InsightsMetrics = {
  runs: number;
  completed: number;
  failed: number;
  cancelled: number;
  interrupted: number;
  active: number;
  /** completed / (completed + failed); null when there is no finished outcome. */
  successRate: number | null;
  durationSamples: number;
  durationP50Ms: number | null;
  durationP90Ms: number | null;
  firstResponseSamples: number;
  firstResponseP50Ms: number | null;
  queueSamples: number;
  queueP50Ms: number | null;
  toolCalls: number;
  toolFailed: number;
  /** Derived count: runs whose id carries the `retry:engine:` prefix. */
  retries: number;
  model: InsightsModelSummary;
  tokens: InsightsTokenSummary;
};

export type InsightsPoint = {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  from: number;
  to: number;
  runs: number;
  completed: number;
  failed: number;
  cancelled: number;
  interrupted: number;
  active: number;
  durationP50Ms: number | null;
  durationP90Ms: number | null;
  firstResponseP50Ms: number | null;
  queueP50Ms: number | null;
  toolCalls: number;
  tokensTotal: number;
  /** Run-level throughput (output tokens ÷ run duration) on this day. */
  runSpeedP50: number | null;
  runSpeedN: number;
  /** Generation-phase speed (Σ output tokens ÷ Σ decode time) on this day; null without usable calls. */
  outputSpeed: number | null;
  outputSpeedN: number;
  sources: Record<"chat" | "routine" | "delegation", InsightsOutcomeCounts>;
};

export type InsightsOutcomeCounts = {
  runs: number;
  completed: number;
  failed: number;
  cancelled: number;
  interrupted: number;
  active: number;
};

/** A median/P90 speed sample; n < 3 is shown as insufficient. */
export type InsightsSpeed = { p50: number | null; p90: number | null; n: number };

/**
 * Generation-phase speed (decode only), the same definition as the harness
 * readout: total output tokens ÷ total time spent streaming them. Each call's
 * streaming time is its duration minus its time to first byte, so first-token
 * wait and tool execution are excluded; pooled (token-weighted), not averaged.
 */
export type InsightsOutputSpeed = {
  speed: number | null;
  outputTokens: number;
  decodeMs: number;
  /** Calls with a first-byte timestamp and positive decode time. */
  n: number;
};

export type InsightsBreakdownRow = {
  kind: "bot" | "routine";
  id: string;
  name: string;
  botId: string;
  botName: string;
  routineId?: string;
  type: "chat" | "routine";
  metrics: InsightsMetrics;
  /** Run-level throughput (output tokens ÷ run duration) for this row's completed runs. */
  runSpeed: InsightsSpeed;
  /** Same row over the previous period, for change columns. */
  previous?: { runs: number; failed: number; durationP50Ms: number | null };
};

export type InsightsToolRow = { name: string; calls: number; failed: number; share: number };

export type InsightsFeedbackEntry = {
  sentiment: "up" | "down";
  reasons: string[];
  note?: string;
  createdAt: number;
  botId?: string;
  botName?: string;
};

export type InsightsFeedback = {
  up: number;
  down: number;
  recent: InsightsFeedbackEntry[];
};

export type InsightsRunRow = {
  runId: string;
  taskId: string;
  conversationId: string;
  botId: string;
  botName: string;
  routineId?: string;
  routineName?: string;
  source: "chat" | "routine" | "delegation";
  title: string;
  outcome: InsightsRunOutcome;
  createdAt: number;
  endedAt?: number;
  durationMs: number | null;
  queueMs: number | null;
  firstResponseMs: number | null;
  toolCalls: number;
  error?: string;
};

export type InsightsAux = {
  tools: InsightsToolRow[];
  feedback: InsightsFeedback;
  failures: InsightsRunRow[];
  slowest: InsightsRunRow[];
  /** Plain-language caveats the page shows under the auxiliary area. */
  notes: string[];
};

export type InsightsSummary = {
  range: { from: number; to: number; previousFrom: number; previousTo: number };
  filters: { botId: string | null; source: InsightsSource };
  options: {
    bots: { id: string; name: string; color: string }[];
    routines: { id: string; name: string; botId: string }[];
  };
  metrics: InsightsMetrics;
  previous: InsightsMetrics;
  series: InsightsPoint[];
  previousSeries: InsightsPoint[];
  breakdown: InsightsBreakdownRow[];
  aux: InsightsAux;
  /** Kernel usage that maps to no current Bot; totals above exclude it. */
  unassignedTokens: InsightsTokenSummary;
  /** The three sources side by side, with their own run and token figures. */
  bySource: { source: "chat" | "routine" | "delegation"; metrics: InsightsMetrics }[];
  /** Token usage per model in the selected range. */
  byModel: InsightsTokenBreakdownRow[];
  toolSummary: { calls: number; failed: number; toolCount: number; runsWithTools: number };
  /** Run-level throughput across completed runs: output tokens ÷ run duration. */
  runSpeed: InsightsSpeed;
  /** Generation-phase output speed (decode only), pooled across model calls in the range. */
  outputSpeed: InsightsOutputSpeed;
  /** Non-routine breakdown for the tasks tab; respects the Bot filter but not the source filter. */
  nonRoutine: {
    chat: {
      /** Distinct conversations with at least one chat run in the range. */
      conversations: number;
      runs: number;
      /** Visible user submissions on those runs' tasks inside the range. */
      submissions: number;
      avgTurnsPerConversation: number | null;
      feedback: { up: number; down: number };
      /** completed ÷ (completed + failed) across ordinary-chat runs; null without finished runs. */
      successRate: number | null;
      firstResponseSamples: number;
      firstResponseP50Ms: number | null;
      toolCalls: number;
      tokensTotal: number;
      /** Run-level throughput of ordinary-chat runs (output tokens ÷ run duration). */
      runSpeed: InsightsSpeed;
      /** Per-Bot ordinary-chat performance, ranked by run count. */
      byBot: {
        botId: string;
        botName: string;
        runs: number;
        successRate: number | null;
        firstResponseP50Ms: number | null;
        firstResponseSamples: number;
        tokensTotal: number;
      }[];
    };
    delegation: {
      runs: number;
      bots: number;
      executors: {
        executor: string;
        runs: number;
        completed: number;
        failed: number;
        successRate: number | null;
      }[];
    };
  };
  /** Set when the request focused the lower sections on one calendar day. */
  focus?: { day: string; from: number; to: number } | null;
};

export type InsightsDetail = {
  range: InsightsSummary["range"];
  filters: { botId: string | null; source: InsightsSource };
  target: {
    kind: "bot" | "routine";
    id: string;
    name: string;
    botId: string;
    botName: string;
    routineId?: string;
  };
  metrics: InsightsMetrics;
  previous: InsightsMetrics;
  series: InsightsPoint[];
  previousSeries: InsightsPoint[];
  /** Routine rows of the Bot (empty for a routine target). */
  routines: InsightsBreakdownRow[];
  /** The Bot's non-routine runs (ordinary conversations and delegations); null for a routine target. */
  chat: InsightsBreakdownRow | null;
  runs: InsightsRunRow[];
  aux: InsightsAux;
  runSpeed: InsightsSpeed;
  /** Generation-phase output speed (decode only), pooled across this target's model calls. */
  outputSpeed: InsightsOutputSpeed;
  /** Kernel usage that maps to no current Bot; totals above exclude it. */
  unassignedTokens: InsightsTokenSummary;
};

export type InsightsRunsResponse = {
  runs: InsightsRunRow[];
  total: number;
};

export type InsightsDigest = {
  date: string;
  from: number;
  to: number;
  metrics: InsightsMetrics;
  breakdown: { kind: "bot" | "routine"; name: string; botName: string; metrics: InsightsMetrics }[];
  tools: InsightsToolRow[];
  failures: InsightsRunRow[];
  slowest: InsightsRunRow[];
  notes: string[];
  unassignedTokens: InsightsTokenSummary;
};

// ---- Run insights v2 (board tabs) ----

export type InsightsToolCategory = "builtin" | "connector" | "skill" | "action";

export type InsightsSourceBucket = "chat" | "routine" | "delegation" | "other" | "unassigned";

export type InsightsTokenSlice = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  calls: number;
};

export type InsightsTokenDayPoint = InsightsTokenSlice & {
  day: string;
  models: Record<string, InsightsTokenSlice>;
  sources: Record<InsightsSourceBucket, InsightsTokenSlice>;
  bots: Record<string, InsightsTokenSlice>;
};

export type InsightsTokenBreakdownRow = {
  key: string;
  label: string;
  botId?: string;
  slice: InsightsTokenSlice;
  share: number;
  runs?: number;
  avgPerRun: number | null;
  previousTotal: number | null;
  change: number | null;
  priced: boolean;
};

export type InsightsOtherKind = "voice" | "cron" | "subagent" | "other";

export type InsightsOtherBreakdownRow = {
  key: InsightsOtherKind;
  label: string;
  slice: InsightsTokenSlice;
};

export type InsightsSessionTokenRow = {
  sessionId: string;
  botId: string | null;
  botName: string;
  source: InsightsSourceBucket;
  title: string;
  startedAt: number;
  endedAt: number;
  slice: InsightsTokenSlice;
  /** Median end-to-end Tok/S of model calls that carry an output token count. */
  speedP50: number | null;
  speedN: number;
  /** Median run-level throughput of the runs in this session. */
  runSpeedP50: number | null;
  runSpeedN: number;
  taskId?: string;
  runId?: string;
};

export type InsightsTokensResponse = {
  range: { from: number; to: number; previousFrom: number; previousTo: number };
  filters: { botId: string | null; source: InsightsSource };
  summary: InsightsTokenSummary;
  previous: InsightsTokenSummary;
  /** Distinct sessions with attributed usage in the slice, before the top-10 cut. */
  sessions: number;
  series: InsightsTokenDayPoint[];
  previousSeries: InsightsTokenDayPoint[];
  byModel: InsightsTokenBreakdownRow[];
  bySource: InsightsTokenBreakdownRow[];
  /** What makes up the "other" source bucket: voice assistant backend, cron, subagents… */
  otherBreakdown: InsightsOtherBreakdownRow[];
  byBot: InsightsTokenBreakdownRow[];
  topSessions: InsightsSessionTokenRow[];
  speed: {
    calls: {
      p50: number | null;
      p90: number | null;
      ttfbP50: number | null;
      n: number;
      hasData: boolean;
    };
    runs: InsightsSpeed;
    /** Generation-phase speed (decode only), pooled across the range's valid calls. */
    output: InsightsOutputSpeed;
    series: { day: string; p50: number | null; p90: number | null; n: number }[];
    previousSeries: { day: string; p50: number | null; p90: number | null; n: number }[];
    byModel: {
      model: string;
      p50: number | null;
      p90: number | null;
      calls: number;
      outputTokens: number;
      ttfbP50: number | null;
    }[];
    bySource: {
      source: InsightsSourceBucket;
      p50: number | null;
      p90: number | null;
      calls: number;
      outputTokens: number;
    }[];
  };
  unassigned: InsightsTokenSummary;
  notes: string[];
};

export type InsightsToolBoardRow = {
  tool: string;
  alias: string;
  target: string;
  category: InsightsToolCategory;
  connector: string | null;
  calls: number;
  failed: number;
  failureRate: number;
  share: number;
  avgDurationMs: number | null;
  durationSamples: number;
  botCount: number;
  lastAt: number | null;
  bots: { botId: string; botName: string; calls: number; failed: number }[];
  trend: { day: string; calls: number }[];
};

export type InsightsToolInstalled = {
  tool: string;
  alias: string;
  category: InsightsToolCategory;
  connector: string | null;
  source: string;
};

export type InsightsRareTool = {
  tool: string;
  alias: string;
  category: InsightsToolCategory;
  connector: string | null;
  source?: string;
  calls: number;
  lastAt: number | null;
  daysSince: number | null;
  installed: boolean;
};

export type InsightsToolsSummary = {
  calls: number;
  failed: number;
  failureRate: number;
  toolCount: number;
  avgToolsPerRun: number;
  runsWithToolsShare: number | null;
  avgDurationMs: number | null;
  durationSamples: number;
};

export type InsightsToolsResponse = {
  range: { from: number; to: number; previousFrom: number; previousTo: number };
  filters: { botId: string | null; source: InsightsSource };
  summary: InsightsToolsSummary;
  previous: InsightsToolsSummary;
  series: {
    day: string;
    calls: number;
    failed: number;
    categories: Record<InsightsToolCategory, number>;
    top: Record<string, number>;
    other: number;
  }[];
  trendTools: string[];
  byCategory: { category: InsightsToolCategory; calls: number; failed: number; share: number }[];
  tools: InsightsToolBoardRow[];
  rare: {
    never: InsightsRareTool[];
    seldom: InsightsRareTool[];
    stale: InsightsRareTool[];
  };
  catalog: { tools: number; connectors: number; skills: number };
  notes: string[];
};

export type InsightsActivityDay = {
  day: string;
  runs: number;
  failed: number;
  tokens: number;
  toolCalls: number;
  toolsFailed: number;
};

export type InsightsActivityResponse = { days: InsightsActivityDay[] };

export type InsightsConnectorToolRow = {
  tool: string;
  alias: string;
  calls: number;
  failed: number;
  avgDurationMs: number | null;
};

export type InsightsAbilityConnectorRow = {
  id: string;
  name: string;
  enabled: boolean;
  connected: boolean;
  state: "connected" | "configured" | "disabled" | "unknown";
  reason?: string;
  calls: number;
  failed: number;
  failureRate: number;
  avgDurationMs: number | null;
  durationSamples: number;
  botCount: number;
  botIds: string[];
  lastAt: number | null;
  topTools: InsightsConnectorToolRow[];
  tools: InsightsConnectorToolRow[];
};

export type InsightsAbilitySkillRow = {
  name: string;
  alias: string;
  source?: string;
  /** False when the read target is not in the installed skill inventory. */
  installed: boolean;
  calls: number;
  failed: number;
  failureRate: number;
  botCount: number;
  lastAt: number | null;
  avgDurationMs: number | null;
  durationSamples: number;
};

export type InsightsAbilitiesResponse = {
  range: { from: number; to: number; previousFrom: number; previousTo: number };
  filters: { botId: string | null; source: InsightsSource };
  summary: {
    installed: { skills: number; connectors: number; tools: number; total: number };
    used: { skills: number; connectors: number; tools: number; total: number };
    coverage: number | null;
    zeroUsed: number;
    uses: number;
    bots: number;
  };
  connectors: InsightsAbilityConnectorRow[];
  skills: {
    used: InsightsAbilitySkillRow[];
    unused: { name: string; alias: string; source: string }[];
    installed: number;
    usedCount: number;
  };
  tools: { installed: number; used: number };
  notes: string[];
};

/** One tool-timing sample written by the native after_tool_call hook. */
export type ToolUsageRecord = {
  id: string;
  toolCallId: string;
  /** Normalized tool name, matching the kernel tool aggregation. */
  toolName: string;
  target?: string;
  category?: InsightsToolCategory;
  agentId: string;
  sessionKey?: string;
  runId?: string;
  durationMs: number;
  error?: string;
  /** Redacted parameter summary of the call (keys + short values), never secrets. */
  input?: string;
  at: number;
  recordedAt: number;
};

// ---------------------------------------------------------------------------
// Remote collaboration (shared groups across LivingBot installations)
// ---------------------------------------------------------------------------

export type SharedGroup = {
  id: string;
  title: string;
  ownerMemberId: string;
  botIds: string[];
  /** Read-only folders the group's Bot may read (absolute paths on this host). */
  readFolders: string[];
  /** Conversation that carries this shared group's messages. */
  conversationId: string;
  /** Rotated to give a shared Bot a fresh native session (clearing context or switching to persistent sessions). */
  contextEpoch: number;
  /** @deprecated No longer read: shared Bots keep one persistent session per group. */
  contextLimit?: number;
  /** Set once a group runs on the persistent Bot session model. */
  sessionMode?: "persistent";
  /** Last issued stable message sequence; deletion never resets or reuses it. */
  messageSeq?: number;
  maxFileBytes?: number;
  createdAt: number;
  sharedAt?: number;
  /** Bot context was cleared at this time; earlier messages are not sent to Bots. */
  contextClearedAt?: number;
  disbandedAt?: number;
};

export type SharedGroupMember = {
  id: string;
  groupId: string;
  displayName: string;
  devicePubKey: string;
  role: "owner" | "member";
  status: "active" | "removed";
  invitedBy?: string;
  joinedAt: number;
  lastSeenAt?: number;
  removedAt?: number;
};

export type SharedGroupInvite = {
  id: string;
  groupId: string;
  codeHash: string;
  createdBy: string;
  createdAt: number;
  /** 0 means the invite never expires. */
  expiresAt: number;
  /** @deprecated No longer limits use; kept for old records. */
  maxUses?: number;
  /** How many members joined through this invite. */
  uses: number;
  revokedAt?: number;
};

/** A guest whose invite expired asks the host to extend it. */
export type SharedGroupRenewalRequest = {
  id: string;
  groupId: string;
  inviteId: string;
  devicePubKey: string;
  displayName: string;
  createdAt: number;
  status: "pending" | "dismissed" | "renewed";
  /** Last time the host panel surfaced this request (one reminder per hour). */
  remindedAt?: number;
};

export type SharedGroupToken = {
  id: string;
  groupId: string;
  memberId: string;
  tokenHash: string;
  issuedAt: number;
  revokedAt?: number;
};

export type SharedGroupAudit = {
  id: string;
  groupId: string;
  at: number;
  actorId: string;
  action: string;
  detail: string;
};

export type SharedGroupFile = {
  id: string;
  groupId: string;
  conversationId: string;
  messageId: string;
  botId: string;
  name: string;
  size: number;
  path: string;
  sha256: string;
  mediaType: string;
  createdAt: number;
};

export type RemoteGroupRecord = {
  id: string;
  hostOrigin: string;
  hostDeviceId: string;
  groupId: string;
  groupTitle: string;
  memberId: string;
  displayName: string;
  /** Bearer token issued by the host for this device; kept only in this local store. */
  memberToken: string;
  joinedAt: number;
  /** Highest stable message sequence this device has received; undefined until the first sync. */
  cursor?: number;
  /** Whether the host still holds messages older than the oldest one cached here. */
  hasOlder?: boolean;
  /** Highest stable message sequence this device has marked as read. */
  lastReadSeq?: number;
  lastSyncedAt?: number;
  state?: "active" | "removed" | "left" | "disbanded";
  online?: boolean;
  lastError?: string;
  members?: RemoteGroupMemberView[];
  bots?: RemoteGroupBotView[];
  updatedAt?: number;
};

export type RemoteGroupMemberView = {
  id: string;
  displayName: string;
  role: "owner" | "member";
  status: "active" | "removed";
  online: boolean;
  invitedBy?: string;
  lastSeenAt?: number;
};

export type RemoteGroupBotView = {
  id: string;
  name: string;
  avatarSet?: string;
  color?: string;
};

export type RemoteOutboxRecord = {
  id: string;
  groupId: string;
  clientMsgId: string;
  text: string;
  createdAt: number;
  status: "pending" | "sent" | "failed";
};

export type RemoteCachedMessage = {
  id: string;
  groupId: string;
  hostMessageId: string;
  seq: number;
  role: "user" | "assistant" | "system";
  author: MessageAuthor;
  text: string;
  blocks: {
    id: string;
    kind: "text" | "file" | "tool";
    text?: string;
    fileId?: string;
    name?: string;
    mediaType?: string;
    size?: number;
    title?: string;
  }[];
  createdAt: number;
  updatedAt?: number;
  final?: boolean;
  clientMsgId?: string;
  pending?: boolean;
  /** Local-only send state for messages still sitting in this device's outbox. */
  outboxStatus?: "pending" | "failed";
  /** Local outbox row id, so a failed message can be retried or dropped. */
  outboxId?: string;
  /** Local-only hint from the host about this message (e.g. an unmatched @ target). */
  notice?: string;
};

/* ============================================================
   目标模式（Goal Mode）
   ============================================================ */

export type GoalStatus = "aligning" | "active" | "paused" | "achieved" | "aborted" | "superseded";

export type GoalMetricDirection = "gte" | "lte" | "eq" | "range";

/** One measurable line of an alignment brief, and the only source of truth for how it is measured. */
export type GoalMetric = {
  id: string;
  name: string;
  unit: string;
  direction: GoalMetricDirection;
  /** Single number, or `[low, high]` when direction is `range`. */
  target: number | [number, number];
  /** Read-only measurement recipe (whitelisted command + which column to read). */
  measure: string;
  currentValue?: number;
  measuredAt?: number;
};

/** User-set rules that can only tighten what the supervisor may proxy. Defaults are all empty. */
export type GoalHardRules = {
  requireUserFor: GoalActionKind[];
  requireUserPaths: string[];
};

/** The alignment brief: the goal's birth certificate, confirmed by the user on its card. */
export type GoalBrief = {
  id: string;
  goalId: string;
  version: number;
  status: "pending_user" | "confirmed" | "withdrawn";
  summary: string;
  kind: "outcome" | "maintain";
  metrics: GoalMetric[];
  constraints: string[];
  acceptance: string;
  inspection?: { cadenceMinutes: number };
  note?: string;
  decisionId?: string;
  confirmedAt?: number;
  createdAt: number;
};

/**
 * 实施方案草案：CEO 在目标首页的常驻对话里对齐目标后给出的实施方案（含预算估算与步骤）。
 * 用户在卡片上点「确认并开项目」之前只是草稿，不会创建目标，也不会开项目群。
 */
export type GoalDraft = {
  id: string;
  /** 常驻 CEO 对话的会话 id。 */
  conversationId: string;
  status: "pending_user" | "confirmed" | "withdrawn";
  /** 项目名（确认后就是项目群标题）。 */
  title: string;
  /** 用户的原话。 */
  intent: string;
  summary: string;
  kind: "outcome" | "maintain";
  metrics: GoalMetric[];
  constraints: string[];
  acceptance: string;
  /** 实施方案的步骤（每条一句话）。 */
  steps: string[];
  /** 预算估算分项与合计。 */
  budget: {
    items: { label: string; amountCny: number }[];
    totalCny: number;
    note?: string;
  };
  note?: string;
  createdAt: number;
  updatedAt: number;
  confirmedAt?: number;
  confirmedGoalId?: string;
  confirmedConversationId?: string;
};

export type Goal = {
  id: string;
  /** Project group name: drafted by the supervisor, renameable by the user. */
  title: string;
  /** The user's original sentence, kept verbatim. */
  intent: string;
  /** 1:1 with `Conversation.goalId`. */
  conversationId: string;
  status: GoalStatus;
  brief?: GoalBrief;
  /** 0 until a brief is confirmed; a new goal from a scope change starts at v1 again. */
  briefVersion: number;
  interviewRounds: number;
  pausedAt?: number;
  hardRules: GoalHardRules;
  supersedesId?: string;
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
  closeReason?: string;
};

export type GoalTaskStatus =
  | "open"
  | "assigned"
  | "plan_pending"
  | "authorized"
  | "submitted"
  | "rework"
  | "blocked"
  | "done"
  | "cancelled";

export type GoalTaskSuspension = "budget" | "approval" | "recruit" | "escalated" | "paused" | "unpriced";

export type GoalTask = {
  id: string;
  goalId: string;
  title: string;
  brief: string;
  assigneeBotId?: string;
  assignReason?: string;
  status: GoalTaskStatus;
  suspendedOn?: GoalTaskSuspension;
  resumeTo?: GoalTaskStatus;
  activePlanId?: string;
  /** The only storage of the task's hard cap: approved amount, or edited on approval, plus top-ups. */
  approvedBudgetCny?: number;
  reworkCount: number;
  /** Set on authorization: approval time + plan duration; shifted by pause time on resume. */
  dueAt?: number;
  createdAt: number;
  updatedAt: number;
};

export type GoalActionKind =
  | "delete"
  | "move"
  | "update"
  | "install"
  | "uninstall"
  | "system"
  | "network"
  | "other";

export type PlannedActionRisk = "read" | "reversible" | "irreversible" | "system";

/**
 * One checklist item of an approved plan. Matching happens at call time against the tool,
 * the action kind and canonical target paths — never a precomputed parameter hash.
 */
export type PlannedAction = {
  id: string;
  tool: string;
  kind: GoalActionKind;
  /** Human-readable target (path, app, setting). */
  target: string;
  /** Absolute paths after realpath; a call target inside one of these is covered. */
  canonicalTargets: string[];
  risk: PlannedActionRisk;
  budgetCny?: number;
};

export type GoalPlanStatus =
  | "draft"
  | "pending_superadmin"
  | "pending_user"
  | "revision_requested"
  | "approved"
  | "rejected"
  | "withdrawn"
  | "superseded";

export type GoalPlan = {
  id: string;
  goalId: string;
  taskId: string;
  authorBotId: string;
  version: number;
  what: { steps: string[]; touches: string[] };
  actions: PlannedAction[];
  risk: { reversible: boolean; backups: string[]; rollback: string };
  objective: {
    metricId: string;
    statement: string;
    target: number | [number, number];
    measure: string;
    howToProve: string;
  };
  budget: {
    quotedCny: number;
    basis: string;
    /** Structured run estimate; reserved amounts are derived from it. */
    estimatedRuns: number;
  };
  durationDays: number;
  checkpoints: string[];
  stopAndAsk: string[];
  status: GoalPlanStatus;
  superadminReview?: {
    recommendation: "approve" | "revise" | "reject";
    note: string;
    preferenceNote?: string;
    reviewedAt: number;
  };
  decisionId?: string;
  createdAt: number;
  updatedAt: number;
};

export type GoalActionRoute = "auto" | "superadmin_proxy" | "user";
export type GoalActionState = "pending" | "approved" | "rejected" | "executed" | "failed";

/** Record of every write-ish tool call, whether proxied, waiting on the user, or blocked. */
export type GoalAction = {
  id: string;
  goalId: string;
  taskId: string;
  botId: string;
  planId?: string;
  checklistItemId?: string;
  kind: GoalActionKind;
  risk: "reversible" | "irreversible" | "system";
  summary: string;
  tool?: string;
  targets: string[];
  canonicalTargets: string[];
  /** Computed by the guard at call time: hash(tool + normalized params + canonical targets). */
  callDigest: string;
  budgetImpactCny?: number;
  inApprovedPlan: boolean;
  route: GoalActionRoute;
  state: GoalActionState;
  decidedBy?: "superadmin" | "user";
  decidedAt?: number;
  note?: string;
  createdAt: number;
};

/** One-time ticket minted when the user approves an action card; consumed by one matching call. */
export type GoalActionTicket = {
  id: string;
  actionId: string;
  goalId: string;
  taskId: string;
  checklistItemId?: string;
  digest: string;
  usedAt?: number;
  expiresAt: number;
  createdAt: number;
};

/** Pre-authorization hold taken before a run starts; settled or released when it ends. */
export type GoalReservation = {
  id: string;
  goalId: string;
  taskId?: string;
  runId?: string;
  role: "supervisor" | "executor";
  amountCny: number;
  createdAt: number;
  settledAt?: number;
  releasedAt?: number;
};

export type GoalEvidence = {
  id: string;
  goalId: string;
  taskId: string;
  submittedBy: string;
  kind: "metric" | "file" | "command" | "screenshot" | "log";
  metricId?: string;
  value?: number;
  summary: string;
  method: string;
  rawOutputPath?: string;
  rawOutputDigest?: string;
  rawOutputExcerpt: string;
  path?: string;
  reproducible: boolean;
  at: number;
};

export type GoalAcceptance = {
  id: string;
  goalId: string;
  taskId: string;
  evidenceIds: string[];
  /** The evidence row the supervisor produced by re-measuring independently. */
  recheckEvidenceId: string;
  recheckBy: string;
  pass: boolean;
  recheckAt: number;
  result: "pass" | "fail";
  note?: string;
  reworkRequest?: string;
  at: number;
};

export type GoalRecruitment = {
  id: string;
  goalId: string;
  requestedBy: string;
  need: string;
  whyExistingUnsuitable: string;
  triedExistingAlternatives: string;
  proposedBot: {
    name: string;
    role: string;
    description: string;
    identity: string;
    skills: string[];
    budgetCny: number;
  };
  status: "pending_user" | "approved" | "rejected" | "created" | "cancelled";
  decisionId?: string;
  createdBotId?: string;
  createdAt: number;
};

export type GoalLedgerEntry = {
  id: string;
  /** Goal-, executor- or supervisor-attributed runs; absent for system spend. */
  goalId?: string;
  scope: "goal" | "system";
  taskId?: string;
  runId?: string;
  role: "supervisor" | "executor";
  tokens?: number;
  calls?: number;
  amountCny: number;
  /** Whether the model used by this run has a configured price (free local models are priced). */
  priced: boolean;
  unpriced: boolean;
  settledAt?: number;
  recomputedAt?: number;
  at: number;
};

export type GoalDecisionSubject =
  | "brief"
  | "plan"
  | "action"
  | "recruit"
  | "budget"
  | "escalation"
  | "goal"
  | "hardRule";

export type GoalDecisionAction =
  | "confirm"
  | "approve"
  | "reject"
  | "revise"
  | "continue"
  | "reassign"
  | "abort"
  | "pause"
  | "resume"
  | "terminate"
  | "rename"
  | "overrideAcceptance"
  | "changeScope";

export type GoalDecision = {
  id: string;
  goalId: string;
  subject: GoalDecisionSubject;
  subjectId: string;
  action: GoalDecisionAction;
  note?: string;
  snapshot: {
    actionKinds?: string[];
    risks?: string[];
    targets?: string[];
    amountCny?: number;
  };
  at: number;
};

/** Model-summarized user taste. Used only for hints and labels; never read by the policy. */
export type ApprovalPreference = {
  id: string;
  text: string;
  scope: "delete" | "move" | "update" | "budget" | "plan" | "general";
  evidenceDecisionIds: string[];
  status: "active" | "hidden" | "deleted";
  createdAt: number;
  updatedAt: number;
};

/** Project-group report card written by the backend when a task or goal wraps up. */
export type GoalReport = {
  id: string;
  goalId: string;
  taskId?: string;
  title: string;
  lines: string[];
  at: number;
};
