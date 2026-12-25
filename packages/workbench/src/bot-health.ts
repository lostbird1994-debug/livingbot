// 体检是内置例行任务：读上下文、工作区和专属技能，改动文件时由宿主备份并留下前后全文。
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, open, readdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { NativeContextPreview } from "../../kernel-runtime/src/context-preview.ts";
import { SkillDocuments } from "../../kernel-runtime/src/skill-documents.ts";
import { adminPath } from "./admin.ts";
import type { NativeAuthority } from "./authority.ts";
import { nativeTask } from "./authority.ts";
import type { Bot, Conversation, Message, Run, Task } from "./contracts.ts";
import type { WorkbenchService } from "./service.ts";
import type { Workspaces } from "./workspaces.ts";

const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const MAX_READ = 1_000_000;
const MAX_WRITE = 500_000;
/** The card keeps a readable slice; the tool result and the backup keep everything. */
const CARD_LIMIT = 120_000;

function text(value: unknown, max = 8000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error("体检内容不完整或过长");
  return value;
}
function pathName(value: unknown): string {
  const path = text(value, 1000);
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((part) => !part || part === "." || part === "..") ||
    [...path].some((character) => character.charCodeAt(0) < 32)
  )
    throw new Error("请使用 Bot 工作区里的相对路径");
  return path;
}
function digest(value: unknown): string {
  const result = text(value, 64);
  if (result === "absent") return result;
  if (!/^[a-f0-9]{64}$/.test(result)) throw new Error("请先读取文件取得当前版本");
  return result;
}
function clipped(content: string): string {
  return content.length > CARD_LIMIT
    ? `${content.slice(0, CARD_LIMIT)}\n\n（已截断，完整内容见备份）`
    : content;
}

type HealthOptions = {
  preview?: (agentId: string) => Promise<NativeContextPreview>;
  recoveryRoot?: string;
  trashRoot?: string;
};

/**
 * The host owns the two things the model cannot do by itself: showing the context
 * that is actually loaded, and writing a file only after keeping a verified copy.
 */
export class BotHealth {
  private readonly writing = new Set<string>();
  private readonly service: WorkbenchService;
  private readonly workspaces: Workspaces;
  private readonly options: HealthOptions;
  constructor(service: WorkbenchService, workspaces: Workspaces, options: HealthOptions = {}) {
    this.service = service;
    this.workspaces = workspaces;
    this.options = options;
  }
  async invoke(input: NativeAuthority & Record<string, unknown>) {
    const { bot, task } = nativeTask(this.service.store, input);
    if (
      this.service.store.get<Conversation>("conversations", task.conversationId)?.kind !== "private"
    )
      throw new Error("请在这个 Bot 的私聊里进行体检，避免向群聊暴露私人资料");
    const operation = text(input.operation, 40);
    const root = join(this.workspaces.root, bot.agentId);
    if (operation === "context") {
      if (!this.options.preview) throw new Error("上下文预览暂不可用，直接读文件即可");
      return this.options.preview(bot.agentId);
    }
    if (operation === "list_files") {
      const path = input.path ? await adminPath(root, pathName(input.path)) : root;
      const items = await readdir(path, { withFileTypes: true });
      if (items.length > 1000) throw new Error("目录过大，请分批检查");
      return items.map((item) => ({
        name: item.name,
        kind: item.isSymbolicLink() ? "link" : item.isDirectory() ? "directory" : "file",
      }));
    }
    if (operation === "read_file" || operation === "file_info") {
      const path = pathName(input.path);
      const result = await this.read(
        await adminPath(root, path),
        operation === "file_info",
      );
      return { ...result, path };
    }
    if (operation === "tasks")
      return this.service.store
        .list<Task>("tasks", -1)
        .filter((item) => item.botId === bot.id)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 100)
        .map((item) => ({
          id: item.id,
          title: item.title,
          status: item.status,
          updatedAt: item.updatedAt,
        }));
    if (operation === "skills")
      return new SkillDocuments(this.service.kernel).list(bot.agentId);
    if (operation === "read_skill")
      return new SkillDocuments(this.service.kernel).read(
        bot.agentId,
        text(input.skillKey, 1000),
        input.path ? pathName(input.path) : "SKILL.md",
      );
    if (operation === "write_file") return this.writeFile(bot, task, input);
    if (operation === "trash_file") return this.trashFile(bot, input);
    throw new Error("不支持这项体检操作");
  }

  /** Only the macOS Trash receives a removed file; a failed move leaves it in place. */
  private async trashFile(bot: Bot, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const path = pathName(input.path);
    const expected = digest(input.digest);
    if (expected === "absent") throw new Error("请先读取文件取得当前版本");
    if (process.platform !== "darwin") throw new Error("无法使用 macOS 废纸篓，文件保持原位");
    if (/\.(?:sqlite|sqlite3|db)(?:-(?:wal|shm|journal))?$/i.test(path))
      throw new Error("资料库不能移入废纸篓");
    const absolute = await adminPath(join(this.workspaces.root, bot.agentId), path);
    if (this.writing.has(absolute)) throw new Error("这个文件正在写入，请稍后重试");
    this.writing.add(absolute);
    try {
      if ((await this.digestOf(absolute)) !== expected) throw new Error("文件已变化，请重新读取后再移走");
      const trash = this.options.trashRoot ?? join(homedir(), ".Trash");
      await mkdir(trash, { recursive: true, mode: 0o700 });
      const container = await mkdtemp(join(trash, "LivingBot-workspace-"));
      const recovery = join(container, ...path.split("/"));
      await mkdir(dirname(recovery), { recursive: true, mode: 0o700 });
      await rename(absolute, recovery);
      this.service.store.recordEvent("bot-health.trashed", bot.id, { path, recovery });
      return { path, recovery };
    } finally {
      this.writing.delete(absolute);
    }
  }

  private async digestOf(path: string): Promise<string> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Error("只允许普通文件");
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(64 * 1024);
      let offset = 0;
      while (offset < info.size) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, info.size - offset), offset);
        if (!bytesRead) throw new Error("文件已变化，请重新读取");
        hash.update(buffer.subarray(0, bytesRead));
        offset += bytesRead;
      }
      return hash.digest("hex");
    } finally {
      await file.close();
    }
  }

  private async writeFile(
    bot: Bot,
    task: Task,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const path = pathName(input.path);
    if (typeof input.content !== "string") throw new Error("请提供完整的新正文");
    const content = input.content;
    if (Buffer.byteLength(content) > MAX_WRITE) throw new Error("文件内容超过限制");
    const expected = digest(input.digest);
    const absolute = await adminPath(
      join(this.workspaces.root, bot.agentId),
      path,
      expected === "absent",
    );
    if (this.writing.has(absolute)) throw new Error("这个文件正在写入，请稍后重试");
    this.writing.add(absolute);
    try {
      const before = await this.read(absolute, false, expected === "absent");
      if (before.digest !== expected) throw new Error("文件已变化，请重新读取后再写");
      const backup =
        before.digest === "absent" ? undefined : await this.backup(bot, absolute, path, before.digest);
      // 已存在的文件用 O_RDWR：拿到句柄后还要复核一次内容，确认读与写之间没有被改过。
      const file = await open(
        absolute,
        constants.O_RDWR | constants.O_NOFOLLOW |
          (before.digest === "absent" ? constants.O_CREAT | constants.O_EXCL : 0),
        0o600,
      );
      try {
        if (before.digest !== "absent" && hash(await file.readFile()) !== before.digest)
          throw new Error("文件已变化，请重新读取后再写");
        const bytes = Buffer.from(content);
        let offset = 0;
        while (offset < bytes.length) {
          const result = await file.write(bytes, offset, bytes.length - offset, offset);
          if (!result.bytesWritten) throw new Error("写入未完成");
          offset += result.bytesWritten;
        }
        await file.truncate(bytes.length);
        await file.sync();
      } finally {
        await file.close();
      }
      const written = hash(content);
      if ((await this.read(absolute)).digest !== written)
        throw new Error(`写入验证失败，原版保存在 ${backup ?? "无"}`);
      this.service.store.recordEvent("bot-health.written", bot.id, {
        path, backup, before: before.digest, after: written,
      });
      this.publish(task, { path, backup, before: before.content ?? "", after: content });
      return { path, digest: written, backup, before: before.content ?? "", after: content };
    } finally {
      this.writing.delete(absolute);
    }
  }

  /** A copy outside the workspace, so a later review cannot re-audit or delete it. */
  private async backup(bot: Bot, absolute: string, path: string, expected: string) {
    const root = this.options.recoveryRoot ?? join(dirname(this.workspaces.root), "health-revisions");
    const directory = join(root, bot.agentId, `${Date.now()}-${randomUUID().slice(0, 8)}`);
    const target = join(directory, ...path.split("/"));
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await copyFile(absolute, target, constants.COPYFILE_EXCL);
    if ((await this.read(target, true)).digest !== expected) throw new Error("备份校验失败，本次没有写入");
    return target;
  }

  /** A change belongs to the turn that made it: its card travels with that turn's reply. */
  private publish(task: Task, change: { path: string; backup?: string; before: string; after: string }) {
    const now = Date.now();
    const store = this.service.store;
    const block = {
      id: `file-change:${randomUUID()}`,
      kind: "file_change" as const,
      path: change.path,
      ...(change.backup ? { backup: change.backup } : {}),
      before: clipped(change.before),
      after: clipped(change.after),
    };
    const runs = store.find<Run>("runs", "taskId", task.id);
    const latest = runs.at(-1);
    const reply = latest ? store.get<Message>("messages", `engine:${latest.id}`) : undefined;
    if (reply && reply.taskId === task.id) {
      store.put<Message>("messages", {
        ...reply,
        blocks: [...reply.blocks, block],
        updatedAt: Math.max(now, reply.updatedAt + 1),
      });
      return;
    }
    store.put<Message>("messages", {
      id: `file-change:${randomUUID()}`,
      conversationId: task.conversationId,
      botId: task.botId,
      role: "assistant",
      taskId: task.id,
      final: true,
      blocks: [block],
      createdAt: now,
      updatedAt: now,
    });
  }

  private async read(path: string, binary = false, allowAbsent = false) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(
      (error: NodeJS.ErrnoException) => {
        if (allowAbsent && error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (!file) return { digest: "absent", bytes: 0, content: "", exists: false };
    try {
      const before = await file.stat();
      if (!before.isFile() || before.size > MAX_READ)
        throw new Error("文件过大或不是普通文件");
      const data = await file.readFile();
      const after = await file.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
        throw new Error("文件已变化，请重新读取");
      if (!binary && data.includes(0)) throw new Error("这是二进制文件，请用 file_info");
      return {
        digest: hash(data),
        bytes: data.length,
        ...(!binary ? { content: data.toString("utf8") } : {}),
      };
    } finally {
      await file.close();
    }
  }
}
