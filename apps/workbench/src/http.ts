import { isDeepStrictEqual } from "node:util";
import { Worker } from "node:worker_threads";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { pickBotActivity } from "../../../packages/contracts/src/bot-activity.ts";
import {
  type BotTemplate,
  botTemplate,
  botTemplateSkillText,
} from "../../../packages/contracts/src/bot-templates.ts";
import {
  COMPANION_MEMORY_MD_TEMPLATE,
  COMPANION_USER_MD_TEMPLATE,
  companionPersona,
} from "../../../packages/contracts/src/companion-personas.ts";
import { resolveGroupTargets } from "../../../packages/core/src/group-mentions.ts";
import type { AgentRegistration } from "../../../packages/kernel-runtime/src/agents.ts";
import { OpenClawApprovalSettings } from "../../../packages/kernel-runtime/src/approval-settings.ts";
import type {
  ServiceConnectionInput,
  ServiceConnections,
  ServiceConnectionUpdate,
} from "../../../packages/kernel-runtime/src/connections.ts";
import type { NativeContextPreview } from "../../../packages/kernel-runtime/src/context-preview.ts";
import type { MemoryQuery } from "../../../packages/kernel-runtime/src/memory.ts";
import { memoryReference } from "../../../packages/kernel-runtime/src/memory.ts";
import type { MemoryPreferencesInput } from "../../../packages/kernel-runtime/src/memory-settings.ts";
import { OpenClawMemorySettings } from "../../../packages/kernel-runtime/src/memory-settings.ts";
import type {
  OpenClawModelSettings,
  PrimaryModelConnection,
} from "../../../packages/kernel-runtime/src/model-settings.ts";
import {
  routineExecutionId,
  routineSchedule,
} from "../../../packages/kernel-runtime/src/routines.ts";
import { SkillDocuments } from "../../../packages/kernel-runtime/src/skill-documents.ts";
import { isSilentReply } from "../../../packages/workbench/src/reply-content.ts";
import { SuperAdministrator } from "../../../packages/workbench/src/admin.ts";
import { BotHealth } from "../../../packages/workbench/src/bot-health.ts";
import { botIntroPrompt, companionIntroPrompt } from "../../../packages/workbench/src/bot-intro.ts";
import { companionTurnGuidance } from "../../../packages/workbench/src/companion-guidance.ts";
import { ConnectionCredentials } from "../../../packages/workbench/src/connection-credentials.ts";
import { ConnectionSignIn } from "../../../packages/workbench/src/connection-sign-in.ts";
import type {
  Artifact,
  Bot,
  BotSection,
  ContextShare,
  Conversation,
  FeedbackReasonCode,
  Goal,
  GoalTask,
  GroupAssignment,
  Interaction,
  Message,
  MentionRef,
  PeerLetter,
  ProductEvent,
  ReadState,
  RemoteGroupRecord,
  ResultNotification,
  Run,
  ScratchpadActivity,
  ScratchpadItem,
  SharedGroupFile,
  StoredFeedback,
  SubmissionRecord,
  Task,
} from "../../../packages/workbench/src/contracts.ts";
import {
  DEFAULT_SCRATCHPAD_QUADRANT,
  FEEDBACK_NOTE_MAX_LENGTH,
  FEEDBACK_REASON_CODES,
  SCRATCHPAD_QUADRANTS,
  UPVOTE_INTENTS,
  type ScratchpadQuadrant,
} from "../../../packages/workbench/src/contracts.ts";
import { dailyReviewGuidance } from "../../../packages/workbench/src/daily-review.ts";
import {
  DesignReviews,
  designReviewGuidance,
} from "../../../packages/workbench/src/design-reviews.ts";
import {
  externalOfficeImportAppend,
  importExternalOfficeFiles,
} from "../../../packages/workbench/src/external-office-import.ts";
import {
  FeedbackTickets,
  feedbackTicketGuidance,
} from "../../../packages/workbench/src/feedback-tickets.ts";
import { maxFileBytes } from "../../../packages/workbench/src/files.ts";
import {
  IdleReview,
  idleReviewGuidance,
  idleReviewInstructions,
} from "../../../packages/workbench/src/idle-review.ts";
import type { InteractionAnswer } from "../../../packages/workbench/src/interactions.ts";
import type { Marketplace } from "../../../packages/workbench/src/marketplace.ts";
import { externalConnectionDirectory } from "../../../packages/workbench/src/mcp-directory.ts";
import {
  modelRequestDuration,
  recordModelRequestUsage,
} from "../../../packages/workbench/src/model-usage.ts";
import { officeRoutingAppend } from "../../../packages/workbench/src/office-routing.ts";
import { mentionedBotIds } from "../../../packages/workbench/src/peer-letters.ts";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import type {
  ServiceAuthorizations,
  ServiceAuthorizationView,
} from "../../../packages/workbench/src/service-authorizations.ts";
import {
  readSpaceRules,
  sharedRulesSection,
  spaceRulesSection,
} from "../../../packages/workbench/src/shared-rules.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { Upvotes, upvoteGuidance } from "../../../packages/workbench/src/upvotes.ts";
import { recordToolUsage } from "../../../packages/workbench/src/tool-usage.ts";
import { WarehouseFail } from "../../../packages/workbench/src/warehouse/index.ts";
import { Workspaces } from "../../../packages/workbench/src/workspaces.ts";
import { createBoardHttp } from "./board-http.ts";
import { createGoalsHttp, goalTurnGuidance } from "./goals-http.ts";
import { createPromptsHttp } from "./prompts-http.ts";
import { createPromptsKernelHttp } from "./prompts-kernel-http.ts";
import { appendGoalSystemLine } from "../../../packages/workbench/src/goals/runtime.ts";
import { transitionGoal, transitionTask } from "../../../packages/workbench/src/goals/machine.ts";
import { BotChannels, CHANNEL_IDS } from "./bot-channels.ts";
import { BotRemoval } from "./bot-removal.ts";
import { localCalls } from "./calls.ts";
import { ChannelOwners } from "./channel-owners.ts";
import { FileFence } from "./file-fence.ts";
import { checkWidgetPreview, prepareWidgetHtml, isRestrictedGroupWidgetSession } from "./widget-preview.ts";
import {
  dayBounds,
  insightsAbilities,
  insightsActivity,
  insightsDetail,
  insightsDigest,
  insightsRangesValid,
  insightsRuns,
  insightsSummary,
  insightsTokens,
  insightsTools,
  loadInsightsWorld,
  periodOf,
} from "./insights.ts";
import { LocalUsage } from "./local-usage.ts";
import type { RemoteClient } from "./remote-client.ts";
import { RemoteClientError } from "./remote-client.ts";
import type { RemoteGroups } from "./remote-groups.ts";
import { RemoteGroupError } from "./remote-groups.ts";
import type { RemoteStatus } from "./remote-server.ts";
import { openTailscaleApp } from "./remote-server.ts";
import { describeRunActivity, type RunActivityUsage } from "./run-activity.ts";
import {
  openSkydive,
  type SkydiveControlAction,
  sendSkydiveControl,
  skydiveAppPath,
  skydiveUiSnapshot,
  skydiveUiState,
} from "./skydive.ts";
import { SkydiveModelSync } from "./skydive-model.ts";
import { SkydivePermissions } from "./skydive-permissions.ts";
import { SkydiveSettings } from "./skydive-settings.ts";
import type { AuditSettingsInput } from "./system-settings.ts";
import { SystemSettings } from "./system-settings.ts";
import { buildRoutineOverview } from "./task-routines.ts";
import { nameTurnTitles, readKernelConfig } from "./turn-titles.ts";
import { readUserProfile, userProfileGuidance, writeUserProfile } from "./user-profile.ts";
import { localVoice } from "./voice.ts";
import { createVoiceLive } from "./voice-live.ts";
import {
  authorizedSourcesGuidance,
  contextSourceRefs,
  contextSourcesGuidance,
  grantContextSources,
} from "./warehouse-context.ts";
import { createWarehouseHttp, type WarehouseBundle } from "./warehouse-http.ts";
import type { WebSearchSettingsInput } from "./web-search-settings.ts";
import { WebSearchSettings } from "./web-search-settings.ts";

class HttpFailure extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * The turn's own context: the owner @-mentioned other Bots in this message, so name each one
 * (and what it is for) and how to write to it. Only injected when a Bot was actually named.
 */
function peerMentionsGuidance(store: WorkbenchStore, runId: string): string {
  const run = store.get<Run>("runs", runId);
  const task = run ? store.get<Task>("tasks", run.taskId) : undefined;
  if (!run || !task) return "";
  const submissions = store.find<SubmissionRecord>("submissions", "taskId", task.id);
  const submission = submissions.find((item) => item.engineRunId === run.id) ?? submissions.at(-1);
  // A peer wake already carries its own envelope; reading it is not a new owner request.
  if (!submission || submission.peerReply) return "";
  const bots = store.list<Bot>("bots", -1);
  const ids = mentionedBotIds({ text: submission.message, bots }).filter((id) => id !== task.botId);
  if (!ids.length) return "";
  const lines = ids.flatMap((id) => {
    const bot = bots.find((candidate) => candidate.id === id);
    if (!bot) return [];
    const role = [bot.description, bot.identity]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 400);
    return [`- ${bot.name}（id: ${bot.id}）：${role}`];
  });
  if (!lines.length) return "";
  return [
    "<livingbot_context>",
    "主人这条消息 @ 了伙伴 Bot（你可以请它帮忙）：",
    ...lines,
    "如果主人的意思是要把这件活交给它做、或向它请教：调用 livingbot_message_bot（to 填上面的 id，type 选 question 提问 / handoff 移交，写清 subject 和 body）。发出去就结束，不用等；对方的答复之后会作为回信回到这个对话里让你转述给主人。主人没这个意思就别发。",
    "如果你是在群里回复，正文里写 @伙伴名 也会请对方接力。",
    "</livingbot_context>",
  ].join("\n");
}

/** The 资料仓库 sources the user sent with the message that started this run. */
function runContextSourceIds(store: WorkbenchStore, runId: string): string[] | undefined {
  const run = store.get<Run>("runs", runId);
  const task = run ? store.get<Task>("tasks", run.taskId) : undefined;
  if (!run || !task) return undefined;
  const submissions = store.find<SubmissionRecord>("submissions", "taskId", task.id);
  const submission = submissions.find((item) => item.engineRunId === run.id) ?? submissions.at(-1);
  return submission?.contextSourceIds;
}

/** The Bots the composer named with @ on this message, with their display names for its bubble. */
function mentionedBotRefs(
  store: WorkbenchStore,
  mentions: unknown,
): { id: string; name: string }[] {
  if (!Array.isArray(mentions) || !mentions.length) return [];
  const bots = store.list<Bot>("bots", -1);
  const seen = new Set<string>();
  const refs: { id: string; name: string }[] = [];
  for (const entry of mentions) {
    const id =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && (entry as { kind?: unknown }).kind === "bot"
          ? (entry as { id?: unknown }).id
          : undefined;
    if (typeof id !== "string" || seen.has(id)) continue;
    const name = bots.find((candidate) => candidate.id === id)?.name.trim();
    if (!name) continue;
    seen.add(id);
    refs.push({ id, name });
  }
  return refs;
}

/**
 * Non-Bot things the composer named with @ (routines, connectors, files, outputs, everyone),
 * snapshotted with the display name the sender picked so the bubble marks them after a rename.
 */
function mentionedRefs(store: WorkbenchStore, mentions: unknown): MentionRef[] {
  if (!Array.isArray(mentions) || !mentions.length) return [];
  const routineIds = new Set<string>();
  for (const entry of mentions) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { kind?: unknown; id?: unknown };
    if (record.kind === "routine" && typeof record.id === "string") routineIds.add(record.id);
  }
  const routineName = (id: string) => {
    if (!routineIds.has(id)) return undefined;
    return store.get<{ name?: string }>("routines", id)?.name?.trim() || undefined;
  };
  const seen = new Set<string>();
  const refs: MentionRef[] = [];
  for (const entry of mentions) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as {
      kind?: unknown;
      id?: unknown;
      name?: unknown;
      fileKind?: unknown;
      mimeType?: unknown;
    };
    const kind = record.kind;
    if (
      kind !== "routine" &&
      kind !== "connector" &&
      kind !== "file" &&
      kind !== "artifact" &&
      kind !== "everyone"
    )
      continue;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const rawName = typeof record.name === "string" ? record.name.trim() : "";
    const name =
      rawName ||
      (kind === "routine" ? (routineName(id) ?? "") : "") ||
      (kind === "file" || kind === "artifact" ? id : "") ||
      (kind === "everyone" ? "everyone" : "");
    if (!name) continue;
    const key = `${kind}\u0000${id || name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({
      kind,
      ...(id ? { id } : {}),
      name,
      ...(kind === "file" && (record.fileKind === "file" || record.fileKind === "dir")
        ? { fileKind: record.fileKind }
        : {}),
      ...(kind === "artifact" && typeof record.mimeType === "string" && record.mimeType
        ? { mimeType: record.mimeType }
        : {}),
    });
  }
  return refs;
}

/**
 * Names selected in the composer become `[Bot: name](bot:<id>)` tokens so the Bot keeps the
 * exact peer (not just its current name) while the transcript still reads as @name.
 */
export function withBotMentionTokens(
  store: WorkbenchStore,
  text: string,
  mentions: unknown,
): string {
  if (!Array.isArray(mentions) || !mentions.length) return text;
  const bots = store.list<Bot>("bots", -1);
  let output = text;
  for (const entry of mentions) {
    const id =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && (entry as { kind?: unknown }).kind === "bot"
          ? (entry as { id?: unknown }).id
          : undefined;
    if (typeof id !== "string") continue;
    const bot = bots.find((candidate) => candidate.id === id);
    const name = bot?.name.trim();
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    output = output.replace(
      new RegExp(`@${escaped}(?![\\p{L}\\p{N}_-])`, "gu"),
      `[Bot: ${name}](bot:${id})`,
    );
  }
  return output;
}

/** Where a submission's own message sits in its conversation, as the transcript counts it. */
function inputSeq(store: WorkbenchStore, conversationId: string, messageId: string): number {
  return Math.max(
    0,
    store.visibleMessages(conversationId).findIndex((message) => message.id === messageId),
  );
}

/** One line per read/write rule shared by every Bot; the one-ledger rule is product-wide. */
const TODO_RULE =
  "记待办：用户交代了之后还要办的事（赴约、寄件、订票、查通知、回复某人），或你的定时任务从外部发现、需要用户处理的事，一律用 livingbot_scratchpad 记成待办。这是给用户看的唯一账本——别在文件、脚本或看板里另立一份给用户看的「待办/待处理」清单，汇报里的待办也只从这份清单读。一条一件事，时间、对象、金额等关键信息写进 notes；从外部同步的填上 source（来源，如值守任务名）和 sourceRef（来源那一头的编号，同一个 sourceRef 重复 add 只会更新原条目）。告诉用户什么时候要办、多重要的信息能判断四象限时，顺手填 quadrant：urgent-important（紧急重要）、important-not-urgent（重要不紧急）、urgent-not-important（紧急不重要）、not-urgent-not-important（不重要不紧急，拿不准或没信号就不填，默认归这一组）；用户交代过优先级或后来改口时，update 里改 quadrant。这一轮就能办好的事、任务的临时步骤不要记；办完的用 complete；用户自己勾选完成或删除的，不要再催、不要再当未完成来报，关联了外部来源的顺手在来源那边关掉。";

function scratchpadQuadrant(value: unknown): ScratchpadQuadrant | undefined {
  return typeof value === "string" &&
    (SCRATCHPAD_QUADRANTS as readonly string[]).includes(value)
    ? (value as ScratchpadQuadrant)
    : undefined;
}

/** What the Bot should see for each quadrant, so its own list reads like the UI's groups. */
const SCRATCHPAD_QUADRANT_LABELS: Record<ScratchpadQuadrant, string> = {
  "urgent-important": "紧急重要",
  "important-not-urgent": "重要不紧急",
  "urgent-not-important": "紧急不重要",
  "not-urgent-not-important": "不重要不紧急",
};

/** Activity is attributed to the side that acted: the UI is the user, the tool is the Bot. */
function recordTodoActivity(
  store: WorkbenchStore,
  actor: ScratchpadActivity["actor"],
  item: Pick<ScratchpadItem, "id" | "botId" | "title" | "sourceRef">,
  action: ScratchpadActivity["action"],
): void {
  store.appendScratchpadActivity({
    id: randomUUID(),
    botId: item.botId,
    itemId: item.id,
    title: item.title,
    action,
    actor,
    at: new Date().toISOString(),
    ...(item.sourceRef ? { sourceRef: item.sourceRef } : {}),
  });
}

function todoStatusAction(
  before: ScratchpadItem | undefined,
  after: ScratchpadItem,
): ScratchpadActivity["action"] {
  if (after.status === "done" && before?.status !== "done") return "completed";
  if (before?.status === "done" && after.status !== "done") return "reopened";
  return "updated";
}

/**
 * The user's own changes since this Bot was last told about them. Delivered once per Bot and
 * then consumed, so the Bot learns when the user ticks, reopens, adds or deletes a to-do.
 */
function consumeTodoChanges(store: WorkbenchStore, botId: string): string {
  const activities = store.listScratchpadActivity(botId);
  if (!activities.length) return "";
  const cursor = store.scratchpadCursor(botId);
  const start = cursor ? activities.findIndex((entry) => entry.id === cursor) + 1 : 0;
  const fresh = activities.slice(start);
  if (!fresh.length) return "";
  store.setScratchpadCursor(botId, fresh[fresh.length - 1]!.id);
  const mine = fresh.filter((entry) => entry.actor === "user").slice(-30);
  if (!mine.length) return "";
  const lines = mine.map((entry) => {
    const ref = entry.sourceRef ? `（来源编号 ${entry.sourceRef}）` : "";
    if (entry.action === "completed") return `- 已完成（用户勾选）：${entry.title}${ref}`;
    if (entry.action === "reopened") return `- 重新打开：${entry.title}${ref}`;
    if (entry.action === "removed") return `- 已删除：${entry.title}${ref}`;
    if (entry.action === "added") return `- 用户自己新增：${entry.title}`;
    return `- 用户改了内容：${entry.title}${ref}`;
  });
  return [
    "用户刚动过的待办（自上次以来）：",
    ...lines,
    "勾选完成或删除的，说明这件事用户已经办完或不用管了：不再催、不再列进待处理汇报；带来源编号的按编号到来源那边关掉对应事项。用户新增或重开的，纳入你的跟进。",
  ].join("\n");
}

type ApiOptions = {
  service: WorkbenchService;
  token: string;
  allowedOrigins?: string[];
  webRoot?: string;
  nativeToolToken?: string;
  marketplace?: Marketplace;
  connections?: ServiceConnections;
  authorizations?: ServiceAuthorizations;
  modelSettings?: Pick<OpenClawModelSettings, "read" | "save"> &
    Partial<
      Pick<
        OpenClawModelSettings,
        "discover" | "saveChain" | "listModels" | "primaryConnection" | "syncAgentModels"
      >
    >;
  botWorkspaces?: Workspaces;
  agentRegistration?: AgentRegistration;
  nativeContextPreview?: (agentId: string, sessionKey?: string) => Promise<NativeContextPreview>;
  /** The gateway's own configuration, for the model the turn names run on. */
  kernelConfigPath: string;
  /** Confirms unknown channel senders as the local owner (desktop dialog) for the file fence. */
  channelOwners?: ChannelOwners;
  /** Real-time voice calls served by a local qwen-audio-agent Gateway. */
  qwenAudio?: QwenAudioApi;
  /** Voice-call background tasks mirrored into the Bot's chat (qwen-audio-tasks.ts). */
  voiceTasks?: VoiceTaskBridge;
  /** Always-on local wake word listener shared by every Bot and MiniSkydive (voice-wake.ts). */
  voiceWake?: VoiceWakeApi;
  /** Host side of remote collaboration: shared groups, invites, guest files. */
  remoteGroups?: RemoteGroups;
  /** Member side of remote collaboration: joined remote groups and offline outbox. */
  remoteClient?: RemoteClient;
  /** Current state of the Tailscale-bound remote listener. */
  remoteStatus?: () => RemoteStatus;
  /** This machine's host name, shown in invite text. */
  remoteHost?: () => string;
  /** 资料仓库: sources, maps and the project runtimes (see warehouse-http.ts). */
  warehouse?: WarehouseBundle;
  /** Session dashboard proxy: the local kernel gateway origin for widget documents. */
  board?: { kernelOrigin: string };
};

export type VoiceWakeApi = {
  configure(input: {
    bots: readonly { id: string; name: string; aliases?: readonly string[] }[];
    paused?: boolean;
  }): { state: string; words: string[]; error?: string };
  snapshot(): { state: string; words: string[]; error?: string };
  subscribe(listener: (event: { type: "wake"; word: string }) => void): () => void;
};

/** Minimal surface of the voice task bridge the HTTP layer needs. */
export type VoiceTaskBridge = {
  start(): void;
  stop(): void;
  sync(): Promise<unknown>;
  list(): { id: string; botId: string; status: string; objective: string; latest?: string }[];
  cancelTask(taskId: string): Promise<{ ok: boolean; message?: string }>;
  updateTask(taskId: string, instruction: string, sessionId: string): Promise<{ ok: boolean }>;
  respond(
    kind: "permission" | "input",
    taskId: string,
    requestId: string,
    decision: string,
    sessionId: string,
    text?: string,
  ): Promise<{ ok: boolean; message?: string }>;
  retryTask?(taskId: string): Promise<{ ok: boolean; message?: string }>;
};

/** A question the background agent wants the voice front-end to put to the user. */
export type QwenAudioAskInput = {
  prompt: string;
  mode?: "text" | "form" | "url";
  schema?: Record<string, unknown>;
  url?: string;
  timeoutSeconds?: number;
};

/** Outcome of a background question on the call: still waiting, answered, or withdrawn. */
export type QwenAudioAskState = {
  inputRequestId: string;
  taskId: string | null;
  status: "pending" | "accepted" | "declined" | "cancelled";
  content?: Record<string, unknown>;
};

/** Same-origin bridge to the qwen-audio-agent Gateway used for voice calls. */
export type QwenAudioApi = {
  /** Where the Gateway is listening, once it is running. */
  origin(): string | undefined;
  /** The page-facing base path, always same-origin. */
  mountPath: string;
  /** Start (or reuse) a Gateway that calls as the given Bot. */
  ensure(botId: string): Promise<{ origin: string }>;
  /** A short-lived ticket that lets one browser navigation load the call page. */
  issueTicket(): string;
  /** True when the request carries a valid ticket (page load) or the app token. */
  accepts(ticket: string | null, authorization: string | undefined): boolean;
  /** True when the request carries a ticket or the app token, or comes with one of the
   *  call-page session cookies the first ticketed page load set. */
  acceptsRequest(
    ticket: string | null,
    authorization: string | undefined,
    cookie: string | undefined,
  ): boolean;
  /** Set-Cookie headers that bind this browser session to the call page (after a ticketed load). */
  ticketCookies(ticket: string): string[];
  /** Forward one HTTP request to the Gateway. */
  forward(request: IncomingMessage, response: ServerResponse): void;
  /** A background agent on a call asks the user a question through the voice
   *  front-end. The request joins the call's Task pipeline and waits for the
   *  answer (or timeout / task end). */
  askUser(input: QwenAudioAskInput, botId: string): Promise<QwenAudioAskState>;
  /** Whether a question opened by askUser has been answered yet (one bounded wait). */
  askUserState(inputRequestId: string, botId: string): Promise<QwenAudioAskState>;
  /** Withdraw a pending question (the asking tool went away). */
  cancelAskUser(inputRequestId: string, botId: string): Promise<void>;
  /** Number of live realtime call connections (0 when nobody is on a call). */
  activeCalls(): number;
  /** Forward a WebSocket upgrade to the Gateway. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** Stop the Gateway and release its resources. */
  close(): Promise<void>;
};

/**
 * An authorized grant can still fail to connect, so the account state alone
 * cannot say the connection works. Readiness comes from the same capability
 * list the 共享能力 page uses; a failure leaves the state as reported.
 */
async function withConnectionReadiness(
  options: Pick<ApiOptions, "service">,
  items: ServiceAuthorizationView[],
): Promise<ServiceAuthorizationView[]> {
  const abilities = options.service.abilities;
  if (!abilities || !items.some((item) => item.hasTokens)) return items;
  try {
    const ready = new Map(
      abilities.listSharedCached().map((ability) => {
        const native = ability.configuration?.native as { nativeName?: string } | undefined;
        const access = ability.configuration?.sharedAccess as { ready?: boolean } | undefined;
        return [native?.nativeName ?? ability.name, access?.ready === true] as const;
      }),
    );
    return items.map((item) =>
      ready.has(item.name) ? { ...item, ready: ready.get(item.name) } : item,
    );
  } catch {
    return items;
  }
}

function authenticate(request: IncomingMessage, token: string): void {
  const credential = request.headers.authorization;
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(typeof credential === "string" ? credential : "");
  if (actual.byteLength !== expected.byteLength || !timingSafeEqual(actual, expected)) {
    throw new HttpFailure(401, "Authentication required");
  }
}

async function body(
  request: IncomingMessage,
  maxBytes = 1024 * 1024,
): Promise<Record<string, unknown>> {
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new HttpFailure(415, "Expected application/json");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new HttpFailure(413, "Request is too large");
    chunks.push(Buffer.from(chunk));
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Not an object");
    return value as Record<string, unknown>;
  } catch {
    throw new HttpFailure(400, "Expected a JSON object");
  }
}

function string(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new HttpFailure(400, `Missing ${name}`);
  return value;
}

/** Composer state a queued message keeps so the pencil can rebuild the draft later. */
function queueDraft(input: Record<string, unknown>): {
  mentions?: unknown[];
  draftText?: string;
  draftBindings?: unknown[];
  imageHandling?: "confirm" | "file";
} {
  const draft: {
    mentions?: unknown[];
    draftText?: string;
    draftBindings?: unknown[];
    imageHandling?: "confirm" | "file";
  } = {};
  if (input.mentions !== undefined) {
    if (!Array.isArray(input.mentions)) throw new HttpFailure(400, "Invalid mentions");
    if (input.mentions.length) draft.mentions = input.mentions;
  }
  if (input.draftText !== undefined) {
    if (typeof input.draftText !== "string") throw new HttpFailure(400, "Invalid draft text");
    draft.draftText = input.draftText;
  }
  if (input.draftBindings !== undefined) {
    if (!Array.isArray(input.draftBindings)) throw new HttpFailure(400, "Invalid draft bindings");
    draft.draftBindings = input.draftBindings;
  }
  if (input.imageHandling !== undefined) {
    if (input.imageHandling !== "confirm" && input.imageHandling !== "file")
      throw new HttpFailure(400, "Invalid image handling");
    draft.imageHandling = input.imageHandling;
  }
  return draft;
}

/** Reject a reason the local service could not aggregate later, rather than storing free text. */
function isFeedbackReason(value: string): value is FeedbackReasonCode {
  return (FEEDBACK_REASON_CODES as readonly string[]).includes(value);
}

// Keep Workspaces.read's file boundary, but never initialize directories on GET.
class WorkspaceReader extends Workspaces {
  override async prepare(agentId: string): Promise<string> {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(agentId)) throw new Error("Invalid agent identifier");
    return realpath(resolve(this.root, agentId));
  }
}

/** A workspace file's text for the panel, or a 400 when it is binary or over the size limit. */
async function workspaceText(
  root: string,
  agentId: string,
  path: string,
  maxBytes: number,
): Promise<string> {
  const bytes = await new WorkspaceReader(root).read(agentId, path, maxBytes);
  let content: string;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new HttpFailure(400, "该文件不支持文本预览");
  }
  if (content.includes("\0")) throw new HttpFailure(400, "该文件不支持文本预览");
  return content;
}

/**
 * A UUID-shaped id derived from what the user submitted, so a retried new-session
 * acceptance lands on the same conversation instead of opening another one.
 */
function sessionIdFor(botIds: string[], clientNonce: string): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([botIds, clientNonce]))
    .digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}

/** Newest first, scoped to this conversation, for the latest reported usage. */
function conversationUsageRuns(
  store: {
    list<T>(kind: string, limit?: number): T[];
    find<T>(kind: string, field: "conversationId" | "taskId", value: string): T[];
  },
  conversationId: string,
): {
  id: string;
  botId: string;
  sessionKey: string;
  status: string;
  startedAt: number;
  completedAt: number | null;
}[] {
  return store
    .find<Task>("tasks", "conversationId", conversationId)
    .flatMap((task) =>
      store.find<Run>("runs", "taskId", task.id).map((run) => ({
        id: run.id,
        botId: task.botId,
        sessionKey: run.sessionKey,
        status: run.state,
        startedAt: run.createdAt,
        completedAt: run.endedAt ?? null,
      })),
    )
    .sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
}

async function fileBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxFileBytes)
      throw new HttpFailure(413, `File exceeds ${maxFileBytes / (1024 * 1024)} MB`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Saved UI choices used the upstream prefix before the rename. Serve them under the LivingBot
 * prefix so an existing installation keeps its settings without rewriting stored rows.
 */
function migrateLegacyPreferenceKeys(
  preferences: Record<string, unknown>,
): Record<string, unknown> {
  const legacyPrefix = "rakazo";
  const currentPrefix = "livingbot";
  const isLegacy = (key: string) =>
    key.startsWith(`${legacyPrefix}.`) || key.startsWith(`${legacyPrefix}:`);
  if (!Object.keys(preferences).some(isLegacy)) return preferences;
  const migrated = { ...preferences };
  for (const key of Object.keys(preferences)) {
    if (!isLegacy(key)) continue;
    const next = `${currentPrefix}${key.slice(legacyPrefix.length)}`;
    if (!(next in preferences)) migrated[next] = preferences[key];
    delete migrated[key];
  }
  return migrated;
}

/** Preferences as the current build reads them, including rows saved before the rename. */
function readPreferences(store: WorkbenchStore): Record<string, unknown> {
  return migrateLegacyPreferenceKeys(
    store.get<Record<string, unknown>>("settings", "preferences") ?? {},
  );
}

/** Messages one transcript page carries: enough for a long screen, small enough to parse instantly. */
const TRANSCRIPT_PAGE_SIZE = 80;
/** Conversations whose rebuilt transcript rows stay cached in memory. */
const TRANSCRIPT_CACHE_SIZE = 12;

/**
 * Move a page boundary back to the user message that opened the turn, so a reply never shows
 * without its question above it. Only looks a short way back: a single enormous turn ends the
 * search at the cap instead of pulling the whole transcript into one page.
 */
function alignPageToTurnStart(rows: { message: { role?: string } }[], start: number): number {
  if (start <= 0) return 0;
  if (rows[start]?.message.role === "user") return start;
  const floor = Math.max(0, start - 40);
  for (let index = start - 1; index >= floor; index -= 1) {
    if (rows[index]?.message.role === "user") return index;
  }
  return start;
}

export function createWorkbenchApi(options: ApiOptions) {
  if (options.token.length < 32)
    throw new Error("An application token of at least 32 characters is required");
  const streams = new Set<ServerResponse>();
  // Reuse the existing visible-message projection. Journal invalidation avoids
  // rebuilding it for run progress, and cursor deltas avoid retransmitting it.
  type TranscriptRow = { message: Message; cursor: number };
  type TranscriptRead = {
    base: number;
    dirty: boolean;
    reset: boolean;
    rows: Map<string, TranscriptRow>;
    removed: Map<string, number>;
    artifacts: Artifact[];
  };
  const transcripts = new Map<string, TranscriptRead>();
  const invalidateTranscripts = (event: ProductEvent) => {
    if (!/^(messages\.|conversations\.|artifacts\.|tasks\.|history\.|kernel\.)/.test(event.type))
      return;
    const data = event.data as { conversationId?: string; id?: string };
    const id = event.type.startsWith("conversations.") ? data.id : data.conversationId;
    for (const [conversationId, cached] of transcripts) {
      if (
        id &&
        id !== conversationId &&
        (data as { reportConversationId?: string }).reportConversationId !== conversationId
      )
        continue;
      // A plain streaming edit keeps its position and visibility. Structural changes
      // (cuts, files, silence, terminal frames) still use the full transcript projection.
      if (!cached.dirty && event.type === "messages.changed" && id === conversationId) {
        const message = event.data as Message;
        const old = cached.rows.get(event.entityId);
        const previous = old?.message;
        if (old && previous && previous.role === "assistant" && message.role === "assistant" &&
          !previous.final && !message.final && message.removedAt === undefined && !message.silent &&
          !previous.interruptions && !message.interruptions && previous.createdAt === message.createdAt &&
          previous.turnSeq === message.turnSeq && previous.taskId === message.taskId &&
          previous.routine === message.routine && previous.runId === message.runId &&
          !previous.blocks.some((block) => block.kind === "file") &&
          message.blocks.every((block) => block.kind !== "file" &&
            (block.kind !== "text" || !isSilentReply(block.text))) &&
          message.blocks.some((block) => block.kind === "text" && block.text.trim())) {
          if (!isDeepStrictEqual(message, previous))
            cached.rows.set(message.id, { message, cursor: event.cursor });
          continue;
        }
      }
      cached.dirty = true;
      if (event.type.startsWith("artifacts.") || event.type === "conversations.cleared")
        cached.reset = true;
    }
  };
  options.service.store.on("event", invalidateTranscripts);
  // The gateway redacts stored keys in config.get; the on-disk kernel config has the real one.
  const primaryConnection = async (): Promise<PrimaryModelConnection | null> => {
    const connection = await options.modelSettings?.primaryConnection?.();
    if (!connection) return null;
    let apiKey = connection.apiKey;
    if (!apiKey || apiKey.includes("REDACTED")) {
      try {
        const config = JSON.parse(await readFile(options.kernelConfigPath, "utf8")) as {
          models?: { providers?: Record<string, { apiKey?: unknown }> };
        };
        const stored = config.models?.providers?.[connection.id]?.apiKey;
        apiKey = typeof stored === "string" ? stored : "";
      } catch {
        apiKey = "";
      }
    }
    return { ...connection, apiKey };
  };
  const skydiveModel = new SkydiveModelSync({
    store: options.service.store,
    primaryConnection: options.modelSettings?.primaryConnection ? primaryConnection : undefined,
    readGlobal: options.modelSettings ? () => options.modelSettings!.read() : undefined,
    listModels: options.modelSettings?.listModels
      ? (input) => options.modelSettings!.listModels!(input)
      : undefined,
  });
  const skydivePermissions = new SkydivePermissions({ kernelConfigPath: options.kernelConfigPath });
  const skydiveSettings = new SkydiveSettings();
  const voice = localVoice(options.service.store);
  const voiceLive = createVoiceLive();
  const calls = localCalls(options.service);
  const botRemoval = new BotRemoval(options.service, options.botWorkspaces);
  const channelOwners =
    options.channelOwners ??
    new ChannelOwners({
      service: options.service,
      ...(options.kernelConfigPath ? { dataRoot: dirname(options.kernelConfigPath) } : {}),
    });
  const botChannels = new BotChannels(options.service, {
    stateDir: options.kernelConfigPath
      ? join(dirname(options.kernelConfigPath), "kernel-state")
      : "",
    channelOwners,
  });
  const approvalSettings = new OpenClawApprovalSettings(options.service.kernel);
  const store = options.service.store;
  // Per-library worker: both task tabs read the last complete aggregate immediately.
  // A timer on this thread would still block chat while SQLite and zstd run.
  let usageWorker: Worker | undefined;
  let usageIdle: ReturnType<typeof setTimeout> | undefined;
  async function stopUsageWorker() {
    clearTimeout(usageIdle);
    const worker = usageWorker;
    usageWorker = undefined;
    if (worker) await worker.terminate();
  }
  let usageByRun = new Map<string, RunActivityUsage>();
  function boardUsage() {
    if (!options.kernelConfigPath) return usageByRun;
    if (!usageWorker) {
      const worker = new Worker(new URL("./run-usage-worker.ts", import.meta.url), {
        workerData: dirname(options.kernelConfigPath),
      });
      usageWorker = worker;
      worker.on("message", (usage: Map<string, RunActivityUsage>) => {
        if (usageWorker !== worker) return;
        usageByRun = usage;
        store.recordEvent("runs.changed", "runs", {});
      });
      worker.on("error", (error) => console.error("Task usage refresh:", error.message));
      worker.on("exit", () => {
        if (usageWorker === worker) usageWorker = undefined;
      });
      worker.unref();
    }
    clearTimeout(usageIdle);
    usageIdle = setTimeout(() => void stopUsageWorker(), 60_000);
    usageIdle.unref();
    usageWorker.postMessage("refresh");
    return usageByRun;
  }

  /** Group and Bot overrides saved in preferences; read fresh so every sync sees the latest. */
  const layeredOverrides = () => {
    const prefs = readPreferences(store);
    const readMap = (key: string) => {
      const value = prefs[key];
      return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, Record<string, unknown>>)
        : {};
    };
    return { groups: readMap("livingbot.groupSettings"), bots: readMap("livingbot.botSettings") };
  };
  /** Push each Bot's effective model (own → group → global) into the kernel agent entries. */
  const syncLayeredModels = async () => {
    if (!options.modelSettings?.syncAgentModels) return;
    const { groups, bots } = layeredOverrides();
    const overrides = store
      .list<Bot>("bots", -1)
      .filter((bot) => bot.archivedAt === undefined && bot.agentId)
      .map((bot) => {
        const own = bots[bot.id]?.model as
          | { credentialId?: unknown; modelId?: unknown; thinkingLevel?: unknown }
          | undefined;
        const group = groups[bot.spaceId ?? "local"]?.model as typeof own;
        const chosen = own ?? group;
        let ref: string | null = null;
        let thinking: string | null | undefined;
        if (
          chosen &&
          typeof chosen.credentialId === "string" &&
          chosen.credentialId.startsWith("local:") &&
          typeof chosen.modelId === "string" &&
          chosen.modelId
        ) {
          ref = `${chosen.credentialId.slice("local:".length)}/${chosen.modelId}`;
          thinking = typeof chosen.thinkingLevel === "string" ? chosen.thinkingLevel : null;
        }
        return {
          agentId: bot.agentId as string,
          ref,
          ...(thinking !== undefined ? { thinking } : {}),
        };
      });
    try {
      await options.modelSettings!.syncAgentModels(overrides);
    } catch (error) {
      console.error(`layered model sync failed: ${String(error)}`);
      // The override stays stored; the next save retries the kernel sync.
    }
  };
  /** Push each Bot's group approval mode (or follow the account mode) into the kernel. */
  const syncLayeredApprovals = async () => {
    const { groups } = layeredOverrides();
    const entries = store
      .list<Bot>("bots", -1)
      .filter((bot) => bot.archivedAt === undefined && bot.agentId)
      .map((bot) => {
        const mode = groups[bot.spaceId ?? "local"]?.approvalMode;
        return {
          agentId: bot.agentId as string,
          mode:
            mode === "never" || mode === "ask" || mode === "auto"
              ? (mode as "never" | "ask" | "auto")
              : null,
        };
      });
    try {
      await approvalSettings.syncAgentModes(entries);
    } catch (error) {
      console.error(`layered approval sync failed: ${String(error)}`);
      // The preference stays saved; re-selecting the mode retries.
    }
  };
  /** Both syncs patch the same config; run them in turn so their base hashes do not collide. */
  const syncLayeredSettings = async () => {
    await syncLayeredModels();
    await syncLayeredApprovals();
  };
  const memorySettings = new OpenClawMemorySettings(options.service.kernel);
  const webSearchSettings = new WebSearchSettings(options.service, {
    ...(options.kernelConfigPath ? { kernelConfigPath: options.kernelConfigPath } : {}),
  });
  const systemSettings = new SystemSettings(
    options.service,
    options.botWorkspaces,
    options.agentRegistration,
    options.modelSettings
      ? async () => (await options.modelSettings!.read()).configured
      : undefined,
  );
  const skillDocuments = new SkillDocuments(options.service.kernel);
  const idleReview = new IdleReview({
    service: options.service,
    store: options.service.store,
  });
  const feedbackTickets = new FeedbackTickets(options.service, options.botWorkspaces);
  const upvotes = new Upvotes(options.service, options.botWorkspaces);
  const designReviews = new DesignReviews(options.service);
  const connectionCredentials = options.connections
    ? new ConnectionCredentials(
        options.service.store,
        options.connections,
        () => options.service.kernel.generation,
      )
    : undefined;
  const connectionSignIn = options.connections
    ? new ConnectionSignIn(
        options.service.store,
        options.connections,
        () => options.service.kernel.generation,
      )
    : undefined;
  const administrator = options.botWorkspaces
    ? new SuperAdministrator(options.service, options.botWorkspaces)
    : undefined;
  const warehouseHttp = options.warehouse
    ? createWarehouseHttp({
        warehouse: options.warehouse.service,
        runtime: options.warehouse.runtime,
        ...(options.warehouse.organizer ? { organizer: options.warehouse.organizer } : {}),
        store: options.service.store,
        token: options.token,
        nativeToolToken: options.nativeToolToken,
        authenticate,
        input: (request) => body(request),
        send: json,
        fail: (status, message, code) => new HttpFailure(status, message, code),
      })
    : undefined;
  const boardHttp = options.board
    ? createBoardHttp({
        store: options.service.store,
        kernel: options.service.kernel,
        kernelOrigin: options.board.kernelOrigin,
        token: options.token,
        authenticate,
        input: (request) => body(request),
        send: json,
        fail: (status, message, code) => new HttpFailure(status, message, code),
      })
    : undefined;
  const promptsHttp = createPromptsHttp({
    store,
    token: options.token,
    authenticate,
    input: (request) => body(request),
    send: json,
    fail: (status, message, code) => new HttpFailure(status, message, code),
  });
  const promptsKernelHttp = createPromptsKernelHttp({
    store,
    token: options.nativeToolToken,
    authenticate,
    input: (request) => body(request),
    send: json,
    fail: (status, message, code) => new HttpFailure(status, message, code),
  });
  const goalsHttp = createGoalsHttp({
    service: options.service,
    store,
    token: options.token,
    ...(options.nativeToolToken ? { nativeToolToken: options.nativeToolToken } : {}),
    authenticate,
    input: (request) => body(request),
    send: json,
    fail: (status, message, code) => new HttpFailure(status, message, code),
    ...(options.kernelConfigPath
      ? {
          kernelConfigPath: options.kernelConfigPath,
          kernelStateRoot: join(dirname(options.kernelConfigPath), "kernel-state"),
          tokenCacheFile: join(dirname(options.kernelConfigPath), "insights-kernel-cache.json"),
        }
      : {}),
    // Recruiting a Bot creates its record synchronously so the card can name it; the workspace
    // and kernel registration follow best-effort, the same way a hand-made Bot comes online.
    createBot: (input) => {
      const id = randomUUID();
      const agentId = `bot-${id.replaceAll("-", "").toLowerCase()}`;
      const spaceId =
        input.spaceId && store.listSpaces().some((space) => space.id === input.spaceId)
          ? input.spaceId
          : "local";
      const created = store.createBot({
        id,
        agentId,
        name: input.name,
        description: input.description,
        identity: input.identity,
        spaceId,
      });
      void (async () => {
        if (!options.agentRegistration || !options.botWorkspaces) return;
        const workspace = await options.botWorkspaces.initialize(agentId);
        await options.agentRegistration.ensure({ agentId, workspace, identity: { name: input.name } });
        if (input.identity)
          await options.service.kernel.request("agents.files.set", {
            agentId,
            name: "SOUL.md",
            content: input.identity,
          });
      })().catch(() => undefined);
      return { id: created.id };
    },
  });
  const fileFence = new FileFence({
    store: options.service.store,
    ...(options.botWorkspaces ? { botWorkspaces: options.botWorkspaces } : {}),
    ...(options.warehouse ? { warehouse: options.warehouse.service } : {}),
    kernelConfigPath: options.kernelConfigPath,
    channelOwners,
  });
  const health = options.botWorkspaces
    ? new BotHealth(options.service, options.botWorkspaces, {
        preview: options.nativeContextPreview,
      })
    : undefined;
  async function archiveBot(id: string) {
    const { store, routines } = options.service;
    if (!store.get<Bot>("bots", id)) throw new HttpFailure(404, "Bot not found");
    // Fence new submissions before waiting for native schedules or active runs.
    const bot = store.get<Bot>("bots", id)!;
    // Goals this Bot belongs to: a supervisor leaving pauses the goal, an executor leaving
    // hands its unfinished tasks back to the supervisor instead of leaving them stuck.
    for (const memberOf of store
      .list<Conversation>("conversations", -1)
      .filter((entry) => entry.goalId && entry.botIds.includes(id))) {
      const goal = store.get<Goal>("goals", memberOf.goalId!);
      if (!goal) continue;
      if (store.isSuperAdmin(id)) {
        const paused = transitionGoal(goal, { type: "pause", at: Date.now() });
        if (!paused.ok) continue;
        store.saveGoal(paused.goal);
        for (const task of store.goalTasks(goal.id)) {
          const next = transitionTask(task, { type: "pause", at: Date.now() });
          if (next.ok) store.saveGoalTask(next.value);
        }
        appendGoalSystemLine(store, goal.conversationId, `archive-supervisor:${goal.id}`, "超级管理员已归档，目标暂停。");
        store.recordEvent("goals.changed", goal.id, { goalId: goal.id, conversationId: goal.conversationId });
      } else {
        for (const task of store.goalTasks(goal.id)) {
          if (task.assigneeBotId !== id || task.status === "done" || task.status === "cancelled") continue;
          store.saveGoalTask({
            ...task,
            status: "open",
            assigneeBotId: undefined,
            assignReason: undefined,
            activePlanId: undefined,
            approvedBudgetCny: undefined,
            dueAt: undefined,
            suspendedOn: undefined,
            resumeTo: undefined,
            updatedAt: Date.now(),
          });
          appendGoalSystemLine(
            store,
            goal.conversationId,
            `archive-executor:${task.id}:${Date.now()}`,
            `执行 Bot 已归档，任务「${task.title}」回到待分配。`,
          );
          store.recordEvent("goals.changed", goal.id, { goalId: goal.id, conversationId: goal.conversationId });
        }
      }
    }
    store.updateBot(id, { archivedAt: bot.archivedAt ?? Date.now() });
    // An archived Bot must not keep receiving messages on chat channels.
    await botChannels.disconnect(id).catch(() => undefined);
    try {
      for (const routine of routines?.list().filter((item) => item.botId === id) ?? []) {
        if (!routine.nativeId) {
          if (routine.enabled)
            throw new HttpFailure(409, "定时任务尚未就绪，归档未完成，请稍后重试");
          continue;
        }
        await routines!.refresh(routine.id);
        const current = routines!.get(routine.id);
        if (current.enabled) await routines!.setEnabled(current.id, false, current.revision!);
      }
    } finally {
      for (const task of store
        .list<Task>("tasks", -1)
        .filter(
          (task) =>
            task.botId === id && ["queued", "running", "waiting", "stopping"].includes(task.status),
        ))
        await options.service.cancel(task.id);
    }
  }
  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.end();
        return;
      }
      const status =
        error instanceof HttpFailure
          ? error.status
          : error instanceof WarehouseFail
            ? error.status
            : error instanceof RemoteGroupError
              ? error.status
              : error instanceof RemoteClientError && error.status >= 400 && error.status < 600
                ? error.status
                : 400;
      json(response, status, {
        error: error instanceof Error ? error.message : "Request failed",
        ...(error instanceof HttpFailure || error instanceof WarehouseFail
          ? error.code
            ? { code: error.code }
            : {}
          : error instanceof RemoteGroupError || error instanceof RemoteClientError
            ? { code: error.code }
            : {}),
      });
    });
  });
  server.requestTimeout = 45_000;
  server.headersTimeout = 10_000;

  async function startBotIntro(bot: Bot, template?: BotTemplate | null): Promise<void> {
    if (!options.modelSettings) return;
    const store = options.service.store;
    const id = `bot-intro:${bot.id}`;
    if (
      store.get("submissions", id) ||
      store.list<Task>("tasks", -1).some((task) => task.botId === bot.id)
    )
      return;
    if (!(await options.modelSettings.read().catch(() => ({ configured: false }))).configured)
      return;
    const conversation = store.privateConversation(bot.id);
    if (store.messages(conversation.id).length) return;
    const space = store.listSpaces().find((entry) => entry.id === (bot.spaceId ?? "local"));
    // Persist through the existing submission/recovery path, exactly once.
    await options.service
      .submit({
        submissionId: id,
        botId: bot.id,
        conversationId: conversation.id,
        message:
          bot.kind === "companion"
            ? companionIntroPrompt(bot.name)
            : botIntroPrompt(
                space?.name ?? "",
                template
                  ? {
                      name: template.name,
                      skills: template.skills,
                      schedules: template.schedules.map(
                        (entry) => `${entry.when}（${entry.what}）`,
                      ),
                    }
                  : undefined,
              ),
        hiddenInput: true,
      })
      .catch((error: unknown) => {
        store.recordEvent("operation.failed", bot.id, {
          stage: "bot-intro",
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }

  // A template's schedules are made switched off; the owner turns on the ones they want.
  async function installTemplateSchedules(bot: Bot, template: BotTemplate): Promise<void> {
    const routines = options.service.routines;
    if (!routines || !template.schedules.length) return;
    const conversation = store.privateConversation(bot.id);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    for (const schedule of template.schedules) {
      try {
        const routine = await routines.create({
          id: `template:${bot.id}:${schedule.id}`,
          botId: bot.id,
          conversationId: conversation.id,
          name: `${template.name}：${schedule.what}`.slice(0, 200),
          message: schedule.prompt,
          schedule: { kind: "cron", expr: schedule.rrule, tz },
        });
        if (routine.revision) {
          await routines.setEnabled(routine.id, false, routine.revision);
        }
      } catch (error) {
        store.recordEvent("operation.failed", bot.id, {
          stage: "template-schedule",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  const requireRemoteGroups = (): RemoteGroups => {
    if (!options.remoteGroups) throw new HttpFailure(503, "远程协作不可用");
    return options.remoteGroups;
  };
  const requireRemoteClient = (): RemoteClient => {
    if (!options.remoteClient) throw new HttpFailure(503, "远程协作不可用");
    return options.remoteClient;
  };
  const remoteOrigin = (): string => {
    const status = options.remoteStatus?.();
    if (status?.enabled && status.origin) return status.origin;
    throw new HttpFailure(
      409,
      status?.error ?? "远程端口尚未就绪，请确认已连接 Tailscale 后重启 LivingBot",
    );
  };
  const remoteInviteText = (
    title: string,
    origin: string,
    code: string,
    expiresAt: number,
  ): string => {
    const expiry =
      expiresAt === 0
        ? "长期有效"
        : `有效期至 ${new Date(expiresAt).toLocaleString("zh-CN", {
            hour12: false,
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })}`;
    return [
      `邀请你加入 LivingBot 共享群「${title}」`,
      `地址： ${origin}`,
      `邀请码：${code}`,
      `（在 LivingBot 打开「远程群 → 加入群」，粘贴整条消息即可，${expiry}）`,
    ].join("\n");
  };
  const publicRemoteGroup = (
    record: RemoteGroupRecord & { pendingCount?: number; lastMessage?: unknown },
  ) => {
    const { memberToken: _memberToken, ...safe } = record;
    return safe;
  };
  const remoteSummary = () => {
    if (!options.remoteClient && !options.remoteStatus) return undefined;
    const status = options.remoteStatus?.();
    return {
      ...(status ? { status } : {}),
      groups: (options.remoteClient?.list() ?? []).map(publicRemoteGroup),
    };
  };

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const store = options.service.store;
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    const address = server.address() as AddressInfo | null;
    const host = `127.0.0.1:${address?.port}`;
    if (request.headers.host !== host) throw new HttpFailure(403, "Invalid local host");
    const origin = request.headers.origin;
    const permitted = new Set([`http://${host}`, ...(options.allowedOrigins ?? [])]);
    if (origin && !permitted.has(origin)) throw new HttpFailure(403, "Origin is not allowed");
    if (origin) {
      response.setHeader("access-control-allow-origin", origin);
      response.setHeader("vary", "Origin");
    }
    if (request.method === "OPTIONS") {
      response.setHeader("access-control-allow-methods", "GET, POST, PATCH, DELETE");
      response.setHeader(
        "access-control-allow-headers",
        "Authorization, Content-Type, Last-Event-ID",
      );
      response.writeHead(204);
      response.end();
      return;
    }
    const url = new URL(request.url ?? "/", `http://${host}`);
    const method = request.method ?? "";
    // Real-time voice calls: the qwen-audio-agent Gateway's own page and API,
    // reached under one same-origin prefix so its Origin check accepts us.
    if (
      options.qwenAudio &&
      (url.pathname === options.qwenAudio.mountPath ||
        url.pathname.startsWith(`${options.qwenAudio.mountPath}/`))
    ) {
      // The page and its script/asset loads are plain navigations that cannot
      // carry a Bearer header; a one-time ticket in the query lets those in.
      // The first ticketed page load also sets a session cookie, because the
      // page's own <script> requests and its WebSocket carry no ticket.
      const ticket = url.searchParams.get("ticket");
      if (
        !options.qwenAudio.acceptsRequest(
          ticket,
          request.headers.authorization,
          request.headers.cookie,
        )
      ) {
        throw new HttpFailure(401, "Authentication required");
      }
      if (ticket && options.qwenAudio.accepts(ticket, undefined)) {
        const existing = response.getHeader("set-cookie");
        const fresh = options.qwenAudio.ticketCookies(ticket);
        response.setHeader(
          "set-cookie",
          existing
            ? [...(Array.isArray(existing) ? existing : [String(existing)]), ...fresh]
            : fresh,
        );
      }
      options.qwenAudio.forward(request, response);
      return;
    }
    if (method === "GET" && !url.pathname.startsWith("/api/") && options.webRoot) {
      const root = await realpath(options.webRoot);
      const name =
        url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
      const path = resolve(root, name);
      if (path !== root && !path.startsWith(`${root}${sep}`))
        throw new HttpFailure(403, "Invalid asset path");
      let actual = await realpath(path).catch(() => undefined);
      if (!actual || !actual.startsWith(`${root}${sep}`)) {
        // A route inside the single-page app: serve its entry document, not a 404.
        // Only extensionless paths qualify, so a missing asset still fails loudly.
        if (extname(url.pathname) === "")
          actual = await realpath(resolve(root, "index.html")).catch(() => undefined);
        if (!actual || !actual.startsWith(`${root}${sep}`))
          throw new HttpFailure(404, "Unknown asset");
      }
      const types: Record<string, string> = {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
        // A browser asks for the icon and any png asset by name; without these it gets a 404.
        ".png": "image/png",
        ".ico": "image/x-icon",
      };
      const type = types[extname(actual)];
      if (!type) throw new HttpFailure(404, "Unknown asset");
      response.setHeader(
        "content-security-policy",
        "object-src 'none'; base-uri 'none'; frame-ancestors 'self'",
      );
      response.writeHead(200, { "content-type": type });
      response.end(await readFile(actual));
      return;
    }
    if (await promptsHttp(url, request, response, method)) return;
    if (await promptsKernelHttp(url, request, response, method)) return;
    if (warehouseHttp && (await warehouseHttp(url, request, response, method))) return;
    if (boardHttp && (await boardHttp(url, request, response, method))) return;
    if (goalsHttp && (await goalsHttp(url, request, response, method))) return;
    if (method === "POST" && url.pathname === "/api/kernel/bot-health") {
      if (!options.nativeToolToken || !health) throw new HttpFailure(404, "Bot 体检不可用");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const authority = {
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
      };
      json(response, 200, await health.invoke({ ...input, ...authority }));
      return;
    }
    if (url.pathname === "/api/kernel/connection-credentials" && method === "POST") {
      if (!options.nativeToolToken || !connectionCredentials)
        throw new HttpFailure(404, "连接配置不可用");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const authority = {
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
      };
      json(
        response,
        200,
        input.operation === "status"
          ? connectionCredentials.status(authority, string(input.id, "id"))
          : await connectionCredentials.request(authority, input),
      );
      return;
    }
    if (url.pathname === "/api/kernel/connection-sign-in" && method === "POST") {
      if (!options.nativeToolToken || !connectionSignIn)
        throw new HttpFailure(404, "连接登录不可用");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      json(
        response,
        200,
        await connectionSignIn.request(
          {
            agentId: string(input.agentId, "agentId"),
            sessionKey: string(input.sessionKey, "sessionKey"),
            runId: string(input.runId, "runId"),
          },
          input,
        ),
      );
      return;
    }
    if (url.pathname === "/api/kernel/product-guidance" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Product guidance is unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const agentId = string(input.agentId, "agentId");
      const sessionKey = string(input.sessionKey, "sessionKey");
      const runId = string(input.runId, "runId");
      // A shared-group turn keeps the Bot's own guidance (rules, workspace rules, work method)
      // and only appends the shared-group scene notes at the end.
      const sharedScene = options.remoteGroups?.sharedSceneGuidance(sessionKey) ?? "";
      // The user's own rules outrank every method rule below and every batch above, so they are
      // read first and carried by both kinds of turn.
      const preferences = readPreferences(store);
      const sharedRulesForTurn = sharedRulesSection(preferences);
      // The user's own global USER.md and name: every bot sees who it is talking to, on top of
      // its own workspace files and the rules above.
      const userProfile = await userProfileGuidance(dirname(options.kernelConfigPath));
      // The workspace narrows the account's rules for its own bots. It is read from the same
      // preferences the settings screen writes, so the screen, the turn and the preview cannot
      // disagree about which rules a turn carries.
      const bot = store.list<Bot>("bots", -1).find((candidate) => candidate.agentId === agentId);
      const space = bot
        ? store.listSpaces().find((entry) => entry.id === (bot.spaceId ?? "local"))
        : undefined;
      const spaceRules = space
        ? spaceRulesSection(space.name, readSpaceRules(preferences)[space.id])
        : "";
      // Layered overrides: a Bot may add its own rules and may switch the reply style on or
      // off; each falls back to the Bot's group, then to the account-wide value.
      const layeredEntry = (preferenceKey: string, id: string | undefined) => {
        if (!id) return {} as Record<string, unknown>;
        const raw = preferences?.[preferenceKey];
        if (!raw || typeof raw !== "object" || Array.isArray(raw))
          return {} as Record<string, unknown>;
        const entry = (raw as Record<string, unknown>)[id];
        return entry && typeof entry === "object" && !Array.isArray(entry)
          ? (entry as Record<string, unknown>)
          : ({} as Record<string, unknown>);
      };
      const botSettings = layeredEntry("livingbot.botSettings", bot?.id);
      const groupSettings = layeredEntry("livingbot.groupSettings", bot?.spaceId ?? "local");
      const botRulesText =
        typeof botSettings.rules === "string" && botSettings.rules.trim()
          ? `## 本 Bot 的补充规则（${(bot?.name ?? "Bot").trim()}，只对这个 Bot 生效，与共享规则同时有效）\n${botSettings.rules.trim().slice(0, 4000)}`
          : "";
      const rules = [sharedRulesForTurn, botRulesText].filter(Boolean).join("\n\n");
      // 伙伴（companion）走另一套引导：不发工作法，只发伙伴规则 + 本轮时间/间隔/上次话题。
      // 放在回合末尾（append），长会话里不会被当背景忽略。
      if (bot?.kind === "companion") {
        json(response, 200, {
          context: companionTurnGuidance({
            store,
            bot,
            sessionKey,
            rules,
            userProfile,
            sharedScene,
          }),
          placement: "append",
        });
        return;
      }
      const conclusionFirst =
        typeof botSettings.conclusionFirst === "boolean"
          ? botSettings.conclusionFirst
          : typeof groupSettings.conclusionFirst === "boolean"
            ? groupSettings.conclusionFirst
            : preferences?.["livingbot.conclusionFirst"] !== "off";
      // A scheduled review replaces the ordinary chat guidance: it must end with a visible
      // conclusion and must not follow the conclusion-first reply rule meant for user turns.
      const review = dailyReviewGuidance(store, runId);
      if (review) {
        // The batch is data, not instructions, so it goes at the end of the turn next to the
        // routine prompt. A system-context injection of the same text is read as background
        // and gets ignored next to a long conversation; the review then answers as if it had
        // received nothing at all.
        json(response, 200, {
          context: [rules, spaceRules, userProfile, review, sharedScene]
            .filter(Boolean)
            .join("\n\n"),
          placement: "append",
        });
        return;
      }
      // An idle review carries its evidence package the same way: last in the turn, fenced.
      const idleReviewGuide = idleReviewGuidance(store, runId);
      if (idleReviewGuide) {
        json(response, 200, {
          context: [rules, spaceRules, userProfile, idleReviewGuide, sharedScene]
            .filter(Boolean)
            .join("\n\n"),
          placement: "append",
        });
        return;
      }
      // A down-vote feedback ticket run carries its role guide and this turn's data the same way.
      const feedbackGuide = feedbackTicketGuidance(store, runId, options.botWorkspaces);
      if (feedbackGuide) {
        json(response, 200, {
          context: [rules, spaceRules, userProfile, feedbackGuide, sharedScene]
            .filter(Boolean)
            .join("\n\n"),
          placement: "append",
        });
        return;
      }
      // An up-vote tidy-up run carries its guide and this record's material the same way.
      const upvoteGuide = upvoteGuidance(store, runId, options.botWorkspaces);
      if (upvoteGuide) {
        json(response, 200, {
          context: [rules, spaceRules, userProfile, upvoteGuide, sharedScene]
            .filter(Boolean)
            .join("\n\n"),
          placement: "append",
        });
        return;
      }
      // A dashboard design review run (designer revision, super admin review, resumed builder).
      const designGuide = designReviewGuidance(store, runId);
      if (designGuide) {
        json(response, 200, {
          context: [rules, spaceRules, userProfile, designGuide, sharedScene]
            .filter(Boolean)
            .join("\n\n"),
          placement: "append",
        });
        return;
      }
      // A configured connection reaches the model only as a tool id, and only after a turn has
      // connected it: nothing in the skill or tool list says it exists, so the turn that needs
      // it concludes it has no such ability. Name every configured connection up front.
      const connections = externalConnectionDirectory(
        await readKernelConfig(options.kernelConfigPath),
      );
      // One work method per line, ordered the way a turn runs: how to speak, before starting,
      // while executing, when goals conflict, and at hand-off. Keep the labels: they are what
      // lets the model tell a hit from a miss, so do not replace them with bare verbs.
      const sections = [
        rules,
        spaceRules,
        userProfile,
        conclusionFirst
          ? "回复规范：先用简短首段给出结论，并明确任务已完成、部分完成或尚未完成；只有在确实执行并验证后才能声称完成。"
          : "",
        "分清确知与猜测：有来源的结论写成确认，推理得出的写明依据，没有证据的标成推测；不要把推测当事实说，也不要用「可能」「大概」抹掉这个差别。",
        "动手前先自检：接手新任务或决定换方向前，先答清目标与已知条件、自己真正能改变的是什么、按现有工具这条路走不走得通；每次调工具前只多问一句——它能否改变当前局面，不能就换。",
        "先定完成标准：开工时说清做完的标志（还剩几个待办、几项待确认）；整体进度连着几步不降反升，就是方向错了，停下来换路，不要硬跑。",
        "长任务先列粗清单：多步任务开工前把步骤列成几条当基准线，按清单走；某一步偏了就修这一步，不要一偏就推翻整条路重排。",
        // A general work method, not a page-specific one. Guessing instead of reading what is
        // already installed has produced improvised replacements for capabilities that were
        // there all along; the catalogue is already in context, so this names only the read.
        "先查清单再动手：上下文里已经列出你的技能和工具。动手前先在里面找到与当前任务相关的项——不确定有没有相关技能时用 skills_search 搜——再用 skills_read 读原文，照原文的做法执行。不要凭记忆或印象发挥，也不要用绕路的方式模拟已有的能力（例如拿 exec 拼命令代替专用工具）。第一次失败就停下来，把相关技能或规范的原文完整读一遍，对照它写的具体做法找出自己哪一步做错了；不要没读规范就自创新的做法。",
        ...(connections ? [connections] : []),
        "先写预期再动手：有副作用的动作前先说清预期结果，拿到结果后对一次；不一样就查是判断错、工具出错，还是环境变了，再决定下一步，不要直接往下走。",
        // The first failure above is spent re-reading the spec. The three-attempt ceiling counts
        // only what happens after that, so the two rules never disagree about when to stop.
        "三次不成换方法：读过规范、照它改过之后，同一个命令或同一处改动再失败两次，就换方法、换工具，或说清卡在哪请用户决定；不要在原方向上继续加力度。",
        "和别的 Bot 协作：把边界和目标说清，不逐条审批它的具体动作；传关键信息用固定格式，关键数字复述一遍。",
        "目标打架就摊开说：更快、更准、更省互相矛盾时，说清各自的代价，再给出你的建议和理由；选择权留在用户手上——不要合成一个模糊的综合评价，也不要假装没有取舍。",
        "做不完也要交：只能完成一部分时，交付已完成的部分，并标清哪些没做完、哪些是推测；不要因为不能全做完就什么都不交。",
        "收尾时反推一遍：哪一步如果换了做法、结果会差最多，那一步就是关键；记下这类判断，下次同类场景直接照用。",
        "文件交付：用户需要看到或留下的东西，最终回复前用 livingbot_deliver_file 交付——包括你截的过程图。文件在工作区里就给 tasks/ 或 projects/ 下的相对路径，在桌面或其他目录就给绝对路径，它会把文件复制一份发出去。只有收到成功结果才能说已交付；没交付就别在回复里贴路径当成交付。",
        "后台任务：长活先派后台，别闷头自己干到底。用 sessions_spawn（runtime 用 subagent，自带隔离上下文）派后台子代理，回用户一句「我让后台去弄」，你继续聊别的，子代理做完会把结果带回来。该派：要花几十秒以上的；多步骤、要一步步操作用户一串动作的（例如代办报销流程、批量整理一批文件、逐个查网页）；彼此独立的并行活。别派：一步能做完的；要立刻给出结果的（查一下、读一下、算一下）；需要和用户来回确认的。判据不是「能不能自己做」，是「这件事适不适合让用户在等」。用户明确要你派，就开工第一步就派，光说不动或说「我让后台去弄」却不调工具不算。用户中途发新消息时，手上那件还没干完的活如果还要很久，先用 sessions_spawn 把它转后台，再用 sessions_yield 结束本轮，回头接用户的新消息。可用 livingbot_background 查看本对话还在跑的后台任务，或在用户要求时取消某一条；不要用轮询等结果，子代理做完会把结果带回来。",
      ];
      if (sharedScene) sections.push(sharedScene);
      // Which 资料仓库 sources are already granted to this Bot. Name them up front so a turn
      // goes straight to warehouse_map instead of spending warehouse_list just to discover them.
      // Shared-group turns never list them: the group is not the Bot's private workspace.
      if (bot && !sharedScene) {
        const authorized = authorizedSourcesGuidance(options.warehouse?.service, bot.id);
        if (authorized) sections.push(authorized);
      }
      const privateSession = /^agent:[^:]+:explicit:livingbot-([a-zA-Z0-9-]+)$/.exec(sessionKey);
      const conversation = privateSession
        ? store.get<Conversation>("conversations", privateSession[1]!)
        : undefined;
      let todoChanges = "";
      if (bot && conversation?.kind === "private" && conversation.botIds.includes(bot.id)) {
        // The scratchpad tool has always existed, but nothing told the model when to reach for
        // it, so it only wrote when explicitly asked. Say when a to-do is worth recording, and
        // make the list the one ledger every user-facing "pending" answer reads from.
        sections.push(TODO_RULE);
        const todos = store
          .listScratchpad(bot.id)
          .map((item) => {
            const quadrant = item.quadrant ?? DEFAULT_SCRATCHPAD_QUADRANT;
            const label = SCRATCHPAD_QUADRANT_LABELS[quadrant];
            return `- [${label}] ${item.title}${item.notes ? `：${item.notes}` : ""}`;
          })
          .join("\n");
        if (todos) sections.push(`当前待办（仅供本 Bot 的私聊使用；完成后更新状态）：\n${todos}`);
        // The user's own ticks, edits and deletions ride at the end of the turn: in a long
        // conversation system context is read as background, and this is the news of the turn.
        todoChanges = consumeTodoChanges(store, bot.id);
      }
      const context = sections.filter(Boolean).join("\n\n");
      // A local Office file is named at the end of the turn, where the request still has the
      // model's attention. The catalogue lists all five Office skills without saying which
      // extension belongs to which; a turn left to infer it reaches for a shell command or
      // writes the workbook by hand, losing the formulas and styling the skill would have kept.
      const office = officeRoutingAppend(store, runId);
      // A turn can name an Office file outside the Bot workspace, where the local Office
      // adapter cannot open it. Copy it into the workspace before the turn runs and say
      // where it is, so the model never hands a rejected path to the adapter.
      let imports = "";
      if (bot && options.botWorkspaces) {
        const imported = await importExternalOfficeFiles({
          store,
          workspaces: options.botWorkspaces,
          bot,
          runId,
        }).catch(() => []);
        imports = externalOfficeImportAppend(imported);
      }
      // Sources picked with this message are the context the user is speaking in, for this
      // turn only. Later turns start clean unless the user picks sources again.
      const contextSources =
        bot && conversation?.kind === "private" && conversation.botIds.includes(bot.id)
          ? contextSourcesGuidance(options.warehouse?.service, runContextSourceIds(store, runId))
          : "";
      // A turn whose message @-mentions another Bot: name each one and how to write to it.
      const peers = peerMentionsGuidance(store, runId);
      // A goal-mode turn carries its project material: confirmed brief, approved plan, task,
      // todos, recent decisions and the roster the supervisor may assign from.
      const goalScene = goalTurnGuidance(store, runId);
      const append = [todoChanges, contextSources, office, imports, peers, goalScene]
        .filter(Boolean)
        .join("\n");
      json(response, 200, { context, ...(append ? { append } : {}) });
      return;
    }
    if (url.pathname === "/api/kernel/figures" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Figure tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const title = string(input.title, "title").trim();
      const code = string(input.code, "code");
      const format = string(input.format, "format");
      if (!title || title.length > 100 || !code.trim() || code.length > 64_000)
        throw new HttpFailure(400, "Invalid figure");
      if (format !== "svg" && format !== "html") throw new HttpFailure(400, "Invalid format");
      const id = randomUUID();
      store.put("figures", {
        id,
        title,
        code,
        format,
        ...(Array.isArray(input.loadingMessages) ? { loadingMessages: input.loadingMessages } : {}),
        createdAt: Date.now(),
      });
      json(response, 201, { id });
      return;
    }
    if (url.pathname === "/api/kernel/widget-preview-check" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Widget preview check is unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request, 4 * 1024 * 1024);
      let html = string(input.html, "html");
      if (!html.trim() || html.length > 2_000_000) throw new HttpFailure(400, "Invalid widget source");
      const sessionKey = typeof input.sessionKey === "string" ? input.sessionKey : "";
      html = await prepareWidgetHtml(sessionKey, html);
      const title = typeof input.title === "string" ? input.title.slice(0, 200) : "";
      try {
        json(response, 200, await checkWidgetPreview({ html, title }));
      } catch {
        throw new HttpFailure(503, "Widget preview check is unavailable");
      }
      return;
    }
    if (url.pathname === "/api/kernel/scratchpad" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Scratchpad tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const agentId = string(input.agentId, "agentId");
      const sessionKey = string(input.sessionKey, "sessionKey");
      string(input.runId, "runId");
      const bot = store.list<Bot>("bots", -1).find((candidate) => candidate.agentId === agentId);
      const match = /^agent:[^:]+:explicit:livingbot-([a-zA-Z0-9-]+)$/.exec(sessionKey);
      const conversation = match ? store.get<Conversation>("conversations", match[1]!) : undefined;
      if (!bot || conversation?.kind !== "private" || !conversation.botIds.includes(bot.id))
        throw new HttpFailure(
          403,
          "Product to-do tools are only available in this Bot's private chat",
        );
      const operation = string(input.operation, "operation");
      if (operation === "list") {
        json(response, 200, { items: store.listScratchpad(bot.id) });
        return;
      }
      const source = typeof input.source === "string" ? input.source.trim().slice(0, 80) : "";
      const sourceRef =
        typeof input.sourceRef === "string" ? input.sourceRef.trim().slice(0, 200) : "";
      if (operation === "add") {
        const title = string(input.title, "title").trim();
        if (!title || title.length > 240) throw new HttpFailure(400, "Invalid title");
        const notes = typeof input.notes === "string" ? input.notes.slice(0, 2000) : "";
        const quadrant = scratchpadQuadrant(input.quadrant);
        // The same external item recorded twice updates the one entry instead of stacking copies.
        const existing = sourceRef
          ? store.listScratchpad(bot.id, true).find((entry) => entry.sourceRef === sourceRef)
          : undefined;
        if (existing) {
          const item = store.updateScratchpad(bot.id, existing.id, {
            title,
            notes,
            ...(source ? { source } : {}),
            ...(quadrant ? { quadrant } : {}),
          });
          recordTodoActivity(store, "bot", item, "updated");
          store.recordEvent("scratchpad.changed", bot.id, { botId: bot.id });
          json(response, 200, { item, deduped: true });
          return;
        }
        const now = new Date().toISOString();
        const item = store.saveScratchpad({
          id: randomUUID(),
          botId: bot.id,
          title,
          status: "open",
          notes,
          createdAt: now,
          updatedAt: now,
          ...(quadrant ? { quadrant } : {}),
          ...(source ? { source } : {}),
          ...(sourceRef ? { sourceRef } : {}),
        });
        recordTodoActivity(store, "bot", item, "added");
        store.recordEvent("scratchpad.changed", bot.id, { botId: bot.id });
        json(response, 200, { item });
        return;
      }
      const itemId = string(input.itemId, "itemId");
      if (operation === "update" || operation === "complete") {
        const before = store.get<ScratchpadItem>("scratchpad", itemId);
        const quadrant = scratchpadQuadrant(input.quadrant);
        const changes: Partial<
          Pick<ScratchpadItem, "title" | "status" | "notes" | "quadrant" | "source" | "sourceRef">
        > =
          operation === "complete"
            ? { status: "done" }
            : {
                ...(typeof input.title === "string" ? { title: input.title.slice(0, 240) } : {}),
                ...(typeof input.notes === "string" ? { notes: input.notes.slice(0, 2000) } : {}),
                ...(input.status === "open" || input.status === "parked" || input.status === "done"
                  ? { status: input.status }
                  : {}),
                ...(quadrant ? { quadrant } : {}),
                ...(source ? { source } : {}),
                ...(sourceRef ? { sourceRef } : {}),
              };
        const item = store.updateScratchpad(bot.id, itemId, changes);
        recordTodoActivity(store, "bot", item, todoStatusAction(before, item));
        store.recordEvent("scratchpad.changed", bot.id, { botId: bot.id });
        json(response, 200, { item });
        return;
      }
      if (operation === "remove") {
        const before = store.get<ScratchpadItem>("scratchpad", itemId);
        store.removeScratchpad(bot.id, itemId);
        if (before) recordTodoActivity(store, "bot", before, "removed");
        store.recordEvent("scratchpad.changed", bot.id, { botId: bot.id });
        json(response, 200, { ok: true });
        return;
      }
      throw new HttpFailure(400, "Unknown scratchpad operation");
    }
    if (url.pathname === "/api/kernel/shared-group-files" && method === "POST") {
      if (!options.nativeToolToken || !options.remoteGroups)
        throw new HttpFailure(404, "Shared group tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      try {
        const result = await options.remoteGroups.guestTool({
          agentId: string(input.agentId, "agentId"),
          sessionKey: string(input.sessionKey, "sessionKey"),
          runId: string(input.runId, "runId"),
          ...(typeof input.toolCallId === "string" ? { toolCallId: input.toolCallId } : {}),
          operation: string(input.operation, "operation"),
          ...(typeof input.path === "string" ? { path: input.path } : {}),
          ...(typeof input.content === "string" ? { content: input.content } : {}),
        });
        json(response, 200, result);
      } catch (error) {
        if (error instanceof RemoteGroupError) {
          json(response, error.status, { error: error.message, code: error.code });
          return;
        }
        throw error;
      }
      return;
    }
    if (url.pathname === "/api/kernel/shared-group-policy" && method === "POST") {
      if (!options.nativeToolToken || !options.remoteGroups)
        throw new HttpFailure(404, "Shared group policy is unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      try {
        const policy = await options.remoteGroups.sharedGroupPolicy({
          agentId: string(input.agentId, "agentId"),
          sessionKey: string(input.sessionKey, "sessionKey"),
          ...(typeof input.runId === "string" ? { runId: input.runId } : {}),
        });
        json(response, 200, policy);
      } catch (error) {
        if (error instanceof RemoteGroupError) {
          json(response, error.status, { error: error.message, code: error.code });
          return;
        }
        throw error;
      }
      return;
    }
    if (url.pathname === "/api/kernel/shared-group-denied" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      options.remoteGroups?.recordToolDenied(
        typeof input.sessionKey === "string" ? input.sessionKey : "",
        typeof input.toolName === "string" ? input.toolName : "unknown",
        typeof input.reason === "string" ? input.reason : "共享群不允许该工具",
      );
      json(response, 200, { ok: true });
      return;
    }
    if (url.pathname === "/api/kernel/channel-owner-bind" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const result = await channelOwners.bindWithCode(
        typeof input.channel === "string" ? input.channel.slice(0, 32) : "",
        typeof input.senderId === "string" ? input.senderId.slice(0, 128) : "",
        typeof input.code === "string" ? input.code.slice(0, 32) : "",
      );
      json(response, 200, result);
      return;
    }
    if (url.pathname === "/api/kernel/file-fence-policy" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const requesterRaw =
        input.requester && typeof input.requester === "object" && !Array.isArray(input.requester)
          ? (input.requester as Record<string, unknown>)
          : undefined;
      const requester = requesterRaw
        ? {
            ...(typeof requesterRaw.channel === "string" ? { channel: requesterRaw.channel } : {}),
            ...(typeof requesterRaw.accountId === "string"
              ? { accountId: requesterRaw.accountId }
              : {}),
            ...(typeof requesterRaw.senderId === "string"
              ? { senderId: requesterRaw.senderId }
              : {}),
            ...(typeof requesterRaw.senderIsOwner === "boolean"
              ? { senderIsOwner: requesterRaw.senderIsOwner }
              : {}),
          }
        : undefined;
      const grants = Array.isArray(input.grants)
        ? input.grants
            .filter(
              (entry): entry is Record<string, unknown> =>
                Boolean(entry) && typeof entry === "object" && !Array.isArray(entry),
            )
            .slice(0, 100)
            .map((entry) => ({
              path: typeof entry.path === "string" ? entry.path : "",
              kind: typeof entry.kind === "string" ? entry.kind : "file",
            }))
        : [];
      json(
        response,
        200,
        await fileFence.policy({
          agentId: string(input.agentId, "agentId"),
          sessionKey: string(input.sessionKey, "sessionKey"),
          ...(requester ? { requester } : {}),
          ...(typeof input.trigger === "string" ? { trigger: input.trigger } : {}),
          grants,
        }),
      );
      return;
    }
    if (url.pathname === "/api/kernel/file-fence-audit" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      json(
        response,
        200,
        await fileFence.audit({
          ...(typeof input.sessionKey === "string" ? { sessionKey: input.sessionKey } : {}),
          ...(typeof input.agentId === "string" ? { agentId: input.agentId } : {}),
          ...(typeof input.tier === "string" ? { tier: input.tier } : {}),
          ...(typeof input.tool === "string" ? { tool: input.tool } : {}),
          ...(typeof input.verdict === "string" ? { verdict: input.verdict } : {}),
          ...(typeof input.command === "string" ? { command: input.command } : {}),
          ...(typeof input.path === "string" ? { path: input.path } : {}),
          ...(typeof input.detail === "string" ? { detail: input.detail } : {}),
        }),
      );
      return;
    }
    if (url.pathname === "/api/kernel/file-fence-intent" && method === "POST") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      json(
        response,
        200,
        fileFence.recordIntent({
          sessionKey: string(input.sessionKey, "sessionKey"),
          ...(typeof input.agentId === "string" ? { agentId: input.agentId } : {}),
          ...(typeof input.toolName === "string" ? { toolName: input.toolName } : {}),
          ...(input.targets !== undefined ? { targets: input.targets } : {}),
        }),
      );
      return;
    }
    if (url.pathname === "/api/kernel/admin-context" && method === "POST") {
      if (!options.nativeToolToken || !administrator)
        throw new HttpFailure(404, "管理员上下文不可用");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      json(
        response,
        200,
        await administrator.promptContext({
          agentId: string(input.agentId, "agentId"),
          sessionKey: string(input.sessionKey, "sessionKey"),
          runId: string(input.runId, "runId"),
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/admin") {
      if (!options.nativeToolToken || !administrator)
        throw new HttpFailure(404, "管理员工具不可用");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const authority = {
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
      };
      json(response, 200, await administrator.invoke({ ...input, ...authority }));
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/calls") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      json(
        response,
        200,
        calls.tool({
          operation: string(input.operation, "operation"),
          toolCallId: string(input.toolCallId, "toolCallId"),
          agentId: string(input.agentId, "agentId"),
          sessionKey: string(input.sessionKey, "sessionKey"),
          runId: string(input.runId, "runId"),
          ...(typeof input.reason === "string" ? { reason: input.reason } : {}),
          ...(typeof input.opening === "string" ? { opening: input.opening } : {}),
          ...(typeof input.title === "string" ? { title: input.title } : {}),
          ...(typeof input.farewell === "string" ? { farewell: input.farewell } : {}),
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/model-usage") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      recordModelRequestUsage(options.service.store, {
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
        callId: string(input.callId, "callId"),
        durationMs: input.durationMs,
        outcome: input.outcome,
        ...(input.timeToFirstByteMs === undefined
          ? {}
          : { timeToFirstByteMs: input.timeToFirstByteMs }),
        ...(input.outputTokens === undefined ? {} : { outputTokens: input.outputTokens }),
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.provider === undefined ? {} : { provider: input.provider }),
      });
      json(response, 200, { recorded: true });
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/tool-usage") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      recordToolUsage(options.service.store, {
        toolCallId: string(input.toolCallId, "toolCallId"),
        toolName: string(input.toolName, "toolName"),
        agentId: string(input.agentId, "agentId"),
        durationMs: input.durationMs,
        ...(input.target === undefined ? {} : { target: input.target }),
        ...(input.category === undefined ? {} : { category: input.category }),
        ...(input.sessionKey === undefined ? {} : { sessionKey: input.sessionKey }),
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        ...(input.error === undefined ? {} : { error: input.error }),
        ...(input.input === undefined ? {} : { input: input.input }),
        ...(input.at === undefined ? {} : { at: input.at }),
      });
      json(response, 200, { recorded: true });
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/scheduled-run") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      if (input.trigger !== "cron") throw new HttpFailure(400, "Invalid scheduled run trigger");
      const task = await options.service.adoptScheduledRun({
        trigger: "cron",
        jobId: string(input.jobId, "jobId"),
        runId: string(input.runId, "runId"),
        sessionId: string(input.sessionId, "sessionId"),
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
      });
      json(response, 200, { adopted: !!task, ...(task ? { taskId: task.id } : {}) });
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/calls") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      json(
        response,
        200,
        calls.tool({
          agentId: string(input.agentId, "agentId"),
          sessionKey: string(input.sessionKey, "sessionKey"),
          runId: string(input.runId, "runId"),
          toolCallId: string(input.toolCallId, "toolCallId"),
          operation: string(input.operation, "operation"),
          ...(typeof input.reason === "string" ? { reason: input.reason } : {}),
          ...(typeof input.opening === "string" ? { opening: input.opening } : {}),
          ...(typeof input.title === "string" ? { title: input.title } : {}),
          ...(typeof input.farewell === "string" ? { farewell: input.farewell } : {}),
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/conversation-context") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      if (input.operation !== "list" && input.operation !== "read")
        throw new HttpFailure(400, "Invalid context operation");
      json(
        response,
        200,
        options.service.context.invoke({
          agentId: string(input.agentId, "agentId"),
          sessionKey: string(input.sessionKey, "sessionKey"),
          runId: string(input.runId, "runId"),
          operation: input.operation,
          ...(input.conversationId !== undefined
            ? { conversationId: string(input.conversationId, "conversationId") }
            : {}),
          ...(input.before !== undefined ? { before: string(input.before, "before") } : {}),
          ...(input.limit !== undefined ? { limit: input.limit as number } : {}),
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/files") {
      if (!options.nativeToolToken || !options.service.files)
        throw new HttpFailure(404, "Native files are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const artifact = await options.service.files.deliver({
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
        toolCallId: string(input.toolCallId, "toolCallId"),
        relativePath: string(input.relativePath, "relativePath"),
        ...(input.name !== undefined ? { name: string(input.name, "name") } : {}),
        ...(input.mediaType !== undefined
          ? { mediaType: string(input.mediaType, "mediaType") }
          : {}),
        ...(input.note !== undefined ? { note: string(input.note, "note") } : {}),
      });
      json(response, 200, {
        id: artifact.id,
        name: artifact.name,
        bytes: artifact.bytes,
        digest: artifact.digest,
      });
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/revise") {
      if (!options.nativeToolToken || !options.service.files)
        throw new HttpFailure(404, "Native documents are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const result = await options.service.files.revise({
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
        toolCallId: string(input.toolCallId, "toolCallId"),
        relativePath: string(input.relativePath, "relativePath"),
        anchor: string(input.anchor, "anchor"),
        replacement:
          typeof input.replacement === "string"
            ? input.replacement
            : string(input.replacement, "replacement"),
        ...(input.expectedDigest !== undefined
          ? { expectedDigest: string(input.expectedDigest, "expectedDigest") }
          : {}),
        ...(input.name !== undefined ? { name: string(input.name, "name") } : {}),
      });
      json(response, 200, {
        id: result.artifact.id,
        name: result.artifact.name,
        bytes: result.artifact.bytes,
        digest: result.artifact.digest,
        passage: {
          start: result.passage.start,
          end: result.passage.end,
          before: result.passage.before,
          after: result.passage.after,
          removed: result.passage.removed,
          inserted: result.passage.inserted,
        },
        source: result.source,
      });
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/private-report") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      json(
        response,
        200,
        options.service.reportPrivately({
          agentId: string(input.agentId, "agentId"),
          sessionKey: string(input.sessionKey, "sessionKey"),
          runId: string(input.runId, "runId"),
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/group-assignments") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      if (
        !Array.isArray(input.assignments) ||
        !input.assignments.every(
          (item) =>
            item &&
            typeof item === "object" &&
            typeof item.botId === "string" &&
            typeof item.message === "string",
        )
      ) {
        throw new HttpFailure(400, "Expected group assignments");
      }
      const receipt = await options.service.assignGroup({
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
        toolCallId: string(input.toolCallId, "toolCallId"),
        assignments: input.assignments as GroupAssignment[],
      });
      json(response, 202, {
        outcomes: receipt.outcomes.map((outcome) => ({
          botId: outcome.botId,
          taskId: outcome.task.id,
          status: outcome.task.status,
          accepted: outcome.accepted,
          ...(outcome.error ? { error: outcome.error } : {}),
        })),
      });
      return;
    }
    if (method === "POST" && url.pathname === "/api/kernel/peer-letters") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const receipt = await options.service.sendPeerLetter({
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
        toolCallId: string(input.toolCallId, "toolCallId"),
        to: string(input.to, "to"),
        type: (input.type === "handoff"
          ? "handoff"
          : input.type === "question"
            ? "question"
            : "") as "question" | "handoff",
        subject: string(input.subject, "subject"),
        body: string(input.body, "body"),
      });
      json(response, 202, receipt);
      return;
    }
    if (method === "GET" && url.pathname === "/api/peer-letters") {
      const roomId = url.searchParams.get("roomId") ?? undefined;
      const letters = store
        .list<PeerLetter>("peerLetters", -1)
        .filter((letter) => !roomId || letter.roomId === roomId)
        .sort((a, b) => a.createdAt - b.createdAt);
      json(response, 200, { letters });
      return;
    }
    if (method === "POST" && url.pathname.startsWith("/api/kernel/feedback-tickets/")) {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const authority = {
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
        toolCallId: typeof input.toolCallId === "string" ? input.toolCallId : "",
      };
      const action = url.pathname.slice("/api/kernel/feedback-tickets/".length);
      try {
        if (action === "letter") {
          const receipt = await feedbackTickets.sendLetter({
            ...authority,
            verdict: string(input.verdict, "verdict"),
            subject: typeof input.subject === "string" ? input.subject : "",
            body: typeof input.body === "string" ? input.body : "",
          });
          json(response, 200, receipt);
          return;
        }
        if (action === "write") {
          const receipt = await feedbackTickets.writeOwnFile({
            ...authority,
            path: string(input.path, "path"),
            content: typeof input.content === "string" ? input.content : "",
            ...(typeof input.expectedDigest === "string" || input.expectedDigest === null
              ? { expectedDigest: input.expectedDigest as string | null }
              : {}),
          });
          json(response, 200, receipt);
          return;
        }
        if (action === "finish") {
          const receipt = await feedbackTickets.finish({
            ...authority,
            text: typeof input.text === "string" ? input.text : "",
            ...(input.viz !== undefined ? { viz: input.viz } : {}),
          });
          json(response, 200, receipt);
          return;
        }
      } catch (error) {
        throw new HttpFailure(400, error instanceof Error ? error.message : String(error));
      }
      throw new HttpFailure(404, "Unknown feedback ticket action");
    }
    if (method === "POST" && url.pathname.startsWith("/api/kernel/upvotes/")) {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const authority = {
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
        toolCallId: typeof input.toolCallId === "string" ? input.toolCallId : "",
      };
      const action = url.pathname.slice("/api/kernel/upvotes/".length);
      try {
        if (action === "write") {
          const receipt = await upvotes.writeOwnFile({
            ...authority,
            path: string(input.path, "path"),
            content: typeof input.content === "string" ? input.content : "",
            ...(typeof input.expectedDigest === "string" || input.expectedDigest === null
              ? { expectedDigest: input.expectedDigest as string | null }
              : {}),
          });
          json(response, 200, receipt);
          return;
        }
        if (action === "finish") {
          const receipt = await upvotes.finish({
            ...authority,
            result: string(input.result, "result"),
            ...(typeof input.kind === "string" ? { kind: input.kind } : {}),
            summary: typeof input.summary === "string" ? input.summary : "",
            ...(typeof input.skillName === "string" ? { skillName: input.skillName } : {}),
          });
          json(response, 200, receipt);
          return;
        }
      } catch (error) {
        throw new HttpFailure(400, error instanceof Error ? error.message : String(error));
      }
      throw new HttpFailure(404, "Unknown upvote action");
    }
    if (method === "GET" && url.pathname === "/api/upvotes") {
      json(
        response,
        200,
        upvotes.listPage({
          q: url.searchParams.get("q") ?? undefined,
          cursor: url.searchParams.get("cursor") ?? undefined,
          limit: url.searchParams.get("limit")
            ? Number(url.searchParams.get("limit"))
            : undefined,
        }),
      );
      return;
    }
    const upvoteAction = /^\/api\/upvotes\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
    if (upvoteAction) {
      const recordId = decodeURIComponent(upvoteAction[1]!);
      const action = upvoteAction[2] ?? "";
      if (method === "GET" && !action) {
        json(response, 200, { record: upvotes.detail(recordId) });
        return;
      }
      if (method === "POST" && action === "withdraw") {
        json(response, 200, await upvotes.withdraw(recordId));
        return;
      }
      if (method === "POST" && action === "retry") {
        json(response, 200, { record: await upvotes.retry(recordId) });
        return;
      }
    }
    if (method === "GET" && url.pathname === "/api/feedback-tickets") {
      const status = url.searchParams.get("status");
      const q = url.searchParams.get("q");
      const cursor = url.searchParams.get("cursor");
      const limit = url.searchParams.get("limit");
      if (status || q !== null || cursor || limit) {
        json(
          response,
          200,
          feedbackTickets.listPage({
            ...(status === "active" || status === "closed" || status === "all"
              ? { status }
              : {}),
            ...(url.searchParams.get("botId")
              ? { botId: url.searchParams.get("botId") ?? undefined }
              : {}),
            ...(q !== null ? { q } : {}),
            ...(cursor ? { cursor } : {}),
            ...(limit ? { limit: Number(limit) } : {}),
          }),
        );
        return;
      }
      json(response, 200, feedbackTickets.ticketsWithLetters());
      return;
    }
    if (method === "POST" && url.pathname.startsWith("/api/kernel/design-reviews/")) {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const authority = {
        agentId: string(input.agentId, "agentId"),
        sessionKey: string(input.sessionKey, "sessionKey"),
        runId: string(input.runId, "runId"),
        toolCallId: typeof input.toolCallId === "string" ? input.toolCallId : "",
      };
      const action = url.pathname.slice("/api/kernel/design-reviews/".length);
      try {
        if (action === "submit") {
          const receipt = await designReviews.submitDesign({
            ...authority,
            title: string(input.title, "title"),
            plan: string(input.plan, "plan"),
            preview: string(input.preview, "preview"),
          });
          json(response, 200, receipt);
          return;
        }
        if (action === "letter") {
          const receipt = await designReviews.sendLetter({
            ...authority,
            verdict: string(input.verdict, "verdict"),
            subject: typeof input.subject === "string" ? input.subject : "",
            body: typeof input.body === "string" ? input.body : "",
            ...(typeof input.preview === "string" ? { preview: input.preview } : {}),
          });
          json(response, 200, receipt);
          return;
        }
      } catch (error) {
        throw new HttpFailure(400, error instanceof Error ? error.message : String(error));
      }
      throw new HttpFailure(404, "Unknown design review action");
    }
    if (method === "GET" && url.pathname === "/api/design-reviews") {
      json(response, 200, designReviews.reviewsWithLetters());
      return;
    }
    const designReviewAction = /^\/api\/design-reviews\/([^/]+)\/(resend|dismiss)$/.exec(
      url.pathname,
    );
    if (designReviewAction && method === "POST") {
      const ticketId = decodeURIComponent(designReviewAction[1]!);
      if (designReviewAction[2] === "resend") {
        json(response, 200, await designReviews.resend(ticketId));
        return;
      }
      json(response, 200, { ticket: designReviews.dismiss(ticketId) });
      return;
    }
    const feedbackTicketAction = /^\/api\/feedback-tickets\/([^/]+)(?:\/([^/]+))?$/.exec(
      url.pathname,
    );
    if (feedbackTicketAction) {
      const ticketId = decodeURIComponent(feedbackTicketAction[1]!);
      const action = feedbackTicketAction[2] ?? "";
      if (method === "GET" && !action) {
        json(response, 200, { ticket: feedbackTickets.detail(ticketId) });
        return;
      }
      if (method === "POST" && action === "resend") {
        json(response, 200, await feedbackTickets.resend(ticketId));
        return;
      }
      if (method === "POST" && action === "undo") {
        json(response, 200, { ticket: await feedbackTickets.undo(ticketId) });
        return;
      }
      if (method === "POST" && action === "dismiss") {
        json(response, 200, { ticket: feedbackTickets.dismiss(ticketId) });
        return;
      }
    }
    if (method === "POST" && url.pathname === "/api/kernel/background-tasks") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const agentId = string(input.agentId, "agentId");
      const sessionKey = string(input.sessionKey, "sessionKey");
      const runId = string(input.runId, "runId");
      const bot = store.list<Bot>("bots", -1).find((candidate) => candidate.agentId === agentId);
      const match =
        /^agent:(.+):livingbot:group:(.+)$/.exec(sessionKey) ??
        /^agent:(.+):explicit:livingbot-(.+)$/.exec(sessionKey);
      const current =
        match && match[1] === agentId
          ? store.get<Conversation>("conversations", match[2]!)
          : undefined;
      if (
        !bot ||
        !current?.botIds.includes(bot.id) ||
        store.engineSessionKey(current.id, bot.id, { allowArchived: true }) !== sessionKey
      )
        throw new HttpFailure(403, "No active native conversation authority");
      const operation = string(input.operation, "operation");
      const conversationId =
        typeof input.conversationId === "string" && input.conversationId
          ? input.conversationId
          : current.id;
      if (operation === "start") {
        if (current.backgroundTaskFor) throw new HttpFailure(400, "A background task cannot start another top-level background task");
        const task = await options.service.startBackgroundTask({
          botId: bot.id,
          originConversationId: current.id,
          submissionId: `background:${runId}:${string(input.toolCallId, "toolCallId")}`,
          title: string(input.title, "title").slice(0, 100),
          message: string(input.message, "message"),
        });
        json(response, 201, { task: options.service.backgroundTaskView(task) });
        return;
      }
      if (operation === "list") {
        const tasks = options.service.backgroundTasks(bot.id, conversationId);
        json(response, 200, {
          tasks: tasks.map((task) => options.service.backgroundTaskView(task)),
        });
        return;
      }
      if (operation === "cancel") {
        const taskId = string(input.taskId, "taskId");
        const task = store.get<Task>("tasks", taskId);
        // Only this Bot's first-class background tasks are reachable here.
        if (!task || task.botId !== bot.id || task.backgroundTask === undefined ||
          task.backgroundTask.originConversationId !== conversationId)
          throw new HttpFailure(404, "Unknown background task");
        const stopped = await options.service.cancel(taskId);
        json(response, 200, { task: options.service.backgroundTaskView(stopped) });
        return;
      }
      throw new HttpFailure(400, "Unsupported background task operation");
    }
    if (method === "POST" && url.pathname === "/api/kernel/ask-user") {
      if (!options.nativeToolToken) throw new HttpFailure(404, "Native tools are unavailable");
      authenticate(request, options.nativeToolToken);
      const input = await body(request);
      const agentId = string(input.agentId, "agentId");
      const sessionKey = string(input.sessionKey, "sessionKey");
      const bot = store.list<Bot>("bots", -1).find((candidate) => candidate.agentId === agentId);
      if (!bot) throw new HttpFailure(404, "Unknown Bot");
      // Only a voice call surfaces questions through the realtime front-end; a chat
      // turn already has ask_user. Refuse anything that is not this Bot's call session.
      const onCall =
        sessionKey.startsWith(`agent:${agentId}:qwen-audio-agent:`) ||
        sessionKey.startsWith(`agent:${agentId}:subagent:`);
      if (!onCall) throw new HttpFailure(403, "No active voice call authority");
      if (!options.qwenAudio || !options.qwenAudio.origin())
        throw new HttpFailure(409, "当前没有正在进行的语音通话");
      const operation =
        typeof input.operation === "string" && input.operation ? input.operation : "ask";
      if (operation === "cancel") {
        await options.qwenAudio.cancelAskUser(
          string(input.inputRequestId, "inputRequestId"),
          bot.id,
        );
        json(response, 200, { status: "cancelled" });
        return;
      }
      if (operation === "poll") {
        const state = await options.qwenAudio.askUserState(
          string(input.inputRequestId, "inputRequestId"),
          bot.id,
        );
        json(response, 200, {
          input_request_id: state.inputRequestId,
          task_id: state.taskId,
          status: state.status,
          ...(state.content ? { content: state.content } : {}),
        });
        return;
      }
      if (operation !== "ask") throw new HttpFailure(400, "Unsupported ask-user operation");
      const prompt = string(input.prompt, "prompt").trim();
      if (!prompt) throw new HttpFailure(400, "prompt is required");
      const mode = input.mode === "form" || input.mode === "url" ? input.mode : "text";
      const timeoutSeconds = Number(input.timeoutSeconds);
      const state = await options.qwenAudio.askUser(
        {
          prompt,
          mode,
          ...(input.schema && typeof input.schema === "object" && !Array.isArray(input.schema)
            ? { schema: input.schema as Record<string, unknown> }
            : {}),
          ...(typeof input.url === "string" && input.url ? { url: input.url } : {}),
          ...(Number.isFinite(timeoutSeconds) && timeoutSeconds > 0
            ? { timeoutSeconds: Math.min(timeoutSeconds, 600) }
            : {}),
        },
        bot.id,
      );
      json(response, 200, {
        input_request_id: state.inputRequestId,
        task_id: state.taskId,
        status: state.status,
      });
      return;
    }
    authenticate(request, options.token);
    if (method === "POST" && url.pathname.startsWith("/api/peer-letters/")) {
      const rest = url.pathname.slice("/api/peer-letters/".length);
      const slash = rest.indexOf("/");
      const letterId = decodeURIComponent(slash === -1 ? rest : rest.slice(0, slash));
      const action = slash === -1 ? "" : rest.slice(slash + 1);
      if (action === "cancel") {
        json(response, 200, { letter: await options.service.withdrawPeerLetter(letterId) });
        return;
      }
      if (action === "retry") {
        json(response, 202, { letter: await options.service.retryPeerLetter(letterId) });
        return;
      }
      throw new HttpFailure(404, "Unknown peer letter action");
    }
    if (url.pathname === "/api/file-fence/settings" && method === "GET") {
      json(response, 200, fileFence.settings());
      return;
    }
    if (url.pathname === "/api/file-fence/settings" && method === "POST") {
      const input = await body(request);
      json(
        response,
        200,
        fileFence.saveSettings({
          ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
          ...(typeof input.autoAddToWarehouse === "boolean"
            ? { autoAddToWarehouse: input.autoAddToWarehouse }
            : {}),
          ...(typeof input.askedAutoScan === "boolean"
            ? { askedAutoScan: input.askedAutoScan }
            : {}),
        }),
      );
      return;
    }
    if (url.pathname === "/api/file-fence/bots" && method === "POST") {
      const input = await body(request);
      const botId = string(input.botId, "botId");
      const enabled = input.enabled;
      if (enabled !== null && typeof enabled !== "boolean") {
        throw new HttpFailure(400, "enabled must be true, false or null");
      }
      json(response, 200, fileFence.setBotOverride(botId, enabled));
      return;
    }
    if (url.pathname === "/api/file-fence/groups" && method === "POST") {
      const input = await body(request);
      const spaceId = string(input.spaceId, "spaceId");
      const enabled = input.enabled;
      if (enabled !== null && typeof enabled !== "boolean") {
        throw new HttpFailure(400, "enabled must be true, false or null");
      }
      json(response, 200, fileFence.setGroupOverride(spaceId, enabled));
      return;
    }
    if (url.pathname === "/api/file-fence/pending" && method === "POST") {
      const input = await body(request);
      json(response, 200, {
        intent: fileFence.pending(typeof input.sessionKey === "string" ? input.sessionKey : ""),
      });
      return;
    }
    if (url.pathname === "/api/file-fence/warehouse" && method === "POST") {
      const input = await body(request);
      json(
        response,
        200,
        await fileFence.addToWarehouse({
          agentId: string(input.agentId, "agentId"),
          path: string(input.path, "path"),
        }),
      );
      return;
    }
    if (url.pathname === "/api/remote/tailscale/open" && method === "POST") {
      json(response, 200, await openTailscaleApp());
      return;
    }
    // ---- remote collaboration: host side (shared groups) -------------------
    if (url.pathname === "/api/shared-groups" && method === "GET") {
      const groups = options.remoteGroups;
      json(response, 200, {
        groups: groups
          ? groups.listGroups().map((group) => ({
              ...group,
              members: groups.listMembers(group.id),
              bots: groups.groupInfo(group).bots,
            }))
          : [],
        status: options.remoteStatus?.(),
      });
      return;
    }
    if (url.pathname === "/api/shared-groups" && method === "POST") {
      const groups = requireRemoteGroups();
      const input = await body(request);
      if (!Array.isArray(input.botIds) || input.botIds.some((id) => typeof id !== "string"))
        throw new HttpFailure(400, "请选择 Bot");
      const botIds = input.botIds as string[];
      const readFolders = Array.isArray(input.readFolders)
        ? input.readFolders.filter((entry): entry is string => typeof entry === "string")
        : [];
      const created = await groups.createGroup({
        title: string(input.title, "title"),
        botIds,
        readFolders,
        ...(typeof input.ownerDisplayName === "string"
          ? { ownerDisplayName: input.ownerDisplayName }
          : {}),
        ...(typeof input.conversationId === "string" && input.conversationId
          ? { conversationId: input.conversationId }
          : {}),
      });
      json(response, 201, {
        group: created.group,
        conversation: created.conversation,
        info: groups.groupInfo(created.group),
      });
      return;
    }
    const sharedGroupMatch = /^\/api\/shared-groups\/([^/]+)$/.exec(url.pathname);
    if (sharedGroupMatch) {
      const groups = requireRemoteGroups();
      const groupId = decodeURIComponent(sharedGroupMatch[1]!);
      if (method === "GET") {
        const group = groups.getGroup(groupId);
        json(response, 200, {
          group,
          info: groups.groupInfo(group),
          invites: groups.listInvites(groupId),
          renewalRequests: groups.listRenewalRequests(groupId),
          audit: groups.listAudit(groupId),
          files: store
            .find<SharedGroupFile>("sharedGroupFiles", "groupId", groupId)
            .map(({ path: _path, ...file }) => file),
          status: options.remoteStatus?.(),
        });
        return;
      }
      if (method === "PATCH") {
        const input = await body(request);
        const patch: {
          title?: string;
          botIds?: string[];
          readFolders?: string[];
        } = {};
        if (typeof input.title === "string") patch.title = input.title;
        if (Array.isArray(input.botIds))
          patch.botIds = input.botIds.filter((id): id is string => typeof id === "string");
        if (Array.isArray(input.readFolders))
          patch.readFolders = input.readFolders.filter(
            (entry): entry is string => typeof entry === "string",
          );
        const group = await groups.updateGroup(groupId, patch);
        json(response, 200, { group, info: groups.groupInfo(group) });
        return;
      }
      if (method === "DELETE") {
        json(response, 200, { group: await groups.disband(groupId) });
        return;
      }
    }
    const sharedInvites = /^\/api\/shared-groups\/([^/]+)\/invites$/.exec(url.pathname);
    if (sharedInvites) {
      const groups = requireRemoteGroups();
      const groupId = decodeURIComponent(sharedInvites[1]!);
      if (method === "GET") {
        json(response, 200, { invites: groups.listInvites(groupId) });
        return;
      }
      if (method === "POST") {
        const input = await body(request);
        const group = groups.getGroup(groupId);
        const origin = remoteOrigin();
        const { invite, code } = groups.createInvite(groupId, {
          createdBy: group.ownerMemberId,
          ...(typeof input.expiresInDays === "number"
            ? { expiresInDays: input.expiresInDays }
            : {}),
          ...(typeof input.expiresInHours === "number"
            ? { expiresInHours: input.expiresInHours }
            : {}),
        });
        const { codeHash: _codeHash, ...publicInvite } = invite;
        json(response, 201, {
          invite: publicInvite,
          code,
          address: origin,
          text: remoteInviteText(group.title, origin, code, invite.expiresAt),
        });
        return;
      }
    }
    const sharedInviteRevoke = /^\/api\/shared-groups\/([^/]+)\/invites\/([^/]+)\/revoke$/.exec(
      url.pathname,
    );
    if (sharedInviteRevoke && method === "POST") {
      const groups = requireRemoteGroups();
      groups.revokeInvite(
        decodeURIComponent(sharedInviteRevoke[1]!),
        decodeURIComponent(sharedInviteRevoke[2]!),
      );
      json(response, 200, { ok: true });
      return;
    }
    const sharedInviteRenew = /^\/api\/shared-groups\/([^/]+)\/invites\/([^/]+)\/renew$/.exec(
      url.pathname,
    );
    if (sharedInviteRenew && method === "POST") {
      const groups = requireRemoteGroups();
      const input = await body(request);
      const groupId = decodeURIComponent(sharedInviteRenew[1]!);
      const { invite, clearedRequests } = groups.renewInvite(
        groupId,
        decodeURIComponent(sharedInviteRenew[2]!),
        { days: typeof input.days === "number" ? input.days : 0 },
      );
      const { codeHash: _codeHash, ...publicInvite } = invite;
      json(response, 200, {
        invite: publicInvite,
        clearedRequests,
        invites: groups.listInvites(groupId),
      });
      return;
    }
    const sharedRenewalDismiss =
      /^\/api\/shared-groups\/([^/]+)\/renewal-requests\/([^/]+)\/dismiss$/.exec(url.pathname);
    if (sharedRenewalDismiss && method === "POST") {
      const groups = requireRemoteGroups();
      groups.dismissRenewal(
        decodeURIComponent(sharedRenewalDismiss[1]!),
        decodeURIComponent(sharedRenewalDismiss[2]!),
      );
      json(response, 200, { ok: true });
      return;
    }
    const sharedClear = /^\/api\/shared-groups\/([^/]+)\/messages\/clear$/.exec(url.pathname);
    if (sharedClear && method === "POST") {
      const groups = requireRemoteGroups();
      const { removed } = await groups.clearMessages(decodeURIComponent(sharedClear[1]!));
      json(response, 200, { removed });
      return;
    }
    const sharedMember = /^\/api\/shared-groups\/([^/]+)\/members\/([^/]+)$/.exec(url.pathname);
    if (sharedMember && method === "DELETE") {
      const groups = requireRemoteGroups();
      const member = groups.removeMember(
        decodeURIComponent(sharedMember[1]!),
        decodeURIComponent(sharedMember[2]!),
      );
      json(response, 200, { member });
      return;
    }
    const sharedAudit = /^\/api\/shared-groups\/([^/]+)\/audit$/.exec(url.pathname);
    if (sharedAudit && method === "GET") {
      const groups = requireRemoteGroups();
      const limit = Number(url.searchParams.get("limit") ?? "200");
      json(response, 200, {
        audit: groups.listAudit(
          decodeURIComponent(sharedAudit[1]!),
          Number.isFinite(limit) ? Math.max(1, Math.min(1000, Math.trunc(limit))) : 200,
        ),
      });
      return;
    }
    const sharedFile = /^\/api\/shared-groups\/([^/]+)\/files\/([^/]+)$/.exec(url.pathname);
    if (sharedFile && method === "GET") {
      const groups = requireRemoteGroups();
      const { file, bytes } = await groups.readGroupFile(
        decodeURIComponent(sharedFile[1]!),
        decodeURIComponent(sharedFile[2]!),
      );
      response.writeHead(200, {
        "content-type": file.mediaType || "application/octet-stream",
        "content-length": bytes.byteLength,
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replaceAll("'", "%27")}`,
        "content-security-policy": "default-src 'none'; sandbox",
      });
      response.end(bytes);
      return;
    }
    // ---- remote collaboration: member side (joined groups) -----------------
    if (url.pathname === "/api/remote-groups" && method === "GET") {
      requireRemoteClient();
      json(response, 200, remoteSummary());
      return;
    }
    if (url.pathname === "/api/remote-groups/join" && method === "POST") {
      const client = requireRemoteClient();
      const input = await body(request);
      const joined = await client.join({
        address: string(input.address, "address"),
        code: typeof input.code === "string" ? input.code : "",
        displayName: typeof input.displayName === "string" ? input.displayName : "",
      });
      await client.syncGroup(joined.id).catch(() => undefined);
      json(response, 201, {
        group: publicRemoteGroup(client.get(joined.id)),
        messages: client.messages(joined.id),
        status: options.remoteStatus?.(),
      });
      return;
    }
    if (url.pathname === "/api/remote-groups/renewal-request" && method === "POST") {
      const client = requireRemoteClient();
      const input = await body(request);
      const result = await client.requestRenewal({
        address: string(input.address, "address"),
        code: typeof input.code === "string" ? input.code : "",
        displayName: typeof input.displayName === "string" ? input.displayName : "",
      });
      json(response, 200, result);
      return;
    }
    const remoteGroupMatch = /^\/api\/remote-groups\/([^/]+)$/.exec(url.pathname);
    if (remoteGroupMatch) {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteGroupMatch[1]!);
      if (method === "GET") {
        const record = client.get(id);
        json(response, 200, {
          group: publicRemoteGroup(record),
          messages: client.messages(id),
          outbox: client.outbox(id),
          status: options.remoteStatus?.(),
        });
        return;
      }
      if (method === "DELETE") {
        client.get(id);
        client.forget(id);
        json(response, 200, { ok: true });
        return;
      }
    }
    const remoteMessages = /^\/api\/remote-groups\/([^/]+)\/messages$/.exec(url.pathname);
    if (remoteMessages) {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteMessages[1]!);
      if (method === "GET") {
        client.get(id);
        json(response, 200, { messages: client.messages(id) });
        return;
      }
      if (method === "POST") {
        const input = await body(request);
        const record = client.send(id, {
          text: string(input.text, "text"),
          ...(typeof input.clientMsgId === "string" && input.clientMsgId
            ? { clientMsgId: input.clientMsgId }
            : {}),
        });
        await client.syncGroup(id).catch(() => undefined);
        json(response, 201, {
          message: record,
          messages: client.messages(id),
          group: publicRemoteGroup(client.get(id)),
        });
        return;
      }
    }
    const remoteLeave = /^\/api\/remote-groups\/([^/]+)\/leave$/.exec(url.pathname);
    if (remoteLeave && method === "POST") {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteLeave[1]!);
      await client.leave(id);
      json(response, 200, { ok: true, group: publicRemoteGroup(client.get(id)) });
      return;
    }
    const remoteRename = /^\/api\/remote-groups\/([^/]+)\/rename$/.exec(url.pathname);
    if (remoteRename && method === "POST") {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteRename[1]!);
      const input = await body(request);
      await client.rename(id, string(input.displayName, "displayName"));
      json(response, 200, { ok: true, group: publicRemoteGroup(client.get(id)) });
      return;
    }
    const remoteInvite = /^\/api\/remote-groups\/([^/]+)\/invite$/.exec(url.pathname);
    if (remoteInvite && method === "POST") {
      const client = requireRemoteClient();
      const input = await body(request);
      const expiresInDays = typeof input.expiresInDays === "number" ? input.expiresInDays : 0;
      const invite = await client.createInvite(decodeURIComponent(remoteInvite[1]!), expiresInDays);
      json(response, 201, { invite });
      return;
    }
    const remoteSync = /^\/api\/remote-groups\/([^/]+)\/sync$/.exec(url.pathname);
    if (remoteSync && method === "POST") {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteSync[1]!);
      await client.syncGroup(id).catch(() => undefined);
      json(response, 200, {
        group: publicRemoteGroup(client.get(id)),
        messages: client.messages(id),
      });
      return;
    }
    const remoteOlder = /^\/api\/remote-groups\/([^/]+)\/older$/.exec(url.pathname);
    if (remoteOlder && method === "POST") {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteOlder[1]!);
      const page = await client.loadOlder(id);
      json(response, 200, {
        messages: client.messages(id),
        hasOlder: page.hasOlder,
        group: publicRemoteGroup(client.get(id)),
      });
      return;
    }
    const remoteOutboxRetry = /^\/api\/remote-groups\/([^/]+)\/outbox\/([^/]+)\/retry$/.exec(
      url.pathname,
    );
    if (remoteOutboxRetry && method === "POST") {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteOutboxRetry[1]!);
      await client.retryOutbox(id, decodeURIComponent(remoteOutboxRetry[2]!));
      json(response, 200, {
        group: publicRemoteGroup(client.get(id)),
        messages: client.messages(id),
      });
      return;
    }
    const remoteOutboxItem = /^\/api\/remote-groups\/([^/]+)\/outbox\/([^/]+)$/.exec(url.pathname);
    if (remoteOutboxItem && method === "DELETE") {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteOutboxItem[1]!);
      client.deleteOutbox(id, decodeURIComponent(remoteOutboxItem[2]!));
      json(response, 200, {
        group: publicRemoteGroup(client.get(id)),
        messages: client.messages(id),
      });
      return;
    }
    const remoteRead = /^\/api\/remote-groups\/([^/]+)\/read$/.exec(url.pathname);
    if (remoteRead && method === "POST") {
      const client = requireRemoteClient();
      const id = decodeURIComponent(remoteRead[1]!);
      const input = await body(request);
      const seq = typeof input.seq === "number" && Number.isFinite(input.seq) ? input.seq : 0;
      json(response, 200, { group: publicRemoteGroup(client.markRead(id, seq)) });
      return;
    }
    const remoteDownload = /^\/api\/remote-groups\/([^/]+)\/download$/.exec(url.pathname);
    if (remoteDownload && method === "POST") {
      const client = requireRemoteClient();
      const input = await body(request);
      const downloaded = await client.downloadFile(
        decodeURIComponent(remoteDownload[1]!),
        string(input.fileId, "fileId"),
      );
      json(response, 200, downloaded);
      return;
    }
    const remoteFile = /^\/api\/remote-groups\/([^/]+)\/files\/([^/]+)$/.exec(url.pathname);
    if (remoteFile && method === "GET") {
      const client = requireRemoteClient();
      const downloaded = await client.downloadFile(
        decodeURIComponent(remoteFile[1]!),
        decodeURIComponent(remoteFile[2]!),
      );
      const bytes = await readFile(downloaded.path);
      const mediaType = downloaded.mediaType.split(";")[0] || "application/octet-stream";
      response.writeHead(200, {
        "content-type": mediaType,
        "content-length": bytes.byteLength,
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(downloaded.name).replaceAll("'", "%27")}`,
        "content-security-policy": "default-src 'none'; sandbox",
      });
      response.end(bytes);
      return;
    }
    // Which Bot the desktop window is looking at right now, so a local companion task
    // lands in the same Bot's home conversation without asking again.
    if (url.pathname === "/api/desktop/active-bot" && (method === "GET" || method === "POST")) {
      if (method === "POST") {
        const input = await body(request);
        const botId = string(input.botId, "botId");
        if (!store.get<Bot>("bots", botId)) throw new HttpFailure(404, "Unknown bot");
        store.put("settings", { id: "desktop-active-bot", botId, updatedAt: Date.now() });
        json(response, 200, { botId });
        return;
      }
      const saved = store.get<{ id: string; botId?: string }>("settings", "desktop-active-bot");
      const bot = saved?.botId ? store.get<Bot>("bots", saved.botId) : undefined;
      json(response, 200, { botId: bot?.id ?? null, bot: bot ?? null });
      return;
    }
    // The sidebar's MiniSkydive button is the way in: one click starts a conversation, a
    // right-click menu places the caption or opens its settings.
    if (method === "GET" && url.pathname === "/api/skydive/status") {
      const [app, snapshot] = await Promise.all([skydiveAppPath(), skydiveUiSnapshot()]);
      json(response, 200, {
        available: Boolean(app),
        running: snapshot !== null,
        state: snapshot?.state ?? "off",
        activity: snapshot?.activity ?? "idle",
      });
      return;
    }
    if (
      method === "POST" &&
      (url.pathname === "/api/skydive/wake" || url.pathname === "/api/skydive/open")
    ) {
      // Apply the model settings before the app comes up so its brain starts with them.
      await skydiveModel.sync().catch(() => undefined);
      const running = (await skydiveUiState()) !== null;
      if (!running) {
        try {
          await openSkydive();
        } catch {
          throw new HttpFailure(503, "MiniSkydive 没有安装在这台 Mac 上");
        }
      }
      if (url.pathname === "/api/skydive/wake") await sendSkydiveControl("wake");
      json(response, 200, { ok: true });
      return;
    }
    if (method === "POST" && url.pathname === "/api/skydive/control") {
      const input = await body(request);
      const action = typeof input.action === "string" ? input.action : "";
      const allowed: SkydiveControlAction[] = ["wake", "stop", "place-captions", "open-settings"];
      if (!allowed.includes(action as SkydiveControlAction)) {
        throw new HttpFailure(400, "Unknown action");
      }
      if ((await skydiveUiState()) === null && action !== "stop") {
        try {
          await openSkydive();
        } catch {
          throw new HttpFailure(503, "MiniSkydive 没有安装在这台 Mac 上");
        }
      }
      await sendSkydiveControl(action as SkydiveControlAction);
      json(response, 200, { ok: true });
      return;
    }
    if (method === "POST" && url.pathname === "/api/skydive/model-settings/probe") {
      json(response, 200, await skydiveModel.probeModels(await body(request)));
      return;
    }
    if (url.pathname === "/api/skydive/model-settings" && (method === "GET" || method === "POST")) {
      if (method === "GET") {
        json(response, 200, await skydiveModel.view());
        return;
      }
      const input = await body(request);
      json(response, 200, await skydiveModel.update(input));
      return;
    }
    // MiniSkydive's own settings (speech recognition, voice wake, general behaviour, control
    // target) are duplicated in LivingBot's global settings; both entry points share one store.
    if (method === "GET" && url.pathname === "/api/skydive/settings") {
      json(response, 200, await skydiveSettings.view({ scanAdb: url.searchParams.has("scan") }));
      return;
    }
    if (method === "POST" && url.pathname === "/api/skydive/settings") {
      json(response, 200, await skydiveSettings.update(await body(request)));
      return;
    }
    if (method === "POST" && url.pathname === "/api/skydive/settings/probe-asr") {
      json(response, 200, await skydiveSettings.probeAsrModels(await body(request)));
      return;
    }
    // MiniSkydive's computer-use work runs in its own Python process, so its Accessibility
    // and Screen Recording grants are separate from LivingBot's own.
    if (method === "GET" && url.pathname === "/api/skydive/permissions") {
      json(response, 200, await skydivePermissions.read(url.searchParams.has("fresh")));
      return;
    }
    if (method === "POST" && url.pathname === "/api/skydive/permissions/request") {
      const input = await body(request);
      const kind =
        input.kind === "accessibility" || input.kind === "screenRecording" ? input.kind : null;
      if (!kind) throw new HttpFailure(400, "Unknown permission");
      json(response, 200, await skydivePermissions.request(kind));
      return;
    }
    if (method === "POST" && url.pathname === "/api/skydive/permissions/open") {
      const input = await body(request);
      const kind =
        input.kind === "accessibility" ||
        input.kind === "screenRecording" ||
        input.kind === "microphone"
          ? input.kind
          : null;
      if (!kind) throw new HttpFailure(400, "Unknown permission");
      json(response, 200, await skydivePermissions.openSettings(kind));
      return;
    }
    if (method === "POST" && url.pathname === "/api/file-batches") {
      const input = await body(request);
      if (
        !Array.isArray(input.attachmentIds) ||
        !input.attachmentIds.every((id) => typeof id === "string")
      ) {
        throw new HttpFailure(400, "Select attachments");
      }
      json(
        response,
        202,
        await options.service.submitFileBatch({
          id: string(input.id, "id"),
          botId: string(input.botId, "botId"),
          conversationId: string(input.conversationId, "conversationId"),
          instruction: string(input.instruction, "instruction"),
          attachmentIds: input.attachmentIds as string[],
        }),
      );
      return;
    }
    const retryBatch = /^\/api\/file-batches\/([^/]+)\/retry$/.exec(url.pathname);
    if (method === "POST" && retryBatch) {
      const input = await body(request);
      json(
        response,
        202,
        await options.service.retryFileBatch(
          decodeURIComponent(retryBatch[1]),
          string(input.retryId, "retryId"),
        ),
      );
      return;
    }
    if (url.pathname === "/api/context-shares") {
      if (method === "GET") {
        const source = string(url.searchParams.get("sourceConversationId"), "sourceConversationId");
        if (!options.service.store.get("conversations", source))
          throw new HttpFailure(404, "Unknown conversation");
        json(response, 200, {
          shares: options.service.store
            .list<ContextShare>("contextShares")
            .filter((share) => share.sourceConversationId === source && !share.revokedAt),
        });
        return;
      }
      if (method === "POST") {
        const input = await body(request);
        if (
          !Array.isArray(input.messageIds) ||
          !input.messageIds.every((id) => typeof id === "string")
        ) {
          throw new HttpFailure(400, "Select messages to share");
        }
        const destination = options.service.store.get<Conversation>(
          "conversations",
          string(input.destinationConversationId, "destinationConversationId"),
        );
        if (destination?.kind !== "group") throw new HttpFailure(400, "Select a group");
        json(
          response,
          201,
          options.service.context.share({
            id: string(input.id, "id"),
            sourceConversationId: string(input.sourceConversationId, "sourceConversationId"),
            destinationConversationId: destination.id,
            messageIds: input.messageIds as string[],
          }),
        );
        return;
      }
    }
    const revokeShare = /^\/api\/context-shares\/([^/]+)\/revoke$/.exec(url.pathname);
    if (method === "POST" && revokeShare) {
      json(response, 200, options.service.context.revoke(decodeURIComponent(revokeShare[1])));
      return;
    }
    if (url.pathname === "/api/routines" && (method === "GET" || method === "POST")) {
      if (!options.service.routines) throw new HttpFailure(503, "Scheduling is unavailable");
      if (method === "GET") {
        // Native schedules can only be discovered from a running kernel; while it boots
        // the list still answers from the saved local rows instead of failing the shell.
        if (options.service.kernel.phase === "ready")
          await options.service.routines.discover().catch(() => undefined);
        json(response, 200, { routines: options.service.routines.list() });
        return;
      }
      const input = await body(request);
      const originConversationId = string(input.conversationId, "conversationId");
      const executionConversationId = typeof input.executionConversationId === "string" ? input.executionConversationId : undefined;
      if (executionConversationId) {
        const execution = store.get<Conversation>("conversations", executionConversationId);
        const origin = store.get<Conversation>("conversations", originConversationId);
        if (!execution?.backgroundTaskFor || execution.backgroundTaskFor.originConversationId !== originConversationId ||
          !origin?.botIds.includes(string(input.botId, "botId")) || !execution.botIds.includes(string(input.botId, "botId")))
          throw new HttpFailure(400, "Invalid background execution session");
      }
      json(
        response,
        201,
        await options.service.routines.create({
          id: string(input.id, "id"),
          botId: string(input.botId, "botId"),
          conversationId: string(input.conversationId, "conversationId"),
          ...(typeof input.executionConversationId === "string" ? { executionConversationId: input.executionConversationId } : {}),
          name: string(input.name, "name"),
          message: string(input.message, "message"),
          schedule: routineSchedule(input.schedule),
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/routines/bulk-access") {
      if (!options.service.routines) throw new HttpFailure(503, "Scheduling is unavailable");
      const input = await body(request);
      if (typeof input.enabled !== "boolean") throw new HttpFailure(400, "Expected enabled state");
      const enabled = input.enabled;
      const requested = Array.isArray(input.ids)
        ? input.ids.filter((value): value is string => typeof value === "string")
        : [];
      const managedAudit = systemSettings.read().routineId;
      const routines = options.service.routines;
      const changed: string[] = [];
      const skipped: Array<{ id: string; reason: string }> = [];
      const failed: Array<{ id: string; reason: string }> = [];
      const applyOne = async (id: string) => {
        if (id === "idle-review") {
          idleReview.save({ enabled });
          changed.push(id);
          return;
        }
        if (id === managedAudit) {
          skipped.push({ id, reason: "审计指令不可修改" });
          return;
        }
        let routine: ReturnType<typeof routines.get>;
        try {
          routine = routines.get(id);
        } catch {
          skipped.push({ id, reason: "找不到这个定时任务" });
          return;
        }
        if (routine.state !== "ready" || !routine.nativeId || !routine.revision) {
          skipped.push({ id, reason: "这个定时任务还没准备好" });
          return;
        }
        try {
          await routines.refresh(id);
          const latest = routines.get(id);
          if (!latest.revision) {
            skipped.push({ id, reason: "这个定时任务还没准备好" });
            return;
          }
          await routines.setEnabled(id, enabled, latest.revision);
          changed.push(id);
        } catch (cause) {
          failed.push({ id, reason: cause instanceof Error ? cause.message : String(cause) });
        }
      };
      // Bounded fan-out: a full list can hold dozens of routines and each toggle is a gateway round trip.
      for (let offset = 0; offset < requested.length; offset += 4) {
        await Promise.all(requested.slice(offset, offset + 4).map((id) => applyOne(id)));
      }
      json(response, 200, { changed, skipped, failed });
      return;
    }
    const routine = /^\/api\/routines\/([^/]+)\/(access|history|refresh|update|run|remove)$/.exec(
      url.pathname,
    );
    if (routine) {
      if (!options.service.routines) throw new HttpFailure(503, "Scheduling is unavailable");
      const managedAudit = systemSettings.read().routineId;
      if (
        method === "POST" &&
        decodeURIComponent(routine[1]!) === managedAudit &&
        ["access", "update", "remove"].includes(routine[2]!)
      ) {
        throw new HttpFailure(400, "请在对应高级设置中调整审计；审计指令不可修改");
      }
      const id = decodeURIComponent(routine[1]);
      if (method === "POST" && routine[2] === "update") {
        const input = await body(request);
        json(
          response,
          200,
          await options.service.routines.update(id, string(input.revision, "revision"), {
            name: string(input.name, "name"),
            message: string(input.message, "message"),
            schedule: routineSchedule(input.schedule),
            ...(typeof input.runInBackground === "boolean" ? { runInBackground: input.runInBackground } : {}),
          }),
        );
        return;
      }
      if (method === "GET" && routine[2] === "history") {
        const store = options.service.store;
        const tasks = store.list<Task>("tasks", -1);
        const entries = options.service.routines.receipts(id).map((entry) => {
          // cron.run's request id differs from the agent run id. Reuse the
          // scheduled task's exact native occurrence binding to locate its reply.
          const owners = tasks.filter(
            (task) =>
              task.routine?.id === entry.routineId &&
              task.routine.jobId === entry.jobId &&
              task.botId === entry.botId &&
              task.reportConversationId === entry.conversationId &&
              (task.routine.runId === entry.runId ||
                (entry.startedAt !== undefined &&
                  task.routine.occurrenceId ===
                    routineExecutionId(entry.jobId, entry.startedAt))) &&
              (entry.sessionId === undefined || task.routine.sessionId === entry.sessionId),
          );
          const task = owners.length === 1 ? owners[0] : undefined;
          const message =
            task && entry.status === "ok" && entry.completion === "succeeded"
              ? store
                  .messages(entry.conversationId)
                  .find(
                    (message) =>
                      message.taskId === task.id &&
                      message.runId === task.routine!.runId &&
                      message.botId === entry.botId &&
                      message.role === "assistant" &&
                      message.final,
                  )
              : undefined;
          return { ...entry, messageId: message?.id ?? null };
        });
        json(response, 200, { entries });
        return;
      }
      if (method === "POST" && routine[2] === "refresh") {
        await options.service.routines.refresh(id);
        json(response, 200, options.service.routines.get(id));
        return;
      }
      if (method === "POST" && routine[2] === "access") {
        const input = await body(request);
        if (typeof input.enabled !== "boolean")
          throw new HttpFailure(400, "Expected enabled state");
        json(
          response,
          200,
          await options.service.routines.setEnabled(
            id,
            input.enabled,
            string(input.revision, "revision"),
          ),
        );
        return;
      }
      if (method === "POST" && routine[2] === "run") {
        const input = await body(request);
        json(
          response,
          200,
          await options.service.routines.testRun(id, string(input.revision, "revision")),
        );
        return;
      }
      if (method === "POST" && routine[2] === "remove") {
        const input = await body(request);
        json(
          response,
          200,
          await options.service.routines.remove(id, string(input.revision, "revision")),
        );
        return;
      }
    }
    if (method === "POST" && url.pathname === "/api/marketplace/preview") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      json(
        response,
        201,
        await options.marketplace.preview({
          repository: string(input.repository, "repository"),
          ...(input.ref !== undefined ? { ref: string(input.ref, "ref") } : {}),
          ...(input.path !== undefined ? { path: string(input.path, "path") } : {}),
        }),
      );
      return;
    }
    const packagePreview = /^\/api\/marketplace\/previews\/([^/]+)$/.exec(url.pathname);
    if (method === "GET" && packagePreview) {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      json(response, 200, options.marketplace.get(packagePreview[1]));
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/export") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      json(response, 200, options.marketplace.export(await body(request)));
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/share/files") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      json(response, 200, await options.marketplace.shareableMethods(string(input.botId, "botId")));
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/share/preview") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      if (!Array.isArray(input.paths) || input.paths.some((path) => typeof path !== "string")) {
        throw new HttpFailure(400, "Select method files");
      }
      json(
        response,
        201,
        await options.marketplace.prepareShare({
          botId: string(input.botId, "botId"),
          metadata: input.metadata,
          paths: input.paths as string[],
          ...(input.identity !== undefined ? { identity: string(input.identity, "identity") } : {}),
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/share/export") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      json(
        response,
        200,
        options.marketplace.exportShare(string(input.id, "id"), string(input.digest, "digest")),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/share/upload") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      json(
        response,
        200,
        options.marketplace.prepareUpload({
          id: string(input.id, "id"),
          digest: string(input.digest, "digest"),
          repository: string(input.repository, "repository"),
          ref: string(input.ref, "ref"),
        }),
      );
      return;
    }
    const packageShare = /^\/api\/marketplace\/shares\/([^/]+)$/.exec(url.pathname);
    if (method === "GET" && packageShare) {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      json(response, 200, options.marketplace.share(packageShare[1]));
      return;
    }
    if (method === "GET" && url.pathname === "/api/marketplace/catalogs") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      json(response, 200, options.marketplace.catalogs());
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/catalog/preview") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      json(
        response,
        201,
        await options.marketplace.readCatalog({
          repository: string(input.repository, "repository"),
          ...(input.ref !== undefined ? { ref: string(input.ref, "ref") } : {}),
          ...(input.path !== undefined ? { path: string(input.path, "path") } : {}),
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/catalog/entry") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      json(
        response,
        201,
        await options.marketplace.previewCatalogEntry(
          string(input.catalogId, "catalogId"),
          string(input.entryId, "entryId"),
        ),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/catalog/submission") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      json(
        response,
        201,
        options.marketplace.prepareSubmission({
          catalogId: string(input.catalogId, "catalogId"),
          previewId: string(input.previewId, "previewId"),
          digest: string(input.digest, "digest"),
          tags: input.tags,
        }),
      );
      return;
    }
    if (method === "GET" && url.pathname === "/api/marketplace/submissions") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      json(response, 200, options.marketplace.submissions());
      return;
    }
    if (method === "GET" && url.pathname === "/api/marketplace/installations") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      json(response, 200, options.marketplace.installations());
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/access") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      if (typeof input.enabled !== "boolean")
        throw new HttpFailure(400, "Expected package access state");
      json(
        response,
        200,
        await options.marketplace.setEnabled(string(input.id, "id"), input.enabled),
      );
      return;
    }
    if (method === "GET" && url.pathname === "/api/marketplace/updates") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      json(response, 200, options.marketplace.updates());
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/update") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      if (typeof input.replaceIdentity !== "boolean")
        throw new HttpFailure(400, "Choose whether to update public identity");
      json(
        response,
        200,
        await options.marketplace.update({
          id: string(input.id, "id"),
          expectedDigest: string(input.expectedDigest, "expectedDigest"),
          previewId: string(input.previewId, "previewId"),
          digest: string(input.digest, "digest"),
          replaceIdentity: input.replaceIdentity,
        }),
      );
      return;
    }
    if (method === "POST" && url.pathname === "/api/marketplace/install") {
      if (!options.marketplace) throw new HttpFailure(503, "Marketplace is unavailable");
      const input = await body(request);
      json(
        response,
        200,
        await options.marketplace.install({
          previewId: string(input.previewId, "previewId"),
          digest: string(input.digest, "digest"),
          ...(input.botId !== undefined ? { botId: string(input.botId, "botId") } : {}),
        }),
      );
      return;
    }
    const notification = /^\/api\/notifications\/([^/]+)\/read$/.exec(url.pathname);
    // A desktop notification is clicked long after it fired, so its row is fetched by id
    // rather than searched for in the live snapshot's recent page.
    const notificationLookup = /^\/api\/notifications\/([^/]+)$/.exec(url.pathname);
    const voiceOperation = /^\/api\/voice\/rpc\/([a-zA-Z]+)$/.exec(url.pathname);
    const callOperation = /^\/api\/calls\/(endCall|answerCall|declineCall)$/.exec(url.pathname);
    if (method === "POST" && callOperation) {
      json(response, 200, await calls.rpc(callOperation[1], await body(request)));
      return;
    }
    if (method === "POST" && voiceOperation) {
      json(response, 200, await voice.rpc(voiceOperation[1], await body(request)));
      return;
    }
    if (method === "GET" && url.pathname === "/api/voice/qwen-audio/status") {
      json(response, 200, {
        active: Boolean(options.qwenAudio && options.qwenAudio.activeCalls() > 0),
      });
      return;
    }
    // Real-time voice call: boot the qwen-audio-agent Gateway for this Bot and
    // hand back the same-origin page to open the call in.
    if (method === "POST" && url.pathname === "/api/voice/qwen-audio/start") {
      if (!options.qwenAudio) throw new HttpFailure(503, "实时语音服务尚未配置");
      const input = await body(request);
      const botId = string(input.botId, "botId");
      await options.qwenAudio.ensure(botId);
      const ticket = options.qwenAudio.issueTicket();
      json(response, 200, {
        path: `${options.qwenAudio.mountPath}/?ticket=${encodeURIComponent(ticket)}`,
      });
      return;
    }
    // Live view of the voice-call background tasks for this Bot: what the
    // call card polls while it is on the line and right after hanging up.
    if (method === "GET" && url.pathname === "/api/voice/tasks") {
      const botId = url.searchParams.get("botId") ?? "";
      if (!botId) throw new HttpFailure(400, "botId is required");
      if (options.voiceTasks) await options.voiceTasks.sync().catch(() => undefined);
      json(response, 200, {
        tasks: (options.voiceTasks?.list() ?? []).filter((task) => task.botId === botId),
      });
      return;
    }
    // Stop a voice-call task from its chat card (the card has no call connection any more).
    const cancelTask = /^\/api\/voice\/tasks\/([^/]+)\/cancel$/.exec(url.pathname);
    if (method === "POST" && cancelTask) {
      if (!options.voiceTasks) throw new HttpFailure(503, "语音任务服务不可用");
      const result = await options.voiceTasks.cancelTask(decodeURIComponent(cancelTask[1]!));
      json(response, result.ok ? 200 : 409, result);
      return;
    }
    // Run a failed task again from its card.
    const retryTask = /^\/api\/voice\/tasks\/([^/]+)\/retry$/.exec(url.pathname);
    if (method === "POST" && retryTask) {
      if (!options.voiceTasks?.retryTask) throw new HttpFailure(503, "任务服务不可用");
      const result = await options.voiceTasks.retryTask(decodeURIComponent(retryTask[1]!));
      json(response, result.ok ? 200 : 409, result);
      return;
    }
    // Add a requirement to a running task, or answer a question it asked.
    const updateTask = /^\/api\/voice\/tasks\/([^/]+)\/update$/.exec(url.pathname);
    if (method === "POST" && updateTask) {
      if (!options.voiceTasks) throw new HttpFailure(503, "语音任务服务不可用");
      const input = await body(request);
      const instruction = string(input.instruction, "instruction").trim();
      if (!instruction) throw new HttpFailure(400, "instruction is required");
      const sessionId = string(input.sessionId, "sessionId");
      const result = await options.voiceTasks.updateTask(
        decodeURIComponent(updateTask[1]!),
        instruction,
        sessionId,
      );
      json(response, result.ok ? 200 : 502, result);
      return;
    }
    // Answer a pending permission request or input question shown on the task card.
    const respondTask = /^\/api\/voice\/tasks\/([^/]+)\/respond$/.exec(url.pathname);
    if (method === "POST" && respondTask) {
      if (!options.voiceTasks) throw new HttpFailure(503, "语音任务服务不可用");
      const input = await body(request);
      const kind = input.kind === "input" ? "input" : "permission";
      const decision = string(input.decision, "decision");
      const sessionId = string(input.sessionId, "sessionId");
      const text = typeof input.text === "string" ? input.text : undefined;
      const requestId = string(
        kind === "permission" ? (input.permissionId ?? "") : (input.inputId ?? ""),
        "requestId",
      );
      const result = await options.voiceTasks.respond(
        kind,
        decodeURIComponent(respondTask[1]!),
        requestId,
        decision,
        sessionId,
        text,
      );
      json(response, result.ok ? 200 : 502, result);
      return;
    }
    if (method === "POST" && url.pathname === "/api/voice/speak-stream") {
      json(response, 409, { error: "Use complete audio clips" });
      return;
    }
    if (method === "POST" && url.pathname === "/api/voice/speak") {
      const clip = await voice.synthesize({
        ...(await body(request)),
        spaceId: request.headers["x-livingbot-space-id"] ?? "local",
      });
      response.writeHead(200, {
        "content-type": clip.mimeType,
        "content-length": clip.bytes.length,
      });
      response.end(Buffer.from(clip.bytes));
      return;
    }
    if (method === "POST" && url.pathname === "/api/voice/transcribe") {
      json(
        response,
        200,
        await voice.transcribe({
          ...(await body(request, 12 * 1024 * 1024)),
          spaceId: request.headers["x-livingbot-space-id"] ?? "local",
        }),
      );
      return;
    }
    // Streaming dictation: the page posts PCM while the user is still speaking and reads back
    // interim text, so stopping barely has anything left to transcribe.
    const streamAction = /^\/api\/voice\/stream\/(start|feed|flush|abort)$/.exec(url.pathname);
    if (method === "POST" && streamAction) {
      const action = streamAction[1]!;
      const target = voice.liveTarget({
        spaceId: request.headers["x-livingbot-space-id"] ?? "local",
      });
      if (!target) throw new HttpFailure(404, "Streaming dictation is unavailable");
      const owner = "local";
      if (action === "start") {
        const started = await voiceLive.start(target.apiKey, owner, target.baseUrl, target.model);
        if (started.error) throw new HttpFailure(502, started.error);
        json(response, 200, { id: started.id, model: started.model });
        return;
      }
      const input = await body(request);
      const id = typeof input.id === "string" ? input.id : "";
      if (!id) throw new HttpFailure(400, "Missing stream session");
      if (action === "feed") {
        const pcm = Buffer.from(typeof input.pcm === "string" ? input.pcm : "", "base64");
        const snapshot = await voiceLive.feed(id, new Uint8Array(pcm), owner);
        if (!snapshot) throw new HttpFailure(404, "Stream session not found");
        json(response, 200, snapshot);
        return;
      }
      if (action === "flush") {
        const result = await voiceLive.flush(id, owner);
        if (!result) throw new HttpFailure(404, "Stream session not found");
        json(response, 200, { text: result.text, error: result.error });
        return;
      }
      if (!voiceLive.abort(id, owner)) throw new HttpFailure(404, "Stream session not found");
      json(response, 200, { ok: true });
      return;
    }
    // Local wake word listener: the page publishes which Bots want wake words (and whether
    // listening is paused during calls/playback), and subscribes here to hear a hit.
    if (method === "POST" && url.pathname === "/api/voice/wake/config") {
      if (!options.voiceWake) throw new HttpFailure(503, "语音唤醒服务不可用");
      const input = await body(request);
      const bots = Array.isArray(input.bots) ? input.bots : [];
      json(
        response,
        200,
        options.voiceWake.configure({
          bots: bots
            .filter((bot): bot is Record<string, unknown> => Boolean(bot) && typeof bot === "object")
            .map((bot) => ({
              id: typeof bot.id === "string" ? bot.id : "",
              name: typeof bot.name === "string" ? bot.name : "",
              aliases: Array.isArray(bot.aliases)
                ? bot.aliases.filter((alias): alias is string => typeof alias === "string")
                : [],
            }))
            .filter((bot) => bot.name.trim()),
          paused: input.paused === true,
        }),
      );
      return;
    }
    if (method === "GET" && url.pathname === "/api/voice/wake/status") {
      if (!options.voiceWake) throw new HttpFailure(503, "语音唤醒服务不可用");
      json(response, 200, options.voiceWake.snapshot());
      return;
    }
    if (method === "GET" && url.pathname === "/api/voice/wake/events") {
      if (!options.voiceWake) throw new HttpFailure(503, "语音唤醒服务不可用");
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        "x-accel-buffering": "no",
      });
      streams.add(response);
      const unsubscribe = options.voiceWake.subscribe((event) => {
        if (response.destroyed || response.writableEnded) return;
        if (!response.write(`data: ${JSON.stringify(event)}\n\n`)) {
          detach();
          response.end();
        }
      });
      const heartbeat = setInterval(() => {
        if (!response.destroyed && !response.writableEnded) response.write(": heartbeat\n\n");
      }, 15_000);
      const detach = () => {
        clearInterval(heartbeat);
        unsubscribe();
        streams.delete(response);
      };
      response.on("close", detach);
      response.on("error", detach);
      return;
    }
    if (method === "POST" && notification) {
      json(response, 200, store.readNotification(decodeURIComponent(notification[1])));
      return;
    }
    if (method === "GET" && notificationLookup) {
      const id = decodeURIComponent(notificationLookup[1]);
      const notice = store.get<ResultNotification>("notifications", id);
      if (!notice) throw new HttpFailure(404, "Unknown notification");
      json(response, 200, notice);
      return;
    }
    const upload = /^\/api\/conversations\/([^/]+)\/attachments\/([^/]+)$/.exec(url.pathname);
    if (method === "POST" && upload) {
      if (!options.service.files) throw new HttpFailure(503, "File storage is unavailable");
      const botId = string(url.searchParams.get("botId"), "botId");
      store.engineSessionKey(upload[1], botId);
      const artifact = await options.service.files.attach({
        id: upload[2],
        botId,
        conversationId: upload[1],
        name: string(url.searchParams.get("name"), "name"),
        mediaType: url.searchParams.get("mediaType") || "application/octet-stream",
        bytes: await fileBody(request),
      });
      const { path: _path, ...visible } = artifact;
      json(response, 201, visible);
      return;
    }
    // ---- Daily-experience endpoints (read state, reactions, search, usage, preferences) ----
    const readState = /^\/api\/conversations\/([^/]+)\/read-state$/.exec(url.pathname);
    if (readState && (method === "GET" || method === "POST")) {
      const conversationId = decodeURIComponent(readState[1]!);
      if (!store.get("conversations", conversationId))
        throw new HttpFailure(404, "Unknown conversation");
      if (method === "GET") {
        json(response, 200, store.readState(conversationId));
        return;
      }
      const input = await body(request);
      // Public callers acknowledge a read at the conversation's current boundary; the
      // stored boundary is never allowed to run ahead of the messages that exist.
      if (input.unread === true) {
        store.markUnread(
          conversationId,
          typeof input.messageId === "string" ? input.messageId : undefined,
        );
        json(response, 200, { ok: true, ...store.readState(conversationId) });
        return;
      }
      const result = store.markRead(conversationId);
      json(response, 200, { ok: true, ...result, ...store.readState(conversationId) });
      return;
    }
    const feedback = /^\/api\/messages\/([^/]+)\/feedback$/.exec(url.pathname);
    if (feedback && method === "POST") {
      const messageId = decodeURIComponent(feedback[1]!);
      const input = await body(request);
      const message = store.get<Message>("messages", messageId);
      if (!message) throw new HttpFailure(404, "Unknown message");
      // Only what a bot wrote can be rated, exactly as the product API requires: a reader's
      // own message has no answer quality to judge. The local store keeps "assistant"; it is
      // only renamed to "bot" at the web edge.
      if (message.role !== "assistant") throw new HttpFailure(400, "Only a bot reply can be rated");
      const sentiment = input.sentiment === null ? null : string(input.sentiment, "sentiment");
      if (sentiment !== null && sentiment !== "up" && sentiment !== "down")
        throw new HttpFailure(400, "Unknown sentiment");
      const id = `feedback:${messageId}`;
      if (sentiment === null) {
        // Withdrawing a verdict removes the row, so the record never claims a rating the
        // reader no longer stands behind. A down vote's open ticket stops with it.
        store.remove("feedback", id);
        feedbackTickets.withdraw(messageId);
        upvotes.withdrawForMessage(messageId);
        json(response, 200, { ok: true });
        return;
      }
      const requested = Array.isArray(input.reasons) ? [...new Set(input.reasons.map(String))] : [];
      const reasons = requested.filter(isFeedbackReason);
      if (reasons.length !== requested.length)
        throw new HttpFailure(400, "Unknown feedback reason");
      const note = typeof input.note === "string" ? input.note.trim() : "";
      if (note.length > FEEDBACK_NOTE_MAX_LENGTH)
        throw new HttpFailure(400, "Feedback note too long");
      const down = sentiment === "down";
      const intentInput = typeof input.intent === "string" ? input.intent.trim() : "";
      if (intentInput && !(UPVOTE_INTENTS as readonly string[]).includes(intentInput))
        throw new HttpFailure(400, "Unknown upvote intent");
      const intent = sentiment === "up" ? intentInput || "praise" : "";
      const existing = store.get<StoredFeedback>("feedback", id);
      const now = Date.now();
      // One verdict per message: a change of mind replaces it instead of stacking rows, and an
      // up vote drops the reasons a previous down vote carried.
      const saved: StoredFeedback = {
        id,
        conversationId: message.conversationId,
        messageId,
        sentiment,
        reasons: down ? reasons : [],
        ...((down || (intent === "preference" && note)) && note ? { note } : {}),
        ...(sentiment === "up" ? { intent: intent as StoredFeedback["intent"] } : {}),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      store.put("feedback", saved);
      // A down vote opens (or updates) its one feedback ticket; the hidden internal flow takes over.
      // A plain up vote just leaves a record; "method"/"preference" start a hidden tidy-up turn.
      // Changing the verdict away from up cancels a still-running tidy-up.
      if (down) {
        upvotes.withdrawForMessage(messageId);
        void feedbackTickets.feedbackDown(saved).catch((error: unknown) => {
          store.recordEvent("operation.failed", id, {
            stage: "feedback-ticket",
            message: error instanceof Error ? error.message : String(error),
          });
        });
      } else {
        feedbackTickets.withdraw(messageId);
        void upvotes.upvote(saved).catch((error: unknown) => {
          store.recordEvent("operation.failed", id, {
            stage: "upvote",
            message: error instanceof Error ? error.message : String(error),
          });
        });
      }
      json(response, 200, { ok: true });
      return;
    }
    if (method === "GET" && url.pathname === "/api/search") {
      const query = (url.searchParams.get("q") ?? "").trim();
      if (!query) {
        json(response, 200, { hits: [], conversations: [], messageGroups: [], files: [] });
        return;
      }
      const spaceId = url.searchParams.get("spaceId") || undefined;
      const conversationFilter = url.searchParams.get("conversationId");
      // A Bot's hidden background-task or peer-inbox conversation is not searchable user history.
      const bots = new Map(store.list<Bot>("bots", -1).map((bot) => [bot.id, bot]));
      const conversations = store
        .list<Conversation>("conversations", -1)
        .filter(
          (conversation) =>
            conversation.helperFor === undefined &&
            conversation.backgroundTaskFor === undefined &&
            conversation.routineFor === undefined &&
            conversation.peerInboxFor === undefined &&
            conversation.feedbackTicketFor === undefined &&
            conversation.upvoteFor === undefined &&
            conversation.designReviewFor === undefined &&
            (!spaceId || (conversation.spaceId ?? "local") === spaceId) &&
            (!conversationFilter || conversation.id === conversationFilter),
        );
      const conversationById = new Map(conversations.map((entry) => [entry.id, entry]));
      type SearchTarget = {
        botId?: string;
        botName?: string;
        groupId?: string;
        groupName?: string;
        title: string;
      };
      const target = (conversation: Conversation): SearchTarget => {
        if (conversation.kind === "group")
          return {
            groupId: conversation.id,
            groupName: conversation.title,
            title: conversation.title,
          };
        const botId = conversation.botIds[0] ?? conversation.id;
        const name = bots.get(botId)?.name ?? conversation.title;
        return { botId, botName: name, title: name };
      };

      const needle = query.toLowerCase();
      const conversationHits = conversations
        .filter((conversation) => target(conversation).title.toLowerCase().includes(needle))
        .sort(
          (a, b) =>
            (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt) || a.id.localeCompare(b.id),
        )
        .slice(0, 20)
        .map((conversation) => ({
          kind: "conversation" as const,
          ...target(conversation),
          snippet: "",
          conversationId: conversation.id,
        }));

      const found = store.searchMessages({
        query,
        conversationIds: [...conversationById.keys()],
      });
      const messageGroups = found.groups.flatMap((group) => {
        const conversation = conversationById.get(group.conversationId);
        if (!conversation) return [];
        const meta = target(conversation);
        const hits = group.matches.map((match) => ({
          kind: "message" as const,
          ...meta,
          snippet: match.snippet,
          messageId: match.messageId,
          conversationId: group.conversationId,
          createdAt: match.createdAt,
          role: match.role,
        }));
        return [
          {
            conversationId: group.conversationId,
            kind: conversation.kind,
            ...(conversation.kind === "private"
              ? { botId: meta.botId, botName: meta.botName }
              : { groupId: meta.groupId, groupName: meta.groupName }),
            title: meta.title,
            total: group.total,
            latestAt: group.latestAt,
            hits,
          },
        ];
      });
      const files = found.files.flatMap((file) => {
        const conversation = conversationById.get(file.conversationId);
        if (!conversation) return [];
        const meta = target(conversation);
        return [
          {
            kind: "file" as const,
            ...meta,
            title: file.name,
            snippet: [file.mimeType, file.size !== undefined ? `${file.size} bytes` : undefined]
              .filter(Boolean)
              .join(", "),
            messageId: file.messageId,
            ...(file.artifactId ? { artifactId: file.artifactId } : {}),
            conversationId: file.conversationId,
            createdAt: file.createdAt,
          },
        ];
      });
      // The original flat contract stays: the newest message hits, capped at one page.
      const hits = messageGroups
        .flatMap((group) => group.hits)
        .sort(
          (a, b) =>
            (b.createdAt ?? 0) - (a.createdAt ?? 0) ||
            (b.messageId ?? "").localeCompare(a.messageId ?? ""),
        )
        .slice(0, 25);
      json(response, 200, { hits, conversations: conversationHits, messageGroups, files });
      return;
    }
    if (url.pathname === "/api/memory-settings" && (method === "GET" || method === "POST")) {
      json(
        response,
        200,
        method === "GET"
          ? await memorySettings.read()
          : await memorySettings.save((await body(request)) as unknown as MemoryPreferencesInput),
      );
      return;
    }
    if (url.pathname === "/api/web-search-settings" && (method === "GET" || method === "POST")) {
      json(
        response,
        200,
        method === "GET"
          ? await webSearchSettings.read()
          : await webSearchSettings.save(
              (await body(request)) as unknown as WebSearchSettingsInput,
            ),
      );
      return;
    }
    if (url.pathname === "/api/web-search-settings/xai-login" && method === "POST") {
      json(response, 200, await webSearchSettings.startXaiLogin());
      return;
    }
    if (url.pathname === "/api/web-search-settings/xai-login/cancel" && method === "POST") {
      await webSearchSettings.cancelXaiLogin();
      json(response, 200, await webSearchSettings.read());
      return;
    }
    if (url.pathname === "/api/web-search-settings/xai-logout" && method === "POST") {
      json(response, 200, await webSearchSettings.logoutXai());
      return;
    }
    const webSearchToggle = /^\/api\/conversations\/([^/]+)\/web-search$/.exec(url.pathname);
    if (webSearchToggle && method === "GET") {
      const id = decodeURIComponent(webSearchToggle[1]!);
      const conversation = store.get<Conversation>("conversations", id);
      if (!conversation) throw new HttpFailure(404, "Conversation not found");
      json(response, 200, { enabled: conversation.webSearch !== false });
      return;
    }
    if (webSearchToggle && method === "POST") {
      const id = decodeURIComponent(webSearchToggle[1]!);
      const conversation = store.get<Conversation>("conversations", id);
      if (!conversation) throw new HttpFailure(404, "Conversation not found");
      const input = await body(request);
      if (typeof input.enabled !== "boolean") throw new HttpFailure(400, "Expected enabled");
      const enabled = input.enabled;
      // Apply to the native sessions first: the stored flag never claims a state the kernel refused.
      if (options.service.abilities) {
        for (const botId of conversation.botIds) {
          await options.service.abilities.prepareWebSearch(
            botId,
            store.engineSessionKey(id, botId),
            enabled,
          );
        }
      }
      json(
        response,
        200,
        store.put("conversations", { ...conversation, webSearch: enabled, updatedAt: Date.now() }),
      );
      return;
    }
    if (url.pathname === "/api/abilities/addition" && method === "POST") {
      json(response, 200, await systemSettings.startAddition());
      return;
    }
    const exclusiveSkills = /^\/api\/bots\/([^/]+)\/skills(?:\/document)?$/.exec(url.pathname);
    if (exclusiveSkills && method === "GET") {
      const bot = store.get<Bot>("bots", decodeURIComponent(exclusiveSkills[1]!));
      if (!bot || bot.archivedAt) throw new HttpFailure(404, "Bot 不可用");
      json(
        response,
        200,
        url.pathname.endsWith("/document")
          ? await skillDocuments.read(
              bot.agentId,
              string(url.searchParams.get("key"), "key"),
              url.searchParams.get("path") ?? "SKILL.md",
            )
          : await skillDocuments.list(bot.agentId),
      );
      return;
    }
    const contextSkill = /^\/api\/bots\/([^/]+)\/context-skills\/document$/.exec(url.pathname);
    if (contextSkill && method === "GET") {
      const bot = store.get<Bot>("bots", decodeURIComponent(contextSkill[1]!));
      if (!bot || bot.archivedAt !== undefined) throw new HttpFailure(404, "Bot 不可用");
      json(
        response,
        200,
        await skillDocuments.readByLocation(
          bot.agentId,
          string(url.searchParams.get("location"), "location"),
          url.searchParams.get("path") ?? "SKILL.md",
        ),
      );
      return;
    }
    const configureAbility = /^\/api\/abilities\/([^/]+)\/configure$/.exec(url.pathname);
    if (configureAbility && method === "POST") {
      json(
        response,
        200,
        await systemSettings.startConfiguration(decodeURIComponent(configureAbility[1]!)),
      );
      return;
    }
    const abilityDocument = /^\/api\/abilities\/([^/]+)\/document$/.exec(url.pathname);
    if (abilityDocument && method === "GET") {
      if (!options.service.abilities) throw new HttpFailure(503, "能力服务不可用");
      const item = (await options.service.abilities.listShared()).find(
        (x) => x.id === decodeURIComponent(abilityDocument[1]!),
      );
      const native = item?.configuration?.native as
        | { nativeKind?: string; nativeSource?: string; skillKey?: string; nativeName?: string }
        | undefined;
      if (!item || native?.nativeKind !== "skill") {
        json(response, 200, null);
        return;
      }
      const cfg = await options.service.kernel.request<{
        config: { agents?: { defaults?: { systemAgent?: { agentId?: string } } } };
      }>("config.get", {});
      const agentId =
        cfg.config.agents?.defaults?.systemAgent?.agentId ??
        store.list<Bot>("bots", -1).find((x) => !x.archivedAt)?.agentId;
      if (!agentId) throw new HttpFailure(503, "没有可用 Bot");
      json(
        response,
        200,
        await skillDocuments.read(
          agentId,
          `${native.nativeSource}:${native.skillKey || native.nativeName}`,
          url.searchParams.get("path") ?? "SKILL.md",
          true,
        ),
      );
      return;
    }
    if (url.pathname === "/api/system/advanced" && (method === "GET" || method === "POST")) {
      json(
        response,
        200,
        method === "GET"
          ? systemSettings.read()
          : await systemSettings.save((await body(request)) as unknown as AuditSettingsInput),
      );
      return;
    }
    if (url.pathname === "/api/system/administrator" && method === "POST") {
      json(response, 200, await systemSettings.ensureAdmin());
      return;
    }
    const retryRun = /^\/api\/runs\/([^/]+)\/retry$/.exec(url.pathname);
    if (method === "POST" && retryRun) {
      const runId = decodeURIComponent(retryRun[1]!);
      const run = store.get<Run>("runs", runId);
      const task = run ? store.get<Task>("tasks", run.taskId) : undefined;
      if (!run || !task) throw new HttpFailure(404, "找不到这次运行");
      if (task.status !== "failed") throw new HttpFailure(409, "这次运行没有失败，无需重试");
      const conversation = store.get<Conversation>("conversations", task.conversationId);
      if (conversation?.kind !== "private")
        throw new HttpFailure(400, "群聊里的任务请打开会话查看");
      const messages = store.messages(task.conversationId);
      const source =
        messages.findLast(
          (message) =>
            message.role === "assistant" &&
            message.taskId === task.id &&
            message.removedAt === undefined,
        ) ??
        messages.findLast(
          (message) =>
            message.role === "user" &&
            message.taskId === task.id &&
            message.removedAt === undefined,
        );
      if (!source) throw new HttpFailure(400, "这一轮没有可以重试的提问");
      json(
        response,
        202,
        await options.service.retryTurn({
          conversationId: task.conversationId,
          botId: task.botId,
          messageId: source.id,
        }),
      );
      return;
    }
    if (url.pathname === "/api/system/idle-review" && (method === "GET" || method === "POST")) {
      const status = method === "GET" ? idleReview.status() : idleReview.save(await body(request));
      json(response, 200, { ...status, instructions: idleReviewInstructions() });
      return;
    }
    if (method === "POST" && url.pathname === "/api/system/idle-review/run") {
      const result = await idleReview.runNow();
      if (result === "empty") throw new HttpFailure(400, "现在没有可复盘的新对话");
      json(response, 200, { result, ...idleReview.status() });
      return;
    }
    if (method === "GET" && url.pathname === "/api/preferences") {
      const preferences = store.get<Record<string, unknown>>("settings", "preferences") ?? {
        id: "preferences",
      };
      json(response, 200, migrateLegacyPreferenceKeys(preferences));
      return;
    }
    if (method === "POST" && url.pathname === "/api/preferences") {
      const input = await body(request);
      const current = store.get<Record<string, unknown>>("settings", "preferences") ?? {
        id: "preferences",
      };
      const saved = store.put("settings", { ...current, ...input, id: "preferences" });
      if ("livingbot.groupSettings" in input || "livingbot.botSettings" in input) {
        await syncLayeredSettings();
      }
      json(response, 200, saved);
      return;
    }
    if (url.pathname === "/api/user-profile" && method === "GET") {
      json(response, 200, await readUserProfile(dirname(options.kernelConfigPath)));
      return;
    }
    if (url.pathname === "/api/user-profile" && method === "POST") {
      const input = await body(request, 4 * 1024 * 1024);
      try {
        json(response, 200, await writeUserProfile(dirname(options.kernelConfigPath), input));
      } catch (error) {
        throw new HttpFailure(400, (error as Error).message || "保存失败");
      }
      return;
    }
    if (
      url.pathname === "/api/approval-settings" ||
      url.pathname.startsWith("/api/approval-rules")
    ) {
      const scope = url.searchParams.get("scope");
      if (scope !== null && scope !== "account" && scope !== "space") {
        throw new HttpFailure(400, "审批设置范围无效");
      }
      if (scope === "space") {
        throw new HttpFailure(400, "本机审批统一管理，请在账户设置中修改");
      }
      if (method === "GET" && url.pathname === "/api/approval-settings") {
        json(response, 200, await approvalSettings.read());
        return;
      }
      if (method === "GET" && url.pathname === "/api/approval-rules") {
        json(response, 200, await approvalSettings.listRules());
        return;
      }
      if (method === "POST" && url.pathname === "/api/approval-settings") {
        const input = await body(request);
        if (input.scope !== undefined && input.scope !== "account") {
          throw new HttpFailure(400, "本机审批统一管理，请在账户设置中修改");
        }
        const mode =
          input.mode ??
          (input.skipApprovals === true
            ? "never"
            : input.enabled === true
              ? "auto"
              : input.enabled === false || input.skipApprovals === false
                ? "ask"
                : undefined);
        if (mode !== "never" && mode !== "ask" && mode !== "auto")
          throw new HttpFailure(400, "审批模式无效");
        if (store.hasUnfinishedWork()) {
          throw new HttpFailure(
            409,
            "请等待当前工作结束后修改审批模式；等待审批的操作仍可在对话中允许或拒绝",
          );
        }
        const saved = await approvalSettings.setMode(mode);
        await syncLayeredApprovals();
        json(response, 200, saved);
        return;
      }
      if (method === "POST" && url.pathname === "/api/approval-rules/remove") {
        const input = await body(request);
        if (input.scope !== undefined && input.scope !== "account")
          throw new HttpFailure(400, "审批设置范围无效");
        json(response, 200, await approvalSettings.removeRule(string(input.id, "id")));
        return;
      }
      throw new HttpFailure(400, "原生授权可在此撤销，新增授权请通过执行时的审批卡片确认");
    }
    if (method === "GET" && url.pathname === "/api/usage") {
      const botId = url.searchParams.get("botId") ?? "";
      const conversationId = url.searchParams.get("conversationId") ?? undefined;
      const spaceId = url.searchParams.get("spaceId");
      if (!options.service.kernel) throw new HttpFailure(503, "Kernel unavailable");
      const kernelStateRoot = options.kernelConfigPath
        ? join(dirname(options.kernelConfigPath), "kernel-state")
        : undefined;
      const usageCacheFile = options.kernelConfigPath
        ? join(dirname(options.kernelConfigPath), "usage-session-cache.json")
        : undefined;
      if (spaceId !== null) {
        if (botId || conversationId)
          throw new HttpFailure(400, "Choose a workspace or a conversation");
        if (!store.listSpaces().some((space) => space.id === spaceId))
          throw new HttpFailure(404, "Workspace not found");
        const conversations = store
          .list<Conversation>("conversations", -1)
          .filter((entry) => (entry.spaceId ?? "local") === spaceId);
        const conversationIds = new Set(conversations.map((entry) => entry.id));
        const tasks = new Map(
          store
            .list<Task>("tasks", -1)
            .filter((task) => conversationIds.has(task.conversationId))
            .map((task) => [task.id, task]),
        );
        const runs = store.list<Run>("runs", -1).filter((run) => tasks.has(run.taskId));
        // Archived Bots retain their recorded session keys; the active-key helper
        // intentionally refuses to start work for them.
        const keys = new Set(runs.map((run) => run.sessionKey));
        for (const entry of conversations)
          for (const id of entry.botIds) {
            const owner = store.get<Bot>("bots", id);
            if (owner && owner.archivedAt === undefined)
              keys.add(store.engineSessionKey(entry.id, id));
          }
        if (kernelStateRoot && usageCacheFile) {
          const local = new LocalUsage(kernelStateRoot, usageCacheFile);
          try {
            const sessions = [...keys].flatMap((key) => {
              const entry = local.session(key);
              return entry ? [entry] : [];
            });
            json(response, 200, { sessions, runs: runs.length });
          } finally {
            local.close();
          }
          return;
        }
        const report = keys.size
          ? await options.service.kernel.request<{ sessions: { key?: string }[] }>(
              "sessions.usage",
              {},
            )
          : { sessions: [] };
        json(response, 200, {
          sessions: report.sessions.filter(
            (session) => session.key !== undefined && keys.has(session.key),
          ),
          runs: runs.length,
        });
        return;
      }
      if (conversationId && !botId) throw new HttpFailure(400, "botId is required");
      const conversation = conversationId
        ? store.get<Conversation>("conversations", conversationId)
        : undefined;
      const memberIds = conversation?.kind === "group" ? conversation.botIds : [botId];
      const keys = conversationId
        ? memberIds.map((id) => store.engineSessionKey(conversationId, id))
        : [];
      // Like the 1.0 footer, "Latest" describes the latest reported reading.
      // A newly running turn must not erase the preceding turn's usage.
      const runs = conversationId ? conversationUsageRuns(store, conversationId) : [];
      if (kernelStateRoot && usageCacheFile) {
        const local = new LocalUsage(kernelStateRoot, usageCacheFile);
        try {
          const sessions = keys.flatMap((key) => {
            const entry = local.session(key);
            return entry ? [entry] : [];
          });
          let latestRun = runs[0] ?? null;
          let latestCalls: Record<string, unknown>[] = [];
          for (const run of runs) {
            const calls = local.callsForRun(run);
            if (calls.length) {
              latestCalls = calls;
              latestRun = run;
              break;
            }
          }
          json(response, 200, {
            sessions,
            latestCalls,
            latestRun,
            latestModelRequestDurationMs: latestRun
              ? modelRequestDuration(store, latestRun.id)
              : null,
          });
        } finally {
          local.close();
        }
        return;
      }
      // The detail projection (no `projection` param) reports each session's tokens,
      // calls and latency; `overview` only totals them and cannot show the last run.
      const reports = await Promise.all(
        (keys.length ? keys : [undefined]).map((key) =>
          options.service.kernel.request<{ sessions: unknown[] }>(
            "sessions.usage",
            key ? { key } : {},
          ),
        ),
      );
      let latestRun = runs[0] ?? null;
      const latestCalls: Record<string, unknown>[] = [];
      type UsageHistory = {
        messages: { role: string; timestamp: number; usage?: Record<string, unknown> }[];
        olderCursor?: string;
      };
      const pages = new Map<string, UsageHistory>();
      for (const run of runs) {
        const sessionKey = run.sessionKey;
        // chat.history retains raw per-call usage; timeseries combines old calls
        // into at most 200 buckets, which cannot attribute one task accurately.
        let cursor: string | undefined;
        do {
          const pageKey = JSON.stringify([sessionKey, cursor]);
          let history = pages.get(pageKey);
          if (!history) {
            history = await options.service.kernel.request<UsageHistory>("chat.history", {
              sessionKey,
              ...(cursor ? { cursor } : {}),
            });
            pages.set(pageKey, history);
          }
          for (const message of history.messages) {
            const usage = message.usage;
            const report = usage?.usageReport;
            const available =
              report &&
              typeof report === "object" &&
              "state" in report &&
              report.state === "available";
            const placeholder =
              usage &&
              !available &&
              ["input", "output", "totalTokens", "cacheRead", "cacheWrite"].every(
                (field) => usage[field] === 0,
              );
            if (
              message.role === "assistant" &&
              message.usage &&
              !placeholder &&
              message.timestamp >= run.startedAt &&
              (run.completedAt === null || message.timestamp <= run.completedAt)
            ) {
              latestCalls.push(message.usage);
            }
          }
          cursor = history.olderCursor;
          if (!history.messages.length || history.messages[0]!.timestamp < run.startedAt) break;
        } while (cursor);
        if (latestCalls.length) {
          latestRun = run;
          break;
        }
      }
      json(response, 200, {
        sessions: reports.flatMap((report) => report.sessions),
        latestCalls,
        latestRun,
        latestModelRequestDurationMs: latestRun ? modelRequestDuration(store, latestRun.id) : null,
      });
      return;
    }
    const taskRead = /^\/api\/tasks\/([^/]+)$/.exec(url.pathname);
    if (method === "GET" && taskRead && taskRead[1] !== "routines") {
      const id = decodeURIComponent(taskRead[1]!);
      const task = store.get<Task>("tasks", id);
      if (!task) throw new HttpFailure(404, "Task not found");
      // The native run identity lives with the run record, not the product task.
      const run = store.find<Run>("runs", "taskId", id).at(-1) ?? null;
      json(response, 200, { task, run });
      return;
    }
    if (method === "POST" && url.pathname === "/api/bots") {
      if (!options.botWorkspaces || !options.agentRegistration)
        throw new HttpFailure(503, "Bot registration is unavailable");
      const input = await body(request);
      const kind = input.kind === "companion" ? "companion" : "work";
      const persona =
        kind === "companion"
          ? companionPersona(typeof input.personaId === "string" ? input.personaId : undefined)
          : null;
      if (kind === "companion" && !persona) throw new HttpFailure(400, "找不到这个伙伴人格");
      const requestedName = typeof input.name === "string" ? input.name.trim() : "";
      const name = (requestedName || persona?.name || "").trim();
      if (!name || name.length > 80) throw new HttpFailure(400, "请输入 1–80 字的 Bot 名称");
      const spaceId = typeof input.spaceId === "string" ? input.spaceId : "local";
      const existing =
        typeof input.spawnKey === "string"
          ? store
              .list<Bot>("bots", -1)
              .find(
                (bot) => bot.spawnKey === input.spawnKey && (bot.spaceId ?? "local") === spaceId,
              )
          : undefined;
      if (existing) {
        await startBotIntro(existing);
        json(response, 200, existing);
        return;
      }
      const id =
        typeof input.id === "string" && /^[a-zA-Z0-9-]{16,80}$/.test(input.id)
          ? input.id
          : randomUUID();
      if (store.get<Bot>("bots", id)) throw new HttpFailure(409, "Bot identity already exists");
      const agentId = `bot-${id.replaceAll("-", "").toLowerCase()}`;
      const identity =
        typeof input.identity === "string" && (input.identity.trim() || !persona)
          ? input.identity
          : (persona?.soulMd ?? "");
      if (identity.length > 20_000) throw new HttpFailure(400, "Bot instructions exceed the limit");
      const template =
        kind === "work" && typeof input.templateId === "string"
          ? botTemplate(input.templateId)
          : null;
      if (kind === "work" && typeof input.templateId === "string" && !template) {
        throw new HttpFailure(400, "找不到这个 Bot 模板");
      }
      const keptSkills = template
        ? template.skills.filter(
            (skill) => !Array.isArray(input.keptSkills) || input.keptSkills.includes(skill),
          )
        : [];
      const workspace = await options.botWorkspaces.initialize(agentId);
      await options.agentRegistration.ensure({ agentId, workspace, identity: { name } });
      if (identity)
        await options.service.kernel.request("agents.files.set", {
          agentId,
          name: "SOUL.md",
          content: identity,
        });
      if (persona) {
        // 伙伴的其余人格文件一次写好；用户和它之后都能在设置里改。
        for (const [fileName, content] of [
          ["IDENTITY.md", persona.identityMd],
          ["USER.md", COMPANION_USER_MD_TEMPLATE],
          ["MEMORY.md", COMPANION_MEMORY_MD_TEMPLATE],
        ] as const) {
          await options.service.kernel.request("agents.files.set", {
            agentId,
            name: fileName,
            content,
          });
        }
      }
      if (template) {
        // Skills are copied once into the new bot's workspace; later catalog changes never touch it.
        for (const skill of keptSkills) {
          try {
            await options.botWorkspaces.write(
              agentId,
              "skills",
              `${skill}/SKILL.md`,
              botTemplateSkillText(skill),
            );
          } catch {
            // One skill that could not be written does not block the bot.
          }
        }
      }
      const created = store.createBot({
        id,
        agentId,
        name,
        identity,
        spaceId,
        kind,
        ...(persona ? { personaId: persona.id } : {}),
        description:
          typeof input.description === "string" && input.description.trim()
            ? input.description
            : (persona?.tagline ?? ""),
        color: typeof input.color === "string" ? input.color : (persona?.color ?? "teal"),
        ...(typeof input.avatarSet === "string" ? { avatarSet: input.avatarSet } : {}),
        ...(typeof input.spawnKey === "string" ? { spawnKey: input.spawnKey } : {}),
        notifyOnFinish: input.notifyOnFinish !== false,
      });
      await syncLayeredSettings();
      if (template) await installTemplateSchedules(created, template);
      await startBotIntro(created, template);
      // System work exists from the Bot's first day; a later kernel restart
      // reconciles it if this call could not reach the gateway yet. Companions keep
      // their own rhythm: work routines would run汇报式 turns in their chat.
      if (kind === "work") {
        void options.service.routines
          ?.ensureDailyReview(created.id)
          .then(() => options.service.routines?.ensureBotHealth(created.id))
          .then(() => options.service.routines?.ensureMemoryOrganization(created.id))
          .then(() => options.service.routines?.ensureWorkspaceOrganization(created.id))
          .catch(() => undefined);
      }
      json(response, 201, created);
      return;
    }
    const botRemove = /^\/api\/bots\/([^/]+)\/remove$/.exec(url.pathname);
    if (method === "POST" && botRemove) {
      const input = await body(request);
      if (typeof input.deleteMemories !== "boolean")
        throw new HttpFailure(400, "请选择是否删除记忆");
      json(
        response,
        200,
        await botRemoval.remove(decodeURIComponent(botRemove[1]), input.deleteMemories),
      );
      return;
    }
    const botArchive = /^\/api\/bots\/([^/]+)\/(archive|restore)$/.exec(url.pathname);
    if (method === "POST" && botArchive) {
      const id = decodeURIComponent(botArchive[1]);
      if (store.get<{ completed?: boolean }>("settings", `bot-removal:${id}`)?.completed === false)
        throw new HttpFailure(409, "Bot 删除尚未完成，请重试删除");
      if (store.get<Bot>("bots", id)?.removedAt)
        throw new HttpFailure(409, "Bot 已删除，恢复清单位于废纸篓");
      if (botArchive[2] === "archive") {
        await archiveBot(id);
      }
      json(
        response,
        200,
        store.updateBot(id, { archivedAt: botArchive[2] === "archive" ? Date.now() : null }),
      );
      return;
    }
    const botMeta = /^\/api\/bots\/([^/]+)$/.exec(url.pathname);
    if (botMeta && (method === "PATCH" || method === "GET")) {
      const id = decodeURIComponent(botMeta[1]!);
      if (method === "GET") {
        const bot = store.get<Bot>("bots", id);
        if (!bot) throw new HttpFailure(404, "Bot not found");
        json(response, 200, bot);
        return;
      }
      const patch = await body(request);
      const current = store.get<Bot>("bots", id);
      if (!current || current.removedAt) throw new HttpFailure(404, "Bot not found");
      if (patch.modelProvider != null || patch.modelId != null || patch.thinkingLevel != null)
        throw new HttpFailure(400, "本机模型由全局设置统一管理");
      if (patch.autoSpeak !== undefined && typeof patch.autoSpeak !== "boolean")
        throw new HttpFailure(400, "autoSpeak must be a boolean");
      if (
        patch.spaceId !== undefined &&
        (typeof patch.spaceId !== "string" ||
          !store.listSpaces().some((space) => space.id === patch.spaceId))
      )
        throw new HttpFailure(404, "分组不存在");
      if (typeof patch.identity === "string" && patch.identity !== current.identity) {
        if (
          typeof patch.expectedInstructions === "string" &&
          patch.expectedInstructions !== current.identity
        )
          throw new HttpFailure(409, "Bot 指令已变化，请重新载入");
        if (patch.identity.length > 20_000)
          throw new HttpFailure(400, "Bot instructions exceed the limit");
        await options.service.kernel.request("agents.files.set", {
          agentId: current.agentId,
          name: "SOUL.md",
          content: patch.identity,
        });
      }
      const updated = store.updateBot(id, {
        ...(typeof patch.name === "string" ? { name: patch.name } : {}),
        ...(typeof patch.description === "string" ? { description: patch.description } : {}),
        ...(typeof patch.identity === "string" ? { identity: patch.identity } : {}),
        ...(typeof patch.color === "string" ? { color: patch.color } : {}),
        ...(typeof patch.avatarSet === "string"
          ? { avatarSet: patch.avatarSet }
          : patch.avatarSet === null
            ? { avatarSet: null }
            : {}),
        ...(typeof patch.pinned === "boolean" ? { pinned: patch.pinned } : {}),
        ...(typeof patch.notifyOnFinish === "boolean"
          ? { notifyOnFinish: patch.notifyOnFinish }
          : {}),
        ...(typeof patch.autoSpeak === "boolean" ? { autoSpeak: patch.autoSpeak } : {}),
        ...(typeof patch.voiceId === "string" && patch.voiceId.length <= 120
          ? { voiceId: patch.voiceId }
          : patch.voiceId === null
            ? { voiceId: null }
            : {}),
        ...(typeof patch.sectionId === "string"
          ? { sectionId: patch.sectionId }
          : patch.sectionId === null
            ? { sectionId: null }
            : {}),
        ...(typeof patch.spaceId === "string" ? { spaceId: patch.spaceId } : {}),
      });
      if (typeof patch.name === "string" && updated.name !== current.name) {
        // Channel cards read the agent's kernel identity, so a rename has to follow the Bot.
        await options.agentRegistration
          ?.syncIdentities?.([{ agentId: updated.agentId, identity: { name: updated.name } }])
          .catch((error: unknown) => console.error(`bot identity sync failed: ${String(error)}`));
      }
      // A new group can change this Bot's effective model and approval mode.
      if (typeof patch.spaceId === "string" && patch.spaceId !== (current.spaceId ?? "local")) {
        await syncLayeredSettings();
      }
      json(response, 200, updated);
      return;
    }
    if (method === "POST" && url.pathname === "/api/bots/reorder") {
      const input = await body(request);
      const ids = Array.isArray(input.ids)
        ? input.ids.filter((id): id is string => typeof id === "string")
        : [];
      if (ids.length !== (input.ids as unknown[] | undefined)?.length)
        throw new HttpFailure(400, "The order must list Bot identifiers");
      json(response, 200, {
        bots: store.reorderBots(ids, typeof input.spaceId === "string" ? input.spaceId : undefined),
      });
      return;
    }
    const sectionRoute = /^\/api\/bot-sections(?:\/([^/]+))?$/.exec(url.pathname);
    if (sectionRoute) {
      const id = sectionRoute[1] ? decodeURIComponent(sectionRoute[1]) : undefined;
      if (method === "GET" && !id) {
        const spaceId = url.searchParams.get("spaceId") ?? "local";
        json(response, 200, {
          sections: store
            .list<BotSection>("botSections")
            .filter((section) => section.position >= 0 && (section.spaceId ?? "local") === spaceId)
            .sort((left, right) => left.position - right.position),
        });
        return;
      }
      if (method === "POST" && !id) {
        const input = await body(request);
        json(
          response,
          201,
          store.createSpaceBotSection(
            typeof input.spaceId === "string" ? input.spaceId : "local",
            string(input.name, "name"),
          ),
        );
        return;
      }
      if (method === "PATCH" && id) {
        const input = await body(request);
        json(
          response,
          200,
          store.updateBotSection(id, {
            ...(typeof input.name === "string" ? { name: input.name } : {}),
            ...(typeof input.position === "number" ? { position: input.position } : {}),
          }),
        );
        return;
      }
      if (method === "DELETE" && id) {
        store.deleteBotSection(id);
        json(response, 200, { removed: id });
        return;
      }
    }
    const botFiles = /^\/api\/bots\/([^/]+)\/files$/.exec(url.pathname);
    if (method === "GET" && botFiles) {
      if (!options.service.files) throw new HttpFailure(503, "File storage is unavailable");
      json(
        response,
        200,
        options.service.files.list(
          decodeURIComponent(botFiles[1]),
          url.searchParams.get("before") ?? undefined,
        ),
      );
      return;
    }
    const workspaceFiles = /^\/api\/bots\/([^/]+)\/workspace-files$/.exec(url.pathname);
    if (method === "GET" && workspaceFiles) {
      if (!options.botWorkspaces) throw new HttpFailure(503, "Workspace files are unavailable");
      const bot = store.get<Bot>("bots", decodeURIComponent(workspaceFiles[1]!));
      if (!bot) throw new HttpFailure(404, "Bot not found");
      json(
        response,
        200,
        await options.botWorkspaces.listDirectory(bot.agentId, url.searchParams.get("path") ?? ""),
      );
      return;
    }
    const workspaceFileContent = /^\/api\/bots\/([^/]+)\/workspace-files\/content$/.exec(
      url.pathname,
    );
    if (method === "GET" && workspaceFileContent) {
      if (!options.botWorkspaces) throw new HttpFailure(503, "Workspace files are unavailable");
      const bot = store.get<Bot>("bots", decodeURIComponent(workspaceFileContent[1]!));
      if (!bot) throw new HttpFailure(404, "Bot not found");
      const path = string(url.searchParams.get("path"), "path");
      const content = await workspaceText(
        options.botWorkspaces.root,
        bot.agentId,
        path,
        2 * 1024 * 1024,
      );
      json(response, 200, { path, content });
      return;
    }
    // A Word or PDF the panel lays out itself needs the bytes, not a text decode of them.
    const workspaceFileDownload = /^\/api\/bots\/([^/]+)\/workspace-files\/download$/.exec(
      url.pathname,
    );
    if (method === "GET" && workspaceFileDownload) {
      if (!options.botWorkspaces) throw new HttpFailure(503, "Workspace files are unavailable");
      const bot = store.get<Bot>("bots", decodeURIComponent(workspaceFileDownload[1]!));
      if (!bot) throw new HttpFailure(404, "Bot not found");
      const path = string(url.searchParams.get("path"), "path");
      const bytes = await new WorkspaceReader(options.botWorkspaces.root).read(
        bot.agentId,
        path,
        40 * 1024 * 1024,
      );
      json(response, 200, { path, contentBase64: Buffer.from(bytes).toString("base64") });
      return;
    }
    const loadedContext = /^\/api\/bots\/([^/]+)\/loaded-context$/.exec(url.pathname);
    if (method === "GET" && loadedContext) {
      if (!options.nativeContextPreview)
        throw new HttpFailure(503, "OpenClaw context preview is unavailable");
      const bot = store.get<Bot>("bots", decodeURIComponent(loadedContext[1]!));
      if (!bot || bot.archivedAt !== undefined) throw new HttpFailure(404, "Bot not found");
      const conversation = store
        .list<Conversation>("conversations", -1)
        .find((item) => item.kind === "private" && item.botIds.includes(bot.id));
      const [nativeContext, scratchpad] = await Promise.all([
        options.nativeContextPreview(
          bot.agentId,
          conversation ? store.engineSessionKey(conversation.id, bot.id) : undefined,
        ),
        Promise.resolve(
          store
            .listScratchpad(bot.id)
            .map((item) => [item.title, item.notes].filter(Boolean).join("\n"))
            .join("\n\n"),
        ),
      ]);
      json(response, 200, { nativeContext, scratchpad });
      return;
    }
    const contextDocument = /^\/api\/bots\/([^/]+)\/context-document$/.exec(url.pathname);
    if (method === "POST" && contextDocument) {
      const bot = store.get<Bot>("bots", decodeURIComponent(contextDocument[1]!));
      if (!bot || bot.archivedAt !== undefined) throw new HttpFailure(404, "Bot 不可用");
      const input = await body(request, 16 * 1024 * 1024);
      const names = [
        "IDENTITY.md",
        "SOUL.md",
        "AGENTS.md",
        "USER.md",
        "MEMORY.md",
        "BOOTSTRAP.md",
      ];
      if (input.scope !== "bot") throw new HttpFailure(400, "当前不支持编辑共享上下文文档");
      const name = string(input.name, "name");
      if (!names.includes(name)) throw new HttpFailure(400, "不支持的上下文文档");
      if (typeof input.content !== "string" || typeof input.expectedContent !== "string")
        throw new HttpFailure(400, "需要文档内容与原始内容");
      if (
        Buffer.byteLength(input.content) > 2 * 1024 * 1024 ||
        Buffer.byteLength(input.expectedContent) > 2 * 1024 * 1024
      )
        throw new HttpFailure(413, "文档过大");
      const current = await options.service.kernel.request<{
        workspace: string;
        file: { missing: boolean; content?: string; hash?: string };
      }>("agents.files.get", { agentId: bot.agentId, name });
      if (current.file.missing || current.file.content !== input.expectedContent)
        throw new HttpFailure(409, "文档已在其他位置修改，请重新读取后再保存。");
      if (!current.workspace) throw new HttpFailure(503, "原生文档位置不可用");
      try {
        await options.service.kernel.request("agents.files.set", {
          agentId: bot.agentId,
          name,
          content: input.content,
          expectedHash:
            current.file.hash ?? createHash("sha256").update(input.expectedContent).digest("hex"),
          expectedWorkspace: current.workspace,
        });
      } catch (error) {
        if ((error as { details?: { type?: string } })?.details?.type === "agent_file_conflict")
          throw new HttpFailure(409, "文档已在其他位置修改，请重新读取后再保存。");
        throw error;
      }
      json(response, 200, { ok: true });
      return;
    }
    const contextMemory = /^\/api\/bots\/([^/]+)\/context-memory(\/document)?$/.exec(url.pathname);
    if (method === "GET" && contextMemory) {
      const bot = store.get<Bot>("bots", decodeURIComponent(contextMemory[1]!));
      if (!bot || bot.archivedAt !== undefined) throw new HttpFailure(404, "Bot 不可用");
      if (!options.botWorkspaces) throw new HttpFailure(503, "Workspace files are unavailable");
      const files = await options.botWorkspaces.listFiles(bot.agentId, "memory");
      if (!contextMemory[2]) {
        json(response, 200, files);
        return;
      }
      const path = string(url.searchParams.get("path"), "path");
      const file = files.find((item) => item.path === path);
      if (!file || file.kind !== "file") throw new HttpFailure(400, "无效记忆文档路径");
      const content = await workspaceText(
        options.botWorkspaces.root,
        bot.agentId,
        path,
        1024 * 1024,
      );
      json(response, 200, { path, content });
      return;
    }
    const workspaceFileAction = /^\/api\/bots\/([^/]+)\/workspace-files\/action$/.exec(
      url.pathname,
    );
    if (method === "POST" && workspaceFileAction) {
      if (!options.botWorkspaces || !options.service.files)
        throw new HttpFailure(503, "Workspace files are unavailable");
      const bot = store.get<Bot>("bots", decodeURIComponent(workspaceFileAction[1]!));
      if (!bot) throw new HttpFailure(404, "Bot not found");
      const input = await body(request);
      if (input.action !== "open" && input.action !== "reveal")
        throw new HttpFailure(400, "Invalid file action");
      await options.service.files.workspaceAction(
        bot.agentId,
        string(input.path, "path"),
        input.action,
      );
      json(response, 200, { ok: true });
      return;
    }
    if (method === "GET" && url.pathname === "/api/files") {
      if (!options.service.files) throw new HttpFailure(503, "File storage is unavailable");
      json(
        response,
        200,
        options.service.files.listSpace({
          botId: url.searchParams.get("botId") ?? undefined,
          cursor: url.searchParams.get("cursor") ?? undefined,
          limit: url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : undefined,
          query: url.searchParams.get("query") ?? undefined,
          kind: url.searchParams.get("kind") ?? undefined,
        }),
      );
      return;
    }
    const fileAction = /^\/api\/files\/([^/]+)\/(action|trash)$/.exec(url.pathname);
    if (method === "POST" && fileAction) {
      if (!options.service.files) throw new HttpFailure(503, "File storage is unavailable");
      const id = decodeURIComponent(fileAction[1]);
      if (fileAction[2] === "trash") {
        json(response, 200, { ok: true, ...(await options.service.files.trash(id)) });
      } else {
        const input = await body(request);
        if (input.action !== "open" && input.action !== "reveal")
          throw new HttpFailure(400, "Invalid file action");
        // Absent means the file the reply named; "attachment" asks for the stored receipt.
        if (
          input.version !== undefined &&
          input.version !== "source" &&
          input.version !== "attachment"
        )
          throw new HttpFailure(400, "Invalid file version");
        await options.service.files.action(id, input.action, input.version);
        json(response, 200, { ok: true });
      }
      return;
    }
    const download = /^\/api\/files\/([^/]+)$/.exec(url.pathname);
    if (method === "GET" && download) {
      if (!options.service.files) throw new HttpFailure(503, "File storage is unavailable");
      if (url.searchParams.get("metadata") === "1") {
        const artifact = store.get<Artifact>("artifacts", decodeURIComponent(download[1]));
        if (!artifact) throw new HttpFailure(404, "File not found");
        // `path` stays out of the file model, but this Mac's exact path is what
        // "copy path" copies and what Finder reveals for the same file.
        const { path, ...metadata } = artifact;
        json(response, 200, { ...metadata, localPath: path });
        return;
      }
      const { artifact, bytes } = await options.service.files.read(download[1]);
      response.writeHead(200, {
        "content-type": artifact.mediaType,
        "content-length": bytes.byteLength,
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(artifact.name).replaceAll("'", "%27")}`,
        "content-security-policy": "default-src 'none'; sandbox",
      });
      response.end(bytes);
      return;
    }
    const backgroundTaskDetail = /^\/api\/background-tasks\/([^/]+)$/.exec(url.pathname);
    if (method === "GET" && backgroundTaskDetail) {
      const task = store.get<Task>("tasks", decodeURIComponent(backgroundTaskDetail[1]));
      if (!task?.backgroundTask) throw new HttpFailure(404, "Unknown background task");
      json(response, 200, { task: options.service.backgroundTaskView(task) });
      return;
    }
    if (method === "GET" && url.pathname === "/api/background-tasks") {
      // Background helpers of one conversation: the Bot's sub-agent child tasks, live and
      // settled. The list is read-only; stopping calls the ordinary task cancel endpoint.
      const conversationId = url.searchParams.get("conversationId") ?? "";
      if (!store.get<Conversation>("conversations", conversationId))
        throw new HttpFailure(404, "Unknown conversation");
      const conversation = store.get<Conversation>("conversations", conversationId)!;
      const views = conversation.botIds.flatMap((botId) =>
        options.service
          .backgroundTasks(botId, conversationId)
          .map((task) => options.service.backgroundTaskView(task)),
      );
      json(response, 200, {
        tasks: views.sort((left, right) => right.updatedAt - left.updatedAt),
      });
      return;
    }
    if (method === "GET" && url.pathname === "/api/snapshot") {
      if (url.searchParams.get("shell") === "1") {
        // The initial thread has its own scoped read. Never project every transcript here.
        json(response, 200, {
          bots: store.list<Bot>("bots", -1),
          conversations: store.list<Conversation>("conversations", -1).filter((chat) =>
            !chat.feedbackTicketFor && !chat.upvoteFor && !chat.designReviewFor &&
            !chat.helperFor && !chat.backgroundTaskFor && !chat.routineFor && !chat.peerInboxFor),
          tasks: store.activeTasks(),
          interactions: [],
          readState: store.list("readState", -1),
          ...store.latestConversationState(true),
          kernel: { phase: options.service.kernel.phase },
          cursor: store.cursor(),
        });
        return;
      }
      if (url.searchParams.get("head") === "1") {
        json(response, 200, { cursor: store.cursor() });
        return;
      }
      if (url.searchParams.get("inventory") === "1") {
        const botId = url.searchParams.get("botId");
        const bots = botId
          ? [store.get<Bot>("bots", botId)].filter(Boolean)
          : store.list<Bot>("bots", -1);
        const conversations = store
          .list<Conversation>("conversations", -1)
          .filter((entry) => !botId || entry.botIds.includes(botId));
        const ids = new Set(conversations.map((entry) => entry.id));
        const tasks = store
          .list<Task>("tasks", -1)
          .filter((entry) => ids.has(entry.conversationId));
        json(response, 200, {
          bots,
          conversations,
          tasks: tasks.map(({ id, botId, conversationId, status, createdAt, updatedAt }) => ({
            id,
            botId,
            conversationId,
            status,
            createdAt,
            updatedAt,
          })),
          readState: store
            .list<{ conversationId: string }>("readState", -1)
            .filter((entry) => ids.has(entry.conversationId)),
          interactions: [],
          cursor: store.cursor(),
        });
        return;
      }
      const conversationId = url.searchParams.get("conversationId");
      if (conversationId) {
        const conversation = store.get<Conversation>("conversations", conversationId);
        if (!conversation) throw new HttpFailure(404, "Unknown conversation");
        json(response, 200, {
          bots: conversation.botIds.flatMap((id) => {
            const bot = store.get<Bot>("bots", id);
            return bot ? [bot] : [];
          }),
          conversations: [conversation],
          tasks: store
            .find<Task>("tasks", "conversationId", conversationId)
            .map(({ id, botId, conversationId, status, createdAt, updatedAt }) => {
              const task = { id, botId, conversationId, status, createdAt, updatedAt };
              if (!["queued", "running", "waiting", "stopping"].includes(status)) return task;
              // Read the native identity at the same journal boundary as the task.
              const run = store.find<Run>("runs", "taskId", id).at(-1);
              return {
                ...task,
                run: run ? { id: run.id, state: run.state, createdAt: run.createdAt } : null,
              };
            }),
          interactions: store.find("interactions", "conversationId", conversationId),
          // The verdicts this reader already gave, so a reopened transcript still shows them.
          feedback: store
            .find<StoredFeedback>("feedback", "conversationId", conversationId)
            .map(({ messageId, sentiment, reasons, note }) => ({
              messageId,
              sentiment,
              reasons,
              ...(note ? { note } : {}),
            })),
          cursor: store.cursor(),
          queue: options.service.queueState(conversationId),
          kernel: { phase: options.service.kernel.phase },
          ...(remoteSummary() ? { remote: remoteSummary() } : {}),
        });
        return;
      }
      json(response, 200, {
        ...store.snapshot(),
        runs: store.activeRuns(),
        kernel: { phase: options.service.kernel.phase },
        ...(remoteSummary() ? { remote: remoteSummary() } : {}),
      });
      return;
    }
    if (method === "GET" && url.pathname.startsWith("/api/insights/")) {
      const kernelStateRoot = options.kernelConfigPath
        ? join(dirname(options.kernelConfigPath), "kernel-state")
        : undefined;
      const tokenCacheFile = options.kernelConfigPath
        ? join(dirname(options.kernelConfigPath), "insights-kernel-cache.json")
        : undefined;
      const rangeOf = (): { from: number; to: number } => {
        const fromRaw = url.searchParams.get("from");
        const toRaw = url.searchParams.get("to");
        const to = toRaw ? Number(toRaw) : Date.now();
        const from = fromRaw ? Number(fromRaw) : to - 7 * 24 * 60 * 60_000;
        if (!insightsRangesValid(from, to)) throw new HttpFailure(400, "Invalid insights range");
        return { from, to };
      };
      const sourceOf = (): "all" | "chat" | "routine" | "delegation" => {
        const raw = url.searchParams.get("source") ?? "all";
        if (raw === "all" || raw === "chat" || raw === "routine" || raw === "delegation")
          return raw;
        throw new HttpFailure(400, "Invalid insights source");
      };
      const cleanText = (name: string): string | null => {
        const value = url.searchParams.get(name);
        return value && value.length <= 300 ? value : null;
      };
      if (url.pathname === "/api/insights/summary") {
        const { from, to } = rangeOf();
        const dayRaw = url.searchParams.get("day");
        const focusBounds = dayRaw ? dayBounds(dayRaw) : null;
        if (dayRaw && (!focusBounds || focusBounds.from < from || focusBounds.to > to))
          throw new HttpFailure(400, "Invalid insights day");
        const trendRaw = url.searchParams.get("trendFrom");
        const trendFrom = trendRaw !== null ? Number(trendRaw) : null;
        const trend =
          trendFrom !== null &&
          Number.isFinite(trendFrom) &&
          trendFrom > 0 &&
          trendFrom < from &&
          to - trendFrom <= 366 * 24 * 60 * 60_000
            ? periodOf(trendFrom, to)
            : null;
        const range = periodOf(from, to);
        const world = loadInsightsWorld(store, kernelStateRoot, {
          from: trend ? Math.min(range.previousFrom, trend.previousFrom) : range.previousFrom,
          to: range.to,
          tokenCacheFile,
          kernelConfigPath: options.kernelConfigPath,
        });
        json(
          response,
          200,
          insightsSummary(world, {
            from,
            to,
            botId: cleanText("botId"),
            source: sourceOf(),
            day: focusBounds ? focusBounds.day : null,
            trendFrom: trend ? trendFrom : null,
          }),
        );
        return;
      }
      if (url.pathname === "/api/insights/detail") {
        const { from, to } = rangeOf();
        const kind = url.searchParams.get("kind");
        const id = cleanText("id");
        if ((kind !== "bot" && kind !== "routine") || !id)
          throw new HttpFailure(400, "A Bot or routine id is required");
        const range = periodOf(from, to);
        const world = loadInsightsWorld(store, kernelStateRoot, {
          from: range.previousFrom,
          to: range.to,
          tokenCacheFile,
          kernelConfigPath: options.kernelConfigPath,
        });
        const detail = insightsDetail(world, kind, id, { from, to, source: sourceOf() });
        if (!detail) throw new HttpFailure(404, "Insights target not found");
        json(response, 200, detail);
        return;
      }
      if (url.pathname === "/api/insights/runs") {
        const { from, to } = rangeOf();
        const outcomeRaw = url.searchParams.get("outcome");
        const outcomes = ["completed", "failed", "cancelled", "interrupted", "active"];
        if (outcomeRaw && !outcomes.includes(outcomeRaw))
          throw new HttpFailure(400, "Invalid insights outcome");
        const sortRaw = url.searchParams.get("sort") ?? "recent";
        const sorts = ["recent", "duration", "failed"];
        if (!sorts.includes(sortRaw)) throw new HttpFailure(400, "Invalid insights sort");
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Number(limitRaw) : undefined;
        if (limit !== undefined && (!Number.isFinite(limit) || limit < 1 || limit > 200))
          throw new HttpFailure(400, "Invalid insights limit");
        const world = loadInsightsWorld(store, kernelStateRoot, {
          from,
          to,
          tokenCacheFile,
          kernelConfigPath: options.kernelConfigPath,
        });
        json(
          response,
          200,
          insightsRuns(world, {
            from,
            to,
            botId: cleanText("botId"),
            routineId: cleanText("routineId"),
            source: sourceOf(),
            outcome: (outcomeRaw || null) as never,
            sort: sortRaw as "recent" | "duration" | "failed",
            limit,
          }),
        );
        return;
      }
      if (url.pathname === "/api/insights/digest") {
        const raw = url.searchParams.get("date") ?? "";
        const bounds = dayBounds(raw || new Date().toISOString().slice(0, 10));
        if (!bounds) throw new HttpFailure(400, "Invalid insights date");
        const world = loadInsightsWorld(store, kernelStateRoot, {
          ...bounds,
          tokenCacheFile,
          kernelConfigPath: options.kernelConfigPath,
        });
        json(response, 200, insightsDigest(world, bounds));
        return;
      }
      if (url.pathname === "/api/insights/activity") {
        const daysRaw = url.searchParams.get("days");
        const days = daysRaw === null ? undefined : Number(daysRaw);
        if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 366))
          throw new HttpFailure(400, "Invalid insights activity days");
        const now = Date.now();
        const world = loadInsightsWorld(store, kernelStateRoot, {
          from: now - 366 * 24 * 60 * 60_000,
          to: now,
          tokenCacheFile,
          kernelConfigPath: options.kernelConfigPath,
        });
        json(
          response,
          200,
          insightsActivity(world, { botId: cleanText("botId"), source: sourceOf(), days, now }),
        );
        return;
      }
      if (url.pathname === "/api/insights/tokens") {
        const { from, to } = rangeOf();
        const splitRaw = url.searchParams.get("split");
        if (
          splitRaw !== null &&
          splitRaw !== "model" &&
          splitRaw !== "source" &&
          splitRaw !== "bot"
        )
          throw new HttpFailure(400, "Invalid insights split");
        const trendRaw = url.searchParams.get("trendFrom");
        const trendFrom = trendRaw !== null ? Number(trendRaw) : null;
        const trend =
          trendFrom !== null &&
          Number.isFinite(trendFrom) &&
          trendFrom > 0 &&
          trendFrom < from &&
          to - trendFrom <= 366 * 24 * 60 * 60_000
            ? periodOf(trendFrom, to)
            : null;
        const range = periodOf(from, to);
        const world = loadInsightsWorld(store, kernelStateRoot, {
          from: trend ? Math.min(range.previousFrom, trend.previousFrom) : range.previousFrom,
          to: range.to,
          tokenCacheFile,
          kernelConfigPath: options.kernelConfigPath,
        });
        json(
          response,
          200,
          insightsTokens(world, {
            from,
            to,
            botId: cleanText("botId"),
            source: sourceOf(),
            split: splitRaw as "model" | "source" | "bot" | null,
            trendFrom: trend ? trendFrom : null,
          }),
        );
        return;
      }
      if (url.pathname === "/api/insights/tools") {
        const { from, to } = rangeOf();
        const trendRaw = url.searchParams.get("trendFrom");
        const trendFrom = trendRaw !== null ? Number(trendRaw) : null;
        const trend =
          trendFrom !== null &&
          Number.isFinite(trendFrom) &&
          trendFrom > 0 &&
          trendFrom < from &&
          to - trendFrom <= 366 * 24 * 60 * 60_000
            ? periodOf(trendFrom, to)
            : null;
        const range = periodOf(from, to);
        const world = loadInsightsWorld(store, kernelStateRoot, {
          from: trend ? Math.min(range.previousFrom, trend.previousFrom) : range.previousFrom,
          to: range.to,
          tokenCacheFile,
          kernelConfigPath: options.kernelConfigPath,
        });
        json(
          response,
          200,
          insightsTools(world, {
            from,
            to,
            botId: cleanText("botId"),
            source: sourceOf(),
            trendFrom: trend ? trendFrom : null,
          }),
        );
        return;
      }
      if (url.pathname === "/api/insights/abilities") {
        const { from, to } = rangeOf();
        const range = periodOf(from, to);
        const world = loadInsightsWorld(store, kernelStateRoot, {
          from: range.previousFrom,
          to: range.to,
          tokenCacheFile,
          kernelConfigPath: options.kernelConfigPath,
        });
        json(
          response,
          200,
          insightsAbilities(world, { from, to, botId: cleanText("botId"), source: sourceOf() }),
        );
        return;
      }
      throw new HttpFailure(404, "Unknown insights endpoint");
    }
    if (method === "GET" && url.pathname === "/api/tasks/routines") {
      if (!options.service.routines) throw new HttpFailure(503, "Scheduling is unavailable");
      // Built-in routines (daily review, health check, memory/workspace organization) are
      // adopted from the kernel on the first listing, so discover before reading them.
      if (options.service.kernel.phase === "ready") await options.service.routines.discover();
      const bots = store.list<Bot>("bots", -1);
      json(response, 200, {
        routines: buildRoutineOverview({
          store,
          routines: options.service.routines,
          idleReviewStatus: idleReview.status(),
          bots,
          managedRoutineId: systemSettings.read().routineId,
          usageByRun: boardUsage(),
        }),
      });
      return;
    }
    if (method === "GET" && url.pathname === "/api/runs") {
      const requested = Number(url.searchParams.get("limit") ?? 200);
      const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 1000) : 200;
      const { runs, tasks } = store.runsPage(limit);
      const bots = store.list<Bot>("bots", -1);
      const activity = describeRunActivity({ store, runs, tasks, bots, usageByRun: boardUsage() });
      json(response, 200, {
        bots,
        conversations: store.list<Conversation>("conversations", -1),
        tasks,
        runs,
        activity,
        cursor: store.cursor(),
      });
      return;
    }
    if (method === "GET" && url.pathname === "/api/roster") {
      // The sidebar's refresh path: spaces, their Bots and groups, and only the live facts a
      // row shows (status, unread, preview, last reply). It never reads unrelated snapshot
      // slices such as interactions, notifications, file batches, feedback or peer letters.
      const selectedSpaceId = url.searchParams.get("spaceId") ?? "local";
      const conversations = store.list<Conversation>("conversations", -1);
      const hidden = (conversation: Conversation) =>
        conversation.feedbackTicketFor !== undefined ||
        conversation.upvoteFor !== undefined ||
        conversation.designReviewFor !== undefined ||
        conversation.helperFor !== undefined ||
        conversation.backgroundTaskFor !== undefined ||
        conversation.routineFor !== undefined ||
        conversation.peerInboxFor !== undefined;
      const visible = conversations.filter((conversation) => !hidden(conversation));
      // The home private conversation of each Bot: the row previews it and starts its chat there.
      const threads = new Map<string, string>();
      for (const conversation of visible) {
        if (conversation.kind !== "private") continue;
        for (const botId of conversation.botIds) {
          const key = `${conversation.spaceId ?? "local"}:${botId}`;
          if (!threads.has(key) || conversation.main === true) threads.set(key, conversation.id);
        }
      }
      const allBots = store.list<Bot>("bots", -1);
      const allSections = store
        .list<BotSection>("botSections", -1)
        .filter((section) => section.position >= 0);
      // What each busy Bot is doing, so the sidebar can say it instead of a bare "Working…".
      const activeTaskRows = store.activeTasks();
      const conversationsById = new Map(conversations.map((entry) => [entry.id, entry]));
      const activityOf = (botId: string) =>
        pickBotActivity(activeTaskRows, botId, (id) => conversationsById.get(id));
      const spaces = store.listSpaces().map((space) => {
        const bots = allBots.filter((bot) => (bot.spaceId ?? "local") === space.id);
        const groups = visible.filter(
          (conversation) =>
            conversation.kind === "group" && (conversation.spaceId ?? "local") === space.id,
        );
        const selected = space.id === selectedSpaceId;
        return {
          id: space.id,
          name: space.name,
          isDefault: space.id === "local",
          hasContent: bots.length > 0 || groups.length > 0,
          canRename: space.id !== "local",
          canDelete: space.id !== "local",
          botCount: bots.length,
          bots: bots.map((bot) => {
            const threadId = threads.get(`${space.id}:${bot.id}`);
            const activity = activityOf(bot.id);
            return {
              id: bot.id,
              spaceId: bot.spaceId ?? "local",
              agentId: bot.agentId,
              name: bot.name,
              ...(activity ? { activity } : {}),
              ...(bot.kind !== undefined ? { kind: bot.kind } : {}),
              ...(bot.personaId !== undefined ? { personaId: bot.personaId } : {}),
              // Only the selected space builds full Bot records; other rows read list fields.
              ...(selected ? { description: bot.description, identity: bot.identity } : {}),
              color: bot.color,
              ...(bot.avatarSet !== undefined ? { avatarSet: bot.avatarSet } : {}),
              ...(bot.pinned !== undefined ? { pinned: bot.pinned } : {}),
              ...(bot.position !== undefined ? { position: bot.position } : {}),
              ...(bot.sectionId !== undefined ? { sectionId: bot.sectionId } : {}),
              ...(bot.archivedAt !== undefined ? { archivedAt: bot.archivedAt } : {}),
              ...(bot.spawnKey !== undefined ? { spawnKey: bot.spawnKey } : {}),
              ...(bot.notifyOnFinish !== undefined ? { notifyOnFinish: bot.notifyOnFinish } : {}),
              ...(bot.autoSpeak !== undefined ? { autoSpeak: bot.autoSpeak } : {}),
              ...(bot.voiceId !== undefined ? { voiceId: bot.voiceId } : {}),
              ...(bot.createdAt !== undefined ? { createdAt: bot.createdAt } : {}),
              ...(threadId !== undefined ? { threadId } : {}),
            };
          }),
          groups: groups.map((group) => ({
            id: group.id,
            ...(group.spaceId !== undefined ? { spaceId: group.spaceId } : {}),
            kind: group.kind,
            title: group.title,
            botIds: group.botIds,
            createdAt: group.createdAt,
            ...(group.updatedAt !== undefined ? { updatedAt: group.updatedAt } : {}),
            ...(group.archivedAt !== undefined ? { archivedAt: group.archivedAt } : {}),
            ...(group.pinned !== undefined ? { pinned: group.pinned } : {}),
            ...(group.sectionId !== undefined ? { sectionId: group.sectionId } : {}),
            ...(group.sharedGroupId !== undefined ? { sharedGroupId: group.sharedGroupId } : {}),
          })),
          botSections: allSections
            .filter((section) => (section.spaceId ?? "local") === space.id)
            .sort((left, right) => left.position - right.position),
        };
      });
      const wanted = new Set<string>();
      for (const space of spaces) {
        for (const bot of space.bots) if (bot.threadId !== undefined) wanted.add(bot.threadId);
        for (const group of space.groups) wanted.add(group.id);
      }
      const latest = store.latestConversationState();
      const pick = <T>(record: Record<string, T>): Record<string, T> =>
        Object.fromEntries(Object.entries(record).filter(([id]) => wanted.has(id)));
      json(response, 200, {
        spaces,
        // Work in hidden conversations still counts: a Bot running a ticket is not idle.
        tasks: store.activeTasks().map((task) => ({
          botId: task.botId,
          status: task.status,
          ...(task.stopRequestedAt !== undefined ? { stopRequestedAt: task.stopRequestedAt } : {}),
        })),
        readState: store
          .list<ReadState>("readState", -1)
          .filter((row) => wanted.has(row.conversationId))
          .map(({ conversationId, lastReadSeq, unread }) => ({
            conversationId,
            lastReadSeq,
            unread,
          })),
        lastMessageSeq: pick(latest.lastMessageSeq),
        lastMessages: Object.fromEntries(
          Object.entries(pick(latest.lastMessages)).map(([id, row]) => [
            id,
            // The row keeps 160 characters; cap the raw line so a long reply stays small.
            { ...row, text: row.text.length > 2000 ? row.text.slice(0, 2000) : row.text },
          ]),
        ),
        lastReplyAt: pick(latest.lastReplyAt),
      });
      return;
    }
    if (url.pathname === "/api/spaces") {
      if (method === "GET") {
        const spaces = store.listSpaces().map((space) => {
          const bots = store
            .list<Bot>("bots", -1)
            .filter((bot) => (bot.spaceId ?? "local") === space.id);
          // Hidden execution conversations (feedback tickets, design reviews)
          // are not chat groups; listing them here leaks them into the sidebar of other spaces.
          const groups = store.list<Conversation>("conversations", -1).filter(
            (conversation) =>
              conversation.kind === "group" &&
              (conversation.spaceId ?? "local") === space.id &&
              conversation.feedbackTicketFor === undefined &&
              conversation.upvoteFor === undefined &&
              conversation.designReviewFor === undefined &&
              conversation.helperFor === undefined &&
              conversation.backgroundTaskFor === undefined &&
              conversation.routineFor === undefined &&
              conversation.peerInboxFor === undefined,
          );
          return {
            ...space,
            isDefault: space.id === "local",
            hasContent: bots.length > 0 || groups.length > 0,
            canRename: space.id !== "local",
            canDelete: space.id !== "local",
            botCount: bots.length,
            bots,
            groups,
            externalConversations: [],
            botSections: store
              .list<BotSection>("botSections")
              .filter(
                (section) => section.position >= 0 && (section.spaceId ?? "local") === space.id,
              )
              .sort((a, b) => a.position - b.position),
          };
        });
        json(response, 200, { spaces });
        return;
      }
      if (method === "POST") {
        const input = await body(request);
        json(response, 201, store.createSpace(string(input.name, "name")));
        return;
      }
    }
    const spaceRoute = /^\/api\/spaces\/([^/]+)$/.exec(url.pathname);
    if (spaceRoute && method === "PATCH") {
      const input = await body(request);
      const updated = store.renameSpace(
        decodeURIComponent(spaceRoute[1]!),
        string(input.name, "name"),
      );
      json(response, 200, { id: updated.id, name: updated.name });
      return;
    }
    if (spaceRoute && method === "DELETE") {
      const id = decodeURIComponent(spaceRoute[1]!);
      if (id === "local") throw new HttpFailure(400, "默认分组不能删除");
      if (!store.get("spaces", id)) throw new HttpFailure(404, "分组不存在");
      // Groups only organize Bots: removing one returns its Bots to the ungrouped list.
      store.removeSpace(id);
      await syncLayeredSettings();
      json(response, 200, { ok: true, activeSpaceId: "local" });
      return;
    }
    if (url.pathname === "/api/scratchpad" && method === "GET") {
      json(
        response,
        200,
        store.listScratchpad(
          url.searchParams.get("botId") ?? "",
          url.searchParams.get("includeDone") === "1",
        ),
      );
      return;
    }
    if (url.pathname === "/api/scratchpad/clear-done" && method === "POST") {
      const input = await body(request);
      const botId = string(input.botId, "botId");
      if (!store.get<Bot>("bots", botId)) throw new HttpFailure(404, "Bot not found");
      const cleared = store.clearScratchpadDone(botId);
      if (cleared) store.recordEvent("scratchpad.changed", botId, { botId });
      json(response, 200, { ok: true, cleared });
      return;
    }
    if (url.pathname === "/api/scratchpad" && method === "POST") {
      const input = await body(request);
      const title = string(input.title, "title").trim();
      if (!title || title.length > 200) throw new HttpFailure(400, "Invalid to-do title");
      const status = input.status ?? "open";
      if (!["open", "parked", "done"].includes(String(status)))
        throw new HttpFailure(400, "Invalid to-do status");
      if (input.quadrant !== undefined && !scratchpadQuadrant(input.quadrant))
        throw new HttpFailure(400, "Invalid to-do quadrant");
      const now = new Date().toISOString();
      const item: ScratchpadItem = {
        id: randomUUID(),
        botId: string(input.botId, "botId"),
        title,
        status: status as ScratchpadItem["status"],
        notes: typeof input.notes === "string" ? input.notes.trim().slice(0, 4000) : "",
        createdAt: now,
        updatedAt: now,
        quadrant: scratchpadQuadrant(input.quadrant) ?? DEFAULT_SCRATCHPAD_QUADRANT,
      };
      const saved = store.saveScratchpad(item);
      recordTodoActivity(store, "user", saved, "added");
      store.recordEvent("scratchpad.changed", item.botId, { botId: item.botId });
      json(response, 201, saved);
      return;
    }
    const scratchpad = /^\/api\/scratchpad\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (scratchpad && method === "PATCH") {
      const input = await body(request);
      const itemId = decodeURIComponent(scratchpad[1]!);
      const current = store.get<ScratchpadItem>("scratchpad", itemId);
      if (!current || current.removedAt) throw new HttpFailure(404, "To-do not found");
      const changes: Partial<Pick<ScratchpadItem, "title" | "status" | "notes" | "quadrant">> = {};
      if (input.title !== undefined) {
        const title = string(input.title, "title").trim();
        if (!title || title.length > 200) throw new HttpFailure(400, "Invalid to-do title");
        changes.title = title;
      }
      if (input.status !== undefined) {
        if (!["open", "parked", "done"].includes(String(input.status)))
          throw new HttpFailure(400, "Invalid to-do status");
        changes.status = input.status as ScratchpadItem["status"];
      }
      if (input.notes !== undefined) {
        if (typeof input.notes !== "string" || input.notes.length > 4000)
          throw new HttpFailure(400, "Invalid to-do notes");
        changes.notes = input.notes.trim();
      }
      if (input.quadrant !== undefined) {
        const quadrant = scratchpadQuadrant(input.quadrant);
        if (!quadrant) throw new HttpFailure(400, "Invalid to-do quadrant");
        changes.quadrant = quadrant;
      }
      const updated = store.updateScratchpad(current.botId, itemId, changes);
      recordTodoActivity(store, "user", updated, todoStatusAction(current, updated));
      store.recordEvent("scratchpad.changed", current.botId, { botId: current.botId });
      json(response, 200, updated);
      return;
    }
    if (scratchpad && method === "DELETE") {
      const itemId = decodeURIComponent(scratchpad[1]!);
      const current = store.get<ScratchpadItem>("scratchpad", itemId);
      if (!current || current.removedAt) throw new HttpFailure(404, "To-do not found");
      store.removeScratchpad(current.botId, itemId);
      recordTodoActivity(store, "user", current, "removed");
      store.recordEvent("scratchpad.changed", current.botId, { botId: current.botId });
      json(response, 200, { ok: true });
      return;
    }
    // An automated watcher (a routine's script, a connector) pushes what it sees into the one
    // ledger. Items stay keyed by that side's own id; a tick or delete the user made is reported
    // back so the watcher closes its side instead of listing it again.
    if (url.pathname === "/api/scratchpad/sync" && method === "POST") {
      const input = await body(request);
      const botId = string(input.botId, "botId");
      if (!store.get<Bot>("bots", botId)) throw new HttpFailure(404, "Bot not found");
      const source = string(input.source, "source").trim().slice(0, 80);
      if (!source) throw new HttpFailure(400, "source is required");
      const openInputs = Array.isArray(input.open) ? input.open : [];
      const doneInputs = Array.isArray(input.done) ? input.done : [];
      if (openInputs.length > 500 || doneInputs.length > 500)
        throw new HttpFailure(400, "Too many to-dos in one sync");
      const all = store
        .list<ScratchpadItem>("scratchpad", -1)
        .filter((item) => item.botId === botId);
      const active = (item: ScratchpadItem) => !item.removedAt && item.status !== "done";
      const byRef = new Map<string, ScratchpadItem>();
      for (const item of all) {
        if (!item.sourceRef) continue;
        const previous = byRef.get(item.sourceRef);
        if (!previous || (!active(previous) && active(item))) byRef.set(item.sourceRef, item);
      }
      const statusOf = (item: ScratchpadItem) =>
        item.removedAt ? "removed" : item.status;
      const results: Array<{ sourceRef: string; id?: string; status: string }> = [];
      for (const raw of openInputs) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const entry = raw as Record<string, unknown>;
        const sourceRef =
          typeof entry.sourceRef === "string" ? entry.sourceRef.trim().slice(0, 200) : "";
        if (!sourceRef) continue;
        const existing = byRef.get(sourceRef);
        if (existing) {
          // A finished or removed entry stays finished: the watcher must not resurrect what
          // the user already ticked off or deleted.
          results.push({ sourceRef, id: existing.id, status: statusOf(existing) });
          continue;
        }
        const title = typeof entry.title === "string" ? entry.title.trim().slice(0, 200) : "";
        if (!title) throw new HttpFailure(400, "Invalid to-do title");
        const notes = typeof entry.notes === "string" ? entry.notes.trim().slice(0, 4000) : "";
        const now = new Date().toISOString();
        const item = store.saveScratchpad({
          id: randomUUID(),
          botId,
          title,
          status: "open",
          notes,
          createdAt: now,
          updatedAt: now,
          quadrant: scratchpadQuadrant(entry.quadrant) ?? DEFAULT_SCRATCHPAD_QUADRANT,
          source,
          sourceRef,
        });
        recordTodoActivity(store, "bot", item, "added");
        store.recordEvent("scratchpad.changed", botId, { botId });
        byRef.set(sourceRef, item);
        results.push({ sourceRef, id: item.id, status: "open" });
      }
      for (const raw of doneInputs) {
        const sourceRef = typeof raw === "string" ? raw.trim().slice(0, 200) : "";
        if (!sourceRef) continue;
        const existing = byRef.get(sourceRef);
        if (!existing || !active(existing) || existing.source !== source) continue;
        const item = store.updateScratchpad(botId, existing.id, { status: "done" });
        recordTodoActivity(store, "bot", item, "completed");
        store.recordEvent("scratchpad.changed", botId, { botId });
      }
      json(response, 200, { items: results });
      return;
    }
    if (url.pathname === "/api/bot-channels" && method === "GET") {
      const botId = url.searchParams.get("botId")?.trim() ?? "";
      if (!botId) throw new HttpFailure(400, "缺少 botId");
      json(response, 200, { cards: await botChannels.cards(botId) });
      return;
    }
    if (url.pathname === "/api/bot-channels/login/start" && method === "POST") {
      const input = await body(request);
      const result = await botChannels.loginStart(
        string(input.botId, "botId"),
        string(input.channel, "channel"),
      );
      json(response, 200, result);
      return;
    }
    if (url.pathname === "/api/bot-channels/login/wait" && method === "POST") {
      const input = await body(request);
      const sessionKey = typeof input.sessionKey === "string" ? input.sessionKey : undefined;
      const result = await botChannels.loginWait(
        string(input.botId, "botId"),
        string(input.channel, "channel"),
        sessionKey,
      );
      json(response, 200, result);
      return;
    }
    if (url.pathname === "/api/bot-channels/connect" && method === "POST") {
      const input = await body(request);
      const result = await botChannels.connectManual(
        string(input.botId, "botId"),
        string(input.channel, "channel"),
        input.fields,
      );
      json(response, 200, result);
      return;
    }
    if (url.pathname === "/api/bot-channels/disconnect" && method === "POST") {
      const input = await body(request);
      const result = await botChannels.disconnect(
        string(input.botId, "botId"),
        string(input.channel, "channel"),
      );
      json(response, 200, result);
      return;
    }
    if (url.pathname === "/api/bot-channels/owner-status" && method === "GET") {
      const botId = url.searchParams.get("botId") ?? "";
      const channel = url.searchParams.get("channel") ?? "";
      if (!store.get<Bot>("bots", botId)) throw new HttpFailure(404, "Bot not found");
      if (!(CHANNEL_IDS as readonly string[]).includes(channel))
        throw new HttpFailure(400, "不支持的渠道");
      const owner = await channelOwners.ownerInfo(channel);
      json(response, 200, {
        confirmed: Boolean(owner),
        ...(owner?.decidedAt ? { decidedAt: owner.decidedAt } : {}),
        ...(owner ? { how: owner.how } : {}),
      });
      return;
    }
    if (url.pathname === "/api/bot-channels/owner-code" && method === "POST") {
      const input = await body(request);
      const botId = string(input.botId, "botId");
      const channel = string(input.channel, "channel");
      if (!store.get<Bot>("bots", botId)) throw new HttpFailure(404, "Bot not found");
      if (!(CHANNEL_IDS as readonly string[]).includes(channel))
        throw new HttpFailure(400, "不支持的渠道");
      json(response, 200, channelOwners.createBindCode(channel));
      return;
    }
    if (url.pathname === "/api/bot-channels/retry" && method === "POST") {
      const input = await body(request);
      const result = await botChannels.retry(
        string(input.botId, "botId"),
        string(input.channel, "channel"),
      );
      json(response, 200, result);
      return;
    }
    if (url.pathname === "/api/model-settings/discover" && method === "POST") {
      if (!options.modelSettings?.discover)
        throw new HttpFailure(503, "Model discovery is unavailable");
      if (store.hasUnfinishedWork()) throw new HttpFailure(409, "请等待当前工作结束后刷新模型能力");
      json(response, 200, await options.modelSettings.discover());
      return;
    }
    if (url.pathname === "/api/model-settings/chain" && method === "POST") {
      if (!options.modelSettings?.saveChain)
        throw new HttpFailure(503, "Model settings are unavailable");
      if (store.hasUnfinishedWork()) throw new HttpFailure(409, "请等待当前工作结束后切换模型");
      const saved = await options.modelSettings.saveChain(await body(request));
      // MiniSkydive follows the global primary model by default; keep it in step right away.
      await skydiveModel.sync().catch(() => undefined);
      await syncLayeredModels();
      json(response, 200, saved);
      return;
    }
    if (url.pathname === "/api/model-settings/list-models" && method === "POST") {
      if (!options.modelSettings?.listModels)
        throw new HttpFailure(503, "Model discovery is unavailable");
      json(response, 200, await options.modelSettings.listModels(await body(request)));
      return;
    }
    if (url.pathname === "/api/model-settings" && (method === "GET" || method === "POST")) {
      if (!options.modelSettings) throw new HttpFailure(503, "Model settings are unavailable");
      // Model settings live in the kernel config; before the kernel is ready the shell
      // shows local data and reads these once the kernel reports ready.
      if (options.service.kernel.phase !== "ready")
        throw new HttpFailure(503, "本机内核还在启动，请稍候");
      if (method === "POST" && store.hasUnfinishedWork())
        throw new HttpFailure(409, "请等待当前工作结束后切换模型");
      let settingsResult: unknown;
      if (method === "GET") {
        settingsResult = await options.modelSettings.read();
      } else {
        settingsResult = await options.modelSettings.save(await body(request));
        await skydiveModel.sync().catch(() => undefined);
        await syncLayeredModels();
      }
      json(response, 200, settingsResult);
      return;
    }
    if (method === "GET" && url.pathname === "/api/events") {
      const cursor = Number(
        request.headers["last-event-id"] ?? url.searchParams.get("after") ?? "0",
      );
      if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > store.cursor()) {
        throw new HttpFailure(400, "Invalid event cursor");
      }
      response.writeHead(200, { "content-type": "text/event-stream", "x-accel-buffering": "no" });
      streams.add(response);
      let last = cursor;
      // Transport liveness only; no state reads or native status polling.
      const heartbeat = setInterval(() => {
        if (!response.destroyed && !response.writableEnded) response.write(": heartbeat\n\n");
      }, 15_000);
      const detach = () => {
        clearInterval(heartbeat);
        store.off("event", send);
        streams.delete(response);
      };
      const send = (event: ProductEvent) => {
        if (event.cursor <= last || response.destroyed || response.writableEnded) return;
        if (last < store.eventFloor()) {
          const head = store.cursor();
          last = head;
          if (
            !response.write(
              `id: ${head}\nevent: change\ndata: ${JSON.stringify({
                cursor: head,
                type: "journal.reset",
                entityId: "journal",
                data: { floor: store.eventFloor() },
                createdAt: Date.now(),
              })}\n\n`,
            )
          ) {
            detach();
            response.end();
          }
          return;
        }
        last = event.cursor;
        if (
          !response.write(`id: ${event.cursor}\nevent: change\ndata: ${JSON.stringify(event)}\n\n`)
        ) {
          // Slow consumers reconnect from their last received cursor.
          // Detach synchronously: another event in this transaction can arrive
          // before Node emits the response's close event.
          detach();
          response.end();
        }
      };
      store.on("event", send);
      response.on("close", detach);
      response.on("error", detach);
      if (last < store.eventFloor()) {
        send({
          cursor: store.cursor(),
          type: "journal.reset",
          entityId: "journal",
          data: {},
          createdAt: Date.now(),
        });
      }
      // Subscribe before replay: synchronous transactions cannot fall into a
      // replay/subscription gap, and cursor deduplication handles overlap.
      for (;;) {
        const page = store.eventsAfter(last);
        for (const event of page) {
          send(event);
          if (response.writableEnded) return;
        }
        if (!page.length) break;
      }
      response.write(": connected\n\n");
      return;
    }
    if (method === "POST" && url.pathname === "/api/conversations") {
      const input = await body(request);
      if (!Array.isArray(input.botIds) || !input.botIds.every((id) => typeof id === "string")) {
        throw new HttpFailure(400, "Expected Bot members");
      }
      // A client nonce pins the new session: a retried acceptance reuses the same
      // conversation instead of opening a second one for the same draft.
      const id =
        typeof input.clientNonce === "string" && input.clientNonce.length <= 200
          ? sessionIdFor(input.botIds as string[], input.clientNonce)
          : undefined;
      const conversation = store.createConversation(
        string(input.kind, "kind") as Conversation["kind"],
        input.botIds,
        string(input.title, "title"),
        id,
      );
      json(response, 201, conversation);
      return;
    }
    const clearConversation = /^\/api\/conversations\/([^/]+)\/clear$/.exec(url.pathname);
    if (method === "POST" && clearConversation) {
      const id = decodeURIComponent(clearConversation[1]!);
      const conversation = store.get<Conversation>("conversations", id);
      if (!conversation) throw new HttpFailure(404, "Unknown conversation");
      if (conversation.goalId) throw new HttpFailure(409, "项目群会话不可清空");
      if (
        store
          .list<Task>("tasks")
          .some(
            (task) =>
              task.conversationId === id &&
              ["queued", "running", "waiting", "stopping"].includes(task.status),
          )
      ) {
        throw new HttpFailure(409, "请先停止这个会话中的任务再清空");
      }
      if (!options.service.kernel) throw new HttpFailure(503, "Kernel unavailable");
      // The native reset writes a context boundary while retaining the transcript.
      // Hiding product messages alone would leave the previous prompt active.
      for (const botId of conversation.botIds) {
        await options.service.kernel.request("sessions.reset", {
          key: store.engineSessionKey(id, botId),
          reason: "reset",
        });
      }
      store.clearConversation(id);
      json(response, 200, { ok: true });
      return;
    }
    const retryTurn = /^\/api\/conversations\/([^/]+)\/retry$/.exec(url.pathname);
    if (method === "POST" && retryTurn) {
      const id = decodeURIComponent(retryTurn[1]!);
      if (!store.get<Conversation>("conversations", id))
        throw new HttpFailure(404, "Unknown conversation");
      const input = await body(request);
      json(
        response,
        202,
        await options.service.retryTurn({
          conversationId: id,
          botId: string(input.botId, "botId"),
          messageId: string(input.messageId, "messageId"),
        }),
      );
      return;
    }
    const editTurn = /^\/api\/conversations\/([^/]+)\/edit$/.exec(url.pathname);
    if (method === "POST" && editTurn) {
      const id = decodeURIComponent(editTurn[1]!);
      if (!store.get<Conversation>("conversations", id))
        throw new HttpFailure(404, "Unknown conversation");
      const input = await body(request);
      json(
        response,
        202,
        await options.service.editTurn({
          conversationId: id,
          botId: string(input.botId, "botId"),
          messageId: string(input.messageId, "messageId"),
          text: string(input.text, "text"),
        }),
      );
      return;
    }
    const turnTitlesRoute = /^\/api\/conversations\/([^/]+)\/turn-titles$/.exec(url.pathname);
    if (method === "POST" && turnTitlesRoute) {
      const id = decodeURIComponent(turnTitlesRoute[1]!);
      if (!store.get("conversations", id)) throw new HttpFailure(404, "Unknown conversation");
      const input = await body(request);
      const messageIds = Array.isArray(input.messageIds)
        ? input.messageIds.filter((entry): entry is string => typeof entry === "string")
        : [];
      if (!messageIds.length) throw new HttpFailure(400, "messageIds is required");
      // Naming is a side call to the model the kernel already runs on; a failure just leaves
      // those turns showing their own opening words.
      const named = await nameTurnTitles(
        { store, conversationId: id, messageIds },
        await readKernelConfig(options.kernelConfigPath),
      );
      json(response, 200, { named });
      return;
    }
    const conversationRoute = /^\/api\/conversations\/([^/]+)$/.exec(url.pathname);
    if (conversationRoute && method === "GET") {
      const conversation = store.get<Conversation>(
        "conversations",
        decodeURIComponent(conversationRoute[1]!),
      );
      if (!conversation) throw new HttpFailure(404, "Conversation not found");
      json(response, 200, conversation);
      return;
    }
    if (conversationRoute && (method === "PATCH" || method === "DELETE")) {
      const id = decodeURIComponent(conversationRoute[1]!);
      const conversation = store.get<Conversation>("conversations", id);
      if (!conversation) throw new HttpFailure(404, "Conversation not found");
      // A private conversation is one task session: it owns a title and an archived
      // mark, while its members are fixed by the Bot it belongs to.
      if (conversation.kind === "private" && (method === "PATCH" || method === "DELETE")) {
        const patch = method === "PATCH" ? await body(request) : {};
        if (
          patch.title !== undefined &&
          (typeof patch.title !== "string" || !patch.title.trim() || patch.title.length > 100)
        ) {
          throw new HttpFailure(400, "Invalid conversation title");
        }
        if (patch.botIds !== undefined)
          throw new HttpFailure(400, "A private conversation keeps its Bot");
        // The owning Bot must still exist: a rename never transfers a session to another member.
        if (!store.get<Bot>("bots", conversation.botIds[0] ?? ""))
          throw new HttpFailure(404, "Unknown Bot");
        // A Bot's own conversation is its home thread, not a task session: it cannot be
        // deleted away. Task sessions are the ones the session list can destroy.
        const main = store.privateConversation(conversation.botIds[0] ?? "");
        if (main.id === conversation.id)
          throw new HttpFailure(404, method === "DELETE" ? "主会话不可删除" : "主会话不可归档");
        const working = store
          .list<Task>("tasks")
          .filter(
            (task) =>
              task.conversationId === conversation.id &&
              ["queued", "running", "waiting", "stopping"].includes(task.status),
          );
        if (method === "DELETE") {
          // A running task would otherwise be erased from under itself: stop it first.
          for (const task of working) await options.service.cancel(task.id);
          store.deleteConversation(conversation.id);
          json(response, 200, { ok: true, id: conversation.id });
          return;
        }
        if (patch.archived === true && conversation.archivedAt === undefined && working.length) {
          // Archiving a session that is still working would hide a task that keeps running.
          throw new HttpFailure(409, "请先停止这个会话中的任务再归档");
        }
        json(
          response,
          200,
          store.put("conversations", {
            ...conversation,
            ...(typeof patch.title === "string" ? { title: patch.title.trim() } : {}),
            ...(patch.archived === true ? { archivedAt: Date.now() } : {}),
            ...(patch.archived === false ? { archivedAt: undefined } : {}),
            updatedAt: Date.now(),
          }),
        );
        return;
      }
      if (conversation?.kind !== "group") throw new HttpFailure(404, "Group not found");
      if (conversation.goalId && method === "DELETE") throw new HttpFailure(409, "项目群会话不可删除");
      if (method === "DELETE") {
        // 删除群聊不做保留：先停掉还在跑的任务，再把群聊连同历史记录一起销毁。
        await Promise.all(
          store
            .find<Task>("tasks", "conversationId", id)
            .filter((task) => ["queued", "running", "waiting", "stopping"].includes(task.status))
            .map((task) => options.service.cancel(task.id)),
        );
        store.deleteConversation(conversation.id);
        json(response, 200, { ok: true, id: conversation.id });
        return;
      }
      const input = await body(request);
      if (
        input.title !== undefined &&
        (typeof input.title !== "string" || !input.title.trim() || input.title.length > 80)
      ) {
        throw new HttpFailure(400, "Invalid group name");
      }
      if (
        input.botIds !== undefined &&
        (!Array.isArray(input.botIds) ||
          input.botIds.length < 2 ||
          input.botIds.length > 10 ||
          new Set(input.botIds).size !== input.botIds.length ||
          !input.botIds.every(
            (botId) => typeof botId === "string" && store.get<Bot>("bots", botId),
          ) ||
          new Set((input.botIds as string[]).map((botId) => store.spaceIdForBot(botId))).size !== 1)
      ) {
        throw new HttpFailure(400, "Invalid group members");
      }
      if (
        input.expectedBotIds !== undefined &&
        (!Array.isArray(input.expectedBotIds) ||
          input.expectedBotIds.length !== conversation.botIds.length ||
          !conversation.botIds.every((id) => (input.expectedBotIds as unknown[]).includes(id)))
      ) {
        throw new HttpFailure(409, "Group members changed; reload before editing");
      }
      if (input.pinned !== undefined && typeof input.pinned !== "boolean")
        throw new HttpFailure(400, "Invalid pinned state");
      if (input.archived !== undefined && typeof input.archived !== "boolean")
        throw new HttpFailure(400, "Invalid archive state");
      if (
        input.sectionId !== undefined &&
        input.sectionId !== null &&
        (typeof input.sectionId !== "string" ||
          (store.get<BotSection>("botSections", input.sectionId)?.spaceId ?? "local") !==
            (conversation.spaceId ?? "local"))
      ) {
        throw new HttpFailure(400, "Unknown section");
      }
      const members = input.botIds as string[] | undefined;
      const archive = input.archived === true;
      // Reuse the existing cancellation path before removing a member: native
      // abort still needs its current conversation membership/session identity.
      const removed = new Set(
        archive
          ? conversation.botIds
          : conversation.botIds.filter((id) => members && !members.includes(id)),
      );
      await Promise.all(
        store
          .find<Task>("tasks", "conversationId", id)
          .filter(
            (task) =>
              removed.has(task.botId) &&
              ["queued", "running", "waiting", "stopping"].includes(task.status),
          )
          .map((task) => options.service.cancel(task.id)),
      );
      if (
        conversation.sharedGroupId &&
        (typeof input.title === "string" || members !== undefined)
      ) {
        // A shared group owns its title and Bot roster: apply the edit there so remote
        // members, guest agents and system messages stay in step with the host's group.
        await requireRemoteGroups().updateGroup(conversation.sharedGroupId, {
          ...(typeof input.title === "string" ? { title: input.title } : {}),
          ...(members ? { botIds: members } : {}),
        });
      }
      const current = store.get<Conversation>("conversations", id) ?? conversation;
      const updated = store.put<Conversation>("conversations", {
        ...current,
        ...(typeof input.title === "string" ? { title: input.title.trim() } : {}),
        ...(members ? { botIds: members } : {}),
        ...(typeof input.pinned === "boolean" ? { pinned: input.pinned } : {}),
        ...(input.sectionId !== undefined
          ? { sectionId: typeof input.sectionId === "string" ? input.sectionId : undefined }
          : {}),
        ...(archive
          ? { archivedAt: Date.now() }
          : input.archived === false
            ? { archivedAt: undefined }
            : {}),
        updatedAt: Date.now(),
      });
      // A project group's name is the goal's name: keep both rows in step.
      if (updated.goalId && typeof input.title === "string") {
        const goal = store.get<Goal>("goals", updated.goalId);
        if (goal && goal.title !== updated.title)
          store.saveGoal({ ...goal, title: updated.title, updatedAt: Date.now() });
      }
      json(response, 200, updated);
      return;
    }
    const privateConversation = /^\/api\/bots\/([^/]+)\/private-conversation$/.exec(url.pathname);
    if (method === "POST" && privateConversation) {
      json(response, 200, store.privateConversation(privateConversation[1]));
      return;
    }
    const backgroundSession = /^\/api\/conversations\/([^/]+)\/background-session$/.exec(url.pathname);
    if (method === "POST" && backgroundSession) {
      const origin = store.get<Conversation>("conversations", decodeURIComponent(backgroundSession[1]));
      if (origin?.kind !== "private" || origin.botIds.length !== 1) throw new HttpFailure(400, "Select a Bot conversation");
      const input = await body(request);
      const title = typeof input.title === "string" ? input.title.slice(0, 100) : "后台任务";
      const id = `background-${randomUUID()}`;
      const execution = store.createConversation("private", origin.botIds, title, id);
      store.put("conversations", { ...execution, backgroundTaskFor: { originConversationId: origin.id, submissionId: id } });
      json(response, 201, { id: execution.id });
      return;
    }
    const memory =
      /^\/api\/bots\/([^/]+)\/memory(?:\/(search|source|forget-preview|forget-backup|forget-apply|forget-restore|recoveries))?$/.exec(
        url.pathname,
      );
    if (
      memory &&
      ((method === "GET" && (!memory[2] || memory[2] === "recoveries")) ||
        (method === "POST" && memory[2] && memory[2] !== "recoveries"))
    ) {
      const memories = options.service.memories;
      if (!memories) throw new HttpFailure(503, "Memory management is unavailable");
      if (!memory[2]) {
        json(response, 200, await memories.health(memory[1]));
        return;
      }
      if (memory[2] === "recoveries") {
        json(response, 200, memories.recoveries(memory[1]));
        return;
      }
      const input = await body(request);
      if (memory[2] === "search") {
        json(
          response,
          200,
          await memories.search(memory[1], {
            query: string(input.query, "query"),
            ...(input.limit !== undefined ? { limit: input.limit as number } : {}),
            ...(input.cursor !== undefined ? { cursor: string(input.cursor, "cursor") } : {}),
            ...(input.sources !== undefined
              ? { sources: input.sources as MemoryQuery["sources"] }
              : {}),
          }),
        );
      } else if (memory[2] === "forget-preview") {
        if (input.allowKernelPause !== true)
          throw new HttpFailure(400, "Memory preview requires explicit kernel pause");
        json(
          response,
          200,
          await memories.previewForget(memory[1], input.conversationIds as string[]),
        );
      } else if (memory[2] === "forget-backup") {
        if (input.allowKernelPause !== true)
          throw new HttpFailure(400, "Memory recovery preparation requires explicit kernel pause");
        json(
          response,
          200,
          await memories.prepareForget(
            memory[1],
            string(input.previewId, "previewId"),
            string(input.digest, "digest"),
          ),
        );
      } else if (memory[2] === "forget-apply") {
        if (input.allowKernelPause !== true || input.confirmForget !== true)
          throw new HttpFailure(400, "Forgetting requires explicit confirmation and kernel pause");
        json(
          response,
          200,
          await memories.applyForget(
            memory[1],
            string(input.previewId, "previewId"),
            string(input.digest, "digest"),
          ),
        );
      } else if (memory[2] === "forget-restore") {
        if (input.confirmRestore !== true)
          throw new HttpFailure(400, "Restoring a recovery copy requires explicit confirmation");
        json(
          response,
          200,
          await memories.restoreForget(memory[1], string(input.previewId, "previewId")),
        );
      } else {
        json(
          response,
          200,
          await memories.get(
            memory[1],
            memoryReference(input.reference),
            input.from as number | undefined,
          ),
        );
      }
      return;
    }
    if (method === "GET" && url.pathname === "/api/authorizations") {
      if (!options.authorizations) throw new HttpFailure(503, "Account sign-in is unavailable");
      json(
        response,
        200,
        await withConnectionReadiness(options, await options.authorizations.read()),
      );
      return;
    }
    const authorizationStart = /^\/api\/authorizations\/([^/]+)\/start$/.exec(url.pathname);
    if (method === "POST" && authorizationStart) {
      if (!options.authorizations) throw new HttpFailure(503, "Account sign-in is unavailable");
      json(
        response,
        201,
        await options.authorizations.start(decodeURIComponent(authorizationStart[1])),
      );
      return;
    }
    const authorizationCode = /^\/api\/authorizations\/([^/]+)\/code$/.exec(url.pathname);
    if (method === "POST" && authorizationCode) {
      if (!options.authorizations) throw new HttpFailure(503, "Account sign-in is unavailable");
      const input = await body(request);
      json(
        response,
        200,
        await options.authorizations.complete(
          decodeURIComponent(authorizationCode[1]),
          string(input.code, "code"),
          input.issuer === undefined ? undefined : string(input.issuer, "issuer"),
        ),
      );
      return;
    }
    const authorizationRevoke = /^\/api\/authorizations\/([^/]+)\/revoke$/.exec(url.pathname);
    if (method === "POST" && authorizationRevoke) {
      if (!options.authorizations) throw new HttpFailure(503, "Account sign-in is unavailable");
      const input = await body(request);
      if (input.confirmed !== true) throw new HttpFailure(400, "Confirm credential removal");
      json(
        response,
        200,
        await options.authorizations.revoke(decodeURIComponent(authorizationRevoke[1])),
      );
      return;
    }
    // Cancelling is its own path, as the recipe and the workbench client spell it.
    const authorizationAttempt = /^\/api\/authorizations\/attempts\/([^/]+)(\/cancel)?$/.exec(
      url.pathname,
    );
    if (authorizationAttempt) {
      if (!options.authorizations) throw new HttpFailure(503, "Account sign-in is unavailable");
      const id = decodeURIComponent(authorizationAttempt[1]);
      const suffix = authorizationAttempt[2];
      if (method === "POST" && (suffix === "/cancel" || !suffix)) {
        await options.authorizations.cancel(id);
        const cancelled = options.authorizations.attempt(id);
        if (!cancelled) throw new HttpFailure(404, "Unknown sign-in attempt");
        json(response, 200, cancelled);
        return;
      }
      if (method !== "GET" || suffix) throw new HttpFailure(404, "Unknown endpoint");
      const requested = Number(url.searchParams.get("timeoutMs") ?? "60000");
      if (!Number.isFinite(requested) || requested < 0)
        throw new HttpFailure(400, "Invalid sign-in wait");
      const settled = await options.authorizations.wait(id, requested);
      if (!settled) throw new HttpFailure(404, "Unknown sign-in attempt");
      json(response, 200, settled);
      return;
    }
    if (url.pathname === "/api/connections" && (method === "GET" || method === "POST")) {
      if (!options.connections) throw new HttpFailure(503, "Connection management is unavailable");
      if (method === "POST") {
        await options.connections.add((await body(request)) as ServiceConnectionInput);
      }
      json(response, method === "POST" ? 201 : 200, await options.connections.list());
      return;
    }
    const connectionAccess = /^\/api\/connections\/([^/]+)\/access$/.exec(url.pathname);
    if (method === "POST" && connectionAccess) {
      if (!options.connections) throw new HttpFailure(503, "Connection management is unavailable");
      const input = await body(request);
      if (typeof input.enabled !== "boolean")
        throw new HttpFailure(400, "Expected enabled boolean");
      await options.connections.setEnabled(decodeURIComponent(connectionAccess[1]), input.enabled);
      json(response, 200, await options.connections.list());
      return;
    }
    const connectionEdit = /^\/api\/connections\/([^/]+)\/(update|remove)$/.exec(url.pathname);
    if (method === "POST" && connectionEdit) {
      if (!options.connections) throw new HttpFailure(503, "Connection management is unavailable");
      const input = await body(request);
      const name = decodeURIComponent(connectionEdit[1]);
      if (connectionEdit[2] === "remove") {
        if (input.confirmed !== true) throw new HttpFailure(400, "Confirm connection removal");
        await options.connections.remove(name);
      } else await options.connections.update(name, input as ServiceConnectionUpdate);
      json(response, 200, await options.connections.list());
      return;
    }
    if (
      (url.pathname === "/api/abilities" && (method === "GET" || method === "POST")) ||
      (url.pathname === "/api/abilities/refresh" && method === "POST")
    ) {
      if (!options.service.abilities)
        throw new HttpFailure(503, "Capability management is unavailable");
      if (method === "GET" && url.searchParams.get("methods") === "1") {
        const abilities = options.service.abilities;
        json(response, 200, options.service.kernel.phase === "ready"
          ? await abilities.listSharedMethods()
          : abilities.listSharedCached().filter((item) => item.kind === "method"));
        return;
      }
      // `?cached=1` returns the inventory saved by the last full read without asking the
      // kernel for tools.catalog, whose scan stalls the kernel main thread for seconds.
      const cached = method === "GET" && url.searchParams.get("cached") === "1";
      json(
        response,
        200,
        cached
          ? options.service.abilities.listSharedCached()
          : await (method === "GET"
              ? options.service.abilities.listShared()
              : options.service.abilities.refreshShared()),
      );
      return;
    }
    const sharedCapabilityAccess = /^\/api\/abilities\/([^/]+)\/access$/.exec(url.pathname);
    if (method === "POST" && sharedCapabilityAccess) {
      if (!options.service.abilities)
        throw new HttpFailure(503, "Capability management is unavailable");
      const input = await body(request);
      if (typeof input.enabled !== "boolean") throw new HttpFailure(400, "Expected enabled state");
      json(
        response,
        200,
        await options.service.abilities.setSharedEnabled(
          decodeURIComponent(sharedCapabilityAccess[1]),
          input.enabled,
        ),
      );
      return;
    }
    const capabilityRefresh = /^\/api\/bots\/([^/]+)\/abilities\/refresh$/.exec(url.pathname);
    if (method === "POST" && capabilityRefresh) {
      if (!options.service.abilities)
        throw new HttpFailure(503, "Capability management is unavailable");
      json(response, 200, await options.service.abilities.refresh(capabilityRefresh[1]));
      return;
    }
    const capabilityAccess = /^\/api\/bots\/([^/]+)\/abilities\/([^/]+)\/access$/.exec(
      url.pathname,
    );
    if (method === "POST" && capabilityAccess) {
      if (!options.service.abilities)
        throw new HttpFailure(503, "Capability management is unavailable");
      const input = await body(request);
      if (typeof input.enabled !== "boolean") throw new HttpFailure(400, "Expected enabled state");
      json(
        response,
        200,
        await options.service.abilities.setEnabled(
          decodeURIComponent(capabilityAccess[2]),
          capabilityAccess[1],
          input.enabled,
        ),
      );
      return;
    }
    const figure = /^\/api\/figures\/([0-9a-f][0-9a-f-]{7,63})$/.exec(url.pathname);
    if (method === "GET" && figure) {
      const stored = store.get<{
        id: string;
        title: string;
        code: string;
        format: string;
        loadingMessages?: string[];
      }>("figures", figure[1]!);
      if (!stored) throw new HttpFailure(404, "Unknown figure");
      json(response, 200, {
        title: stored.title,
        code: stored.code,
        format: stored.format,
        ...(stored.loadingMessages ? { loadingMessages: stored.loadingMessages } : {}),
      });
      return;
    }
    const widget = /^\/api\/messages\/([^/]+)\/widgets\/([^/]+)$/.exec(url.pathname);
    if (method === "GET" && widget) {
      const message = store.get<Message>("messages", decodeURIComponent(widget[1]));
      const block = message?.blocks.find(
        (item) => item.id === decodeURIComponent(widget[2]) && item.kind === "widget",
      );
      if (
        !message ||
        !store.get("conversations", message.conversationId) ||
        block?.kind !== "widget"
      ) {
        throw new HttpFailure(404, "Unknown preview");
      }
      const document = await options.service.kernel.request<{ html: string }>(
        "canvas.document.view",
        {
          docId: block.docId,
          sessionKey: block.sessionKey,
        },
      );
      if (typeof document.html !== "string") throw new HttpFailure(502, "Preview is unavailable");
      const conversation = store.get<Conversation>("conversations", message.conversationId);
      const restrictedGroup = Boolean(conversation?.sharedGroupId) || isRestrictedGroupWidgetSession(block.sessionKey);
      const html = restrictedGroup
        ? document.html
        : await prepareWidgetHtml(block.sessionKey, document.html);
      json(response, 200, { html });
      return;
    }
    const messages = /^\/api\/conversations\/([^/]+)\/messages$/.exec(url.pathname);
    if (method === "GET" && messages) {
      if (!store.get("conversations", messages[1]))
        throw new HttpFailure(404, "Unknown conversation");
      const after = url.searchParams.has("after")
        ? Number(url.searchParams.get("after"))
        : undefined;
      const cursor = store.cursor();
      if (after !== undefined && (!Number.isSafeInteger(after) || after < 0 || after > cursor))
        throw new HttpFailure(400, "Invalid message cursor");
      const limitParam = url.searchParams.get("limit");
      const limit = limitParam === null ? undefined : Number(limitParam);
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 500))
        throw new HttpFailure(400, "Invalid message limit");
      const before = url.searchParams.has("before")
        ? Number(url.searchParams.get("before"))
        : undefined;
      if (before !== undefined && (!Number.isSafeInteger(before) || before < 0))
        throw new HttpFailure(400, "Invalid message cursor");
      const around = url.searchParams.get("around") ?? undefined;
      let cached = transcripts.get(messages[1]);
      if (!cached) {
        cached = {
          base: cursor,
          dirty: true,
          reset: false,
          rows: new Map(),
          removed: new Map(),
          artifacts: [],
        };
        transcripts.set(messages[1], cached);
        if (transcripts.size > TRANSCRIPT_CACHE_SIZE)
          transcripts.delete(transcripts.keys().next().value!);
      } else {
        transcripts.delete(messages[1]);
        transcripts.set(messages[1], cached);
      }
      if (cached.dirty) {
        const history = store.visibleMessages(messages[1]);
        const next = new Map<string, TranscriptRow>();
        const fileIds = new Set<string>();
        for (const message of history) {
          // Keep a single copy of each revision, including after structural edits.
          const previous = cached.rows.get(message.id);
          next.set(message.id, previous && isDeepStrictEqual(previous.message, message)
            ? previous
            : { message, cursor });
          for (const block of message.blocks) if (block.kind === "file") fileIds.add(block.artifactId);
          cached.removed.delete(message.id);
        }
        for (const id of cached.rows.keys()) if (!next.has(id)) cached.removed.set(id, cursor);
        cached.rows = next;
        cached.artifacts = [...fileIds].flatMap((id) => {
          const file = store.get<Artifact>("artifacts", id);
          return file ? [file] : [];
        });
        if (cached.reset) cached.base = cursor;
        cached.dirty = false;
        cached.reset = false;
      }
      const reset = after === undefined || after < cached.base || after < store.eventFloor();
      const rows = [...cached.rows.values()];
      // A page request returns a contiguous slice of the visible transcript in reading order.
      // `pageStart` is the slice's index in the whole transcript, so sequence numbers stay
      // absolute and `before=pageStart` fetches exactly the pages above it.
      let selected = rows;
      let pageStart: number | undefined;
      let olderBefore: number | null = null;
      if (after !== undefined) {
        selected = rows.filter((row) => reset || row.cursor > after);
      } else if (limit !== undefined || before !== undefined || around !== undefined) {
        const pageSize = limit ?? TRANSCRIPT_PAGE_SIZE;
        let end = rows.length;
        let start: number;
        if (around !== undefined) {
          const found = rows.findIndex((row) => row.message.id === around);
          start =
            found >= 0
              ? Math.max(0, found - Math.floor(pageSize / 2))
              : Math.max(0, rows.length - pageSize);
          end = Math.min(rows.length, start + pageSize);
        } else {
          if (before !== undefined) end = Math.min(before, rows.length);
          start = Math.max(0, end - pageSize);
        }
        start = alignPageToTurnStart(rows, start);
        selected = rows.slice(start, end);
        pageStart = start;
        olderBefore = start > 0 ? start : null;
      }
      json(response, 200, {
        messages: selected.map((row) => row.message),
        artifacts: cached.artifacts,
        cursor,
        reset,
        removedMessageIds: reset
          ? []
          : [...cached.removed].filter(([, revision]) => revision > after!).map(([id]) => id),
        ...(pageStart !== undefined ? { pageStart, olderBefore } : {}),
      });
      return;
    }
    const queueMessageAction = /^\/api\/queues\/([^/]+)\/messages\/([^/]+)\/(send|withdraw)$/.exec(
      url.pathname,
    );
    if (method === "POST" && queueMessageAction) {
      const conversationId = decodeURIComponent(queueMessageAction[1]);
      const id = decodeURIComponent(queueMessageAction[2]);
      if (queueMessageAction[3] === "send") {
        const outcome = await options.service.sendQueuedNow(conversationId, id);
        json(response, 202, {
          ok: true,
          sent: outcome.sent,
          ...(outcome.sent ? {} : { reason: outcome.reason }),
        });
        return;
      }
      json(response, 200, { item: options.service.withdrawQueuedMessage(conversationId, id) });
      return;
    }
    const queueMessage = /^\/api\/queues\/([^/]+)\/messages\/([^/]+)$/.exec(url.pathname);
    if (method === "DELETE" && queueMessage) {
      options.service.removeQueuedMessage(
        decodeURIComponent(queueMessage[1]),
        decodeURIComponent(queueMessage[2]),
      );
      json(response, 200, { ok: true });
      return;
    }
    const queueReorder = /^\/api\/queues\/([^/]+)\/reorder$/.exec(url.pathname);
    if (method === "POST" && queueReorder) {
      const input = await body(request);
      if (!Array.isArray(input.ids) || !input.ids.every((id) => typeof id === "string"))
        throw new HttpFailure(400, "Invalid queue order");
      json(response, 200, {
        items: options.service.reorderQueue(
          decodeURIComponent(queueReorder[1]),
          input.ids as string[],
        ),
      });
      return;
    }
    if (method === "POST" && url.pathname === "/api/submissions") {
      const input = await body(request);
      // Live steering and playback receipts cannot be represented by a waiting text message.
      if (options.service.kernel.phase !== "ready" && (input.queueMode || input.voicePlayback))
        throw new HttpFailure(503, "本机内核还在启动，消息已保留为草稿，稍后重试即可");
      if (
        input.voicePlayback !== undefined &&
        (!input.voicePlayback ||
          typeof input.voicePlayback !== "object" ||
          typeof (input.voicePlayback as Record<string, unknown>).messageId !== "string" ||
          typeof (input.voicePlayback as Record<string, unknown>).heardText !== "string")
      )
        throw new HttpFailure(400, "Invalid voice playback receipt");
      if (
        input.queueMode !== undefined &&
        input.queueMode !== "followup" &&
        input.queueMode !== "steer"
      )
        throw new HttpFailure(400, "Invalid input mode");
      if (
        input.attachmentIds !== undefined &&
        (!Array.isArray(input.attachmentIds) ||
          !input.attachmentIds.every((id) => typeof id === "string"))
      )
        throw new HttpFailure(400, "Invalid attachment identities");
      if (
        input.contextSourceIds !== undefined &&
        (!Array.isArray(input.contextSourceIds) ||
          input.contextSourceIds.length > 64 ||
          !input.contextSourceIds.every((id) => typeof id === "string"))
      )
        throw new HttpFailure(400, "Invalid context sources");
      const submissionId = string(input.submissionId, "submissionId");
      const draft = queueDraft(input);
      const rawMessage =
        typeof input.message === "string" ? input.message : string(input.message, "message");
      const botId = string(input.botId, "botId");
      const contextSourceIds = Array.isArray(input.contextSourceIds)
        ? await grantContextSources(
            options.warehouse?.service,
            botId,
            input.contextSourceIds as string[],
          )
        : [];
      const contextSources = contextSourceRefs(options.warehouse?.service, contextSourceIds);
      const botMentions = mentionedBotRefs(store, input.mentions);
      const mentionRefs = mentionedRefs(store, input.mentions);
      const outcome = await options.service.submitFromUser({
        submissionId,
        ...(input.replyToMessageId !== undefined
          ? { replyToMessageId: string(input.replyToMessageId, "replyToMessageId") }
          : {}),
        ...(input.replyQuote !== undefined
          ? { replyQuote: string(input.replyQuote, "replyQuote") }
          : {}),
        conversationId: string(input.conversationId, "conversationId"),
        botId,
        message: withBotMentionTokens(store, rawMessage, input.mentions),
        ...(input.voicePlayback
          ? { voicePlayback: input.voicePlayback as { messageId: string; heardText: string } }
          : {}),
        ...(input.queueMode ? { queueMode: input.queueMode as "followup" | "steer" } : {}),
        ...(input.attachmentIds ? { attachmentIds: input.attachmentIds as string[] } : {}),
        ...(contextSourceIds.length ? { contextSourceIds } : {}),
        ...(contextSources.length ? { contextSources } : {}),
        ...(botMentions.length ? { botMentions } : {}),
        ...(mentionRefs.length ? { mentionRefs } : {}),
        ...(input.reportConversationId !== undefined
          ? { reportConversationId: string(input.reportConversationId, "reportConversationId") }
          : {}),
        ...draft,
      });
      if (outcome.queued) {
        json(response, 202, { queued: true, queueItem: outcome.item });
        return;
      }
      const task = outcome.task;
      // The acceptance receipt carries where the message sits and which run it started,
      // so a sender needs no second request for the task and the whole transcript.
      json(response, 202, {
        ...task,
        runId: store.get<SubmissionRecord>("submissions", submissionId)!.engineRunId,
        seq: inputSeq(store, task.conversationId, `input:${submissionId}`),
      });
      return;
    }
    if (method === "POST" && url.pathname === "/api/group-submissions") {
      const input = await body(request);
      if (
        input.queueMode !== undefined &&
        input.queueMode !== "followup" &&
        input.queueMode !== "steer"
      )
        throw new HttpFailure(400, "Invalid input mode");
      if (!Array.isArray(input.botIds) || !input.botIds.every((id) => typeof id === "string")) {
        throw new HttpFailure(400, "Expected group recipients");
      }
      if (
        input.attachmentIds !== undefined &&
        (!Array.isArray(input.attachmentIds) ||
          !input.attachmentIds.every((id) => typeof id === "string"))
      )
        throw new HttpFailure(400, "Invalid attachment identities");
      if (
        input.contextSourceIds !== undefined &&
        (!Array.isArray(input.contextSourceIds) ||
          input.contextSourceIds.length > 64 ||
          !input.contextSourceIds.every((id) => typeof id === "string"))
      )
        throw new HttpFailure(400, "Invalid context sources");
      const submissionId = string(input.submissionId, "submissionId");
      const conversationId = string(input.conversationId, "conversationId");
      const message =
        typeof input.message === "string" ? input.message : string(input.message, "message");
      let botIds = input.botIds;
      // A shared group only wakes the Bots named with @, including when the owner types
      // in the host's own window; a message that names none is chat only.
      const sharedConversation = store.get<Conversation>("conversations", conversationId);
      if (options.service.kernel.phase !== "ready" && (input.queueMode || sharedConversation?.sharedGroupId))
        throw new HttpFailure(503, "本机内核还在启动，消息已保留为草稿，稍后重试即可");
      if (sharedConversation?.sharedGroupId && options.remoteGroups) {
        const matched = options.remoteGroups.ownerRecipients(conversationId, message) ?? [];
        // Record the owner's own message first so the Bot's turn sees the owner's name as
        // the sender; submitGroup keeps this row intact.
        const recorded = options.remoteGroups.recordOwnerMessage(
          conversationId,
          submissionId,
          message,
        );
        if (!matched.length) {
          if (recorded) {
            json(response, 202, { outcomes: [], seq: recorded.seq });
            return;
          }
        }
        botIds = matched;
      } else if (sharedConversation?.kind === "group") {
        // A local group wakes only the members this message names with @ (`@everyone` wakes
        // them all); a message that names nobody stays in the room as chat.
        const members = sharedConversation.botIds
          .map((id) => store.get<Bot>("bots", id))
          .filter((bot): bot is Bot => Boolean(bot))
          .map((bot) => ({ id: bot.id, name: bot.name }));
        botIds = resolveGroupTargets({
          text: message,
          members,
          mentions: Array.isArray(input.mentions)
            ? (input.mentions as (string | { kind?: string; id?: string })[])
            : [],
        }).botIds;
      }
      const requestedSourceIds = Array.isArray(input.contextSourceIds)
        ? (input.contextSourceIds as string[])
        : [];
      const grantedSourceIds = new Set<string>();
      for (const targetBotId of botIds) {
        for (const id of await grantContextSources(
          options.warehouse?.service,
          targetBotId,
          requestedSourceIds,
        )) {
          grantedSourceIds.add(id);
        }
      }
      const contextSourceIds = [...grantedSourceIds];
      // A chat-only message wakes no Bot to grant to; still show the sources the sender quoted.
      const contextSources = contextSourceRefs(
        options.warehouse?.service,
        contextSourceIds.length ? contextSourceIds : requestedSourceIds,
      );
      const botMentions = mentionedBotRefs(store, input.mentions);
      const mentionRefs = mentionedRefs(store, input.mentions);
      const outcome = await options.service.submitGroupFromUser({
        submissionId,
        ...(input.replyToMessageId !== undefined
          ? { replyToMessageId: string(input.replyToMessageId, "replyToMessageId") }
          : {}),
        ...(input.replyQuote !== undefined
          ? { replyQuote: string(input.replyQuote, "replyQuote") }
          : {}),
        conversationId,
        botIds,
        ...(input.queueMode ? { queueMode: input.queueMode as "followup" | "steer" } : {}),
        message,
        ...(input.attachmentIds ? { attachmentIds: input.attachmentIds as string[] } : {}),
        ...(contextSourceIds.length ? { contextSourceIds } : {}),
        ...(contextSources.length ? { contextSources } : {}),
        ...(botMentions.length ? { botMentions } : {}),
        ...(mentionRefs.length ? { mentionRefs } : {}),
        ...queueDraft(input),
      });
      if (outcome.queued) {
        json(response, 202, { queued: true, queueItem: outcome.item });
        return;
      }
      // The group's one visible input is what the sender renders; its seq saves the same
      // second request the single-recipient receipt does.
      json(response, 202, {
        ...outcome.receipt,
        seq: inputSeq(store, conversationId, `group-input:${submissionId}`),
      });
      return;
    }
    const cancel = /^\/api\/tasks\/([^/]+)\/cancel$/.exec(url.pathname);
    if (method === "POST" && cancel) {
      json(response, 202, await options.service.cancel(decodeURIComponent(cancel[1])));
      return;
    }
    const continuation = /^\/api\/tasks\/([^/]+)\/continue$/.exec(url.pathname);
    if (method === "POST" && continuation) {
      const input = await body(request);
      json(
        response,
        202,
        await options.service.continueTask(
          decodeURIComponent(continuation[1]),
          string(input.submissionId, "submissionId"),
        ),
      );
      return;
    }
    const credentialInput = /^\/api\/tasks\/([^/]+)\/interactions\/([^/]+)\/credential$/.exec(
      url.pathname,
    );
    if (method === "POST" && credentialInput) {
      const input = await body(request);
      const id = decodeURIComponent(credentialInput[2]);
      const taskId = decodeURIComponent(credentialInput[1]);
      const prompt = options.service.store.get<Interaction>("interactions", id);
      if (prompt?.secureInput?.connection) {
        if (!connectionCredentials) throw new HttpFailure(503, "连接配置不可用");
        json(
          response,
          200,
          await connectionCredentials.resolve(id, taskId, {
            values: input.values,
            cancel: input.cancel === true,
          }),
        );
      } else if (input.cancel === true) {
        json(
          response,
          200,
          await options.service.interactions.resolve(id, taskId, {
            resolutionId: string(input.resolutionId, "resolutionId"),
            cancel: true,
          }),
        );
      } else {
        json(
          response,
          200,
          await options.service.interactions.resolveSecret(
            id,
            taskId,
            string(input.resolutionId, "resolutionId"),
            string(input.value, "value"),
          ),
        );
      }
      return;
    }
    const resolveInteraction = /^\/api\/tasks\/([^/]+)\/interactions\/([^/]+)\/resolve$/.exec(
      url.pathname,
    );
    if (method === "POST" && resolveInteraction) {
      const input = await body(request);
      const resolutionId = string(input.resolutionId, "resolutionId");
      let answer: InteractionAnswer;
      if (input.cancel === true) answer = { resolutionId, cancel: true };
      else if (
        input.decision === "allow-once" ||
        input.decision === "allow-always" ||
        input.decision === "deny"
      ) {
        answer = { resolutionId, decision: input.decision };
      } else {
        if (!input.answers || typeof input.answers !== "object" || Array.isArray(input.answers)) {
          throw new HttpFailure(400, "Expected question answers");
        }
        answer = { resolutionId, answers: input.answers as Record<string, string[]> };
      }
      json(
        response,
        200,
        await options.service.interactions.resolve(
          decodeURIComponent(resolveInteraction[2]),
          decodeURIComponent(resolveInteraction[1]),
          answer,
        ),
      );
      return;
    }
    throw new HttpFailure(404, "Unknown endpoint");
  }

  let goalsScheduler: NodeJS.Timeout | undefined;
  return {
    server,
    /** Real-time voice calls through the qwen-audio-agent Gateway. */
    async qwenAudioStart(botId: string): Promise<{ origin: string }> {
      if (!options.qwenAudio) throw new HttpFailure(503, "实时语音服务尚未配置");
      return options.qwenAudio.ensure(botId);
    },
    async listen(port = 0): Promise<string> {
      if (options.qwenAudio) {
        server.on("upgrade", (request, socket, head) => {
          const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
          const path = requestUrl.pathname;
          if (
            path === options.qwenAudio!.mountPath ||
            path.startsWith(`${options.qwenAudio!.mountPath}/`)
          ) {
            const ticket = requestUrl.searchParams.get("ticket");
            if (
              !options.qwenAudio!.acceptsRequest(
                ticket,
                request.headers.authorization,
                request.headers.cookie,
              )
            ) {
              socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
              return;
            }
            options.qwenAudio!.upgrade(request, socket, head);
          } else {
            socket.destroy();
          }
        });
      }
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      idleReview.start();
      // Goal sweep: raise due wakeups and refresh budget notices once a minute. The initial
      // pass runs on listen so overdue items are caught after an app restart.
      try {
        goalsHttp.engine.sweep();
      } catch (error) {
        store.recordEvent("operation.failed", "goals", {
          stage: "sweep",
          message: error instanceof Error ? error.message : String(error),
        });
      }
      goalsScheduler = setInterval(() => {
        try {
          goalsHttp.engine.sweep();
        } catch (error) {
          store.recordEvent("operation.failed", "goals", {
            stage: "sweep",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }, 60_000);
      goalsScheduler.unref?.();
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    async close(): Promise<void> {
      await stopUsageWorker();
      if (goalsScheduler) clearInterval(goalsScheduler);
      goalsScheduler = undefined;
      idleReview.stop();
      options.service.store.off("event", invalidateTranscripts);
      for (const stream of streams) stream.end();
      options.voiceTasks?.stop();
      await options.qwenAudio?.close().catch(() => undefined);
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}
