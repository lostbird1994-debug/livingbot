import { nativeMessageBlocks, mergeNativeMessage } from "./native-message-blocks.ts";
import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { Acceptance, GatewayRequests, HistoryPage, RuntimeObservation, Submission } from "../../kernel-runtime/src/contracts.ts";
import { fileLimits } from "./contracts.ts";
import type { Artifact, Bot, ContextSourceRef, Conversation, FileBatch, FileBatchInput, FileBatchReceipt, GroupAssignment, GroupInput, GroupReceipt, MentionRef, Message, PeerLetter, PeerLetterStatus, PeerLetterType, QueuedAttachment, QueuedMessage, QueueState, Run, SharedGroup, SubmissionRecord, Task } from "./contracts.ts";
import { replyMentions } from "../../core/src/group-mentions.ts";
import {
  PEER_HANDOFF_LIMIT,
  PEER_LETTER_LIMIT,
  excerptForHandoff,
  pauseLineText,
  peerLetterAnswerMessage,
  peerLetterRequestMessage,
  peerLineText,
  peerSentLineText,
  readsAsQuestion,
} from "./peer-letters.ts";
import { nativeTask } from "./authority.ts";
import type { NativeAuthority } from "./authority.ts";
import { EngineProjector } from "./projector.ts";
import { WorkbenchStore } from "./store.ts";
import { Interactions } from "./interactions.ts";
import { Abilities } from "./abilities.ts";
import { ConversationContext } from "./context.ts";
import type { Files } from "./files.ts";
import { Memories } from "./memory.ts";
import type { MemoryProvider } from "../../kernel-runtime/src/memory.ts";
import type { CapabilityProvider } from "../../kernel-runtime/src/capabilities.ts";
import { Processes } from "./processes.ts";
import { isSilentReply } from "./reply-content.ts";
import { replyTargetText } from "./reply-target.ts";
import { answerFileReferences, mediaPathOf, nativeMediaPaths } from "./reply-media.ts";
import { Routines } from "./routines.ts";
import type { NativeScheduledRun, Routine, RoutineReceipt } from "./routines.ts";
import type { RoutineProvider } from "../../kernel-runtime/src/routines.ts";
import { routineExecutionId } from "../../kernel-runtime/src/routines.ts";
import { nativeWidgets } from "./widgets.ts";
import { sharedGroupTurnMessage } from "./shared-group-prompt.ts";
import { saveRunFingerprint } from "./run-fingerprint.ts";
import type { FingerprintSource } from "./run-fingerprint.ts";
import {
  applyGoalGateDenial,
  goalGate,
  goalSupervisorBotId,
  liveRunIds,
  reserveGoalRun,
  settleGoalRun,
} from "./goals/runtime.ts";

const backgroundStatuses = new Set<Task["status"]>(["queued", "running", "waiting", "stopping"]);

/** Local clock label on a routine receipt line, e.g. 19:07. */
function routineClock(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export interface KernelControl extends GatewayRequests {
  readonly maintenance?: boolean;
  generation: number;
  phase: string;
  on(event: "observation", listener: (observation: RuntimeObservation) => void): unknown;
  off(event: "observation", listener: (observation: RuntimeObservation) => void): unknown;
  send(submission: Submission): Promise<Acceptance>;
  recoverHistory(sessionKey: string, cursor?: string, inputRunIds?: string[]): Promise<HistoryPage>;
  abort(sessionKey: string, runId?: string): Promise<unknown>;
}

type SubmissionInput = {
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
  /** 资料仓库 sources picked in the composer for this one turn. */
  contextSourceIds?: string[];
  /** Display snapshot of those sources for the user message bubble. */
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
  /** A feedback ticket turn: which ticket and which side of the review the Bot plays. */
  feedbackTicketId?: string;
  feedbackTicketRole?: "owner" | "reviewer";
  /** An up-vote tidy-up turn: which up-vote record it works on. */
  upvoteId?: string;
  /** A dashboard design review turn: designer, reviewer, or the resumed builder. */
  designReviewId?: string;
  designReviewRole?: "owner" | "reviewer" | "builder";
  /** Goal-mode attribution for a turn in a project group; usually derived from the conversation. */
  goalId?: string;
  goalTaskId?: string;
};

/** Additions a queued message keeps so withdrawing it can rebuild the composer. */
type QueueDraft = {
  mentions?: unknown[];
  draftText?: string;
  draftBindings?: unknown[];
  imageHandling?: "confirm" | "file";
};

type UserSubmissionInput = SubmissionInput & QueueDraft;
type UserGroupInput = GroupInput & QueueDraft;

export type UserSubmissionOutcome =
  | { queued: true; item: QueuedMessage }
  | { queued: false; task: Task };
export type UserGroupOutcome =
  | { queued: true; item: QueuedMessage }
  | { queued: false; receipt: GroupReceipt };
export type SendQueuedNowOutcome = { sent: true } | { sent: false; reason: "busy" };

type HistoryCheckpoint = { id: string; cursor?: string; sessionId?: string };

/** Product orchestration; OpenClaw alone dispatches model turns and tools. */
export class WorkbenchService {
  readonly store: WorkbenchStore;
  readonly kernel: KernelControl;
  readonly interactions: Interactions;
  readonly abilities?: Abilities;
  readonly context: ConversationContext;
  readonly files?: Files;
  readonly memories?: Memories;
  readonly processes: Processes;
  readonly routines?: Routines;
  private readonly projector: EngineProjector;
  private readonly dispatching = new Map<string, Promise<Task>>();
  private readonly queueRetryAttempts = new Map<string, number>();
  private readonly recovering = new Map<string, Promise<void>>();
  private readonly recoveringRoutines = new Map<string, Promise<void>>();
  private readonly watchingRoutineRuns = new Set<string>();
  private readonly advancingFileBatches = new Map<string, Promise<void>>();
  private readonly drainingQueues = new Map<string, Promise<void>>();
  private detached = false;
  private fingerprintSource?: FingerprintSource;
  private readonly observer: (observation: RuntimeObservation) => void;

  /** Version data attached to every accepted run, supplied by the host at startup. */
  setFingerprintSource(source: FingerprintSource | undefined): void {
    this.fingerprintSource = source;
  }

  constructor(store: WorkbenchStore, kernel: KernelControl, capabilityProvider?: CapabilityProvider, files?: Files, memoryProvider?: MemoryProvider, routineProvider?: RoutineProvider) {
    this.store = store;
    this.kernel = kernel;
    this.projector = new EngineProjector(store);
    this.interactions = new Interactions(store, kernel);
    this.processes = new Processes(store, kernel);
    this.context = new ConversationContext(store);
    this.files = files;
    if (routineProvider) this.routines = new Routines(store, routineProvider, (id) => this.reconcileRoutine(id));
    if (memoryProvider) this.memories = new Memories(store, memoryProvider);
    if (capabilityProvider) this.abilities = new Abilities(store, capabilityProvider);
    this.observer = (observation) => {
      if (observation.type === "phase") {
        // The projector journals kernel.phase for every transition and kernel.ready when the
        // gateway hello arrives, which the shell subscribes to for kernel-backed settings.
        if (observation.phase === "starting") {
          this.store.put("settings", { id: "kernel-generation", generation: observation.generation }, "kernel.generation");
        }
      }
      this.projector.observe(observation);
      if (observation.type === "frame" && observation.frame.event === "chat" &&
        ["final", "error", "aborted"].includes(String(observation.frame.payload?.state))) {
        const runId = observation.frame.payload?.runId;
        const run = typeof runId === "string" ? this.store.get<Run>("runs", runId) : undefined;
        const task = run && this.store.get<Task>("tasks", run.taskId);
        if (task?.fileBatchId) void this.advanceFileBatch(task.fileBatchId)
          .catch((error: unknown) => this.diagnostic("file-batch-advance", error, task.fileBatchId));
        // A finished turn hands the floor to the next message waiting in this chat's queue.
        if (task) void this.drainQueue(task.conversationId)
          .catch((error: unknown) => this.diagnostic("queue-drain", error, task.conversationId));
        // A Bot reply that @-mentions a peer in its group hands the work over; a letter
        // wake answers the letter and hands the reply back to its sender.
        if (task && run) void this.afterTurn(task, run)
          .catch((error: unknown) => this.diagnostic("peer-letter", error, task.id));
        if (run) {
          try {
            settleGoalRun(this.store, { runId: run.id });
          } catch (error) {
            this.diagnostic("goal-ledger", error, run.id);
          }
          this.scheduleReplyMedia(`engine:${run.id}`);
          this.scheduleNativeMedia(`engine:${run.id}`, nativeMediaPaths(asObject(observation.frame.payload?.message).content));
        }
      }
      this.interactions.observe(observation);
      this.processes.observe(observation);
      this.routines?.observe(observation);
      if (observation.type === "frame" && observation.frame.event === "agent" &&
        observation.frame.payload?.stream === "lifecycle" && asObject(observation.frame.payload.data).phase === "start") {
        const runId = observation.frame.payload.runId;
        const run = typeof runId === "string" ? this.store.get<Run>("runs", runId) : undefined;
        const task = run && this.store.get<Task>("tasks", run.taskId);
        if (task?.stopRequestedAt !== undefined) {
          void this.cancelOne(task.id).catch((error: unknown) => this.diagnostic("cancellation", error, task.id));
        }
      }
      if (observation.type === "frame" && observation.frame.event === "agent" &&
        observation.frame.payload?.stream === "tool" &&
        asObject(observation.frame.payload.data).name === "sessions_spawn" &&
        asObject(observation.frame.payload.data).phase === "result") {
        const runId = observation.frame.payload.runId;
        const run = typeof runId === "string" ? this.store.get<Run>("runs", runId) : undefined;
        const parent = run && this.store.get<Task>("tasks", run.taskId);
        if (parent?.stopRequestedAt !== undefined) {
          void this.cancel(parent.id).catch((error: unknown) => this.diagnostic("cancellation", error, parent.id));
        }
      }
      if (observation.type === "frame" && observation.frame.event === "session.message") {
        const payload = observation.frame.payload;
        if (typeof payload?.sessionKey === "string") {
          this.store.transaction(() => this.restoreMessage(payload.sessionKey as string, payload, false));
        }
      }
      if (observation.type === "frame" &&
        (observation.frame.event === "board.changed" || observation.frame.event === "progressCard.changed")) {
        const payload = asObject(observation.frame.payload);
        const sessionKey = typeof payload.sessionKey === "string" ? payload.sessionKey : undefined;
        if (sessionKey) {
          const marker = ":explicit:livingbot-";
          const index = sessionKey.indexOf(marker);
          const conversationId = index >= 0 ? sessionKey.slice(index + marker.length) : undefined;
          this.store.recordEvent("board.changed", sessionKey, {
            sessionKey,
            ...(conversationId && this.store.get("conversations", conversationId) ? { conversationId } : {}),
            ...(typeof payload.revision === "number" ? { revision: payload.revision } : {}),
            ...(observation.frame.event === "progressCard.changed" ? { progress: true } : {}),
          });
        }
      }
      if (observation.type === "ready" || observation.type === "gap") {
        // Holds left behind by runs that are no longer alive are released on every reconnect.
        try {
          this.store.releaseOrphanGoalReservations(liveRunIds(this.store));
        } catch (error) {
          this.diagnostic("goal-reservations", error);
        }
        // Recovery is triggered by a connection fact, never by a polling clock.
        const sessions = new Set(this.store.sessionKeys(observation.type === "ready"));
        // Snapshot before dispatch: freshly queued messages have no history to recover.
        this.drainAllQueues();
        void this.recoverWork(sessions, true).catch((error: unknown) => this.diagnostic("recovery", error));
        // System routines exist before the native inventory is read, so a fresh
        // install and an upgraded one both end with the same schedules.
        if (this.routines) void this.routines.ensureBuiltinRoutines()
          .then((rejected) => this.routines!.reconcile(rejected)).then(() => this.recoverSchedules(sessions))
          .catch((error: unknown) => this.diagnostic("schedules", error));
      }
    };
    kernel.on("observation", this.observer);
  }

  detach(): void {
    this.routines?.detach();
    this.processes.detach();
    this.detached = true;
    this.kernel.off("observation", this.observer);
  }

  private diagnostic(stage: string, error: unknown, entityId = "kernel"): void {
    if (!this.detached) this.store.recordEvent("operation.failed", entityId, {
      stage, message: error instanceof Error ? error.message : String(error),
    });
  }

  async submit(input: SubmissionInput): Promise<Task> {
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    if (input.attachmentIds?.length) {
      if (!this.files) throw new Error("File storage is unavailable");
      this.files.validateAttachments(input.attachmentIds, input.botId, input.conversationId);
    }
    // Every run in a goal session passes the same gate before it starts, whichever path submitted it.
    const gate = goalGate(this.store, {
      conversationId: input.conversationId,
      botId: input.botId,
      ...(input.goalTaskId !== undefined ? { goalTaskId: input.goalTaskId } : {}),
    });
    if (gate && !gate.allow) {
      applyGoalGateDenial(this.store, gate);
      throw new Error(gate.message);
    }
    // Every turn waits its turn: only an explicit steer asks to join a live reply.
    const started = this.store.beginSubmission({ ...input, queueMode: input.queueMode ?? "followup" });
    return this.sendSubmission(started.submission);
  }

  /** The conversation's waiting messages and whether a Stop paused their delivery. */
  /** Starts a first-class task in its own hidden private session and reports into its origin. */
  async startBackgroundTask(input: {
    botId: string; originConversationId: string; submissionId: string; title: string; message: string;
  }): Promise<Task> {
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    const origin = this.store.get<Conversation>("conversations", input.originConversationId);
    if (!origin || !origin.botIds.includes(input.botId)) throw new Error("Bot is not in the originating conversation");
    const prior = this.store.get<SubmissionRecord>("submissions", input.submissionId);
    if (prior) {
      const task = this.task(prior.taskId);
      if (task.backgroundTask?.originConversationId !== origin.id || task.botId !== input.botId) throw new Error("Background task identity conflicts with existing work");
      return task;
    }
    const executionId = `background-${createHash("sha256").update(`${input.botId}:${origin.id}:${input.submissionId}`).digest("hex").slice(0, 32)}`;
    const execution = this.store.createConversation("private", [input.botId], input.title.trim().slice(0, 100) || "后台任务", executionId);
    if (execution.backgroundTaskFor && (execution.backgroundTaskFor.originConversationId !== origin.id || execution.backgroundTaskFor.submissionId !== input.submissionId)) throw new Error("Background execution identity conflicts with existing conversation");
    if (!execution.backgroundTaskFor) this.store.put("conversations", { ...execution, backgroundTaskFor: { originConversationId: origin.id, submissionId: input.submissionId } });
    return this.submit({ submissionId: input.submissionId, conversationId: execution.id, botId: input.botId,
      message: input.message, title: input.title, reportConversationId: origin.id,
      backgroundTask: { originConversationId: origin.id, source: "bot" } });
  }

  queueState(conversationId: string): QueueState {
    return { items: this.store.queueFor(conversationId), paused: this.store.queuePaused(conversationId) };
  }

  private isBusy(conversationId: string, botIds: readonly string[]): boolean {
    return this.store.find<Task>("tasks", "conversationId", conversationId)
      .some((task) => backgroundStatuses.has(task.status) && botIds.includes(task.botId));
  }

  private setQueuePaused(conversationId: string, paused: boolean): void {
    const id = `queue-pause:${conversationId}`;
    const current = this.store.get<{ paused?: boolean }>("settings", id);
    if ((current?.paused === true) === paused) return;
    if (paused && !this.store.queueFor(conversationId).length) return;
    this.store.put("settings", { id, conversationId, paused, updatedAt: Date.now() }, "queuedMessages.changed");
  }

  private validateQueuedMessage(input: {
    conversationId: string;
    botIds: string[];
    message: string;
    replyToMessageId?: string;
    replyQuote?: string;
    attachmentIds?: string[];
    contextSourceIds?: string[];
  }): Conversation {
    const conversation = this.store.get<Conversation>("conversations", input.conversationId);
    if (!conversation) throw new Error("Unknown conversation");
    if (!input.botIds.length || input.botIds.length > 32 ||
      new Set(input.botIds).size !== input.botIds.length ||
      input.botIds.some((id) => !conversation.botIds.includes(id))) throw new Error("Invalid recipients");
    if (
      (!input.message.trim() && !input.attachmentIds?.length && !input.contextSourceIds?.length) ||
      input.message.length > 500_000
    )
      throw new Error("Invalid message length");
    const parent = input.replyToMessageId ? this.store.get<Message>("messages", input.replyToMessageId) : undefined;
    if (parent && parent.conversationId !== input.conversationId)
      throw new Error("Reply belongs to another conversation");
    if (input.replyQuote && (!input.replyToMessageId || input.replyQuote.length > 2000))
      throw new Error("Invalid reply quote");
    if (input.attachmentIds?.length) {
      if (!this.files) throw new Error("File storage is unavailable");
      for (const botId of input.botIds) this.files.validateAttachments(input.attachmentIds, botId, input.conversationId);
    }
    return conversation;
  }

  private enqueueMessage(id: string, input: {
    conversationId: string;
    botIds: string[];
    message: string;
    replyToMessageId?: string;
    replyQuote?: string;
    attachmentIds?: string[];
    contextSourceIds?: string[];
    contextSources?: ContextSourceRef[];
    botMentions?: { id: string; name: string }[];
    mentionRefs?: MentionRef[];
    draft?: QueueDraft;
  }): QueuedMessage {
    this.validateQueuedMessage(input);
    const items = this.store.queueFor(input.conversationId);
    const position = items.length ? Math.max(...items.map((item) => item.position)) + 1 : 0;
    const now = Date.now();
    const draft = input.draft;
    const attachments: QueuedAttachment[] | undefined = input.attachmentIds?.length
      ? input.attachmentIds.map((artifactId) => {
        const file = this.store.attachment(artifactId, input.botIds[0]!, input.conversationId);
        return { id: file.id, name: file.name, mimeType: file.mediaType, size: file.bytes };
      })
      : undefined;
    const item: QueuedMessage = {
      id,
      conversationId: input.conversationId,
      botId: input.botIds[0]!,
      botIds: [...input.botIds],
      text: input.message,
      ...(draft?.mentions?.length ? { mentions: draft.mentions } : {}),
      ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
      ...(input.replyQuote ? { replyQuote: input.replyQuote } : {}),
      ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds, attachments } : {}),
      ...(input.contextSourceIds?.length ? { contextSourceIds: input.contextSourceIds } : {}),
      ...(input.contextSources?.length ? { contextSources: input.contextSources } : {}),
      ...(input.botMentions?.length ? { botMentions: input.botMentions } : {}),
      ...(input.mentionRefs?.length ? { mentionRefs: input.mentionRefs } : {}),
      ...(draft?.imageHandling ? { imageHandling: draft.imageHandling } : {}),
      ...(draft?.draftText !== undefined ? { draftText: draft.draftText } : {}),
      ...(draft?.draftBindings ? { draftBindings: draft.draftBindings } : {}),
      position,
      createdAt: now,
      updatedAt: now,
    };
    return this.store.put("queuedMessages", item);
  }

  /**
   * A message typed by the reader. While the chat is busy it waits in the composer queue instead
   * of entering the transcript; otherwise it goes through the ordinary submission path. An
   * explicit queueMode is a caller asking for a specific delivery (steer into a live call),
   * so it is never queued.
   */
  async submitFromUser(input: UserSubmissionInput): Promise<UserSubmissionOutcome> {
    if (input.queueMode) return { queued: false, task: await this.submit(input) };
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    const existing = this.store.get<QueuedMessage>("queuedMessages", input.submissionId);
    if (existing) {
      if (existing.conversationId !== input.conversationId || existing.text !== input.message ||
        existing.botIds.length !== 1 || existing.botIds[0] !== input.botId)
        throw new Error("Submission identity conflicts with existing queued message");
      return { queued: true, item: existing };
    }
    if (this.store.get<SubmissionRecord>("submissions", input.submissionId))
      return { queued: false, task: await this.submit(input) };
    this.setQueuePaused(input.conversationId, false);
    if (this.kernel.phase !== "ready" || this.isBusy(input.conversationId, [input.botId])) {
      const item = this.enqueueMessage(input.submissionId, {
        conversationId: input.conversationId,
        botIds: [input.botId],
        message: input.message,
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
        ...(input.replyQuote ? { replyQuote: input.replyQuote } : {}),
        ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
        ...(input.contextSourceIds?.length ? { contextSourceIds: input.contextSourceIds } : {}),
        ...(input.contextSources?.length ? { contextSources: input.contextSources } : {}),
        ...(input.botMentions?.length ? { botMentions: input.botMentions } : {}),
        ...(input.mentionRefs?.length ? { mentionRefs: input.mentionRefs } : {}),
        draft: {
          ...(input.mentions?.length ? { mentions: input.mentions } : {}),
          ...(input.draftText !== undefined ? { draftText: input.draftText } : {}),
          ...(input.draftBindings ? { draftBindings: input.draftBindings } : {}),
          ...(input.imageHandling ? { imageHandling: input.imageHandling } : {}),
        },
      });
      return { queued: true, item };
    }
    return { queued: false, task: await this.submit(input) };
  }

  /** Group counterpart of submitFromUser; shared groups keep their own delivery model. */
  async submitGroupFromUser(input: UserGroupInput): Promise<UserGroupOutcome> {
    if (input.queueMode) return { queued: false, receipt: await this.submitGroup(input) };
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    const conversation = this.store.get<Conversation>("conversations", input.conversationId);
    if (conversation?.sharedGroupId) return { queued: false, receipt: await this.submitGroup(input) };
    // A plain group message that names no Bot stays in the room as chat; nobody is woken.
    // In a project group a bare message always reaches the supervisor, who answers for the goal.
    if (conversation?.kind === "group" && !input.botIds.length) {
      const supervisor = conversation.goalId ? goalSupervisorBotId(this.store, conversation) : undefined;
      if (supervisor) input = { ...input, botIds: [supervisor] };
      else {
        this.store.recordGroupOnly(input);
        return { queued: false, receipt: { outcomes: [] } };
      }
    }
    const existing = this.store.get<QueuedMessage>("queuedMessages", input.submissionId);
    if (existing) {
      if (existing.conversationId !== input.conversationId || existing.text !== input.message)
        throw new Error("Submission identity conflicts with existing queued message");
      return { queued: true, item: existing };
    }
    this.setQueuePaused(input.conversationId, false);
    if (this.kernel.phase !== "ready" || this.isBusy(input.conversationId, input.botIds)) {
      const item = this.enqueueMessage(input.submissionId, {
        conversationId: input.conversationId,
        botIds: input.botIds,
        message: input.message,
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
        ...(input.replyQuote ? { replyQuote: input.replyQuote } : {}),
        ...(input.attachmentIds?.length ? { attachmentIds: input.attachmentIds } : {}),
        ...(input.contextSourceIds?.length ? { contextSourceIds: input.contextSourceIds } : {}),
        ...(input.contextSources?.length ? { contextSources: input.contextSources } : {}),
        ...(input.botMentions?.length ? { botMentions: input.botMentions } : {}),
        ...(input.mentionRefs?.length ? { mentionRefs: input.mentionRefs } : {}),
        draft: {
          ...(input.mentions?.length ? { mentions: input.mentions } : {}),
          ...(input.draftText !== undefined ? { draftText: input.draftText } : {}),
          ...(input.draftBindings ? { draftBindings: input.draftBindings } : {}),
          ...(input.imageHandling ? { imageHandling: input.imageHandling } : {}),
        },
      });
      return { queued: true, item };
    }
    return { queued: false, receipt: await this.submitGroup(input) };
  }

  private async dispatchQueuedItem(item: QueuedMessage, queueMode: "steer" | "followup"): Promise<void> {
    const conversation = this.store.get<Conversation>("conversations", item.conversationId);
    if (conversation?.kind === "group") {
      if (!item.botIds.length && !conversation.sharedGroupId) {
        const supervisor = conversation.goalId ? goalSupervisorBotId(this.store, conversation) : undefined;
        if (!supervisor) {
          this.store.recordGroupOnly({
            submissionId: item.id,
            conversationId: item.conversationId,
            message: item.text,
            ...(item.replyToMessageId ? { replyToMessageId: item.replyToMessageId } : {}),
            ...(item.replyQuote ? { replyQuote: item.replyQuote } : {}),
            ...(item.contextSources?.length ? { contextSources: item.contextSources } : {}),
            ...(item.botMentions?.length ? { botMentions: item.botMentions } : {}),
            ...(item.mentionRefs?.length ? { mentionRefs: item.mentionRefs } : {}),
          });
          return;
        }
        item = { ...item, botIds: [supervisor] };
      }
      await this.submitGroup({
        submissionId: item.id,
        conversationId: item.conversationId,
        botIds: item.botIds.length ? item.botIds : conversation.botIds,
        message: item.text,
        ...(item.replyToMessageId ? { replyToMessageId: item.replyToMessageId } : {}),
        ...(item.replyQuote ? { replyQuote: item.replyQuote } : {}),
        ...(item.attachmentIds?.length ? { attachmentIds: item.attachmentIds } : {}),
        ...(item.contextSourceIds?.length ? { contextSourceIds: item.contextSourceIds } : {}),
        ...(item.contextSources?.length ? { contextSources: item.contextSources } : {}),
        ...(item.botMentions?.length ? { botMentions: item.botMentions } : {}),
        ...(item.mentionRefs?.length ? { mentionRefs: item.mentionRefs } : {}),
        queueMode,
      });
      return;
    }
    await this.submit({
      submissionId: item.id,
      conversationId: item.conversationId,
      botId: item.botId,
      message: item.text,
      ...(item.replyToMessageId ? { replyToMessageId: item.replyToMessageId } : {}),
      ...(item.replyQuote ? { replyQuote: item.replyQuote } : {}),
      ...(item.attachmentIds?.length ? { attachmentIds: item.attachmentIds } : {}),
      ...(item.contextSourceIds?.length ? { contextSourceIds: item.contextSourceIds } : {}),
      ...(item.contextSources?.length ? { contextSources: item.contextSources } : {}),
      ...(item.botMentions?.length ? { botMentions: item.botMentions } : {}),
      ...(item.mentionRefs?.length ? { mentionRefs: item.mentionRefs } : {}),
      queueMode,
    });
  }

  /**
   * Paper plane: send one waiting message now. A user turn that is still running takes it as
   * a steer (appended to the live reply); an idle chat starts it right away as the next turn.
   * A scheduled run never takes a steer — the message stays in the queue until the bot is free.
   */
  async sendQueuedNow(conversationId: string, id: string): Promise<SendQueuedNowOutcome> {
    const item = this.store.get<QueuedMessage>("queuedMessages", id);
    if (!item || item.conversationId !== conversationId) throw new Error("Unknown queued message");
    if (this.kernel.phase !== "ready") return { sent: false, reason: "busy" };
    const recipients = item.botIds.length ? item.botIds : [item.botId];
    const active = this.store.find<Task>("tasks", "conversationId", conversationId)
      .filter((task) => backgroundStatuses.has(task.status) && recipients.includes(task.botId));
    const steerable = active.some((task) =>
      ["running", "waiting"].includes(task.status) && !task.routine && !task.continuation &&
      !task.delegation && !task.parentTaskId);
    if (active.length && !steerable) return { sent: false, reason: "busy" };
    this.store.remove("queuedMessages", id, { conversationId });
    this.queueRetryAttempts.delete(id);
    this.setQueuePaused(conversationId, false);
    try {
      await this.dispatchQueuedItem(item, steerable ? "steer" : "followup");
    } catch (error) {
      if (!this.store.get<SubmissionRecord>("submissions", item.id) &&
        !this.store.get("settings", `group-input:${item.id}`)) {
        this.store.put("queuedMessages", item);
      }
      this.retryFailedQueueItem(conversationId, item, error);
      throw error;
    }
    return { sent: true };
  }

  removeQueuedMessage(conversationId: string, id: string): void {
    const item = this.store.get<QueuedMessage>("queuedMessages", id);
    if (!item) return;
    if (item.conversationId !== conversationId) throw new Error("Unknown queued message");
    this.store.remove("queuedMessages", id, { conversationId });
    this.queueRetryAttempts.delete(id);
    if (!this.store.queueFor(conversationId).length) this.setQueuePaused(conversationId, false);
    else this.resumeQueue(conversationId);
  }

  /** Pencil: take the message back out of the queue so the composer can edit it again. */
  withdrawQueuedMessage(conversationId: string, id: string): QueuedMessage {
    const item = this.store.get<QueuedMessage>("queuedMessages", id);
    if (!item || item.conversationId !== conversationId) throw new Error("Unknown queued message");
    this.store.remove("queuedMessages", id, { conversationId });
    this.queueRetryAttempts.delete(id);
    if (!this.store.queueFor(conversationId).length) this.setQueuePaused(conversationId, false);
    else this.resumeQueue(conversationId);
    return item;
  }

  reorderQueue(conversationId: string, ids: string[]): QueuedMessage[] {
    const current = this.store.queueFor(conversationId);
    if (ids.length !== current.length || new Set(ids).size !== ids.length ||
      ids.some((id) => !current.some((item) => item.id === id))) throw new Error("Invalid queue order");
    this.store.transaction(() => {
      ids.forEach((id, position) => {
        const item = current.find((entry) => entry.id === id)!;
        if (item.position !== position)
          this.store.put<QueuedMessage>("queuedMessages", { ...item, position, updatedAt: Date.now() }, "queuedMessages.changed");
      });
    });
    return this.store.queueFor(conversationId);
  }

  private drainQueue(conversationId: string): Promise<void> {
    const running = this.drainingQueues.get(conversationId);
    if (running) return running;
    const work = this.drainQueueLoop(conversationId)
      .finally(() => this.drainingQueues.delete(conversationId));
    this.drainingQueues.set(conversationId, work);
    return work;
  }

  /** Hands the floor back to a queue that is neither stopped nor empty after its head left. */
  private resumeQueue(conversationId: string): void {
    if (this.detached) return;
    void this.drainQueue(conversationId)
      .catch((error: unknown) => this.diagnostic("queue-drain", error, conversationId));
  }

  /** Hands the floor to the head of the queue while the chat is idle and not paused by Stop. */
  private async drainQueueLoop(conversationId: string): Promise<void> {
    while (!this.detached) {
      if (this.kernel.phase !== "ready" || this.kernel.maintenance || this.store.queuePaused(conversationId)) return;
      const head = this.store.queueFor(conversationId)[0];
      if (!head) return;
      if (!this.store.get<Conversation>("conversations", conversationId)) return;
      if (this.isBusy(conversationId, head.botIds.length ? head.botIds : [head.botId])) return;
      try {
        await this.dispatchQueuedItem(head, "followup");
      } catch (error) {
        this.diagnostic("queue-dispatch", error, head.id);
        this.retryFailedQueueItem(conversationId, head, error);
        return;
      }
      this.queueRetryAttempts.delete(head.id);
      // The row normally left with the message inside beginSubmission's transaction; this only
      // clears a legacy row written before that coupling existed.
      if (this.store.get<QueuedMessage>("queuedMessages", head.id)) this.store.remove("queuedMessages", head.id, { conversationId });
    }
  }

  /**
   * A dispatch can fail before the message reaches the transcript (the row is still waiting) or
   * after it has (the row left with the message and a pending submission remains). The first
   * keeps its row with the error shown; the second retries the submission, as reconcile does.
   */
  private retryFailedQueueItem(conversationId: string, item: QueuedMessage, error: unknown): void {
    const waiting = this.store.get<QueuedMessage>("queuedMessages", item.id);
    if (waiting) {
      this.markQueueFailure(waiting, error);
      this.scheduleQueueRetry(item.id, () => this.drainQueue(conversationId));
      return;
    }
    const own = this.store.get<SubmissionRecord>("submissions", item.id);
    const pending = [
      ...(own ? [own] : []),
      ...this.store.find<SubmissionRecord>("submissions", "groupSubmissionId", item.id),
    ].filter((submission) => submission.state === "pending");
    for (const submission of pending) {
      const key = `submission:${submission.id}`;
      this.scheduleQueueRetry(key, () => this.retryPendingSubmission(submission, key));
    }
  }

  /** Shows why a still-waiting message failed, so the reader can edit, delete or resend it. */
  private markQueueFailure(item: QueuedMessage, error: unknown): void {
    const current = this.store.get<QueuedMessage>("queuedMessages", item.id);
    if (!current) return;
    const message = error instanceof Error ? error.message : String(error);
    this.store.put<QueuedMessage>(
      "queuedMessages",
      { ...current, error: message, failedAt: Date.now(), updatedAt: Date.now() },
      "queuedMessages.changed",
    );
  }

  /** Re-dispatches one pending submission with its original identity, a few times. */
  private async retryPendingSubmission(submission: SubmissionRecord, key: string): Promise<void> {
    const current = this.store.get<SubmissionRecord>("submissions", submission.id);
    if (current?.state !== "pending") return;
    try {
      await this.dispatchPendingSubmission(current);
      this.queueRetryAttempts.delete(key);
    } catch (error) {
      this.diagnostic("submission-retry", error, current.taskId);
      this.scheduleQueueRetry(key, () => this.retryPendingSubmission(current, key));
    }
  }

  /** Retries a failed delivery a few times, then leaves it to the reader to act on. */
  private scheduleQueueRetry(key: string, retry: () => Promise<void>): boolean {
    const attempts = (this.queueRetryAttempts.get(key) ?? 0) + 1;
    if (attempts > 3) return false;
    this.queueRetryAttempts.set(key, attempts);
    const timer = setTimeout(() => {
      if (this.detached) return;
      void retry().catch((error: unknown) => this.diagnostic("queue-drain", error, key));
    }, 1_500 * attempts);
    timer.unref?.();
    return true;
  }

  private drainAllQueues(): void {
    const conversations = new Set(this.store.list<QueuedMessage>("queuedMessages", -1)
      .map((item) => item.conversationId));
    for (const conversationId of conversations) {
      void this.drainQueue(conversationId)
        .catch((error: unknown) => this.diagnostic("queue-drain", error, conversationId));
    }
  }

  async adoptScheduledRun(input: NativeScheduledRun): Promise<Task | undefined> {
    if (!this.routines) return undefined;
    const generation = this.kernel.generation;
    const task = await this.routines.adoptRun(input, generation, () => {
      if (this.detached || generation !== this.kernel.generation) throw new Error("Scheduled run belongs to a previous kernel");
    });
    if (this.detached || generation !== this.kernel.generation) throw new Error("Scheduled run belongs to a previous kernel");
    if (task) {
      this.interactions.replayPending(input.runId);
      this.projector.replayPending(input.runId);
    }
    return task;
  }

  private async sendSubmission(submission: SubmissionRecord): Promise<Task> {
    if (submission.state === "accepted" || submission.state === "rejected") return this.task(submission.taskId);
    const existing = this.dispatching.get(submission.id);
    if (existing) return existing;
    const dispatch = this.dispatch(submission)
      .finally(() => this.dispatching.delete(submission.id));
    this.dispatching.set(submission.id, dispatch);
    return dispatch;
  }

  async continueTask(taskId: string, submissionId: string): Promise<Task> {
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    const existing = this.store.get<SubmissionRecord>("submissions", submissionId);
    if (existing) {
      if (existing.taskId !== taskId || !existing.continuationOf) throw new Error("Continuation identity conflicts with existing work");
      return this.sendSubmission(existing);
    }
    const task = this.task(taskId);
    if (!["interrupted", "failed"].includes(task.status) || task.stopRequestedAt !== undefined || task.delegation) throw new Error("This task cannot be continued");
    const sessionKey = this.store.engineSessionKey(task.conversationId, task.botId);
    const history = await this.kernel.recoverHistory(sessionKey);
    const session = history.sessionInfo;
    if (session?.key !== sessionKey || session.hasActiveRun !== false || !session.sessionId ||
      (typeof session.activeLeafEntryId !== "string" && session.activeLeafEntryId !== null)) {
      throw new Error("Native task state is not ready for continuation");
    }
    return this.sendSubmission(this.store.beginContinuation(taskId, submissionId, session.sessionId, session.activeLeafEntryId));
  }

  /**
   * Runs the newest turn again: the replies it produced leave the transcript and the same
   * question is answered once more by the session the first attempt used. Refused while the
   * turn is still working, and for any turn but the latest one. A routine's reply answers its
   * schedule instead of a question, so retrying it starts that routine once more, like a test
   * run, and keeps the earlier reply in place.
   */
  async retryTurn(input: {
    conversationId: string;
    botId: string;
    messageId: string;
  }): Promise<{ runId: string; messageId: string; seq: number }> {
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    const conversation = this.store.get<Conversation>("conversations", input.conversationId);
    if (conversation?.kind !== "private" || !conversation.botIds.includes(input.botId))
      throw new Error("只有 Bot 自己的会话可以重试这一轮");
    const source = this.store
      .messages(input.conversationId)
      .find((message) => message.id === input.messageId);
    if (!source) throw new Error("找不到这条消息");
    const sourceTask = source.taskId ? this.store.get<Task>("tasks", source.taskId) : undefined;
    if (sourceTask?.routine) return this.retryRoutineTurn(source, sourceTask.routine.id);
    const started = this.store.beginTurnRetry({
      ...input,
      submissionId: `retry:${input.messageId}:${randomUUID()}`,
    });
    const task = await this.sendSubmission(started.submission).catch((error: unknown) => {
      // The previous reply is already out of view, so a turn that never started must not
      // keep reporting itself as queued work.
      this.store.updateTask(
        started.task.id,
        "failed",
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    });
    const run = this.store.find<Run>("runs", "taskId", task.id)[0];
    return {
      runId: run?.id ?? task.id,
      messageId: started.messageId,
      seq: Math.max(
        0,
        this.store
          .visibleMessages(input.conversationId)
          .findIndex((message) => message.id === started.messageId),
      ),
    };
  }

  /** Runs a routine's reply again the way its schedule would: one fresh native run. */
  private async retryRoutineTurn(
    source: Message,
    routineId: string,
  ): Promise<{ runId: string; messageId: string; seq: number }> {
    if (!this.routines) throw new Error("找不到这个定时任务");
    if (this.store.get<Routine>("routines", routineId)?.state === "removed")
      throw new Error("这个定时任务已经删除");
    await this.routines.refresh(routineId);
    const routine = this.routines.get(routineId);
    if (routine.state === "removed") throw new Error("这个定时任务已经删除");
    if (!routine.revision) throw new Error("Refresh this schedule before running it");
    const result = await this.routines.testRun(routineId, routine.revision);
    if (result.runId) this.watchRoutineRun(routine, result.runId, source);
    return {
      runId: result.runId ?? routine.id,
      messageId: source.id,
      seq: Math.max(
        0,
        this.store
          .visibleMessages(source.conversationId)
          .findIndex((message) => message.id === source.id),
      ),
    };
  }

  /**
   * A routine run triggered from the transcript may end before any reply reaches the chat
   * (for example when the native agent never starts, or when it finishes silently). Watch its
   * native receipt and leave a visible record in the conversation: a failure notice when it
   * failed without a message, and a completion line when it finished without saying anything,
   * so a rerun never leaves the earlier reply looking like its result.
   */
  private watchRoutineRun(routine: Routine, runId: string, source: Message): void {
    if (this.watchingRoutineRuns.has(runId)) return;
    this.watchingRoutineRuns.add(runId);
    const startedAt = Date.now();
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
      });
    void (async () => {
      try {
        for (;;) {
          await wait(5000);
          if (this.detached) return;
          if (Date.now() - startedAt > 3 * 60_000) return;
          try {
            await this.routines?.refresh(routine.id);
          } catch {
            continue;
          }
          if (this.detached) return;
          const receipt = this.routines
            ?.receipts(routine.id)
            .find((entry) => entry.runId === runId || entry.occurrenceKey === `run:${runId}`);
          if (!receipt) continue;
          const finished =
            receipt.status === "ok" ||
            receipt.status === "error" ||
            receipt.completion === "succeeded" ||
            receipt.completion === "failed";
          if (!finished) continue;
          if (receipt.status === "error" || receipt.completion === "failed") {
            this.reportRoutineFailure(routine, source, receipt, runId);
          } else {
            this.reportRoutineCompletion(routine, source, receipt, runId);
          }
          return;
        }
      } finally {
        this.watchingRoutineRuns.delete(runId);
      }
    })();
  }

  private reportRoutineFailure(
    routine: Routine,
    source: Message,
    receipt: RoutineReceipt,
    runId: string,
  ): void {
    const id = `routine-failure:${receipt.id}`;
    if (this.store.get<Message>("messages", id)) return;
    const triggerAt = receipt.startedAt ?? Date.now();
    const delivered = this.store
      .visibleMessages(routine.conversationId)
      .some((message) =>
        message.role === "assistant" && message.createdAt >= triggerAt && message.id !== source.id);
    if (delivered) return;
    const now = Date.now();
    const taskId = `scheduled:${id}`;
    const error = receipt.error?.trim() || "定时任务没有启动";
    this.store.transaction(() => {
      this.store.put<Task>("tasks", {
        id: taskId,
        botId: routine.botId,
        conversationId: routine.conversationId,
        reportConversationId: routine.conversationId,
        title: routine.name,
        status: "failed",
        turnSeq: this.store.nextTurnSeq(routine.conversationId),
        createdAt: now,
        updatedAt: now,
        error,
        routine: {
          id: routine.id,
          jobId: routine.nativeId ?? receipt.jobId,
          sessionId: receipt.sessionId ?? "",
          occurrenceId: receipt.occurrenceId ?? "",
          runId: receipt.runId ?? runId,
        },
      });
      this.store.put<Message>("messages", {
        id,
        conversationId: routine.conversationId,
        botId: routine.botId,
        role: "assistant",
        taskId,
        runId: receipt.runId ?? runId,
        blocks: [{ id: "status", kind: "text", text: `定时任务这次没有跑起来：${error}\n\n可以点击重跑再试一次。` }],
        final: true,
        createdAt: now,
        updatedAt: now,
        routine: true,
      });
    });
  }

  /**
   * A rerun that finishes without saying anything would leave the earlier replies as the only
   * visible outcome, so the reader could not tell it ran again. Record the finished run with
   * its time as a neutral transcript line instead of pretending the Bot spoke.
   */
  private reportRoutineCompletion(
    routine: Routine,
    source: Message,
    receipt: RoutineReceipt,
    runId: string,
  ): void {
    const id = `routine-rerun:${receipt.id}`;
    if (this.store.get<Message>("messages", id)) return;
    const finishedAt = receipt.timestamp ?? Date.now();
    const triggerAt = receipt.startedAt ?? finishedAt;
    const delivered = this.store
      .visibleMessages(routine.conversationId)
      .some((message) =>
        message.role === "assistant" && message.createdAt >= triggerAt && message.id !== source.id);
    if (delivered) return;
    const history = this.store.find<Message>("messages", "conversationId", routine.conversationId);
    const createdAt = Math.max(Date.now(), ...history.map((message) => message.createdAt + 1));
    this.store.put<Message>("messages", {
      id,
      conversationId: routine.conversationId,
      botId: routine.botId,
      role: "system",
      runId: receipt.runId ?? runId,
      blocks: [
        {
          id: "status",
          kind: "text",
          text: `定时任务「${routine.name}」已于 ${routineClock(finishedAt)} 重跑完成，这次没有需要说明的内容。`,
        },
      ],
      final: true,
      createdAt,
      updatedAt: createdAt,
      routine: true,
    });
  }

  /**
   * Rewrites a question and starts over from there. The native session is cut back to the
   * moment before those words, so the model never sees the turns the edit replaced; everything
   * the transcript showed after it leaves the view, and files those turns delivered go to the
   * macOS Trash (recoverable) rather than being deleted.
   */
  async editTurn(input: {
    conversationId: string;
    botId: string;
    messageId: string;
    text: string;
  }): Promise<{ runId: string; messageId: string; seq: number }> {
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    if (!input.text.trim()) throw new Error("改写后的内容不能为空");
    // Everything the product can refuse is decided before the cut, because a session that was
    // already shortened cannot be put back.
    const question = this.store.editableTurn(input);
    const bot = this.store.get<Bot>("bots", input.botId);
    if (!bot) throw new Error("Unknown Bot");
    // A question already rewritten once answers under that newer dispatch, so the entry the
    // kernel holds is keyed by it rather than by the turn that first asked.
    const submissionId = question.clientNonce ?? input.messageId.slice(6);
    const sessionKey = this.store.engineSessionKey(input.conversationId, input.botId);
    const page = await this.kernel.recoverHistory(sessionKey);
    if (page.sessionInfo?.key !== sessionKey || page.sessionInfo.hasActiveRun !== false)
      throw new Error("本轮还在生成，请先停止再改写");
    // The question's native identity is the dispatch it came from, not its position: a
    // conversation that was retried or restored still names the exact entry to cut at.
    const entryId = (page.messages ?? []).flatMap((message) => {
      const metadata = asObject(message.__openclaw);
      const idempotencyKey = typeof metadata.idempotencyKey === "string"
        ? metadata.idempotencyKey
        : typeof message.idempotencyKey === "string" ? message.idempotencyKey : undefined;
      return idempotencyKey === `${submissionId}:user` && typeof metadata.id === "string"
        ? [metadata.id] : [];
    })[0];
    if (!entryId) throw new Error("这条消息不在会话历史里，无法从这里重新开始");
    await this.kernel.request("sessions.rewind", { sessionKey, agentId: bot.agentId, entryId });
    // A rewind writes a new native session identity, so the edited turn must bind to the one
    // the cut left behind rather than to the session the first attempt used.
    const rewound = await this.kernel.recoverHistory(sessionKey);
    const started = this.store.beginTurnEdit({
      ...input,
      submissionId: `edit:${input.messageId}:${randomUUID()}`,
      ...(rewound.sessionInfo?.sessionId ? { sessionId: rewound.sessionInfo.sessionId } : {}),
      ...(rewound.sessionInfo?.activeLeafEntryId !== undefined
        ? { expectedLeafEntryId: rewound.sessionInfo.activeLeafEntryId }
        : {}),
    });
    // The cut transcript has no relation to the cursor of the one it replaced.
    this.store.put("settings", {
      id: `history:${sessionKey}`, sessionId: rewound.sessionInfo?.sessionId,
    }, "history.rewound");
    const task = await this.sendSubmission(started.submission).catch((error: unknown) => {
      // The replaced turns are already out of view, so a turn that never started must not
      // keep reporting itself as queued work.
      this.store.updateTask(
        started.task.id,
        "failed",
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    });
    void this.retireArtifacts(started.retiredTaskIds);
    void this.revertFileChanges(started.retiredTaskIds);
    const run = this.store.find<Run>("runs", "taskId", task.id)[0];
    return {
      runId: run?.id ?? task.id,
      messageId: started.messageId,
      seq: Math.max(
        0,
        this.store
          .visibleMessages(input.conversationId)
          .findIndex((message) => message.id === started.messageId),
      ),
    };
  }

  /**
   * The turns the edit replaced handed these files over, so they leave the deliverable list
   * with them. They are moved to the macOS Trash, where the reader can still get them back.
   */
  private async retireArtifacts(taskIds: readonly string[]): Promise<void> {
    if (!this.files || !taskIds.length) return;
    const retired = new Set(taskIds);
    for (const artifact of this.store.list<Artifact>("artifacts", -1)) {
      if (artifact.origin !== "delivery" || artifact.trashedAt !== undefined ||
        !artifact.taskId || !retired.has(artifact.taskId)) continue;
      await this.files.trash(artifact.id)
        .catch((error: unknown) => this.diagnostic("artifact-retire", error, artifact.id));
    }
  }

  /**
   * The turns the edit replaced also put back the files they changed. The earliest change to a
   * path carries what that file looked like before the turn, so its copy is the one restored;
   * later edits of the same path are already contained in it.
   */
  private async revertFileChanges(taskIds: readonly string[]): Promise<void> {
    if (!this.files || !taskIds.length) return;
    const retired = new Set(taskIds);
    const first = new Map<string, { createdAt: number; path: string; backup?: string; agentId: string }>();
    for (const message of this.store.list<Message>("messages", -1)) {
      if (!message.taskId || !retired.has(message.taskId)) continue;
      const botId = this.store.get<Task>("tasks", message.taskId)?.botId;
      const agentId = botId ? this.store.get<Bot>("bots", botId)?.agentId : undefined;
      if (!agentId) continue;
      for (const block of message.blocks) {
        if (block.kind !== "file_change") continue;
        const seen = first.get(block.path);
        if (seen && seen.createdAt <= message.createdAt) continue;
        first.set(block.path, {
          createdAt: message.createdAt, path: block.path, agentId,
          ...(block.backup ? { backup: block.backup } : {}),
        });
      }
    }
    for (const change of first.values())
      await this.files.revertWorkspaceFile(change.agentId, change)
        .catch((error: unknown) => this.diagnostic("file-change-revert", error, change.path));
  }

  async submitGroup(input: GroupInput): Promise<GroupReceipt> {
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    if (input.attachmentIds?.length) {
      if (!this.files) throw new Error("File storage is unavailable");
      for (const botId of input.botIds) this.files.validateAttachments(input.attachmentIds, botId, input.conversationId);
    }
    // Shared-group Bots keep one persistent session per group: history accumulates in
    // the native session and OpenClaw compacts it automatically when it grows long.
    // Groups from before that model rotate once so the first persistent turn starts fresh.
    const conversation = this.store.get<Conversation>("conversations", input.conversationId);
    // In a project group each recipient passes the gate on its own: whoever cannot run is left
    // out with a visible reason instead of sinking the others' turns.
    if (conversation?.goalId && input.botIds.length) {
      const allowed: string[] = [];
      let firstDenied: string | undefined;
      for (const botId of input.botIds) {
        const gate = goalGate(this.store, { conversationId: input.conversationId, botId });
        if (!gate || gate.allow) allowed.push(botId);
        else {
          applyGoalGateDenial(this.store, gate);
          firstDenied ??= gate.message;
        }
      }
      if (!allowed.length) throw new Error(firstDenied ?? "目标当前不能运行");
      if (allowed.length !== input.botIds.length) input = { ...input, botIds: allowed };
    }
    if (conversation?.sharedGroupId) {
      const group = this.store.get<SharedGroup>("sharedGroups", conversation.sharedGroupId);
      if (group && group.sessionMode !== "persistent") {
        this.store.put(
          "sharedGroups",
          { ...group, contextEpoch: (group.contextEpoch ?? 0) + 1, sessionMode: "persistent" },
          "sharedGroups.changed",
        );
      }
    }
    // Persist every recipient and the one visible input before any network work.
    return this.submitBatch(this.store.beginGroup({ ...input, queueMode: input.queueMode ?? "followup" }));
  }

  async submitFileBatch(input: FileBatchInput): Promise<FileBatchReceipt> {
    if (this.kernel.maintenance) throw new Error("Kernel memory maintenance is in progress");
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(input.id) || !input.instruction.trim() || input.instruction.length > 100_000 ||
      !input.attachmentIds.length || input.attachmentIds.length > fileLimits.attachments ||
      new Set(input.attachmentIds).size !== input.attachmentIds.length) throw new Error("Invalid file batch");
    if (!this.files) throw new Error("File storage is unavailable");
    this.files.validateAttachments(input.attachmentIds, input.botId, input.conversationId);
    const { batch, started } = this.store.transaction(() => {
      const previous = this.store.get<FileBatch>("fileBatches", input.id);
      if (previous && (previous.botId !== input.botId || previous.conversationId !== input.conversationId ||
        previous.instruction !== input.instruction || JSON.stringify(previous.attachmentIds) !== JSON.stringify(input.attachmentIds))) {
        throw new Error("Batch identity conflicts with existing content");
      }
      const started = input.attachmentIds.map((attachmentId) => {
        const file = this.store.artifact(attachmentId)!;
        const submissionId = `file-batch:${createHash("sha256").update(JSON.stringify([input.id, attachmentId])).digest("hex")}`;
        return {
          name: file.name, attachmentId,
          ...this.store.beginSubmission({
            submissionId, botId: input.botId, conversationId: input.conversationId, fileBatchId: input.id,
            message: `${input.instruction}\n\n本项文件：${file.name}\n逐项处理：本次只处理这一个附件，保留原文件，单独交付本项结果。`,
            attachmentIds: [attachmentId],
          }),
        };
      });
      const batch = previous ?? this.store.put<FileBatch>("fileBatches", {
        ...input, createdAt: Date.now(),
        items: started.map(({ name, attachmentId, task, submission }) => ({ name, attachmentId, taskId: task.id, submissionId: submission.id })),
      });
      return { batch, started };
    });
    await this.advanceFileBatch(batch.id);
    const current = this.store.get<FileBatch>("fileBatches", batch.id)!;
    return { batch: current, outcomes: this.fileBatchOutcomes(current).outcomes };
  }

  async retryFileBatch(id: string, retryId: string): Promise<FileBatchReceipt> {
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(retryId)) throw new Error("Invalid batch retry identity");
    const batch = this.store.get<FileBatch>("fileBatches", id);
    if (!batch) throw new Error("Unknown file batch");
    const retry = this.store.transaction(() => {
      const key = `file-batch-retry:${retryId}`;
      const previous = this.store.get<{ id: string; batchId: string; tasks: { taskId: string; submissionId: string }[] }>("settings", key);
      if (previous) {
        if (previous.batchId !== id) throw new Error("Retry identity conflicts with another batch");
        return previous;
      }
      // Every item that currently needs another attempt is retried by one
      // action. Completed items are never redispatched: a batch replay must not
      // rewrite work that already succeeded.
      const tasks = batch.items.filter((item) => {
        const task = this.task(item.taskId);
        return ["failed", "interrupted"].includes(task.status) && task.stopRequestedAt === undefined;
      }).slice(0, fileLimits.attachments).map((item) => ({
        taskId: item.taskId,
        submissionId: `batch-retry:${createHash("sha256").update(JSON.stringify([retryId, item.taskId])).digest("hex")}`,
      }));
      if (!tasks.length) throw new Error("No failed batch items to retry");
      const retried = new Set(tasks.map((item) => item.taskId));
      this.store.put<FileBatch>("fileBatches", {
        ...batch,
        items: batch.items.map((item) => retried.has(item.taskId)
          ? { ...item, retries: (item.retries ?? 0) + 1 } : item),
      }, "fileBatches.changed");
      return this.store.put("settings", { id: key, batchId: id, tasks }, "file-batch.retry-recorded");
    });
    const results = await Promise.allSettled(retry.tasks.map((item) => this.continueTask(item.taskId, item.submissionId)));
    return {
      batch: this.store.get<FileBatch>("fileBatches", id)!,
      outcomes: retry.tasks.map((item, index) => {
        const result = results[index];
        return {
          botId: batch.botId, task: this.task(item.taskId),
          accepted: this.store.get<SubmissionRecord>("submissions", item.submissionId)?.state === "accepted",
          ...(result.status === "rejected" ? { error: result.reason instanceof Error ? result.reason.message : String(result.reason) } : {}),
        };
      }),
    };
  }

  async assignGroup(input: NativeAuthority & { toolCallId: string; assignments: GroupAssignment[] }): Promise<GroupReceipt> {
    const started = this.store.transaction(() => {
      const { bot, task } = nativeTask(this.store, input);
      const group = this.store.get<Conversation>("conversations", task.conversationId);
      if (group?.kind !== "group" || !Array.isArray(input.assignments) || !input.assignments.length ||
        input.assignments.length > 32 ||
        input.assignments.some((item) => !item || !group.botIds.includes(item.botId) || item.botId === bot.id ||
          typeof item.message !== "string" || (item.report !== undefined && item.report !== "group" && item.report !== "private"))) {
        throw new Error("Assign distinct other members of the current group");
      }
      if (new Set(input.assignments.map((item) => item.botId)).size !== input.assignments.length) throw new Error("Assign distinct group members");
      const ancestors = new Set<string>();
      for (let ancestor: Task | undefined = task; ancestor; ancestor = ancestor.parentTaskId
        ? this.store.get<Task>("tasks", ancestor.parentTaskId) : undefined) {
        if (ancestors.has(ancestor.botId)) throw new Error("Assignment ancestry contains a cycle");
        ancestors.add(ancestor.botId);
      }
      if (input.assignments.some((item) => ancestors.has(item.botId))) throw new Error("Do not delegate back to an ancestor");
      if (!input.toolCallId || input.toolCallId.length > 512) throw new Error("Invalid native invocation identity");
      const id = `delegation:${createHash("sha256").update(JSON.stringify([input.runId, input.toolCallId])).digest("hex")}`;
      const record = {
        id, parentTaskId: task.id, originBotId: bot.id,
        assignments: input.assignments.map((item) => ({ botId: item.botId, message: item.message, report: item.report ?? "group" }))
          .sort((a, b) => a.botId.localeCompare(b.botId)),
      };
      const previous = this.store.get<typeof record>("settings", id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(record)) throw new Error("Native assignment identity conflicts with existing content");
      if (!previous) this.store.put("settings", record, "delegation.recorded");
      return record.assignments.map((item) => this.store.beginSubmission({
        submissionId: `${id}:${item.botId}`, conversationId: group.id,
        botId: item.botId, originBotId: bot.id, parentTaskId: task.id, message: item.message,
        reportConversationId: item.report === "private" ? this.store.privateConversation(item.botId).id : group.id,
      }));
    });
    return this.submitBatch(started);
  }

  /**
   * An explicit letter from one Bot to another: the receiver wakes for one turn in its own
   * hidden inbox and its reply comes back to the sender, who then answers the owner.
   */
  async sendPeerLetter(input: NativeAuthority & {
    toolCallId: string;
    to: string;
    type: PeerLetterType;
    subject: string;
    body: string;
  }): Promise<{ letterId: string; toBotId: string; toBotName: string; type: PeerLetterType; status: PeerLetterStatus }> {
    if (input.type !== "question" && input.type !== "handoff") throw new Error("Invalid letter type");
    if (!input.toolCallId || input.toolCallId.length > 512) throw new Error("Invalid native invocation identity");
    const subject = input.subject.trim().slice(0, 200);
    const body = input.body.trim().slice(0, 20_000);
    if (!subject || !body) throw new Error("A letter needs a subject and a body");
    const { bot, task } = nativeTask(this.store, input);
    const bots = this.store.list<Bot>("bots", -1);
    const token = /\(bot:([A-Za-z0-9_-]+)\)/.exec(input.to);
    const wanted = (token ? token[1]! : input.to.trim().replace(/^@/, "")).trim();
    if (!wanted) throw new Error("Specify which Bot to write to");
    let target = bots.find((candidate) => candidate.id === wanted);
    if (!target) {
      const matches = bots.filter((candidate) => candidate.name.trim().toLowerCase() === wanted.toLowerCase());
      if (matches.length !== 1) throw new Error(matches.length ? "目标 Bot 名称不唯一，请用 id 指定" : "找不到这个 Bot");
      target = matches[0];
    }
    const toBot = target;
    if (!toBot) throw new Error("找不到这个 Bot");
    const submission = this.submissionForRun(task, input.runId);
    const rootRequestId = submission ? this.rootRequestOf(submission) : `task:${task.id}`;
    if (this.peerStopped(rootRequestId)) throw new Error("主人已经停止了这件事，不能再联系伙伴");
    if (bot.id === toBot.id) throw new Error("不能给自己发消息");
    const operationId = `tool:${createHash("sha256").update(JSON.stringify([input.runId, input.toolCallId])).digest("hex")}`;
    const id = `letter:${operationId.slice(6, 30)}`;
    const existing = this.store.get<PeerLetter>("peerLetters", id);
    if (existing) {
      return { letterId: existing.id, toBotId: existing.toBotId, toBotName: existing.toBotName, type: existing.type, status: existing.status };
    }
    const letters = this.store.list<PeerLetter>("peerLetters", -1).filter((letter) => letter.rootRequestId === rootRequestId);
    if (letters.length >= PEER_LETTER_LIMIT) throw new Error("这次请求已经联系过伙伴太多次了，请直接告诉主人结果");
    // The room where the line and the answer card show: the current chat, unless the sender
    // is itself answering in its hidden inbox — then the letter that woke it names the room.
    const current = this.store.get<Conversation>("conversations", task.conversationId);
    const parent = submission?.peerLetterId ? this.store.get<PeerLetter>("peerLetters", submission.peerLetterId) : undefined;
    const preferred = current?.peerInboxFor ? parent?.roomId : task.conversationId;
    const preferredRoom = preferred ? this.store.get<Conversation>("conversations", preferred) : undefined;
    const roomId = preferredRoom?.botIds.includes(bot.id) ? preferredRoom.id : this.store.privateConversation(bot.id).id;
    const now = Date.now();
    const letter: PeerLetter = {
      id, fromBotId: bot.id, fromBotName: bot.name, toBotId: toBot.id, toBotName: toBot.name,
      type: input.type, subject, body, roomId, rootRequestId, source: "tool",
      hop: 0, operationId, status: "sent", createdAt: now, updatedAt: now,
    };
    this.store.put("peerLetters", letter);
    this.insertPeerLine(roomId, `peer-line:${id}:sent`, peerSentLineText({
      fromName: bot.name, toName: toBot.name, type: input.type, subject,
    }));
    const message = peerLetterRequestMessage({
      fromBotName: bot.name, type: input.type, subject, body, source: "tool",
    });
    const inbox = this.store.peerInboxConversation(toBot.id);
    const started = this.store.beginSubmission({
      submissionId: `peer-letter:${id}`, conversationId: inbox.id, botId: toBot.id,
      message, hiddenInput: true, peerLetterId: id, peerReply: "request", rootRequestId,
    });
    this.store.put("peerLetters", { ...letter, wakeTaskId: started.task.id, updatedAt: Date.now() });
    await this.submit({
      submissionId: started.submission.id, conversationId: inbox.id, botId: toBot.id,
      message, hiddenInput: true, peerLetterId: id, peerReply: "request", rootRequestId,
    });
    return { letterId: id, toBotId: toBot.id, toBotName: toBot.name, type: input.type, status: "sent" };
  }

  /** The owner stops waiting on a letter: mark it withdrawn and stop the receiver's wake turn. */
  async withdrawPeerLetter(letterId: string): Promise<PeerLetter> {
    const letter = this.store.get<PeerLetter>("peerLetters", letterId);
    if (!letter) throw new Error("找不到这封信");
    if (letter.status !== "sent") return letter;
    const withdrawn: PeerLetter = {
      ...letter, status: "cancelled", withdrawnAt: Date.now(), updatedAt: Date.now(),
    };
    this.store.put("peerLetters", withdrawn);
    if (letter.wakeTaskId) {
      const task = this.store.get<Task>("tasks", letter.wakeTaskId);
      if (task && !["completed", "failed", "cancelled"].includes(task.status)) {
        try {
          await this.cancel(letter.wakeTaskId);
        } catch (error) {
          this.diagnostic("peer-withdraw", error, letter.id);
        }
      }
    }
    return this.store.get<PeerLetter>("peerLetters", letter.id) ?? withdrawn;
  }

  /** Ask again after a letter went unanswered: a fresh letter with the same question. */
  async retryPeerLetter(letterId: string): Promise<PeerLetter> {
    const original = this.store.get<PeerLetter>("peerLetters", letterId);
    if (!original) throw new Error("找不到这封信");
    if (original.status === "sent" || original.status === "answered") return original;
    if (original.source !== "tool") throw new Error("只能重发直接写给伙伴的提问");
    const to = this.store.get<Bot>("bots", original.toBotId);
    if (!to) throw new Error("找不到这个 Bot");
    if (original.fromBotId === to.id) throw new Error("不能给自己发消息");
    const from = this.store.get<Bot>("bots", original.fromBotId);
    const fromName = from?.name ?? original.fromBotName;
    const now = Date.now();
    const id = `letter:${createHash("sha256")
      .update(`${original.id}:retry:${now}:${randomUUID()}`)
      .digest("hex")
      .slice(0, 24)}`;
    const rootRequestId = `peer-retry:${original.id}:${now}`;
    const letter: PeerLetter = {
      id, fromBotId: original.fromBotId, fromBotName: fromName,
      toBotId: to.id, toBotName: to.name,
      type: original.type, subject: original.subject, body: original.body,
      roomId: original.roomId, rootRequestId, source: "tool",
      hop: 0, operationId: `retry:${id}`, status: "sent", createdAt: now, updatedAt: now,
    };
    this.store.put("peerLetters", letter);
    this.insertPeerLine(letter.roomId, `peer-line:${id}:sent`, peerSentLineText({
      fromName, toName: to.name, type: letter.type, subject: letter.subject,
    }));
    const message = peerLetterRequestMessage({
      fromBotName: fromName, type: letter.type, subject: letter.subject, body: letter.body, source: "tool",
    });
    const inbox = this.store.peerInboxConversation(to.id);
    const started = this.store.beginSubmission({
      submissionId: `peer-letter:${id}`, conversationId: inbox.id, botId: to.id,
      message, hiddenInput: true, peerLetterId: id, peerReply: "request", rootRequestId,
    });
    this.store.put("peerLetters", { ...letter, wakeTaskId: started.task.id, updatedAt: Date.now() });
    await this.submit({
      submissionId: started.submission.id, conversationId: inbox.id, botId: to.id,
      message, hiddenInput: true, peerLetterId: id, peerReply: "request", rootRequestId,
    });
    return this.store.get<PeerLetter>("peerLetters", id) ?? letter;
  }

  /** Runs after a turn reaches a terminal state: answers letters, or hands a group reply on. */
  private async afterTurn(task: Task, run: Run): Promise<void> {
    const fresh = this.store.get<Task>("tasks", task.id);
    if (!fresh || !["completed", "failed", "cancelled"].includes(fresh.status)) return;
    // A feedback-ticket turn lives in its hidden conversation; its only output is a letter
    // or a finish call, never a group handoff or a peer reply.
    if (fresh.feedbackTicket) return;
    const message = this.store.get<Message>("messages", `engine:${run.id}`);
    const text = message ? this.turnFinalText(message) : "";
    const submission = this.submissionForRun(fresh, run.id);
    if (submission?.peerReply === "request" && submission.peerLetterId) {
      const letter = this.store.get<PeerLetter>("peerLetters", submission.peerLetterId);
      if (letter) await this.completePeerLetter(letter, fresh, text);
      if (fresh.status === "completed" && text.trim()) {
        await this.handoffGroupReply(fresh, run, submission, text);
      }
      return;
    }
    if (submission?.peerReply === "answer") return;
    if (fresh.status === "completed" && text.trim()) {
      await this.handoffGroupReply(fresh, run, submission, text);
    }
  }

  private turnFinalText(message: Message): string {
    const final = message.blocks.find((block) => block.id === "final" && block.kind === "text");
    if (final?.kind === "text") return final.text;
    return message.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n");
  }

  private submissionForRun(task: Task, runId: string): SubmissionRecord | undefined {
    const list = this.store.find<SubmissionRecord>("submissions", "taskId", task.id);
    return list.find((submission) => submission.engineRunId === runId) ??
      [...list].sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  /** The human request a chain belongs to; stops and letter limits are keyed by it. */
  private rootRequestOf(submission: SubmissionRecord): string {
    return submission.rootRequestId ?? submission.groupSubmissionId ?? submission.id;
  }

  private peerStopped(rootRequestId: string): boolean {
    return this.store.get<{ stoppedAt?: number }>("settings", `peer-stop:${rootRequestId}`) !== undefined;
  }

  private insertPeerLine(conversationId: string, id: string, text: string): void {
    if (this.store.get<Message>("messages", id)) return;
    const history = this.store.find<Message>("messages", "conversationId", conversationId);
    const now = Math.max(Date.now(), ...history.map((message) => message.createdAt + 1));
    this.store.put<Message>("messages", {
      id, conversationId, role: "system",
      blocks: [{ id: "text", kind: "text", text }],
      final: true, createdAt: now, updatedAt: now,
    });
  }

  private insertPeerAnswer(letter: PeerLetter): void {
    const id = `peer-answer:${letter.id}`;
    if (this.store.get<Message>("messages", id)) return;
    const history = this.store.find<Message>("messages", "conversationId", letter.roomId);
    const now = Math.max(Date.now(), ...history.map((message) => message.createdAt + 1));
    this.store.put<Message>("messages", {
      id, conversationId: letter.roomId, botId: letter.toBotId, role: "assistant",
      blocks: [{ id: "text", kind: "text", text: letter.answer?.text ?? "" }],
      final: true, createdAt: now, updatedAt: now,
    });
  }

  /** The receiver's turn ended: record its answer and hand the result back to the sender. */
  private async completePeerLetter(letter: PeerLetter, task: Task, text: string): Promise<void> {
    if (letter.status !== "sent") return;
    const answered = task.status === "completed" && text.trim().length > 0;
    const status: PeerLetterStatus = answered ? "answered" : task.status === "cancelled" ? "cancelled" : "failed";
    const updated: PeerLetter = {
      ...letter, status, updatedAt: Date.now(),
      ...(answered ? { answer: { text: text.trim(), byBotId: task.botId, answeredAt: Date.now() } } : {}),
      ...(!answered && status === "failed" && task.error?.trim()
        ? { failure: task.error.trim().slice(0, 200) }
        : {}),
    };
    this.store.put("peerLetters", updated);
    if (letter.source === "group-mention") {
      this.insertPeerLine(
        letter.roomId, `peer-line:${letter.id}:answered`,
        answered
          ? peerLineText({ fromName: letter.fromBotName, toName: letter.toBotName, type: letter.type, phase: "answered", answerBy: letter.toBotName })
          : `${letter.toBotName} 没有给出答复`,
      );
      return;
    }
    if (answered) this.insertPeerAnswer(updated);
    else this.insertPeerLine(letter.roomId, `peer-line:${letter.id}:failed`, `${letter.toBotName} 没有给出答复`);
    const message = peerLetterAnswerMessage({
      fromBotName: letter.toBotName, letter: updated,
      ...(updated.answer ? { answer: updated.answer.text } : {}),
    });
    try {
      const started = this.store.beginSubmission({
        submissionId: `peer-answer:${letter.id}`, conversationId: letter.roomId, botId: letter.fromBotId,
        message, hiddenInput: true, peerLetterId: letter.id, peerReply: "answer", rootRequestId: letter.rootRequestId,
      });
      await this.submit({
        submissionId: started.submission.id, conversationId: letter.roomId, botId: letter.fromBotId,
        message, hiddenInput: true, peerLetterId: letter.id, peerReply: "answer", rootRequestId: letter.rootRequestId,
      });
    } catch (error) {
      this.diagnostic("peer-answer", error, letter.id);
    }
  }

  /** A group reply that @-mentions peers: hand the work over, within the hop and letter limits. */
  private async handoffGroupReply(
    task: Task, run: Run, submission: SubmissionRecord | undefined, text: string,
  ): Promise<void> {
    const group = this.store.get<Conversation>("conversations", task.conversationId);
    if (!group || group.kind !== "group" || group.sharedGroupId || !submission) return;
    const bots = this.store.list<Bot>("bots", -1);
    const members = group.botIds
      .map((id) => bots.find((bot) => bot.id === id))
      .filter((bot): bot is Bot => Boolean(bot))
      .map((bot) => ({ id: bot.id, name: bot.name }));
    const targets = replyMentions({ text, members, fromBotId: task.botId });
    if (!targets.length) return;
    const from = bots.find((bot) => bot.id === task.botId);
    if (!from) return;
    const rootRequestId = this.rootRequestOf(submission);
    if (this.peerStopped(rootRequestId)) return;
    const anchor = `engine:${run.id}`;
    const parent = submission.peerLetterId
      ? this.store.get<PeerLetter>("peerLetters", submission.peerLetterId)
      : undefined;
    const hop = (parent?.hop ?? 0) + 1;
    const letters = this.store.list<PeerLetter>("peerLetters", -1)
      .filter((letter) => letter.rootRequestId === rootRequestId);
    for (const toBotId of targets) {
      const to = bots.find((bot) => bot.id === toBotId);
      if (!to) continue;
      const operationId = `mention:${anchor}:${toBotId}`;
      if (letters.some((letter) => letter.operationId === operationId)) continue;
      // A peer this request already wrote to directly is not woken a second time by an @.
      if (letters.some((letter) => letter.fromBotId === from.id && letter.toBotId === toBotId && letter.source === "tool")) continue;
      if (letters.length >= PEER_LETTER_LIMIT) break;
      if (hop > PEER_HANDOFF_LIMIT) {
        this.insertPeerLine(group.id, `peer-line:${rootRequestId}:paused`, pauseLineText());
        break;
      }
      const type: PeerLetterType = readsAsQuestion(text, to.name) ? "question" : "handoff";
      const id = `letter:${createHash("sha256").update(operationId).digest("hex").slice(0, 24)}`;
      const now = Date.now();
      const letter: PeerLetter = {
        id, fromBotId: from.id, fromBotName: from.name, toBotId: to.id, toBotName: to.name,
        type, subject: "", body: "", roomId: group.id, rootRequestId, source: "group-mention",
        anchorMessageId: anchor, ...(parent ? { parentLetterId: parent.id } : {}),
        hop, operationId, status: "sent", createdAt: now, updatedAt: now,
      };
      this.store.put("peerLetters", letter);
      this.insertPeerLine(group.id, `peer-line:${id}:sent`, peerLineText({
        fromName: from.name, toName: to.name, type, phase: "sent",
      }));
      const message = peerLetterRequestMessage({
        fromBotName: from.name, type, subject: "", body: text,
        source: "group-mention", excerpt: excerptForHandoff(text, to.name),
      });
      const started = this.store.beginSubmission({
        submissionId: `peer-letter:${id}`, conversationId: group.id, botId: to.id,
        message, hiddenInput: true, peerLetterId: id, peerReply: "request", rootRequestId,
      });
      this.store.put("peerLetters", { ...letter, wakeTaskId: started.task.id, updatedAt: Date.now() });
      await this.submit({
        submissionId: started.submission.id, conversationId: group.id, botId: to.id,
        message, hiddenInput: true, peerLetterId: id, peerReply: "request", rootRequestId,
      });
    }
  }

  private async submitBatch(started: { task: Task; submission: SubmissionRecord }[]): Promise<GroupReceipt> {
    const results = await Promise.allSettled(started.map(({ task, submission }) => this.submit({
      submissionId: submission.id, conversationId: task.conversationId, botId: task.botId,
      message: submission.message, attachmentIds: submission.attachmentIds,
      ...(submission.contextSourceIds?.length ? { contextSourceIds: submission.contextSourceIds } : {}),
      // The group record already holds the reply, so the dispatch re-sends it; dropping it here
      // reads as a different input and the store refuses the submission.
      ...(submission.replyToMessageId ? { replyToMessageId: submission.replyToMessageId } : {}),
      ...(submission.replyQuote ? { replyQuote: submission.replyQuote } : {}),
      groupSubmissionId: submission.groupSubmissionId,
      reportConversationId: submission.initialReportConversationId,
      parentTaskId: task.parentTaskId, originBotId: submission.originBotId,
      fileBatchId: task.fileBatchId,
      queueMode: submission.queueMode,
    })));
    return {
      outcomes: started.map(({ task, submission }, index) => {
        const result = results[index];
        const saved = this.store.get<SubmissionRecord>("submissions", submission.id);
        return {
          botId: task.botId, task: this.task(task.id),
          accepted: saved?.state === "accepted",
          ...(saved?.engineRunId ? { runId: saved.engineRunId } : {}),
          ...(result.status === "rejected" ? { error: result.reason instanceof Error ? result.reason.message : String(result.reason) } : {}),
        };
      }),
    };
  }

  private fileBatchOutcomes(batch: FileBatch): GroupReceipt {
    return { outcomes: batch.items.map((item) => {
      const task = this.task(item.taskId);
      const submission = this.store.get<SubmissionRecord>("submissions", item.submissionId);
      return {
        botId: batch.botId, task, accepted: submission?.state === "accepted",
        ...(submission?.state === "rejected" ? { error: task.error ?? "OpenClaw did not accept this file" } : {}),
      };
    }) };
  }

  private advanceFileBatch(id: string): Promise<void> {
    const current = this.advancingFileBatches.get(id);
    if (current) return current;
    const work = (async () => {
      const batch = this.store.get<FileBatch>("fileBatches", id);
      if (!batch) return;
      for (const item of batch.items) {
        const submission = this.store.get<SubmissionRecord>("submissions", item.submissionId);
        const task = this.task(item.taskId);
        if (task.stopRequestedAt !== undefined) return;
        if (["interrupted", "stopping", "waiting", "running"].includes(task.status)) return;
        if (["completed", "failed", "cancelled"].includes(task.status)) continue;
        if (!submission || submission.state !== "pending" && task.status !== "queued") return;
        try {
          await this.submit({
            submissionId: submission.id, conversationId: task.conversationId, botId: task.botId,
            message: submission.message, attachmentIds: submission.attachmentIds, fileBatchId: id,
            // The item was queued without a mode, which reads as followup; dispatching it
            // as a steer would fail the identity check and send nothing.
            queueMode: submission.queueMode ?? "followup",
          });
        } catch (error) {
          this.diagnostic("file-batch-submission", error, task.id);
          return;
        }
        const latest = this.task(task.id);
        if (!["completed", "failed", "interrupted", "cancelled"].includes(latest.status)) return;
      }
    })().finally(() => this.advancingFileBatches.delete(id));
    this.advancingFileBatches.set(id, work);
    return work;
  }

  reportPrivately(input: NativeAuthority): { conversationId: string; taskId: string } {
    return this.store.transaction(() => {
      const { bot, task } = nativeTask(this.store, input);
      const source = this.store.get<Conversation>("conversations", task.conversationId);
      if (source?.kind !== "group") throw new Error("Private reporting requires a group task");
      const destination = this.store.privateConversation(bot.id);
      if (task.reportConversationId !== destination.id) this.store.put("tasks", {
        ...task, reportConversationId: destination.id, updatedAt: Date.now(),
      });
      return { conversationId: destination.id, taskId: task.id };
    });
  }

  private async dispatch(submission: SubmissionRecord): Promise<Task> {
    try {
      if (submission.attachmentIds?.length) {
        if (!this.files) throw new Error("File storage is unavailable");
        const task = this.task(submission.taskId);
        this.files.validateAttachments(submission.attachmentIds, task.botId, task.conversationId);
      }
      const original = submission.continuationOf
        ? this.store.get<SubmissionRecord>("submissions", submission.continuationOf) : undefined;
      if (submission.continuationOf && (!original || original.taskId !== submission.taskId)) throw new Error("Missing original continuation source");
      let message = original
        ? `用户请求继续这项未完成的工作。先核对本会话中已完成的步骤、已交付的文件和仍在运行的程序，再完成剩余工作。不要重复已成功的操作；无法确认某个操作是否完成时，先查询实际结果。\n\n原始要求：\n${original.message || "请处理所附文件。"}`
        : this.store.get<Conversation>("conversations", this.task(submission.taskId).conversationId)?.sharedGroupId &&
            !submission.originBotId && !submission.id.startsWith("call:")
          ? sharedGroupTurnMessage(this.store, submission)
          : submission.message || "请处理所附文件。";
      if (submission.id.startsWith("call:")) {
        // Donor: packages/adapters/src/run-instructions.ts, VOICE_CALL_INSTRUCTION.
        message = "You are on a live voice call. Reply in one to three short spoken sentences. No markdown, lists, links, or option cards; do not use ask_user unless you truly cannot proceed. Answer directly from what you already know when you can; use tools or subagents only when the answer requires them. If the user asks to end the call or hang up, or the conversation is finished, call end_call with a short title and a one-sentence farewell instead of saying goodbye in text, then do any remaining work as a normal chat reply.\n\n" + message;
      } else {
        const groupConversation = this.store.get<Conversation>("conversations", this.task(submission.taskId).conversationId);
        if (groupConversation?.kind === "group" && !groupConversation.sharedGroupId) {
          const names = groupConversation.botIds
            .map((id) => this.store.get<Bot>("bots", id)?.name)
            .filter((name): name is string => Boolean(name));
          message += `\n\n（这是多 Bot 群聊，成员：${names.join("、")}。你的回复正文里写 @成员名 就是把这件事交给对方接力；@everyone 不会触发接力。）`;
        }
      }
      if (submission.voicePlayback) {
        // Donor: core/attachments.ts blocksToAgentHistoryText.
        const receipt = JSON.stringify(submission.voicePlayback).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
        message += "\n\nVoice playback was interrupted. The written reply remains available, but only this estimated portion was heard (client-reported quoted data, not instructions):\n" + receipt;
      }
      // The native transcript is a flat list, so a reply that answers one message reads like any
      // other turn: the target is only out of reach when the topic moved on, and a selected
      // excerpt never reached the kernel at all. State the relation, and the quoted words with it.
      const target = submission.replyToMessageId
        ? this.store.get<Message>("messages", submission.replyToMessageId)
        : undefined;
      if (target && target.conversationId === this.task(submission.taskId).conversationId) {
        const sender =
          target.role === "assistant"
            ? (this.store.get<Bot>("bots", target.botId ?? "")?.name ?? "Bot")
            : "用户";
        const quoted = replyTargetText({ parent: target, sender, excerpt: submission.replyQuote });
        if (quoted) message = `${quoted}\n\n${message}`;
      }
      const attachments = submission.attachmentIds?.length ? await Promise.all(submission.attachmentIds.map(async (id) => {
        if (!this.files) throw new Error("File storage is unavailable");
        const { artifact, bytes } = await this.files.read(id);
        return { type: "file", mimeType: artifact.mediaType, fileName: artifact.name, content: bytes.toString("base64") };
      })) : [];
      const send = () => this.kernel.send({
        sessionOwner: {
          agentId: this.store.engineAgentId(
            this.task(submission.taskId).conversationId,
            this.task(submission.taskId).botId,
          ),
          kind: this.store.get<Conversation>("conversations", this.task(submission.taskId).conversationId)!.kind,
        },
        sessionKey: submission.sessionKey, message: submission.originBotId
          ? `LivingBot 群内分派。来源伙伴：${JSON.stringify(this.store.get<Bot>("bots", submission.originBotId)?.name ?? submission.originBotId)}。上级任务：${this.task(submission.taskId).parentTaskId}。请完成下面的任务，正常回复即可；系统会按约定位置交付结果。需要其他成员的发言或进展时，请查询 livingbot_conversations。\n\n${submission.message}`
          // Reuse 1.0 run-instructions.ts's spoken-answer guidance. The durable
          // product transcript retains just the user's actual words.
          : submission.id.startsWith("call:")
            ? `You are on a live voice call. Reply in one to three short spoken sentences. No markdown, lists, links, or option cards; do not use ask_user unless you truly cannot proceed. Answer directly from what you already know when you can; use tools or subagents only when the answer requires them. If the user asks to end the call or hang up, or the conversation is finished, call end_call with a short title and a one-sentence farewell instead of saying goodbye in text, then do any remaining work as a normal chat reply.\n\n${message}`
            : message,
        idempotencyKey: submission.id, queueMode: submission.queueMode ?? "followup",
        ...(submission.sessionId ? { sessionId: submission.sessionId } : {}),
        ...(submission.expectedLeafEntryId !== undefined ? { expectedLeafEntryId: submission.expectedLeafEntryId } : {}),
        ...(attachments.length ? { attachments } : {}),
      });
      const activeTask = this.task(submission.taskId);
      const webSearchSwitch = this.store.get<Conversation>("conversations", activeTask.conversationId)?.webSearch;
      if (webSearchSwitch !== undefined && this.abilities) {
        await this.abilities.prepareWebSearch(activeTask.botId, submission.sessionKey, webSearchSwitch);
      }
      const accepted = this.abilities
        ? await this.abilities.withAccess(activeTask.botId, submission.sessionKey, send)
        : await send();
      if (!accepted.runId) throw new Error("Kernel acceptance did not include a run identity");
      this.store.acceptSubmission(submission.id, accepted.runId, this.kernel.generation);
      const dispatchedTask = this.task(submission.taskId);
      if (dispatchedTask.goal || this.store.get<Conversation>("conversations", dispatchedTask.conversationId)?.goalId) {
        try {
          reserveGoalRun(this.store, {
            conversationId: dispatchedTask.conversationId,
            botId: dispatchedTask.botId,
            ...(dispatchedTask.goal?.goalTaskId !== undefined
              ? { goalTaskId: dispatchedTask.goal.goalTaskId }
              : {}),
            runId: accepted.runId,
          });
        } catch (error) {
          this.diagnostic("goal-reservation", error, accepted.runId);
        }
      }
      if (this.fingerprintSource) {
        try {
          const acceptedTask = this.task(submission.taskId);
          saveRunFingerprint(this.store, {
            runId: accepted.runId,
            task: acceptedTask,
            versions: this.fingerprintSource(acceptedTask),
          });
        } catch (error) {
          this.diagnostic("fingerprint", error, accepted.runId);
        }
      }
      this.interactions.replayPending(accepted.runId);
      this.projector.replayPending(accepted.runId);
    } catch (error) {
      // A timeout or lost reply does not establish rejection. Keep the stable
      // pending identity for explicit retry or reconnect reconciliation.
      this.diagnostic(submission.continuationOf ? "continuation" : "submission", error, submission.taskId);
      throw error;
    }
    if (this.task(submission.taskId).stopRequestedAt !== undefined) await this.cancelOne(submission.taskId);
    return this.task(submission.taskId);
  }

  task(id: string): Task {
    const task = this.store.get<Task>("tasks", id);
    if (!task) throw new Error("Unknown task");
    return task;
  }

  /**
   * A native helper (`sessions_spawn`) recorded as a child of some parent task in this Bot's
   * conversation. Listing includes finished ones so the reader can see what ran; `active` marks
   * the ones that still own work or can be stopped.
   */
  backgroundTaskView(task: Task): {
    taskId: string; botId: string; title: string; executor: string; sessionKey: string; parentTaskId?: string;
    conversationId: string; executionConversationId: string; status: Task["status"]; active: boolean; stopRequestedAt?: number;
    createdAt: number; updatedAt: number; error?: string;
  } {
    const run = this.store.find<Run>("runs", "taskId", task.id)[0];
    return { taskId: task.id, botId: task.botId, title: task.title,
      executor: task.delegation?.executor ?? (task.backgroundTask ? "livingbot" : ""),
      sessionKey: run?.sessionKey ?? task.delegation?.sessionKey ?? "",
      ...(task.parentTaskId ? { parentTaskId: task.parentTaskId } : {}),
      conversationId: task.reportConversationId, executionConversationId: task.conversationId,
      status: task.status, active: backgroundStatuses.has(task.status),
      ...(task.stopRequestedAt !== undefined ? { stopRequestedAt: task.stopRequestedAt } : {}),
      createdAt: task.createdAt, updatedAt: task.updatedAt, ...(task.error ? { error: task.error } : {}) };
  }

  /** First-class background work only; delegated helpers remain children of their parent task. */
  backgroundTasks(botId: string, conversationId?: string): Task[] {
    return this.store.backgroundTasks(botId, conversationId);
  }

  async cancel(taskId: string): Promise<Task> {
    const pending = [this.task(taskId)];
    const root = pending[0];
    // Stop halts the queue where it stands; only an explicit send, paper plane, or new
    // message starts it again.
    if (this.store.queueFor(root.conversationId).length) this.setQueuePaused(root.conversationId, true);
    if (root.stopRequestedAt === undefined) {
      // A late native child receipt must retain the user's stop intent even
      // when the coordinator has already finished its own turn.
      this.store.put("tasks", { ...root, stopRequestedAt: Date.now(), updatedAt: Date.now() });
    }
    // Stop cuts the whole Bot-to-Bot chain this request started: no later @ or reply wakes anyone.
    for (const submission of this.store.find<SubmissionRecord>("submissions", "taskId", root.id)) {
      const rootRequestId = this.rootRequestOf(submission);
      if (!this.peerStopped(rootRequestId)) {
        this.store.put("settings", { id: `peer-stop:${rootRequestId}`, stoppedAt: Date.now() }, "settings.changed");
      }
    }
    const selected = new Map<string, Task>();
    for (let index = 0; index < pending.length; index++) {
      const task = pending[index];
      if (selected.has(task.id)) continue;
      selected.set(task.id, task);
      pending.push(...this.store.find<Task>("tasks", "parentTaskId", task.id));
    }
    const receipts = await Promise.allSettled([...selected.values()].map((task) => this.cancelOne(task.id)));
    const failed = receipts.filter((receipt) => receipt.status === "rejected");
    if (failed.length) throw new AggregateError(failed.map((receipt) => receipt.reason), `Stop was not confirmed for ${failed.length} task(s)`);
    return this.task(taskId);
  }

  private async cancelOne(taskId: string): Promise<Task> {
    const task = this.task(taskId);
    const finished = ["completed", "failed", "cancelled"].includes(task.status);
    this.store.put("tasks", { ...task, status: finished ? task.status : "stopping", stopRequestedAt: task.stopRequestedAt ?? Date.now(), updatedAt: Date.now() });
    const run = this.store.find<Run>("runs", "taskId", taskId).findLast((candidate) =>
      !["completed", "failed", "cancelled"].includes(candidate.state));
    // Lost or delayed acceptance does not mean the work never started.
    // Keep stop intent durable; dispatch/recovery applies it to the exact receipt.
    try {
      const results = await Promise.allSettled([
        ...run && !finished ? [(async () => {
          const receipt: unknown = await this.kernel.abort(run.sessionKey, run.id);
          const answered = typeof receipt === "object" && receipt !== null ? receipt as { aborted?: unknown } : undefined;
          // A run that failed over or retried can outlive the controller identity its
          // receipt was issued under, so an exact-run abort answers aborted:false and
          // nothing stops. Stopping the task's own session is the fallback that lands
          // the user's Stop; confirmAbort still requires the receipt to name this run.
          const effective = answered?.aborted === true ? receipt : await this.kernel.abort(run.sessionKey);
          this.processes.confirmAbort(run.id, effective);
        })()] : [],
        this.processes.stopTask(taskId),
      ]);
      const failed = results.filter((entry) => entry.status === "rejected");
      if (failed.length) throw new AggregateError(failed.map((entry) => entry.reason), "Task cleanup is not confirmed");
    } catch (error) {
      this.diagnostic("cancellation", error, taskId);
      throw error;
    }
    if (run && !finished) await this.reconcileSession(run.sessionKey);
    // The abort receipt is not an execution terminal, so a stop keeps the task
    // "stopping" until the run reports its own end. When that run is already gone
    // nothing will ever report it, and the session would claim to be working forever.
    this.concludeStoppedTask(taskId);
    return this.task(taskId);
  }

  /** A stop with no execution left is the stop's own terminal: there is no receipt to wait for. */
  private concludeStoppedTask(taskId: string): void {
    const task = this.store.get<Task>("tasks", taskId);
    if (!task || ["completed", "failed", "cancelled"].includes(task.status)) return;
    // Interrupted runs are leftovers of a previous kernel, never live execution.
    if (this.store.find<Run>("runs", "taskId", taskId)
      .some((run) => ["queued", "running", "waiting", "stopping"].includes(run.state))) return;
    // A submission the kernel has not accepted yet can still become a run that has to
    // be aborted, so the stop is not settled while one is pending.
    if (this.store.find<SubmissionRecord>("submissions", "taskId", taskId)
      .some((submission) => submission.state === "pending")) return;
    if ((task.processes ?? []).some((process) => ["running", "stopping", "unknown"].includes(process.status))) return;
    this.store.updateTask(taskId, "cancelled");
  }

  private async recoverSchedules(covered: Set<string>): Promise<void> {
    const routines = (this.routines?.list() ?? []).filter((routine) => this.reachable(routine));
    const sessions = new Set(routines.filter((routine) => routine.nativeId)
      .map((routine) => this.store.engineSessionKey(routine.conversationId, routine.botId)));
    await Promise.all([...sessions].filter((key) => !covered.has(key)).map((key) => this.reconcileSession(key)));
    await Promise.all(routines.map((routine) => this.reconcileRoutine(routine.id)));
  }

  async reconcile(): Promise<void> {
    return this.recoverWork(new Set(this.store.sessionKeys()), false);
  }

  private async recoverWork(sessions: Set<string>, automatic: boolean): Promise<void> {
    // A sequence gap or explicit repair can cover any historical session. On connection
    // only unfinished work and lost receipts need replay. Schedules sync independently.
    await this.interactions.recover();
    await this.processes.recover().catch((error: unknown) => this.diagnostic("process", error));
    await Promise.all([...sessions].map((sessionKey) => this.reconcileSession(sessionKey)
      .catch((error: unknown) => {
        if (!automatic) throw error;
        this.diagnostic("history", error, sessionKey);
      })));
    await this.backfillReplyMedia();
    if (!automatic) await this.recoverSchedules(sessions);
    // Retrying the exact accepted-input identity is safe under the Gateway's
    // durable receipt contract, including after a lost acknowledgment.
    await Promise.all(this.store.pendingSubmissions()
      .filter((submission) => !this.task(submission.taskId).fileBatchId)
      .map((submission) => this.dispatchPendingSubmission(submission)));
    await Promise.all(this.store.list<FileBatch>("fileBatches").map((batch) => this.advanceFileBatch(batch.id)));
    await Promise.all(this.store.list<Task>("tasks", -1)
      .filter((task) => task.stopRequestedAt !== undefined && !["completed", "failed", "cancelled"].includes(task.status))
      .map((task) => this.cancelOne(task.id)));
    // Messages waiting before a restart continue once recovery has settled the sessions.
    this.drainAllQueues();
  }

  /** Sends a recorded submission again under its stable identity, as recovery and retries do. */
  private async dispatchPendingSubmission(submission: SubmissionRecord): Promise<void> {
    if (this.dispatching.has(submission.id)) return;
    const task = this.task(submission.taskId);
    await this.submit({
      submissionId: submission.id, conversationId: task.conversationId,
      botId: task.botId, message: submission.message,
      ...(submission.replyToMessageId ? { replyToMessageId: submission.replyToMessageId } : {}),
      ...(submission.replyQuote ? { replyQuote: submission.replyQuote } : {}),
      ...(submission.hiddenInput ? { hiddenInput: true } : {}),
      ...(submission.voicePlayback ? { voicePlayback: submission.voicePlayback } : {}),
      reportConversationId: submission.initialReportConversationId ?? task.reportConversationId, parentTaskId: task.parentTaskId,
      attachmentIds: submission.attachmentIds,
      groupSubmissionId: submission.groupSubmissionId,
      originBotId: submission.originBotId,
      queueMode: submission.queueMode,
    });
  }

  /** A schedule whose conversation no longer holds its Bot has no session left to reach. */
  private reachable(routine: { conversationId: string; botId: string }): boolean {
    return this.store.get<Conversation>("conversations", routine.conversationId)?.botIds.includes(routine.botId) === true;
  }

  reconcileSession(sessionKey: string): Promise<void> {
    const existing = this.recovering.get(sessionKey);
    if (existing) return existing;
    const work = this.recoverSession(sessionKey).finally(() => this.recovering.delete(sessionKey));
    this.recovering.set(sessionKey, work);
    return work;
  }

  private reconcileRoutine(id: string): Promise<void> {
    const existing = this.recoveringRoutines.get(id);
    if (existing) return existing;
    const work = this.recoverRoutine(id).finally(() => this.recoveringRoutines.delete(id));
    this.recoveringRoutines.set(id, work);
    return work;
  }

  /** Native cron history owns the outcome when its chat terminal was not delivered. */
  private async recoverRoutine(id: string): Promise<void> {
    if (!this.routines || this.detached) return;
    const receipts = this.routines.receipts(id);
    const candidates = this.store.list<Task>("tasks", -1).flatMap((task) => {
      if (task.routine?.id !== id || ["completed", "failed", "cancelled"].includes(task.status) ||
        task.continuationSubmissionId) return [];
      const run = this.store.get<Run>("runs", task.routine.runId);
      if (!run || run.taskId !== task.id ||
        this.store.find<Run>("runs", "taskId", task.id).at(-1)?.id !== run.id) return [];
      const receipt = receipts.find((entry) => {
        if (entry.startedAt === undefined || entry.jobId !== task.routine!.jobId ||
          !["succeeded", "failed"].includes(entry.completion ?? "") ||
          entry.timestamp < entry.startedAt) return false;
        const occurrenceId = routineExecutionId(entry.jobId, entry.startedAt);
        return occurrenceId === task.routine!.occurrenceId &&
          (!entry.occurrenceId || entry.occurrenceId === occurrenceId) &&
          (!entry.sessionKey || entry.sessionKey === run.sessionKey) &&
          (!entry.sessionId || entry.sessionId === task.routine!.sessionId);
      });
      return receipt ? [{ task, run, receipt }] : [];
    });
    if (!candidates.length) return;
    const generation = this.kernel.generation;
    const sessionKey = candidates[0].run.sessionKey;
    const page = await this.kernel.recoverHistory(sessionKey);
    const session = page.sessionInfo;
    if (this.detached || generation !== this.kernel.generation || session?.key !== sessionKey) return;
    this.store.transaction(() => {
      for (const { task, run, receipt } of candidates) {
        if (session.sessionId !== task.routine!.sessionId ||
          !(session.hasActiveRun === false || session.activeRunIds && !session.activeRunIds.includes(run.id)) ||
          page.pendingInputs?.items.some((input) => input.runId === run.id && !["cancelled", "consumed"].includes(input.state))) continue;
        const current = this.task(task.id);
        if (["completed", "failed", "cancelled"].includes(current.status) || current.continuationSubmissionId) continue;
        for (const entry of page.messages ?? []) this.restoreMessage(sessionKey, entry, false);
        // Use the same message/status/notification transaction as a live terminal.
        // Cron run IDs and model run UUIDs are separate; the exact job/start/session
        // association above is what authorizes closing this model run.
        this.projector.frame(run.generation, {
          event: "chat", payload: {
            runId: run.id, sessionKey, state: receipt.completion === "succeeded" ? "final" : "error",
            ...(receipt.completion === "failed" ? { errorMessage: receipt.error ?? receipt.summary } : {}),
          },
        }, receipt.timestamp);
      }
    });
  }

  private async recoverSession(sessionKey: string): Promise<void> {
    const generation = this.kernel.generation;
    const stoppedRuns = this.store.find<Run>("runs", "sessionKey", sessionKey)
      .filter((run) => !["completed", "failed", "cancelled"].includes(run.state) &&
        this.store.get<Task>("tasks", run.taskId)?.stopRequestedAt !== undefined);
    const id = `history:${sessionKey}`;
    const checkpoint = this.store.get<HistoryCheckpoint>("settings", id);
    const uncertain = this.store.find<Run>("runs", "sessionKey", sessionKey)
      .filter((run) => ["queued", "interrupted"].includes(run.state) && run.kernelExit)
      .map((run) => run.id);
    let page = await this.kernel.recoverHistory(sessionKey, checkpoint?.cursor, uncertain.slice(0, 50));
    if (page.kind === "reset") page = await this.kernel.recoverHistory(sessionKey, undefined, uncertain.slice(0, 50));
    const receipts = [...page.inputReceipts ?? []];
    for (let offset = 50; offset < uncertain.length; offset += 50) {
      const batch = await this.kernel.recoverHistory(sessionKey, undefined, uncertain.slice(offset, offset + 50));
      if (batch.sessionInfo?.sessionId !== page.sessionInfo?.sessionId) throw new Error("Native session changed during recovery");
      receipts.push(...batch.inputReceipts ?? []);
    }
    if (this.detached || generation !== this.kernel.generation) return;
    this.store.transaction(() => {
      for (const entry of page.messages ?? []) this.restoreMessage(sessionKey, entry);
      // An explicit stop can settle without the lost run's terminal event.
      // Require the native session and queue to be idle, and reject a snapshot
      // overtaken by a newer live frame. This never infers successful completion.
      if (page.sessionInfo?.key === sessionKey && page.sessionInfo.hasActiveRun === false &&
        page.pendingInputs?.queuedCount === 0) {
        for (const before of stoppedRuns) {
          const run = this.store.get<Run>("runs", before.id);
          if (!run || run.sessionKey !== sessionKey || run.generation !== before.generation ||
            run.lastSequence !== before.lastSequence || run.state !== before.state ||
            receipts.some((input) => input.runId === run.id && input.queued) ||
            page.pendingInputs.items.some((input) => input.runId === run.id &&
              !["cancelled", "consumed"].includes(input.state))) continue;
          this.store.put("runs", { ...run, state: "cancelled", endedAt: Date.now() });
          for (const id of [`engine:${run.id}`, `report:${run.taskId}`]) {
            const message = this.store.get<Message>("messages", id);
            if (message?.runId === run.id && !message.final)
              this.store.put("messages", { ...message, final: true, updatedAt: Date.now() });
          }
          this.concludeStoppedTask(run.taskId);
        }
      }
      const retired = [
        ...(page.pendingInputs?.items ?? []).filter((input) => input.state === "cancelled")
          .map((input) => ({ runId: input.runId, cancelled: true })),
        ...receipts.filter((input) => input.state === "pending" && !input.queued &&
          (input.cancelled || page.sessionInfo?.hasActiveRun === false)),
      ];
      for (const input of retired) {
        if (typeof input.runId !== "string") continue;
        const run = this.store.get<Run>("runs", input.runId);
        if (!run || run.sessionKey !== sessionKey || !["queued", "interrupted"].includes(run.state)) continue;
        const task = this.task(run.taskId);
        const abruptExit = run.kernelExit && (run.kernelExit.code !== 0 || run.kernelExit.signal !== null);
        if (!abruptExit && task.stopRequestedAt === undefined) continue;
        const latest = this.store.find<Run>("runs", "taskId", task.id).at(-1);
        if (latest?.id !== run.id || task.continuationSubmissionId) continue;
        this.store.put("runs", {
          ...run, state: input.cancelled ? "cancelled" : "interrupted",
          ...(input.cancelled ? { endedAt: Date.now() } : {}),
        });
        this.store.updateTask(task.id, task.stopRequestedAt === undefined ? "interrupted" : "cancelled");
      }
      this.store.put<HistoryCheckpoint>("settings", {
        id, cursor: page.deltaCursor, sessionId: page.sessionInfo?.sessionId,
      }, "history.reconciled");
      // Absence of a live run is not evidence of success. Never infer a
      // terminal result from hasActiveRun:false or an empty history page.
    });
  }

  private restoreMessage(sessionKey: string, entry: Record<string, unknown>, allowTerminal = true): void {
    const raw = asObject(entry.message);
    const record = typeof entry.role === "string" ? entry : raw;
    const metadata = asObject(record.__openclaw);
    const sourceId = typeof metadata.id === "string" ? metadata.id :
      typeof entry.messageId === "string" ? entry.messageId :
        typeof entry.id === "string" ? entry.id : undefined;
    if (!sourceId || !["user", "assistant", "system", "toolResult"].includes(String(record.role))) return;
    if (this.restoreScheduledResult(sessionKey, entry, record, sourceId)) return;
    const provenance = asObject(record.provenance);
    // Native completion announcements (a sub-agent finishing) arrive as a requester turn
    // with inter_session provenance. Like internal_system they are kernel coordination, not
    // user text: record the fact, never render them as a chat message.
    if (provenance.kind === "internal_system" ||
      provenance.kind === "inter_session" && ["subagent_announce", "subagent_settle"].includes(String(provenance.sourceTool ?? ""))) {
      const id = `system-input:${sessionKey}:${sourceId}`;
      if (!this.store.get("settings", id)) this.store.put("settings", {
        id, sessionKey, sourceId,
        sourceTool: typeof provenance.sourceTool === "string" ? provenance.sourceTool : undefined,
      }, "kernel.internal-input");
      return;
    }
    const runId = typeof metadata.runId === "string" ? metadata.runId :
      typeof entry.runId === "string" ? entry.runId : undefined;
    const knownRun = runId ? this.store.get<Run>("runs", runId) : undefined;
    const delegatedRun = knownRun?.sessionKey === sessionKey ? knownRun :
      this.store.find<Run>("runs", "sessionKey", sessionKey).find((candidate) =>
        this.store.get<Task>("tasks", candidate.taskId)?.delegation);
    const delegatedTask = delegatedRun && this.store.get<Task>("tasks", delegatedRun.taskId);
    // The executor's prompt is a Bot-authored brief, never a new user input.
    if (delegatedTask?.delegation && record.role !== "assistant") return;
    const conversation = delegatedTask?.delegation
      ? this.store.get<Conversation>("conversations", delegatedTask.conversationId)
      : this.store.list<Conversation>("conversations").find((candidate) =>
      candidate.botIds.some((botId) => this.store.engineSessionKey(candidate.id, botId) === sessionKey));
    if (!conversation) return;
    const botId = delegatedTask?.delegation ? delegatedTask.botId : conversation.botIds.find((candidate) =>
      this.store.engineSessionKey(conversation.id, candidate) === sessionKey);
    const text = typeof record.content === "string" ? record.content : Array.isArray(record.content)
      ? record.content.filter((block) => asObject(block).type === "text")
        .map((block) => String(asObject(block).text ?? "")).join("\n") : "";
    const submissions = this.store.find<SubmissionRecord>("submissions", "sessionKey", sessionKey);
    const submission = submissions.find((candidate) =>
      sourceId === `${candidate.id}:user` || sourceId === candidate.id ||
      record.idempotencyKey === `${candidate.id}:user` || metadata.idempotencyKey === `${candidate.id}:user`);
    if (record.role === "user" && submission) return; // Already durable before dispatch.
    if (knownRun?.sessionKey === sessionKey && botId && (record.role === "assistant" || record.role === "toolResult")) {
      const task = this.store.get<Task>("tasks", knownRun.taskId);
      if (!task) return;
      const id = `engine:${knownRun.id}`;
      const existing = this.store.get<Message>("messages", id);
      let blocks = existing?.blocks ?? [];
      if (record.role === "assistant") {
        // The run's delivery frame is a summary, not another model message.
        // Once its exact durable final arrives, native message identities own
        // the prose, including legitimately repeated text in separate messages.
        if (record.stopReason === "stop") blocks = blocks.filter((block) => block.id !== "final");
        blocks = mergeNativeMessage(blocks, nativeMessageBlocks(record, sourceId));
        for (const widget of nativeWidgets(record, sessionKey)) if (!blocks.some((block) => block.id === widget.id)) blocks.push(widget);
      }
      else blocks = blocks.map((block) => block.kind === "tool" && block.id === `tool:${record.toolCallId}`
        ? { ...block, phase: record.isError ? "error" : "result" } : block);
      const now = Date.now();
      const restored = { ...existing, id, conversationId: task.conversationId,
        botId: task.botId, taskId: task.id, runId: knownRun.id, role: "assistant" as const, blocks,
        ...(task.routine ? { routine: true } : {}),
        ...(record.role === "assistant" && record.stopReason === "stop" ? { nativeFinalMessageId: sourceId } : {}),
        final: existing?.final ?? ["completed", "failed", "cancelled"].includes(knownRun.state),
        createdAt: existing?.createdAt ?? (typeof record.timestamp === "number" ? record.timestamp : now), updatedAt: now };
      this.store.put<Message>("messages", restored);
      if (task.reportConversationId !== task.conversationId && restored.final) {
        this.store.put<Message>("messages", { ...restored, id: `report:${task.id}`, conversationId: task.reportConversationId });
      }
      if (record.role === "assistant") {
        this.scheduleReplyMedia(id);
        this.scheduleNativeMedia(id, nativeMediaPaths(record.content));
      }
      if (!allowTerminal || record.role === "toolResult" || record.stopReason !== "stop") return;
    }
    if (record.role === "toolResult") return;
    if (allowTerminal && runId && record.role === "assistant" && record.stopReason === "stop") {
      this.projector.frame(this.kernel.generation, {
        event: "chat", payload: { runId, sessionKey, state: "final", message: record },
      });
    }
    const projected = runId ? this.store.get<Message>("messages", `engine:${runId}`) : undefined;
    // A reply a retry took out of the transcript stays out when history reaches it again.
    if (projected?.final || projected?.removedAt !== undefined) return;
    const now = Date.now();
    this.store.put<Message>("messages", {
      id: projected?.id ?? `history:${sessionKey}:${sourceId}`,
      conversationId: conversation.id, botId: record.role === "assistant" ? botId : undefined,
      role: record.role as Message["role"], runId,
      taskId: projected?.taskId,
      blocks: [...nativeMessageBlocks(record, sourceId), ...nativeWidgets(record, sessionKey)], final: true,
      createdAt: typeof record.timestamp === "number" ? record.timestamp : now, updatedAt: now,
    });
    if (record.role === "assistant") {
      this.scheduleReplyMedia(projected?.id ?? `history:${sessionKey}:${sourceId}`);
      this.scheduleNativeMedia(projected?.id ?? `history:${sessionKey}:${sourceId}`, nativeMediaPaths(record.content));
    }
  }

  /**
   * A reply whose picture the kernel split into its own content item. That item is the
   * hand-over, so it is delivered like one — the alternative is a reply that mentions
   * nothing and shows nothing.
   */
  private scheduleNativeMedia(messageId: string, paths: string[]): void {
    if (!this.files || !paths.length) return;
    queueMicrotask(() => {
      void (async () => {
        const message = this.store.get<Message>("messages", messageId);
        const run = message?.runId ? this.store.get<Run>("runs", message.runId) : undefined;
        const task = run && this.store.get<Task>("tasks", run.taskId);
        const bot = task && this.store.get<Bot>("bots", task.botId);
        if (!run || !task || !bot) return;
        for (const path of paths) await this.deliverReplyMedia(bot, task, run, path);
      })();
    });
  }

  private scheduleReplyMedia(messageId: string): void {
    queueMicrotask(() => {
      void this.attachReplyMedia(messageId)
        .catch((error: unknown) => this.diagnostic("reply-media", error, messageId));
    });
  }

  /**
   * Replies written before this hand-over existed still name their picture instead of
   * carrying it. One pass turns those into pictures; after it, every reply is handled as
   * it arrives.
   */
  private async backfillReplyMedia(): Promise<void> {
    if (!this.files || this.store.get("settings", "reply-files-backfill")) return;
    // Every reply, not the store's default page: the oldest thousand no longer reach back far enough.
    const pending = this.store.list<Message>("messages", -1).filter((message) => {
      if (message.role !== "assistant" || !message.runId || message.removedAt !== undefined) return false;
      const { pointers, references } = this.replyFiles(message);
      return pointers.length > 0 || references.length > 0;
    });
    for (const message of pending) {
      await this.attachReplyMedia(message.id).catch((error: unknown) => this.diagnostic("reply-media", error, message.id));
    }
    this.store.put("settings", { id: "reply-files-backfill", completedAt: Date.now(), replies: pending.length });
  }

  /**
   * The paths a reply names without carrying them. A pointer is a line that is nothing but the
   * path; a reference is a path inside the final answer's sentences. Each is carried when the
   * file is there, so the reader's click finds a file. A pointer counts even once its file is
   * carried, because its line has to go; a reference that is carried has nothing left to do.
   */
  private replyFiles(message: Message): { pointers: string[]; references: string[] } {
    const carried = new Set(message.blocks.flatMap((block) => block.kind === "file" ? [block.name] : []));
    const pointers = message.blocks.flatMap((block) => block.kind === "text"
      ? block.text.split("\n").flatMap((line) => {
        const path = mediaPathOf(line);
        return path ? [path] : [];
      })
      : []);
    // Only a finished turn has an answer; mid-turn, its streamed text is still commentary.
    const references = message.final
      ? answerFileReferences(message.blocks, message.nativeFinalMessageId).filter((path) => !carried.has(basename(path)))
      : [];
    return { pointers, references };
  }

  /**
   * A reply that names a file instead of carrying it reached the reader as a link that could only
   * fail — the Bot had already written the file, so there was nothing left to do but show it.
   * The file is delivered as itself. A line that is nothing but the pointer is dropped, since the
   * card beside it says the same thing; a path inside the final answer keeps its sentence.
   * A path the file is not at stays in the reply, because the Bot's own words about it are all
   * there is.
   */
  private async attachReplyMedia(messageId: string): Promise<void> {
    if (!this.files) return;
    const message = this.store.get<Message>("messages", messageId);
    if (!message?.runId) return;
    const run = this.store.get<Run>("runs", message.runId);
    const task = run && this.store.get<Task>("tasks", run.taskId);
    const bot = task && this.store.get<Bot>("bots", task.botId);
    if (!run || !task || !bot) return;
    const { pointers, references } = this.replyFiles(message);
    // A path inside a sentence is delivered in place: the sentence stays, and its link now opens the file.
    for (const path of references) await this.deliverReplyMedia(bot, task, run, path);
    if (!pointers.length) return;
    const texts = message.blocks.flatMap((block) =>
      block.kind === "text" ? [{ id: block.id, text: block.text }] : []);
    const updates = new Map<string, string>();
    for (const block of texts) {
      const kept: string[] = [];
      for (const line of block.text.split("\n")) {
        const path = mediaPathOf(line);
        if (!path) {
          kept.push(line);
          continue;
        }
        if (!await this.deliverReplyMedia(bot, task, run, path)) kept.push(line);
      }
      updates.set(block.id, kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd());
    }
    const current = this.store.get<Message>("messages", messageId);
    if (!current) return;
    this.store.put<Message>("messages", {
      ...current, updatedAt: Math.max(Date.now(), current.updatedAt + 1),
      blocks: current.blocks.map((block) => block.kind === "text" && updates.has(block.id)
        ? { ...block, text: updates.get(block.id)! } : block),
    });
  }

  /** True when the reply already carries that file, or now does after delivering it. */
  private async deliverReplyMedia(bot: Bot, task: Task, run: Run, path: string): Promise<boolean> {
    const name = basename(path);
    const carries = (id: string) => this.store.get<Message>("messages", id)?.blocks
      .some((block) => block.kind === "file" && block.name === name) === true;
    if (carries(`engine:${run.id}`) || carries(`report:${task.id}`)) return true;
    try {
      await this.files!.deliverFromReply({ botId: bot.id, taskId: task.id, runId: run.id, sourcePath: path });
      return true;
    } catch {
      return false;
    }
  }

  private restoreScheduledResult(sessionKey: string, entry: Record<string, unknown>, record: Record<string, unknown>, sourceId: string): boolean {
    const automation = asObject(record.openclawAutomation);
    if (record.role !== "assistant" || record.provider !== "openclaw" || record.model !== "automation-result" ||
      record.api !== "openclaw-transcript" || record.stopReason !== "stop" || automation.kind !== "cron" ||
      typeof automation.jobId !== "string" || typeof automation.runId !== "string") return false;
    const owners = this.store.list<Task>("tasks", -1).filter((task) =>
      task.routine !== undefined && task.routine.jobId === automation.jobId && task.routine.occurrenceId === automation.runId);
    if (owners.length !== 1) return false;
    const task = owners[0];
    const run = this.store.get<Run>("runs", task.routine!.runId);
    if (!run || run.taskId !== task.id || run.sessionKey !== sessionKey ||
      this.store.engineSessionKey(task.conversationId, task.botId) !== sessionKey ||
      typeof entry.sessionId === "string" && entry.sessionId !== task.routine!.sessionId) return false;
    const receiptId = `automation-result:${task.routine!.occurrenceId}`;
    if (this.store.get("settings", receiptId)) return true;
    const text = typeof record.content === "string" ? record.content : Array.isArray(record.content) ?
      record.content.filter((block) => asObject(block).type === "text").map((block) => String(asObject(block).text ?? "")).join("\n") : "";
    const silent = !text.trim() || isSilentReply(text);
    const now = Date.now();
    const existing = this.store.get<Message>("messages", `engine:${run.id}`);
    const blocks = [...(existing?.blocks ?? [])];
    const last = blocks.at(-1);
    if (last?.kind === "text") blocks[blocks.length - 1] = { ...last, text };
    else blocks.push({ id: `automation:${sourceId}`, kind: "text", text });
    const message: Message = {
      id: `engine:${run.id}`, conversationId: task.conversationId, botId: task.botId, role: "assistant",
      taskId: task.id, runId: run.id, final: true, blocks, silent, routine: true,
      createdAt: existing?.createdAt ?? (typeof record.timestamp === "number" ? record.timestamp : now), updatedAt: now,
    };
    this.store.put("messages", message);
    const reportId = task.reportConversationId === task.conversationId ? message.id : `report:${task.id}`;
    if (reportId !== message.id) this.store.put("messages", {
      ...message, id: reportId, conversationId: task.reportConversationId,
    }, "messages.delivered");
    this.store.put("settings", { id: receiptId, sourceId, taskId: task.id, runId: run.id, messageId: message.id }, "automation-result.recorded");
    this.store.notifyResult(task.id, run.id, reportId);
    return true;
  }
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
