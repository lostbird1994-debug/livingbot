/**
 * Mirrors the qwen-audio-agent Gateway's background work into the LivingBot
 * chat, so a task started on a voice call is visible in the Bot's thread the
 * way Grok Bot shows background work: one card per task, live progress, the
 * result when it finishes, and the file it produced.
 *
 * The Gateway owns the work (its state/tasks.json is the single source of
 * truth); this module only watches that file and writes one message per task
 * into the Bot's private conversation. The TaskStore writes atomically with a
 * rename, so a stat poll is enough to notice a change.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import type { Block, Conversation, Message } from "../../../packages/workbench/src/contracts.ts";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";

type VoiceTaskActivity = {
  id?: string;
  kind?: string;
  tool?: string;
  label?: string;
  title?: string;
  category?: string;
  status?: string;
  detail?: string;
};

type VoiceAuthorization = {
  id: string;
  status: string;
  summary?: string;
  operation?: { title?: string; kind?: string; description?: string } | null;
};

type VoiceInputRequest = {
  id: string;
  status: string;
  kind?: string;
  mode?: string;
  prompt?: string;
  url?: string;
};

type VoiceTask = {
  id: string;
  status: string;
  kind?: string;
  objective?: string;
  ownerId?: string;
  createdAt?: number;
  startedAt?: number;
  completedAt?: number;
  elapsedMs?: number;
  result?: string | null;
  error?: string | null;
  message?: string;
  activity?: VoiceTaskActivity[];
  artifacts?: {
    artifactId?: string;
    name?: string;
    description?: string;
    path?: string;
    parts?: { filename?: string; text?: string }[];
  }[];
  authorization?: VoiceAuthorization | null;
  inputRequest?: VoiceInputRequest | null;
};

type VoiceTaskFile = { version?: number; tasks?: VoiceTask[] };

export type VoiceTaskView = {
  id: string;
  botId: string;
  status: "running" | "waiting" | "completed" | "failed" | "cancelled";
  objective: string;
  createdAt: number;
  updatedAt: number;
  durationSeconds?: number;
  latest: string;
  result?: string;
  error?: string;
  steps: { label: string; status?: string }[];
  files: string[];
  attachments?: { artifactId: string; name: string; mediaType: string }[];
  /** A pending decision the task needs from the user: approve/deny a permission request. */
  permission?: { id: string; summary: string; title: string };
  /** A pending question the task needs answered before it can continue. */
  question?: { id: string; prompt: string; url?: string };
};

type GatewaySocket = {
  on(event: string, listener: (...args: any[]) => void): void;
  send(data: string): void;
  close(): void;
};

const POLL_MS = 1500;
/** The first line of the task message is the objective; keep the card compact. */
const TITLE_MAX = 120;
const STEP_MAX = 10;
const RESULT_MAX = 12_000;

function clean(text: unknown): string {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .trim();
}

function stepLabel(activity: VoiceTaskActivity): string {
  const label = clean(activity.label) || clean(activity.title) || clean(activity.tool);
  if (!label) return "";
  const titled = /title:\s*([^,"]+)/.exec(label);
  if (titled) return titled[1]!.trim();
  if (label.startsWith("process:"))
    return activity.status === "completed" ? "等待结果" : "等待处理中";
  if (label.startsWith("tool_search")) return "查找可用工具";
  if (label.startsWith("dispatch_action")) return "交付结果";
  if (label.startsWith("write:")) return "写入文件";
  if (activity.category === "search") return "查找资料";
  if (activity.category === "read") return "读取资料";
  if (activity.category === "run") return "执行操作";
  return label.replace(/^exec:\s*command:\s*/i, "").slice(0, 60);
}

function normalizeStatus(status: string | undefined): VoiceTaskView["status"] {
  if (["waiting", "waiting_input", "input_required", "auth_required"].includes(status ?? ""))
    return "waiting";
  if (status === "completed") return "completed";
  if (status === "failed" || status === "error") return "failed";
  if (status === "cancelled" || status === "canceled") return "cancelled";
  return "running";
}

/** Files a finished voice task left: its explicit artifacts, else the deliver/write calls it made. */
function taskFilePaths(task: VoiceTask): string[] {
  const paths: string[] = [];
  for (const item of task.artifacts ?? []) {
    const path = clean(item.name || item.path || item.parts?.[0]?.filename);
    if (path) paths.push(path);
  }
  // The backend's deliver tool names the file it handed over; the host refused
  // the push (voice sessions have no delivery authority), so it also lives in
  // the activities log. Read its relative path from there.
  for (const activity of task.activity ?? []) {
    const label = clean(activity.label) || clean(activity.tool);
    const deliver = /^livingbot_deliver_file:.*relativePath:\s*([^,]+)/.exec(label);
    const write = /^write:\s*path:\s*(\/[^,]+)/.exec(label);
    const path = clean(deliver?.[1] ?? write?.[1] ?? "");
    if (path) paths.push(path);
  }
  return [...new Set(paths)];
}

export function toVoiceTaskView(task: VoiceTask, botId: string): VoiceTaskView {
  const status =
    task.authorization?.status === "pending" || task.inputRequest?.status === "pending"
      ? "waiting"
      : normalizeStatus(task.status);
  const activities = (task.activity ?? []).filter((item) => item.kind !== "session");
  const steps = activities
    .map((item) => ({ label: stepLabel(item), status: item.status }))
    .filter((item) => item.label)
    .slice(-STEP_MAX);
  const latest = steps.at(-1)?.label || "";
  const objective = clean(task.objective).slice(0, TITLE_MAX) || "语音后台任务";
  const result = clean(task.result).slice(0, RESULT_MAX);
  const error = clean(task.error) || (status === "failed" ? "任务执行失败" : "");
  const files = taskFilePaths(task).map((path) => path.split("/").pop() || path);
  const permission =
    task.authorization?.status === "pending"
      ? {
          id: task.authorization.id,
          summary: clean(task.authorization.summary) || "需要你的确认",
          title:
            clean(task.authorization.operation?.title) ||
            clean(task.authorization.operation?.description),
        }
      : undefined;
  const question =
    task.inputRequest?.status === "pending"
      ? {
          id: task.inputRequest.id,
          prompt: clean(task.inputRequest.prompt) || "需要你补充信息",
          ...(task.inputRequest.url ? { url: task.inputRequest.url } : {}),
        }
      : undefined;
  const now = Date.now();
  return {
    id: task.id,
    botId,
    status,
    objective,
    createdAt: task.createdAt ?? now,
    updatedAt: task.completedAt ?? now,
    ...(typeof task.elapsedMs === "number"
      ? { durationSeconds: Math.round(task.elapsedMs / 1000) }
      : {}),
    latest,
    ...(status === "completed" && result ? { result } : {}),
    ...(error ? { error } : {}),
    steps,
    files,
    ...(permission ? { permission } : {}),
    ...(question ? { question } : {}),
  };
}

export type VoiceTaskBridgeOptions = {
  service: WorkbenchService;
  /** `data/qwen-audio`; tasks are in `state/tasks.json`. */
  dataRoot: string;
  /** Bot record id for the Gateway's personal owner id (`user_<botId>`). */
  botIdForOwner: (ownerId: string) => string | undefined;
  /** The Bot's agent id (`bot-…`), for file paths inside its workspace. */
  agentIdFor?: (botId: string) => string | undefined;
  /** Where the Bot's workspace lives; voice tasks' files land under tasks/. */
  workspaceFor?: (botId: string) => Promise<string | undefined>;
  /** The Gateway's own REST origin, used to cancel a task or answer it. */
  gatewayOrigin?: () => string | undefined;
  log?: (line: string) => void;
};

export function createVoiceTaskBridge(options: VoiceTaskBridgeOptions) {
  const { service } = options;
  const tasksFile = join(options.dataRoot, "state", "tasks.json");
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastMtime = 0;
  let busy = false;
  /** Latest view per task, for the call card's live poll. */
  const cache = new Map<string, VoiceTaskView>();

  function messageId(taskId: string): string {
    return `voice-task:${taskId}`;
  }

  /** Register the files a finished voice task produced as artifacts the card can open. */
  async function attachTaskFiles(
    view: VoiceTaskView,
    task: VoiceTask,
  ): Promise<{ artifactId: string; name: string; mediaType: string }[]> {
    const files = service.files;
    if (!files || !options.workspaceFor) return [];
    const root = await options.workspaceFor(view.botId).catch(() => undefined);
    if (!root) return [];
    const conversation = service.store.privateConversation(view.botId);
    const out: { artifactId: string; name: string; mediaType: string }[] = [];
    for (const rel of taskFilePaths(task)) {
      // Only files inside the Bot's workspace are readable; absolute paths are taken as-is.
      const path = isAbsolute(rel) ? rel : join(root, rel);
      const bytes = await readFile(path).catch(() => undefined);
      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > 25 * 1024 * 1024) continue;
      const name = rel.split("/").pop() || rel;
      const id = createHash("sha256")
        .update(`voice-task:${view.id}:${name}`)
        .digest("hex")
        .slice(0, 32);
      try {
        const artifact = await files.attach({
          id,
          botId: view.botId,
          conversationId: conversation.id,
          name,
          mediaType: extname(name).toLowerCase() === ".md" ? "text/markdown" : "text/plain",
          bytes,
        });
        out.push({ artifactId: artifact.id, name: artifact.name, mediaType: artifact.mediaType });
      } catch (error) {
        options.log?.(
          `[voice-tasks] attach ${name} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return out;
  }

  function writeTask(view: VoiceTaskView): VoiceTaskView | undefined {
    const conversation = service.store.privateConversation(view.botId);
    const id = messageId(view.id);
    const existing = service.store.get<Message>("messages", id);
    const now = Date.now();
    const prior = existing?.blocks.find(
      (item): item is Extract<Block, { kind: "voice_task" }> => item.kind === "voice_task",
    );
    // Existing files the card already exposes stay attached across updates.
    const priorAttachments = (prior?.attachments ?? []).filter(
      (file) => !view.files.includes(file.name),
    );
    const block: Block = {
      id: "voice-task",
      kind: "voice_task",
      taskId: view.id,
      title: view.objective,
      status: view.status,
      ...(view.durationSeconds !== undefined ? { durationSeconds: view.durationSeconds } : {}),
      ...(view.latest ? { latest: view.latest } : {}),
      ...(view.steps.length ? { steps: view.steps.map((step) => step.label) } : {}),
      ...(view.result ? { result: view.result } : {}),
      ...(view.error ? { error: view.error } : {}),
      ...(view.files.length ? { files: view.files } : {}),
      ...(priorAttachments.length ? { attachments: priorAttachments } : {}),
      ...(view.attachments?.length ? { attachments: view.attachments } : {}),
      ...(view.permission ? { permission: view.permission } : {}),
      ...(view.question ? { question: view.question } : {}),
    };
    const message: Message = {
      id,
      conversationId: conversation.id,
      botId: view.botId,
      role: "assistant",
      clientNonce: id,
      blocks: [block],
      final: view.status !== "running",
      createdAt: existing?.createdAt ?? view.createdAt,
      updatedAt: now,
    };
    if (
      existing &&
      JSON.stringify(existing.blocks) === JSON.stringify(message.blocks) &&
      existing.final === message.final
    ) {
      return view;
    }
    try {
      service.store.put("messages", message, existing ? "messages.changed" : "messages.changed");
      return view;
    } catch (error) {
      options.log?.(
        `[voice-tasks] failed to write ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  /** Read the voice task file and mirror every task into the owning Bot's chat. */
  async function sync(): Promise<VoiceTaskView[]> {
    let raw: string;
    try {
      raw = await readFile(tasksFile, "utf8");
    } catch {
      return [];
    }
    let parsed: VoiceTaskFile;
    try {
      parsed = JSON.parse(raw) as VoiceTaskFile;
    } catch {
      return [];
    }
    const views: VoiceTaskView[] = [];
    for (const task of parsed.tasks ?? []) {
      if (!task?.id || !task.ownerId) continue;
      if (!task.ownerId.startsWith("user_")) continue;
      const botId = options.botIdForOwner(task.ownerId.slice("user_".length));
      if (
        !botId ||
        !service.store.get<Conversation>(
          "conversations",
          service.store.privateConversation(botId).id,
        )
      )
        continue;
      const view = toVoiceTaskView(task, botId);
      views.push(view);
      const previous = cache.get(view.id);
      cache.set(view.id, view);
      // Only write when something a card shows changed.
      const changed =
        !previous ||
        previous.status !== view.status ||
        previous.latest !== view.latest ||
        previous.result !== view.result ||
        previous.error !== view.error ||
        previous.files.length !== view.files.length ||
        previous.steps.length !== view.steps.length ||
        previous.permission?.id !== view.permission?.id ||
        previous.question?.id !== view.question?.id;
      if (changed) {
        const attachments =
          view.status === "completed" && !previous?.files.length && view.files.length
            ? await attachTaskFiles(view, task)
            : [];
        if (attachments.length) view.attachments = attachments;
        writeTask(view);
      }
    }
    return views;
  }

  async function tick(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      const info = await stat(tasksFile).catch(() => undefined);
      if (!info) return;
      if (info.mtimeMs === lastMtime) return;
      lastMtime = info.mtimeMs;
      await sync();
    } catch (error) {
      options.log?.(
        `[voice-tasks] tick failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      busy = false;
    }
  }

  /** Ask the Gateway to cancel a running task. */
  async function cancelTask(taskId: string): Promise<{ ok: boolean; message?: string }> {
    const origin = options.gatewayOrigin?.();
    if (!origin) return { ok: false, message: "语音服务未运行" };
    try {
      const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(taskId)}`, {
        method: "DELETE",
      });
      if (response.ok) {
        await sync().catch(() => undefined);
        return { ok: true };
      }
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      return {
        ok: false,
        message: body.error === "task is no longer active" ? "任务已经结束了" : undefined,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Send one Gateway command over its WebSocket control face (for updates and answers). */
  async function gatewayCommand(
    message: Record<string, unknown>,
    sessionId: string,
  ): Promise<Record<string, unknown> | undefined> {
    const origin = options.gatewayOrigin?.();
    if (!origin) return undefined;
    // `ws` ships in the runtime's node_modules but has no type declaration here.
    // @ts-expect-error -- resolved at runtime like voice-live.ts does
    const { WebSocket } = (await import("ws")) as {
      WebSocket: new (
        url: string,
        protocols?: string,
        options?: { origin?: string },
      ) => GatewaySocket;
    };
    const ws = new WebSocket(
      `${origin.replace(/^http/, "ws")}/api/realtime?sessionId=${encodeURIComponent(sessionId)}`,
      "qwaudio.gcp.v6",
      { origin },
    );
    return new Promise((resolve) => {
      const finish = (value?: Record<string, unknown>) => {
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        resolve(value);
      };
      const timer = setTimeout(() => finish(undefined), 8000);
      ws.on("open", () => {
        ws.send(
          JSON.stringify({
            type: "session.hello",
            event_id: "hello",
            protocol: { min: "7.0.0", max: "7.0.0" },
            client: { type: "web", version: "2.0.0", instance_id: sessionId },
            capabilities: [
              "input.text",
              "tasks.commands",
              "permissions.respond",
              "conversation.history",
            ],
            connection: {
              voice_enabled: false,
              input_enabled: true,
              output_enabled: false,
              text_only: true,
            },
          }),
        );
      });
      ws.on("message", (raw: { toString(): string }) => {
        let incoming: Record<string, unknown>;
        try {
          incoming = JSON.parse(raw.toString()) as Record<string, unknown>;
        } catch {
          return;
        }
        if (incoming.type === "session.ready") {
          ws.send(JSON.stringify(message));
        } else if (incoming.type === "error" || String(incoming.type).endsWith(".result")) {
          clearTimeout(timer);
          finish(incoming);
        }
      });
      ws.on("error", () => {
        clearTimeout(timer);
        finish(undefined);
      });
      ws.on("close", () => {
        clearTimeout(timer);
        finish(undefined);
      });
    });
  }

  /** Tell a running task an extra requirement, or answer a pending question it asked. */
  async function updateTask(
    taskId: string,
    instruction: string,
    sessionId: string,
  ): Promise<{ ok: boolean }> {
    const result = await gatewayCommand(
      {
        type: "task.update",
        event_id: `update-${Date.now()}`,
        task_id: taskId,
        message: { parts: [{ type: "text", text: instruction }] },
      },
      sessionId,
    );
    if (result) await sync().catch(() => undefined);
    return { ok: String(result?.type ?? "") === "task.update.result" };
  }

  /** Answer a pending permission request or input question from the task card. */
  async function respond(
    kind: "permission" | "input",
    taskId: string,
    requestId: string,
    decision: string,
    sessionId: string,
    text?: string,
  ): Promise<{ ok: boolean; message?: string }> {
    if (!requestId) return { ok: false, message: "这个请求已经结束了" };
    const message =
      kind === "permission"
        ? {
            type: "permission.respond",
            event_id: `perm-${Date.now()}`,
            permission_id: requestId,
            decision,
          }
        : {
            type: "task.input.respond",
            event_id: `input-${Date.now()}`,
            task_id: taskId,
            input_request_id: requestId,
            action: decision,
            ...(text ? { text } : {}),
          };
    const result = await gatewayCommand(message, sessionId);
    if (result) await sync().catch(() => undefined);
    const ok = Boolean(result && String(result.type).endsWith(".result"));
    // Gateway error payloads carry `code` (e.g. permission_not_found) and a human message.
    const code = result && typeof result.code === "string" ? result.code : "";
    return ok
      ? { ok }
      : { ok, message: code === "permission_not_found" ? "这个授权请求已经失效了" : undefined };
  }

  return {
    cancelTask,
    updateTask,
    respond,
    start() {
      if (timer) return;
      timer = setInterval(() => void tick(), POLL_MS);
      timer.unref?.();
      void tick();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    /** Force a read now (tests / after a call closes). */
    sync,
    list(): VoiceTaskView[] {
      return [...cache.values()];
    },
  };
}
