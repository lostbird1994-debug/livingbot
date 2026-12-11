import type { AgentRuntimeEvent } from "@livingbot/adapter-kit";
import {
  DEFAULT_CONTEXT_STRATEGY,
  historyCompactJob,
  ModelAccountError,
  ModelOutputError,
  RunInterruptedError,
  routineWakeupJob,
  runContinueJob,
  SandboxAllowanceUsedError,
  SandboxRateLimitError,
  TransientModelError,
  turnTitleJob,
} from "@livingbot/adapter-kit";
import {
  appendReasoningSegment,
  containsSecret,
  createStreamingRedactor,
  displayName,
  humanizeToolName,
  isBackgroundRunTrigger,
  redactSecrets,
  TAKEOVER_COMPUTER_PENDING_STATE,
  userRunError,
  withoutLastToolStepNotes,
  withRunDuration,
} from "@livingbot/core";
import { RunHistoryWriteError, recordUsage } from "@livingbot/db";
import { getLogger } from "@livingbot/logging";
import { sanitizedError } from "@livingbot/logging/monitoring";
import { isToolPauseResult } from "./approval-effect.js";
import { returnBotMessageOutcome } from "./bot-messages.js";
import { scheduleComputerSleep } from "./computer-idle.js";
import { holdComputerExecutionLeaseForTakeover } from "./computer-lifecycle.js";
import { resolveBotWorkspacePath } from "./computer-support.js";
import { maybeOfferContextAudit } from "./context-audit.js";
import { assertDailyReviewComplete } from "./daily-review.js";
import {
  COMPACTION_BATCH_SIZE,
  HISTORY_WINDOW_SIZE,
  shouldEnqueueCompaction,
} from "./history-compaction.js";
import {
  isAutomaticMemoryPrompt,
  MEMORY_ORGANIZATION_COOLDOWN_MS,
  MEMORY_SWEEP_COOLDOWN_MS,
  markMemoryChecked,
  memoryReviewStalled,
  nudgeMemoryOrganization,
  settleMemoryRewrites,
} from "./memory-organization.js";
import { NativeExecutionError } from "./openclaw-native-driver.js";
import { attachReplyImages } from "./reply-attachments.js";
import {
  backOffRoutineAfterAccountError,
  clearRoutineBackoff,
  modelAccountRefusal,
} from "./routine-backoff.js";
import type { RunContext } from "./run-context.js";
import { persistTurnCheckpoint } from "./run-context.js";
import { renewRunLease, requeueComputerRun } from "./run-lifecycle.js";
import { publishMessage, redactBlocks } from "./run-messages.js";
import {
  completionMarksUnread,
  completionNotificationBody,
  completionNotificationPreview,
  notifyRun,
  runSendsFinishNotification,
  subagentMarksUnread,
} from "./run-notifications.js";
import {
  canPublishDurableNarration,
  flushPendingTools,
  flushProgress,
  nextProgressNonce,
  publishMidTurnNarration,
  recordExplicitNoResponse,
  showNarrationStatus,
  tryFlushPendingTools,
} from "./run-progress.js";
import {
  completionMessageSegments,
  emptyDelegatedToolTurnShouldFail,
  ROUTINE_EMPTY_RESULT_TEXT,
  runAllowsSilentEmpty,
  runPromotesMidTurnNarration,
  TOOL_STEPS_WITHOUT_RESPONSE,
} from "./run-replies.js";
import { scheduleRoutineRetry } from "./run-routines.js";
import { applyTool } from "./run-tools.js";
import { withRuntimeCleanup } from "./runtime-stream.js";
import {
  peerReplyWithoutSentinel,
  stripNoResponseReply,
  stripStrayNoResponse,
} from "./silent-reply.js";
import { takeoverCheckpointOf } from "./takeover-resume.js";
import { toolCallAction, toolCallTarget } from "./tool-activity-text.js";
import { appendToolCompletionAudit, toolCompletionFromResult } from "./tool-completion-audit.js";
import { advanceToolCallLoopGuard, loopGuardStopText } from "./tool-loop.js";
import {
  assistantTurnSeparator,
  botMessageOutcomeFromMidTurn,
  clampUserProgressMessage,
  extractNarrationText,
  finalBlocksAfterMidTurnProgress,
  STEERING_RESET_MIN_GAP_MS,
  STEERING_RESETS_MAX_PER_RUN,
} from "./user-progress.js";

type RuntimeEvent<T extends AgentRuntimeEvent["type"]> = Extract<AgentRuntimeEvent, { type: T }>;

/**
 * Stream the runtime's events into the thread. Returns true when the attempt stopped before
 * the turn ended: it paused for an answer, approval or takeover, lost its lease, or was
 * stopped by the tool loop guard.
 */
export async function consumeRunEvents(
  ctx: RunContext,
  events: AsyncIterable<AgentRuntimeEvent>,
): Promise<boolean> {
  const { deps, run, runId, bot } = ctx;
  const { reply } = ctx.state;
  let thinking = false;
  let reasoningRaw: string | undefined;
  let lastReasoningAt = 0;
  const publishReasoning = async (raw: string, final: boolean) => {
    if (isBackgroundRunTrigger(run.trigger)) return;
    // Coalesce cumulative token frames; the next boundary always flushes the final snapshot.
    if (!final && reply.reasoningStreaming && Date.now() - lastReasoningAt < 250) return;
    const redactor = createStreamingRedactor(ctx.secrets);
    const text = (redactor.push(raw) + (final ? redactor.finish() : "")).slice(0, 32_000);
    if (!text) return;
    await flushProgress(ctx);
    flushPendingTools(reply);
    const start = !reply.reasoningStreaming;
    const tail = reply.messageSegments.at(-1);
    if (!start && tail?.kind === "reasoning" && tail.text === text) return;
    reply.messageSegments = appendReasoningSegment(reply.messageSegments, text, !start);
    reply.reasoningStreaming = true;
    lastReasoningAt = Date.now();
    if (!ctx.scripted && run.trigger !== "routine")
      await deps.events.append({
        spaceId: run.spaceId,
        threadId: run.threadId,
        botId: bot.id,
        runId,
        type: "thread.progress",
        payload: { reasoning: { text, start } },
      });
  };
  const publishThinking = async (active: boolean) => {
    if (thinking === active) return;
    thinking = active;
    if (ctx.scripted || isBackgroundRunTrigger(run.trigger)) return;
    try {
      await deps.events.append({
        spaceId: run.spaceId,
        threadId: run.threadId,
        botId: bot.id,
        runId,
        type: "thread.meta",
        lease: { owner: ctx.workerId, fence: ctx.fence },
        payload: { activity: { thinking: active } },
      });
    } catch (error) {
      // Cancellation and a superseded attempt own their subsequent lifecycle.
      // A stale marker must never override the current worker's state.
      if (!(error instanceof RunHistoryWriteError)) throw error;
    }
  };
  try {
    for await (const event of withRuntimeCleanup(events, ctx.abortController)) {
      if (ctx.state.approval.pausePending) return true;
      if (!ctx.state.lease.valid) return true;
      if (await runLeaseLost(ctx)) return true;

      if (event.type === "thinking") {
        if (event.text?.trim()) reasoningRaw = event.text.trim();
        if (reasoningRaw) await publishReasoning(reasoningRaw, !event.active);
        if (!event.active) {
          reasoningRaw = undefined;
          reply.reasoningStreaming = false;
        }
        await publishThinking(event.active);
        continue;
      }
      if (
        event.type === "text" ||
        event.type === "tool" ||
        event.type === "turn" ||
        event.type === "done"
      ) {
        if (reasoningRaw) await publishReasoning(reasoningRaw, true);
        reasoningRaw = undefined;
        reply.reasoningStreaming = false;
      }
      if (
        (event.type === "text" && event.text.length > 0) ||
        event.type === "tool" ||
        event.type === "progress" ||
        event.type === "ask" ||
        event.type === "takeover" ||
        event.type === "turn" ||
        event.type === "done"
      )
        await publishThinking(false);

      // Check complete assistant turns so split sentinel chunks are recognized
      // without treating a partial identifier (NO_RESPONSE_POLICY) as silence.
      if (event.type === "tool" || event.type === "takeover") {
        recordExplicitNoResponse(reply, reply.assistantTurnText);
        reply.assistantTurnText = "";
      }
      if (event.type === "text") {
        await streamText(ctx, event);
      } else if (event.type === "turn") {
        reply.assistantTurnBreakPending = true;
      } else if (event.type === "steered") {
        await onSteered(ctx, event);
      } else if (event.type === "progress") {
        await streamProgress(ctx, event);
      } else if (event.type === "ask") {
        await pauseForAnswer(ctx, event);
        return true;
      } else if (event.type === "takeover") {
        await pauseForTakeover(ctx, event);
        return true;
      } else if (event.type === "tool") {
        if (await onToolCalled(ctx, event)) return true;
      } else if (event.type === "subagent") {
        await publishSubagent(ctx, event);
      } else if (event.type === "usage" && !event.accounted) {
        await recordUsage(deps.prisma, event, {
          spaceId: run.spaceId,
          botId: bot.id,
          userId: run.userId,
          runId,
          parentRunId: runId,
          operationId: runId,
        });
      } else if (event.type === "done") {
        recordExplicitNoResponse(reply, event.text ?? "");
        if (!reply.assembled && event.text) {
          if (reply.publishedMidTurnUserMessage || reply.discardedMidTurnNarration) {
            // Mid-turn narration was already published or discarded (routines).
            // Post-tool finals are streamed into assembled; do not restore
            // cumulative done.text (clamp/redaction make substring stripping brittle).
          } else {
            reply.assembled = event.text;
            reply.currentTextSegment += event.text;
          }
        }
      }
    }
    return false;
  } finally {
    // Run completion clears thinking too; never let this replace the turn's own outcome.
    await publishThinking(false).catch(() => {});
  }
}

/** At most once a second, check the run is still this attempt's and not cancelled or released. */
async function runLeaseLost(ctx: RunContext) {
  const { deps, runId, workerId, fence } = ctx;
  const { lease } = ctx.state;
  const now = Date.now();
  if (now - lease.lastCheckAt < 1_000) return false;
  lease.lastCheckAt = now;
  const still = await deps.prisma.run.findUnique({
    where: { id: runId },
    select: { status: true, leaseOwner: true, leaseFence: true, checkpoint: true },
  });
  if (
    !still ||
    still.status === "cancelled" ||
    still.leaseOwner !== workerId ||
    still.leaseFence !== fence
  ) {
    lease.valid = false;
    ctx.abortController.abort(
      !still || still.status === "cancelled" ? undefined : new RunInterruptedError("lease_lost"),
    );
    return true;
  }
  const releasedHold = takeoverCheckpointOf(still.checkpoint);
  if (ctx.computer.heldForTakeover && releasedHold) {
    await requeueComputerRun(deps, runId, workerId, fence, releasedHold, false);
    lease.valid = false;
    ctx.abortController.abort(new RunInterruptedError("lease_lost"));
    return true;
  }
  return false;
}

async function streamText(ctx: RunContext, event: RuntimeEvent<"text">) {
  const { reply } = ctx.state;
  const preview = reply.widgetPreview;
  if (preview?.committed && event.text.startsWith(preview.committed)) {
    event = { ...event, text: event.text.slice(preview.committed.length) };
    preview.committed = "";
  }
  reply.assistantTurnText += event.text;
  if (event.text) reply.narrationStatusShowing = false;
  reply.textSinceLastStep += event.text;
  if (reply.assistantTurnBreakPending && event.text) {
    reply.assistantTurnBreakPending = false;
    const separator = assistantTurnSeparator(reply.assembled, event.text);
    if (separator) {
      reply.assembled += separator;
      reply.currentTextSegment += separator;
      reply.pendingProgress += reply.redactor.push(separator);
    }
  }
  reply.assembled += event.text;
  reply.currentTextSegment += event.text;
  ctx.state.toolCallStreak = { key: undefined, count: 0 };
  tryFlushPendingTools(reply);
  reply.pendingProgress += reply.redactor.push(event.text);
  const now = Date.now();
  if (!ctx.scripted && reply.pendingProgress && now - reply.lastProgressAt >= 250) {
    await flushProgress(ctx);
  }
}

async function streamProgress(ctx: RunContext, event: RuntimeEvent<"progress">) {
  const { deps, run, runId, bot, thread } = ctx;
  const { reply } = ctx.state;
  ctx.state.toolCallStreak = { key: undefined, count: 0 };
  if (run.trigger === "routine" || isBackgroundRunTrigger(run.trigger)) return;
  if (event.narration) {
    await flushProgress(ctx);
    flushPendingTools(reply);
    let uncommitted = event.text;
    const preview = reply.widgetPreview;
    if (preview) {
      const previous = preview.narration ?? "";
      preview.narration = previous + event.text;
      // A visual may have frozen this native prefix before its process event arrived.
      if (preview.committed.startsWith(previous))
        uncommitted = event.text.slice(preview.committed.length - previous.length);
    }
    const text = redactSecrets(uncommitted, ctx.secrets);
    if (!text.trim()) return;
    // Keep native observations in the process, without promoting them to separate
    // chat messages or mixing them into the verified answer and its notifications.
    reply.messageSegments.push({ kind: "progress", text });
    await deps.events.append({
      spaceId: run.spaceId,
      threadId: thread.id,
      botId: bot.id,
      runId,
      type: "thread.progress",
      payload: { narration: text },
    });
    return;
  }
  // The bot's own note stays the working line until it writes again.
  if (event.activity && reply.narrationStatusShowing) return;
  // Flush batched text deltas first so an activity line cannot land
  // ahead of text the model streamed before the tool call.
  if (reply.pendingProgress) {
    await deps.events.append({
      spaceId: run.spaceId,
      threadId: thread.id,
      botId: bot.id,
      type: "thread.progress",
      runId,
      payload: { delta: reply.pendingProgress, streaming: true },
    });
    reply.pendingProgress = "";
    reply.lastProgressAt = Date.now();
  }
  await deps.events.append({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    type: "thread.progress",
    runId,
    payload: {
      text: redactSecrets(
        event.replyPreview && reply.widgetPreview?.anchors.length
          ? previewWithWidgets(event.text, reply.widgetPreview.anchors)
          : event.text,
        ctx.secrets,
      ),
      ...(event.activity ? { activity: true } : {}),
    },
  });
}

/**
 * The run's person wrote while the bot worked. What the bot wrote before that is posted as
 * its own message instead of running on into the reply to them, and the interim-message
 * budget starts again: the first note may answer them at once. Webhooks, external chats and
 * other members stay on the normal budget, and the restart is capped so a stream of messages
 * can't lift it.
 */
async function onSteered(ctx: RunContext, event: RuntimeEvent<"steered">) {
  const { deps, run } = ctx;
  const { reply } = ctx.state;
  reply.assistantTurnBreakPending = true;
  const now = Date.now();
  if (
    !event.fromRunUser ||
    reply.steeringResets >= STEERING_RESETS_MAX_PER_RUN ||
    now - reply.lastSteeringResetAt < STEERING_RESET_MIN_GAP_MS
  )
    return;
  reply.steeringResets += 1;
  reply.lastSteeringResetAt = now;
  await flushProgress(ctx);
  const before = extractNarrationText(reply.messageSegments, reply.currentTextSegment);
  const text = redactSecrets(before.text, ctx.secrets).trim();
  if (text && runPromotesMidTurnNarration(run.trigger)) {
    reply.messageSegments = before.remaining;
    reply.currentTextSegment = "";
    reply.workingNotes.length = 0;
    reply.assembled = "";
    reply.hasStreamedText = false;
    reply.pendingProgress = "";
    reply.redactor.skip();
    await publishMessage(
      deps,
      run,
      "bot",
      [{ kind: "text", text }],
      undefined,
      nextProgressNonce(ctx),
    );
    reply.midTurnUserTexts.push(text);
    reply.publishedMidTurnUserMessage = true;
  }
  reply.progressBudgetStart = reply.midTurnProgressCount;
  reply.turnStartedAtMs = now;
  reply.steeringReplyPending = true;
  reply.narrationStatusShowing = false;
}

async function pauseForAnswer(ctx: RunContext, event: RuntimeEvent<"ask">) {
  const { deps, run, runId, bot, thread, workerId, fence } = ctx;
  if (!(await renewRunLease(deps, runId, workerId, fence))) return;
  const safeText = redactSecrets(event.text, ctx.secrets);
  const safeDetail = event.detail ? redactSecrets(event.detail, ctx.secrets) : event.detail;
  const safeActions = event.actions?.map((action) => ({
    id: action.id,
    label: redactSecrets(action.label, ctx.secrets),
  }));
  await ctx.computer.checkpoint.flush();
  await persistTurnCheckpoint(ctx, event.executionId);
  await ctx.settleRunningHelpers();
  const paused = await deps.events.pauseRunForInput({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId,
    attemptId: ctx.attempt.id,
    leaseOwner: workerId,
    leaseFence: fence,
    blocks: [
      {
        kind: "ask",
        text: safeText,
        ownerOnly: event.ownerOnly,
        approvalRequestId: event.approvalRequestId,
        externalRequestKind: event.externalRequestKind,
        detail: safeDetail,
        status: "pending",
        actions: safeActions,
      },
    ],
    // Keep unredacted labels on the run for resume; message blocks stay redacted.
    offeredActions: event.actions,
  });
  if (!paused) return;
  if (paused.continuationRunId) {
    await deps.jobs
      .enqueue(runContinueJob(paused.continuationRunId))
      .catch((error) => getLogger().error("steering continuation enqueue", error));
  }
  await notifyRun(deps, run, {
    kind: "help",
    title: `${displayName(bot.name, "Bot")} needs an answer`,
    body: safeText,
    botId: bot.id,
    threadId: thread.id,
  });
}

async function pauseForTakeover(ctx: RunContext, event: RuntimeEvent<"takeover">) {
  const { deps, run, runId, bot, thread, workerId, fence } = ctx;
  const { reply } = ctx.state;
  if (!(await renewRunLease(deps, runId, workerId, fence))) return;
  // The user takes over the computer's screen, so it must be up before the run waits.
  await ctx.computer.get("takeover");
  const safeReason = redactSecrets(event.reason, ctx.secrets);
  // Publish pending narration as tagged mid-turn progress so reconciliation
  // does not treat pre-takeover text as the delegated final result.
  await publishMidTurnNarration(ctx);
  if (reply.assembled.trim()) {
    const narration = clampUserProgressMessage(redactSecrets(reply.assembled, ctx.secrets));
    if (narration && canPublishDurableNarration(ctx)) {
      await publishMessage(
        deps,
        run,
        "bot",
        [{ kind: "text", text: narration }],
        undefined,
        nextProgressNonce(ctx),
      );
      reply.midTurnUserTexts.push(narration);
      reply.publishedMidTurnUserMessage = true;
    } else if (narration) {
      reply.discardedMidTurnNarration = true;
      reply.lastDiscardedMidTurnNarration = narration;
    }
    reply.assembled = "";
    reply.hasStreamedText = false;
    reply.pendingProgress = "";
  }
  // Give the user a full idle period to answer before the computer may suspend.
  scheduleComputerSleep(deps.jobs, ctx.computer.stored.id);
  await publishMessage(
    deps,
    run,
    "bot",
    [{ kind: "computer", state: TAKEOVER_COMPUTER_PENDING_STATE, text: safeReason }],
    true,
  );
  await ctx.computer.checkpoint.flush();
  if (!(await holdComputerExecutionLeaseForTakeover(deps.prisma, ctx.computer.lease))) {
    throw new Error("Computer lease expired before takeover");
  }
  await persistTurnCheckpoint(ctx, event.executionId);
  await ctx.settleRunningHelpers();
  const paused = await deps.events.pauseRunForTakeover({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId,
    attemptId: ctx.attempt.id,
    leaseOwner: workerId,
    leaseFence: fence,
    reason: safeReason,
    computerId: ctx.computer.stored.id,
  });
  if (!paused) return;
  if (typeof paused === "object") {
    await deps.jobs
      .enqueue(runContinueJob(paused.continuationRunId))
      .catch((error) => getLogger().error("takeover continuation enqueue", error));
    return;
  }
  ctx.state.lease.retainComputer = true;
  await notifyRun(deps, run, {
    kind: "takeover",
    title: `${displayName(bot.name, "Bot")} needs you on the screen`,
    body: safeReason,
    botId: bot.id,
    threadId: thread.id,
  });
}

/** Show the tool step, stop a repeating loop, and run the tool for scripted runtimes. */
async function onToolCalled(ctx: RunContext, event: RuntimeEvent<"tool">): Promise<boolean> {
  const { deps, run, runId, bot, thread } = ctx;
  const { reply } = ctx.state;
  // Preserve event ordering when the throttle still holds recent narration: the
  // client must see that text before the tool call it describes.
  await flushProgress(ctx);
  // Queued first so the text written before this call becomes its note.
  const call = {
    name: event.name,
    detail: toolCallTarget(event.name, event.args),
    action: toolCallAction(event.name, event.args),
  };
  reply.pendingTools.push(call);
  const heldNote = event.name === "message_user" ? undefined : await publishMidTurnNarration(ctx);
  // A step without a note of its own replaces the earlier one in the live view, so its status
  // lines show again.
  if (!heldNote) reply.narrationStatusShowing = false;
  reply.textSinceLastStep = "";
  reply.assistantTurnBreakPending = true;
  await deps.events.append({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    type: "agent.tool.called",
    runId,
    payload: {
      name: event.name,
      executionId: event.executionId,
      ...(call.detail ? { detail: call.detail } : {}),
    },
  });
  await showNarrationStatus(ctx, heldNote);
  tryFlushPendingTools(reply);
  const loopGuard = advanceToolCallLoopGuard(ctx.state.toolCallStreak, event.name, event.args);
  ctx.state.toolCallStreak = loopGuard.streak;
  if (loopGuard.stuck) {
    await stopStuckToolLoop(ctx, event.name);
    return true;
  }
  if (!ctx.scripted) return false;
  const startedAt = Date.now();
  const audit = { spaceId: run.spaceId, threadId: thread.id, botId: bot.id, runId };
  try {
    const result = await applyTool(ctx, event.name, event.args, event.executionId);
    await appendToolCompletionAudit(
      deps,
      audit,
      toolCompletionFromResult(
        {
          name: event.name,
          executionId: event.executionId,
          durationMs: Date.now() - startedAt,
        },
        result,
      ),
      ctx.secrets,
    );
    return isToolPauseResult(result);
  } catch (error) {
    await appendToolCompletionAudit(
      deps,
      audit,
      {
        name: event.name,
        executionId: event.executionId,
        durationMs: Date.now() - startedAt,
        error,
      },
      ctx.secrets,
    );
    throw error;
  }
}

/** The model keeps repeating the same call: finish the run with what it has and say why. */
async function stopStuckToolLoop(ctx: RunContext, toolName: string) {
  const { deps, run, runId, bot, thread, workerId, fence } = ctx;
  const { reply } = ctx.state;
  ctx.tools.approvedReplays.assertDrained();
  flushPendingTools(reply);
  if (!(await renewRunLease(deps, runId, workerId, fence))) return;
  if (reply.messageSegments.length > 0) {
    await publishMessage(deps, run, "bot", redactBlocks(reply.messageSegments, ctx.secrets));
  }
  await ctx.computer.checkpoint.flush();
  ctx.state.terminalCheckpointComplete = true;
  const stuckText = loopGuardStopText(humanizeToolName(toolName), ctx.state.toolCallStreak);
  await ctx.settleRunningHelpers();
  const stopped = await deps.events.finalizeRun({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    runId,
    taskId: run.taskId,
    attemptId: ctx.attempt.id,
    leaseOwner: workerId,
    leaseFence: fence,
    outcome: "completed",
    blocks: isBackgroundRunTrigger(run.trigger) ? [] : [{ kind: "text", text: stuckText }],
  });
  if (!stopped) return;
  ctx.stopHeartbeatAfterCompletion();
  if (run.trigger === "routine" && run.routineId) {
    await clearRoutineBackoff(deps, run.routineId);
  }
  if (stopped.continuationRunId) {
    await deps.jobs
      .enqueue(runContinueJob(stopped.continuationRunId))
      .catch((error) => getLogger().error("steering continuation enqueue", error));
  }
  if (run.trigger === "bot_message") {
    await returnBotMessageOutcome(
      deps,
      { ...run, sourceMessageId: run.sourceMessageId },
      { id: bot.id, name: bot.name },
      stuckText,
      "result",
      { forceUnread: true },
    ).catch((error) => getLogger().error("bot message loop-guard return", error));
  }
  ctx.abortController.abort();
}

async function publishSubagent(ctx: RunContext, event: RuntimeEvent<"subagent">) {
  const { deps, run, runId, bot, thread } = ctx;
  const { reply, runningHelpers } = ctx.state;
  const safeTask = redactSecrets(event.task, ctx.secrets);
  const safeProgress = event.progress ? redactSecrets(event.progress, ctx.secrets) : undefined;
  const safeResult = event.result ? redactSecrets(event.result, ctx.secrets) : undefined;
  await deps.events.append({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    type: "thread.subagent",
    runId,
    payload: {
      agentId: event.agentId,
      name: event.name,
      task: safeTask,
      status: event.status,
      progress: safeProgress,
      result: safeResult,
    },
  });
  if (event.status === "running") {
    runningHelpers.set(event.agentId, {
      agentId: event.agentId,
      name: event.name,
      task: safeTask,
      status: event.status,
      progress: safeProgress,
    });
  } else {
    runningHelpers.delete(event.agentId);
  }
  if (event.status === "completed" || event.status === "failed") {
    const repliesToRequest = ctx.source.peerMessage?.repliesToRequest === true;
    reply.publishedTerminalSubagent ||= !subagentMarksUnread(
      run.trigger,
      event.status,
      repliesToRequest,
    );
    await publishMessage(
      deps,
      run,
      "bot",
      [
        {
          kind: "subagent",
          agentId: event.agentId,
          name: event.name,
          task: safeTask,
          status: event.status,
          progress: safeProgress,
          result: safeResult,
        },
      ],
      subagentMarksUnread(run.trigger, event.status, repliesToRequest),
    );
  }
}

/** The turn ended: apply a scripted runtime's files and memory, then finalize the reply. */
export async function completeRun(ctx: RunContext) {
  const { deps, run, runId, bot, thread, context } = ctx;
  if (ctx.source.memoryOrganizationFailures?.size)
    throw new Error(
      "Memory organization did not finish; failed sources were preserved for a later retry.",
    );
  // A turn that read less than the scheduled scope is partial, not failed: the next run
  // resumes from the same documents instead of discarding the work as an error.
  const targets = ctx.source.memoryOrganizationTargets ?? [];
  const reviewed = targets.filter((id) => ctx.source.memoryReviewedIds?.has(id));
  if (ctx.source.memoryMaintenance && reviewed.length) {
    const scope = { spaceId: run.spaceId, botId: bot.id };
    await markMemoryChecked(deps.prisma, scope, reviewed, runId);
    // A note this run rewrote now has a revision the model produced itself; settle it as well.
    await settleMemoryRewrites(deps.prisma, scope, reviewed, runId);
  }
  const remaining =
    targets.length - reviewed.length + (ctx.source.memoryOrganizationPendingAfter ?? 0);
  if (remaining) {
    await deps.events.append({
      spaceId: run.spaceId,
      threadId: thread.id,
      botId: bot.id,
      runId,
      type: "effect.recorded",
      payload: { tool: "memory_organization", status: "partial", remaining },
    });
    ctx.source.memoryOrganizationRemaining = remaining;
  }
  await assertDailyReviewComplete(ctx);
  const { reply } = ctx.state;
  recordExplicitNoResponse(reply, reply.assistantTurnText);
  ctx.computer.lazy.throwIfFailed();
  if (ctx.state.approval.pausePending || !ctx.state.lease.valid) return;
  ctx.tools.approvedReplays.assertDrained();
  reply.pendingProgress += reply.redactor.finish();
  await flushProgress(ctx);

  for (const turn of ctx.script ?? []) {
    for (const file of turn.files ?? []) {
      ctx.computer.checkpoint.markDirty();
      await deps.sandbox.writeFile(
        await ctx.computer.get("script"),
        {
          path: resolveBotWorkspacePath(ctx.computer.mode, bot.id, file.path),
          content: new TextEncoder().encode(file.content),
        },
        context,
      );
    }
    for (const mem of turn.memory ?? []) {
      await deps.memory.commit(
        {
          scope: mem.scope,
          botId: mem.scope === "bot" ? bot.id : undefined,
          path: mem.path,
          content: mem.content,
          sourceRunId: runId,
          sourceThreadId: thread.id,
        },
        context,
      );
      await deps.events.append({
        spaceId: run.spaceId,
        threadId: thread.id,
        botId: bot.id,
        type: "memory.revised",
        runId,
        payload: { path: mem.path, scope: mem.scope },
      });
    }
  }

  await ctx.computer.checkpoint.flush();
  ctx.state.terminalCheckpointComplete = true;

  // Preserve the last held-back preview as a normal final reply when the
  // model supplies none, unless it chose silence or already delivered that text.
  // Persisting peer results here also lets outcome delivery retry after completion.
  recordExplicitNoResponse(reply, reply.lastDiscardedMidTurnNarration);
  // When nothing follows the last step, the notes since the last interim message are the reply.
  if (
    !isBackgroundRunTrigger(run.trigger) &&
    !ctx.state.handedOff &&
    !reply.explicitNoResponse &&
    reply.workingNotes.length > 0 &&
    !reply.textSinceLastStep.trim()
  ) {
    flushPendingTools(reply);
    reply.messageSegments = withoutLastToolStepNotes(
      reply.messageSegments,
      reply.workingNotes.length,
    );
    const notes = reply.workingNotes.join("\n\n");
    const separator = assistantTurnSeparator(reply.assembled, notes);
    reply.assembled += separator + notes;
    reply.currentTextSegment += separator + notes;
  }
  // Runs that hold their narration back keep only the last held-back preview.
  if (
    !isBackgroundRunTrigger(run.trigger) &&
    !ctx.state.handedOff &&
    !reply.explicitNoResponse &&
    !reply.assembled.trim() &&
    reply.lastDiscardedMidTurnNarration &&
    !reply.midTurnUserTexts.includes(reply.lastDiscardedMidTurnNarration)
  ) {
    reply.assembled = reply.lastDiscardedMidTurnNarration;
    reply.currentTextSegment = reply.assembled;
  }
  flushPendingTools(reply);
  // A routine's silence token is control data, never its required result.
  // Required-output routines must fail the empty-result check below rather
  // than publishing that token as if it were a useful answer.
  const silentReply =
    ctx.allowSilentEmptyRun || run.trigger === "routine"
      ? stripNoResponseReply(reply.assembled, reply.messageSegments)
      : (ctx.source.peerMessage?.intent === "request" ||
            ctx.source.peerMessage?.intent === "question") &&
          !reply.publishedMidTurnUserMessage
        ? peerReplyWithoutSentinel(reply.assembled, reply.messageSegments)
        : stripStrayNoResponse(reply.assembled, reply.messageSegments);
  // A required-output routine must answer, but "nothing to report" is an answer:
  // it posts one honest line instead of failing the scheduled run.
  const routineNeedsBody = run.trigger === "routine" && ctx.routineRequiresOutput;
  let completionBlocks = silentReply.blocks;
  if (!silentReply.assembled || isBackgroundRunTrigger(run.trigger)) {
    // Mid-turn progress already posted durable chat messages; skip the empty
    // "…" fallback so we do not add a junk final bubble.
    completionBlocks = completionMessageSegments(completionBlocks, {
      allowSilentEmpty: ctx.allowSilentEmptyRun || reply.publishedMidTurnUserMessage,
      emptyResponseText: routineNeedsBody ? ROUTINE_EMPTY_RESULT_TEXT : ctx.emptyResponseText,
      suppressOutput: ctx.state.handedOff || isBackgroundRunTrigger(run.trigger),
      skipEmptyFallback: reply.publishedTerminalSubagent || reply.publishedMidTurnUserMessage,
    });
  }
  if (routineNeedsBody && !silentReply.assembled.trim()) {
    silentReply.assembled = ROUTINE_EMPTY_RESULT_TEXT;
    // Mid-turn progress may already have published a bubble, and the empty-completion
    // fallback is skipped once that happened. Append the body explicitly so the
    // scheduled run always shows one line of text.
    if (!completionBlocks.some((block) => block.kind === "text" && block.text?.trim()))
      completionBlocks = [...completionBlocks, { kind: "text", text: ROUTINE_EMPTY_RESULT_TEXT }];
  }
  const blocks = ctx.state.handedOff
    ? []
    : withRunDuration(
        finalBlocksAfterMidTurnProgress(
          // A screenshot the reply points at becomes the picture itself, not a path to it.
          await attachReplyImages(ctx, redactBlocks(completionBlocks, ctx.secrets)),
          reply.publishedMidTurnUserMessage || runAllowsSilentEmpty(run.trigger),
        ),
        // What the run took, which its step card shows once it ends.
        Date.now() - (run.startedAt?.getTime() ?? reply.turnStartedAtMs),
      );
  const text = ctx.state.handedOff
    ? ""
    : redactSecrets(completionNotificationBody(silentReply.assembled, blocks), ctx.secrets);
  if (containsSecret(text, ctx.secrets)) {
    throw new Error("refusing to persist a secret in the thread");
  }
  // Tool steps succeeded and the only completion text is the synthetic
  // empty notice. That is a missed final answer or a swallowed provider
  // failure, not a successful delegated summary.
  if (
    !ctx.state.handedOff &&
    !silentReply.assembled.trim() &&
    emptyDelegatedToolTurnShouldFail(completionBlocks)
  ) {
    throw new Error(TOOL_STEPS_WITHOUT_RESPONSE);
  }
  if (!(await renewRunLease(deps, runId, ctx.workerId, ctx.fence))) return;
  const botMessageOutcome =
    run.trigger === "bot_message"
      ? botMessageOutcomeFromMidTurn(text, reply.midTurnUserTexts)
      : null;
  await ctx.settleRunningHelpers();
  const completed = await deps.events.finalizeRun({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    runId,
    taskId: run.taskId,
    attemptId: ctx.attempt.id,
    leaseOwner: ctx.workerId,
    leaseFence: ctx.fence,
    outcome: "completed",
    blocks,
    markUnread: completionMarksUnread(
      run.trigger,
      text,
      ctx.source.peerMessage?.repliesToRequest === true,
    ),
  });
  if (!completed) return;
  ctx.stopHeartbeatAfterCompletion();
  if (run.trigger === "routine" && run.routineId) {
    await clearRoutineBackoff(deps, run.routineId);
  }
  const { screenRelease } = ctx.state.computerUse;
  if (screenRelease) screenRelease.keepWarm = true;
  if (completed.continuationRunId) {
    await deps.jobs
      .enqueue(runContinueJob(completed.continuationRunId))
      .catch((error) => getLogger().error("steering continuation enqueue", error));
  }
  if (botMessageOutcome) {
    // Prefer the final reply. If the turn only posted mid-turn progress, return that
    // text explicitly as status. Delivery uses a stable auto-outcome key; mark
    // botOutcomeReturnedAt only after a successful (or intentionally skipped) return
    // so a crash or failed delivery stays visible to the reconciler.
    await returnBotMessageOutcome(
      deps,
      { ...run, sourceMessageId: run.sourceMessageId },
      { id: bot.id, name: bot.name },
      botMessageOutcome.text,
      botMessageOutcome.intent,
    ).catch((error) => getLogger().error("bot message result return", error));
  }
  const notifyBody = completionNotificationPreview(text);
  const hasManagedWork =
    deps.taskWork &&
    (await deps.prisma.externalEffect.count({ where: { runId, kind: "task_work_v1" } }));
  if (
    runSendsFinishNotification(run.trigger) &&
    notifyBody &&
    !completed.continuationRunId &&
    !hasManagedWork
  ) {
    await notifyRun(deps, run, {
      kind: "completion",
      title: `${displayName(bot.name, "Bot")} finished`,
      body: notifyBody,
      botId: bot.id,
      threadId: thread.id,
    });
  }
  // Last, and never fatal: the run is already finalized, so a failure here must not reach
  // the failure path, where a second finalizeRun would match no rows and silently
  // skip the completion notification.
  try {
    const updatedThread = await deps.prisma.thread.findUniqueOrThrow({
      where: { id: thread.id },
      select: {
        nextMessageSeq: true,
        historyCompactedUpToSeq: true,
      },
    });
    if (
      deps.runtime.describe().capabilities.sessionContinuity !== true &&
      (deps.contextStrategy ?? DEFAULT_CONTEXT_STRATEGY) === "current" &&
      shouldEnqueueCompaction(
        updatedThread.nextMessageSeq,
        updatedThread.historyCompactedUpToSeq,
        HISTORY_WINDOW_SIZE,
        COMPACTION_BATCH_SIZE,
      )
    ) {
      // keepExisting: a summarizer retry may be waiting out its delay; replacing it would
      // restart the ladder and pay for the same attempt twice.
      await deps.jobs.enqueue({ ...historyCompactJob(thread.id), keepExisting: true });
    }
  } catch (error) {
    getLogger().error("history.compact enqueue failed", error);
  }
  // The margin names the turns a person opened. Routine and background work has nobody
  // reading a list of it, so those turns stay unnamed and never pay for a title call.
  if (run.sourceMessageId && run.trigger !== "routine" && !isBackgroundRunTrigger(run.trigger)) {
    try {
      await deps.jobs.enqueue(turnTitleJob(thread.id, run.sourceMessageId));
    } catch (error) {
      getLogger().error("turn.title enqueue failed", error);
    }
  }
  try {
    const scope = { spaceId: run.spaceId, userId: run.userId, botId: bot.id };
    if (ctx.source.memoryOrganizationFull && !ctx.source.memoryOrganizationRemaining) {
      // The sweep covered every live document: record completion and close the sweep window.
      await deps.prisma.routine.updateMany({
        where: { id: run.routineId!, ...scope },
        data: { organizationFullCheckedAt: new Date(), organizationSweepStartedAt: null },
      });
    }
    // Unreviewed targets keep the routine scheduled: waiting for the next daily slot would
    // leave a large memory collection half-checked for a whole day.
    if (ctx.source.memoryOrganizationRemaining) {
      const stalled = await memoryReviewStalled(deps.prisma, {
        ...scope,
        botId: bot.id,
        routineId: run.routineId!,
      });
      if (stalled) {
        // Three slices settled nothing: stop the hourly escalation and leave the daily slot.
        getLogger().warn("memory.organization_stalled", {
          "bot.id": bot.id,
          "routine.id": run.routineId,
          "memory.remaining": ctx.source.memoryOrganizationRemaining,
        });
        await deps.events.append({
          spaceId: run.spaceId,
          threadId: thread.id,
          botId: bot.id,
          runId,
          type: "effect.recorded",
          payload: {
            tool: "memory_organization",
            status: "stalled",
            remaining: ctx.source.memoryOrganizationRemaining,
          },
        });
      } else {
        const cooldown = ctx.source.memoryOrganizationFull
          ? MEMORY_SWEEP_COOLDOWN_MS
          : MEMORY_ORGANIZATION_COOLDOWN_MS;
        const nextAt = new Date(Date.now() + cooldown);
        await deps.prisma.routine.updateMany({
          where: { id: run.routineId!, ...scope, active: true },
          data: { nextRunAt: nextAt },
        });
        // Updating the row alone leaves the queued wakeup at the daily slot; the next slice
        // must be enqueued for its own time, the same way scheduling tools do it.
        await deps.jobs.enqueue(routineWakeupJob(run.routineId!, nextAt));
      }
    }
    if (
      ctx.source.memoryMaintenance &&
      !ctx.source.fixedMemorySchedule &&
      isAutomaticMemoryPrompt(ctx.task.prompt)
    ) {
      const nextAllowed = new Date(Date.now() + MEMORY_ORGANIZATION_COOLDOWN_MS);
      await deps.prisma.routine.updateMany({
        where: {
          ...scope,
          id: run.routineId ?? "",
          active: true,
          memoryMaintenance: true,
          nextRunAt: { lt: nextAllowed },
        },
        data: { nextRunAt: nextAllowed },
      });
    } else if (ctx.source.dailyReview) {
      if (ctx.source.dailyReviewBatch?.hasMore) {
        await deps.prisma.routine.updateMany({
          where: { id: run.routineId!, ...scope, active: true, builtinKind: "daily-review" },
          data: { nextRunAt: new Date() },
        });
      }
      await nudgeMemoryOrganization(deps.prisma, scope, new Date());
    } else if (["user", "follow_up"].includes(run.trigger) && ctx.source.ownerStartedRun) {
      await nudgeMemoryOrganization(deps.prisma, scope);
      await maybeOfferContextAudit(deps, scope);
    }
  } catch (error) {
    getLogger().error("memory.organization scheduling failed", error);
  }
}

/** The turn failed: keep the reply streamed so far, record the error, and retry or notify. */
export async function failRun(
  ctx: RunContext,
  caughtError: unknown,
  model: {
    /** The run used the deployment's own model key. */
    ownCredential: boolean | undefined;
    active: Record<"model.provider" | "model.id", string>;
  },
) {
  const { deps, run, runId, bot, thread } = ctx;
  const { reply } = ctx.state;
  if (
    thread.taskBotId &&
    caughtError instanceof NativeExecutionError &&
    caughtError.state === "unconfirmed"
  ) {
    ctx.state.lease.retainComputer = true;
    await deps.prisma.run.updateMany({
      where: { id: runId, status: "running", leaseOwner: ctx.workerId, leaseFence: ctx.fence },
      data: {
        status: "queued",
        resourceWaitReason: "unconfirmed",
        leaseOwner: null,
        leaseExpiresAt: null,
        wakeAt: new Date(Date.now() + 5000),
      },
    });
    await deps.jobs.enqueue({ ...runContinueJob(runId), availableAt: new Date(Date.now() + 5000) });
    return;
  }
  let error = caughtError;
  // A refused account limit needs user/operator action, not setup-job retries.
  // Keep the provisioning error even if aborting the model masked it.
  try {
    ctx.computer.lazy.throwIfFailed();
  } catch (computerError) {
    if (
      !(computerError instanceof SandboxRateLimitError) &&
      !(computerError instanceof SandboxAllowanceUsedError)
    )
      throw computerError;
    error = computerError;
  }
  if (!ctx.state.terminalCheckpointComplete) {
    await ctx.computer.checkpoint.flush().catch(() => undefined);
  }
  const message = redactSecrets(userRunError(error), ctx.secrets);
  // Reply text the user watched stream in since the last saved message stays in the
  // thread, above the error, instead of vanishing with the live row.
  recordExplicitNoResponse(reply, reply.assistantTurnText);
  const partialText =
    ctx.scripted ||
    ctx.state.handedOff ||
    reply.explicitNoResponse ||
    !runPromotesMidTurnNarration(run.trigger)
      ? ""
      : redactSecrets(
          extractNarrationText(reply.messageSegments, reply.currentTextSegment).text,
          ctx.secrets,
        ).trim();
  const partialReply =
    partialText && !containsSecret(partialText, ctx.secrets)
      ? [{ kind: "text" as const, text: partialText }]
      : [];
  await ctx.settleRunningHelpers();
  const failed = await deps.events.finalizeRun({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    runId,
    taskId: run.taskId,
    attemptId: ctx.attempt.id,
    leaseOwner: ctx.workerId,
    leaseFence: ctx.fence,
    outcome: "failed",
    error: message,
    ...(partialReply.length > 0 ? { partialReply } : {}),
  });
  if (!failed) return;
  if (
    error instanceof TransientModelError ||
    error instanceof ModelAccountError ||
    error instanceof ModelOutputError ||
    error instanceof SandboxRateLimitError ||
    error instanceof SandboxAllowanceUsedError
  ) {
    // Provider outages that outlasted retries, provider accounts, plans and model
    // choices the user fixes, unusable model output, the computer provider's own rate limit
    // and a spent computer allowance are not server faults; the run error tells the user.
    getLogger().warn("run.failed", {
      "run.outcome": "failed",
      "run.failure": error.name,
      reason: message,
      ...model.active,
    });
  } else {
    getLogger().error(
      "run.failed",
      sanitizedError(error, (text) => redactSecrets(text, ctx.secrets)),
      {
        "run.outcome": "failed",
        ...model.active,
      },
    );
  }
  if (failed.continuationRunId) {
    await deps.jobs
      .enqueue(runContinueJob(failed.continuationRunId))
      .catch((error) => getLogger().error("steering continuation enqueue", error));
  }
  if (run.trigger === "bot_message") {
    await returnBotMessageOutcome(
      deps,
      { ...run, sourceMessageId: run.sourceMessageId },
      { id: bot.id, name: bot.name },
      `Could not complete the delegated request: ${message}`,
      "status",
      { forceUnread: true },
    ).catch((returnError) => getLogger().error("bot message failure return", returnError));
  }
  if (["user", "follow_up"].includes(run.trigger) && ctx.source.ownerStartedRun) {
    await maybeOfferContextAudit(deps, {
      spaceId: run.spaceId,
      userId: run.userId,
      botId: bot.id,
    }).catch((error) => getLogger().error("context.audit reminder failed", error));
  }
  // A refusal of the deployment's own key is the operator's problem, not the user's.
  const refusal =
    run.trigger === "routine" && model.ownCredential ? modelAccountRefusal(error) : undefined;
  if (run.routineId && refusal) {
    await backOffRoutineAfterAccountError(deps, run.routineId, new Date(), refusal.resetAt);
  }
  const retrying = !failed.continuationRunId && (await scheduleRoutineRetry(deps, run, error));
  if (runSendsFinishNotification(run.trigger) && !failed.continuationRunId && !retrying) {
    await notifyRun(deps, run, {
      kind: "failure",
      title: `${displayName(bot.name, "Bot")} failed`,
      body: message,
      botId: bot.id,
      threadId: thread.id,
    });
  }
}

/** Position anchors refer to native assistant text, never to injected widget source. */
export function previewWithWidgets(
  text: string,
  anchors: Array<{ at: number; markdown: string }>,
): string {
  let result = "";
  let position = 0;
  for (const anchor of anchors) {
    const at = Math.max(position, Math.min(text.length, anchor.at));
    result += `${text.slice(position, at)}\n\n${anchor.markdown}\n\n`;
    position = at;
  }
  return result + text.slice(position);
}
