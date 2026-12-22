/**
 * Mirrors MiniSkydive deep tasks (the ones handed to the active LivingBot Bot)
 * into that Bot's main chat as live cards: one message per task, stale cards
 * removed when the task is cancelled while queued, and the card's buttons route
 * back to the MiniSkydive brain (which owns the task and its LivingBot run).
 *
 * The brain keeps `deep_tasks.json` as the single source of truth; this module
 * only watches that file and writes product messages. It never submits work to
 * the Bot, so the main conversation is not run again.
 */
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import type { Block, Bot, Conversation, Message } from "../../../packages/workbench/src/contracts.ts";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";

type DeepQuestion = {
  text?: string;
  options?: { id?: string; label?: string; value?: string }[];
  allow_text?: boolean;
};

type DeepArtifact = {
  id?: string;
  name?: string;
  mediaType?: string;
};

type DeepRecord = {
  local_id?: string;
  short_id?: string;
  prompt?: string;
  title?: string;
  /** The LivingBot task the brain submitted; the card can stop it without the brain. */
  lb_task_id?: string | null;
  bot?: { id?: string; name?: string } | null;
  state?: string;
  steps?: string[];
  step_count?: number;
  result_text?: string;
  artifacts?: DeepArtifact[];
  question?: DeepQuestion | null;
  pending?: unknown;
  error?: string | null;
  created_at?: number;
  updated_at?: number;
  finished?: boolean;
  hidden?: boolean;
};

type DeepTaskFile = { version?: number; tasks?: DeepRecord[] };

export type SkydiveTaskStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled";

export type SkydiveTaskView = {
  id: string;
  botId: string;
  status: SkydiveTaskStatus;
  objective: string;
  createdAt: number;
  updatedAt: number;
  latest: string;
  result?: string;
  error?: string;
  steps: string[];
  files: string[];
  attachments?: { artifactId: string; name: string; mediaType: string }[];
  question?: {
    id: string;
    prompt: string;
    options?: { id: string; label: string; value?: string }[];
    allowText?: boolean;
  };
};

export type SkydiveTaskBridgeOptions = {
  service: WorkbenchService;
  /** Override the brain's deep task state file (tests). */
  stateFile?: string;
  /** Override the brain HTTP origin (defaults to http://127.0.0.1:8790). */
  brainUrl?: string;
  log?: (line: string) => void;
};

const POLL_MS = 1000;
const STEPS_MAX = 10;
const TITLE_MAX = 120;
const RESULT_MAX = 12_000;

function clean(text: unknown): string {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .trim();
}

function oneLine(text: unknown, max = TITLE_MAX): string {
  const flat = clean(text).replace(/\s+/g, " ");
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function defaultStateFile(): string {
  const override = process.env.SKYDIVE_DEEP_STATE_FILE;
  if (override) return override;
  return join(homedir(), "Library", "Application Support", "Skydive-Agent", "deep_tasks.json");
}

function mapStatus(state: string | undefined): SkydiveTaskStatus {
  switch (state) {
    case "queued":
      return "queued";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "running";
  }
}

function mediaTypeFor(name: string): string {
  switch (extname(name).toLowerCase()) {
    case ".md":
      return "text/markdown";
    case ".json":
      return "application/json";
    case ".pdf":
      return "application/pdf";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".csv":
      return "text/csv";
    case ".html":
      return "text/html";
    default:
      return "text/plain";
  }
}

export function toSkydiveTaskView(rec: DeepRecord, botId: string): SkydiveTaskView {
  const status = mapStatus(rec.state);
  const title = oneLine(rec.title || rec.prompt || "任务");
  const steps = (rec.steps ?? []).map((step) => clean(step)).filter(Boolean).slice(-STEPS_MAX);
  const artifacts = (rec.artifacts ?? []).filter(
    (item): item is Required<Pick<DeepArtifact, "id">> & DeepArtifact =>
      typeof item?.id === "string" && item.id.length > 0,
  );
  const attachments = artifacts.map((item) => {
    const name = clean(item.name) || "文件";
    return {
      artifactId: item.id,
      name,
      mediaType: clean(item.mediaType) || mediaTypeFor(name),
    };
  });
  const files = attachments.map((item) => item.name);
  const rawQuestion = rec.question;
  const options = (rawQuestion?.options ?? [])
    .filter((opt) => opt && (opt.id || opt.label))
    .map((opt, index) => ({
      id: clean(opt.id) || `opt_${index}`,
      label: oneLine(opt.label || opt.value || opt.id || `选项${index + 1}`, 40),
      ...(opt.value ? { value: clean(opt.value) } : {}),
    }));
  const question =
    status === "waiting" && rawQuestion && (rawQuestion.text || options.length)
      ? {
          id: "question",
          prompt: oneLine(rawQuestion.text || "需要你确认一下", 200),
          ...(options.length ? { options } : {}),
          allowText: rawQuestion.allow_text !== false || options.length === 0,
        }
      : undefined;
  const error = clean(rec.error);
  const result = status === "completed" ? clean(rec.result_text).slice(0, RESULT_MAX) : "";
  let latest = "";
  if (status === "queued") latest = "排队中，前面的任务完成后自动开始";
  else if (status === "running") latest = steps.at(-1) || "进行中";
  else if (status === "waiting") latest = question?.prompt || "等你回答";
  else if (status === "completed") latest = oneLine(result, 80);
  else if (status === "failed") latest = oneLine(error || "任务失败", 80);
  else if (status === "cancelled") latest = oneLine(error || "已取消", 80);
  return {
    id: clean(rec.local_id),
    botId,
    status,
    objective: title,
    createdAt: Number(rec.created_at) || Date.now(),
    updatedAt: Number(rec.updated_at) || Date.now(),
    latest,
    ...(status === "completed" && result ? { result } : {}),
    ...(status === "failed" || status === "cancelled" ? { error: error || latest } : {}),
    steps,
    files,
    ...(attachments.length ? { attachments } : {}),
    ...(question ? { question } : {}),
  };
}

export function createSkydiveTaskBridge(options: SkydiveTaskBridgeOptions) {
  const { service } = options;
  const tasksFile = options.stateFile ?? defaultStateFile();
  const brainOrigin = (options.brainUrl ?? process.env.SKYDIVE_BRAIN_URL ?? "http://127.0.0.1:8790").replace(/\/+$/, "");
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastMtime = 0;
  let busy = false;
  const cache = new Map<string, SkydiveTaskView>();
  const written = new Set<string>();

  function messageId(taskId: string): string {
    return `skydive-task:${taskId}`;
  }

  function writeCard(view: SkydiveTaskView): void {
    const conversation = service.store.privateConversation(view.botId);
    if (!service.store.get<Conversation>("conversations", conversation.id)) return;
    const id = messageId(view.id);
    const existing = service.store.get<Message>("messages", id);
    const block: Block = {
      id: "skydive-task",
      kind: "voice_task",
      source: "skydive",
      taskId: view.id,
      title: view.objective,
      status: view.status,
      latest: view.latest,
      ...(view.steps.length ? { steps: view.steps } : {}),
      ...(view.result ? { result: view.result } : {}),
      ...(view.error ? { error: view.error } : {}),
      ...(view.files.length ? { files: view.files } : {}),
      ...(view.attachments?.length ? { attachments: view.attachments } : {}),
      ...(view.question ? { question: view.question } : {}),
      ...(view.status === "failed" ? { retryable: true } : {}),
    };
    const message: Message = {
      id,
      conversationId: conversation.id,
      botId: view.botId,
      role: "assistant",
      clientNonce: id,
      blocks: [block],
      final: view.status === "completed" || view.status === "failed" || view.status === "cancelled",
      createdAt: existing?.createdAt ?? view.createdAt,
      updatedAt: view.updatedAt,
    };
    if (
      existing &&
      JSON.stringify(existing.blocks) === JSON.stringify(message.blocks) &&
      existing.final === message.final
    ) {
      return;
    }
    try {
      service.store.put("messages", message, "messages.changed");
      written.add(view.id);
    } catch (error) {
      options.log?.(
        `[skydive-tasks] failed to write ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  function dropCard(taskId: string): void {
    const id = messageId(taskId);
    if (!written.has(taskId) && !service.store.get<Message>("messages", id)) return;
    try {
      service.store.remove("messages", id);
    } catch (error) {
      options.log?.(
        `[skydive-tasks] failed to remove ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    written.delete(taskId);
  }

  /** Read the brain's task file and mirror every visible task into its Bot's main chat. */
  async function sync(): Promise<SkydiveTaskView[]> {
    let raw: string;
    try {
      raw = await readFile(tasksFile, "utf8");
    } catch {
      return [];
    }
    let parsed: DeepTaskFile;
    try {
      parsed = JSON.parse(raw) as DeepTaskFile;
    } catch {
      return [];
    }
    const views: SkydiveTaskView[] = [];
    for (const rec of parsed.tasks ?? []) {
      const localId = clean(rec?.local_id);
      if (!localId) continue;
      if (rec.hidden) {
        dropCard(localId);
        cache.delete(localId);
        continue;
      }
      const botId = clean(rec.bot?.id);
      if (!botId) continue;
      if (!service.store.get<Bot>("bots", botId)) continue;
      const view = toSkydiveTaskView(rec, botId);
      cache.set(view.id, view);
      views.push(view);
      writeCard(view);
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
        `[skydive-tasks] tick failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      busy = false;
    }
  }

  async function control(
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; message?: string; unreachable?: boolean }> {
    try {
      const response = await fetch(`${brainOrigin}/api/skydive/deep/control`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      // The brain writes its state file synchronously before answering, so a
      // read right after reflects the new state.
      lastMtime = 0;
      await sync().catch(() => undefined);
      return {
        ok: response.ok && Boolean(body.ok),
        ...(body.message ? { message: body.message } : {}),
      };
    } catch {
      return { ok: false, unreachable: true, message: "暂时连不上 MiniSkydive，稍后再试一次" };
    }
  }

  /**
   * The brain owns the task file, but the work itself is a LivingBot task. When
   * MiniSkydive is closed, stopping from the card still has to work: cancel
   * that LivingBot task and record the outcome in the task file so the card
   * (and the brain, once it returns) both see it as cancelled.
   */
  async function cancelWithoutBrain(taskId: string): Promise<{ ok: boolean; message?: string }> {
    let file: DeepTaskFile & Record<string, unknown>;
    try {
      file = JSON.parse(await readFile(tasksFile, "utf8")) as DeepTaskFile & Record<string, unknown>;
    } catch {
      return { ok: false, message: "暂时连不上 MiniSkydive，稍后再试一次" };
    }
    const record = (file.tasks ?? []).find((item) => clean(item?.local_id) === taskId);
    if (!record) return { ok: false, message: "没有找到要停止的任务" };
    if (record.finished) {
      lastMtime = 0;
      await sync().catch(() => undefined);
      return { ok: true };
    }
    const livingTaskId = clean(record.lb_task_id);
    if (livingTaskId) {
      try {
        await service.cancel(livingTaskId);
      } catch (error) {
        return {
          ok: false,
          message: `停止 LivingBot 任务失败：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    record.state = "cancelled";
    record.finished = true;
    record.error = "用户取消";
    record.question = null;
    record.pending = null;
    record.updated_at = Date.now();
    const temporary = `${tasksFile}.cancel-${process.pid}`;
    try {
      await writeFile(temporary, JSON.stringify(file), "utf8");
      await rename(temporary, tasksFile);
    } catch (error) {
      return {
        ok: false,
        message: `写入任务状态失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
    lastMtime = 0;
    await sync().catch(() => undefined);
    return { ok: true };
  }

  return {
    async cancelTask(taskId: string): Promise<{ ok: boolean; message?: string }> {
      const result = await control({ action: "cancel", task_id: taskId });
      if (result.ok || !result.unreachable) {
        return result.ok ? { ok: true } : { ok: false, ...(result.message ? { message: result.message } : {}) };
      }
      return cancelWithoutBrain(taskId);
    },
    async updateTask(taskId: string, instruction: string): Promise<{ ok: boolean; message?: string }> {
      return control({ action: "update", task_id: taskId, text: instruction });
    },
    async respond(
      kind: "permission" | "input",
      taskId: string,
      _requestId: string,
      decision: string,
      _sessionId: string,
      text?: string,
    ): Promise<{ ok: boolean; message?: string }> {
      if (kind === "permission") {
        return control({
          action: "answer",
          task_id: taskId,
          text: decision === "allow" ? "允许一次" : "拒绝",
        });
      }
      const answer = clean(text);
      if (!answer) return { ok: false, message: "请先填写回答" };
      return control({ action: "answer", task_id: taskId, text: answer });
    },
    async retryTask(taskId: string): Promise<{ ok: boolean; message?: string }> {
      return control({ action: "retry", task_id: taskId });
    },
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
    sync,
    list(): SkydiveTaskView[] {
      return [...cache.values()];
    },
  };
}
