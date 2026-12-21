export const fileLimits = { bytes: 25 * 1024 * 1024, attachments: 10 } as const;

export type Bot = {
  id: string;
  /** Product workspace; absent on legacy records, which belong to `local`. */
  spaceId?: string;
  agentId: string;
  name: string;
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

export type ScratchpadItem = {
  id: string;
  botId: string;
  title: string;
  status: "open" | "parked" | "done";
  notes: string;
  createdAt: string;
  updatedAt: string;
  removedAt?: string;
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
  pinned?: boolean;
  sectionId?: string;
  updatedAt?: number;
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
  fileBatchId?: string;
  delegation?: {
    executor: string;
    sessionKey: string;
    parentRunId: string;
    toolCallId: string;
  };
  title: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  error?: string;
  stopRequestedAt?: number;
  inputDisposition?: "steered";
  continuationSubmissionId?: string;
  routine?: { id: string; jobId: string; sessionId: string; occurrenceId: string; runId: string };
  /** Messages bound to a scheduled daily review, fixed when the native run starts. */
  dailyReview?: DailyReviewBatch;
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
      kind: "approval" | "question";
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

export type Message = {
  id: string;
  conversationId: string;
  botId?: string;
  role: "user" | "assistant" | "system";
  taskId?: string;
  runId?: string;
  blocks: Block[];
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
  /** The reply answers a routine's schedule rather than a question, so no turn retry owns it. */
  routine?: boolean;
  /** A retried turn's replies leave the transcript while the native evidence stays stored. */
  removedAt?: number;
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
  groupSubmissionId?: string;
  initialReportConversationId?: string;
  originBotId?: string;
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
  queueMode?: "followup" | "steer";
};

export type GroupReceipt = {
  /** `runId` is the run the recipient's task started, known once it accepted the input. */
  outcomes: { botId: string; task: Task; accepted: boolean; runId?: string; error?: string }[];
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
  "code_error",
  "unprofessional",
  "code_format",
  "other",
] as const;

export type FeedbackReasonCode = (typeof FEEDBACK_REASON_CODES)[number];

/** Mirrors `FEEDBACK_NOTE_MAX_LENGTH` in `@livingbot/contracts`. */
export const FEEDBACK_NOTE_MAX_LENGTH = 2000;

/** One reader's quality verdict on a bot reply, kept beside the transcript, not in it. */
export type StoredFeedback = {
  id: string;
  conversationId: string;
  messageId: string;
  sentiment: "up" | "down";
  reasons: FeedbackReasonCode[];
  note?: string;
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
  kind: "question" | "approval";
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
