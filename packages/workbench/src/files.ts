import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rmdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import type { Artifact, Block, Bot, Conversation, FilePage, Message, Run, Task } from "./contracts.ts";
import { fileLimits } from "./contracts.ts";
import type { NativeAuthority } from "./authority.ts";
import { nativeTask } from "./authority.ts";
import type { WorkbenchStore } from "./store.ts";
import type { Workspaces } from "./workspaces.ts";
import { applyAnchoredRevision, assertRevisionBase } from "./revision.ts";
import type { RevisionReceipt } from "./revision.ts";
import { artifactKind, isArtifactKind } from "./artifact-kind.ts";

export const maxFileBytes = fileLimits.bytes;
export const maxAttachments = fileLimits.attachments;
const fileLimitLabel = `${fileLimits.bytes / (1024 * 1024)} MB`;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const textMediaTypes: Record<string, string> = {
  ".md": "text/markdown", ".markdown": "text/markdown", ".txt": "text/plain",
  ".csv": "text/csv", ".json": "application/json", ".html": "text/html", ".xml": "application/xml",
};

const imageMediaTypes: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".heic": "image/heic", ".bmp": "image/bmp", ".svg": "image/svg+xml",
};

const documentMediaTypes: Record<string, string> = {
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
};

/**
 * The type the file actually is. A screenshot a Bot delivers without naming its type used to
 * become an unnamed binary, which no reader can show as a picture and no browser opens as one.
 */
function deliveredMediaType(name: string, declared?: string): string {
  if (declared && declared !== "application/octet-stream") return declared;
  const extension = extname(name).toLowerCase();
  return imageMediaTypes[extension] ?? textMediaTypes[extension] ?? documentMediaTypes[extension] ??
    declared ?? "application/octet-stream";
}

/** The revised passage, its immutable new version, and the exact base it came from. */
export type RevisionResult = {
  artifact: Artifact;
  passage: RevisionReceipt;
  source: { relativePath: string; digest: string; bytes: number };
};

export class Files {
  private readonly store: WorkbenchStore;
  private readonly workspaces: Workspaces;
  private readonly writes = new Map<string, Promise<Artifact>>();

  constructor(store: WorkbenchStore, workspaces: Workspaces) {
    this.store = store; this.workspaces = workspaces;
  }

  async attach(input: {
    id: string; botId: string; conversationId: string; name: string; mediaType: string; bytes: Uint8Array;
  }): Promise<Artifact> {
    this.store.engineSessionKey(input.conversationId, input.botId);
    return this.persist({ ...input, origin: "attachment" });
  }

  list(botId: string, before?: string): FilePage {
    const page = this.store.artifactPage(botId, before);
    return { ...page, files: page.files.map(({ path: _path, ...file }) => file) };
  }

  /**
   * The original product's space listing, backed by immutable native deliveries.
   *
   * The search and the category narrow the list before the page is cut, so a full page means a
   * full page of matches, and the reader never scrolls through rows they did not ask for.
   */
  listSpace(input: {
    botId?: string; cursor?: string; limit?: number; query?: string; kind?: string;
  } = {}): {
    files: Omit<Artifact, "path">[]; next?: string;
  } {
    const limit = input.limit ?? 30;
    if (!Number.isInteger(limit) || limit < 1 || limit > 60) throw new Error("Invalid file page size");
    const query = input.query?.trim().toLowerCase() ?? "";
    const kind = input.kind ?? "";
    if (kind && !isArtifactKind(kind)) throw new Error("Invalid file kind");
    const files = this.store.list<Artifact>("artifacts", -1)
      .filter((file) => !file.trashedAt && (!input.botId || file.botId === input.botId))
      .filter((file) => !query || file.name.toLowerCase().includes(query))
      .filter((file) => !kind || artifactKind(file.mediaType, file.name) === kind)
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
    const start = input.cursor ? files.findIndex((file) => file.id === input.cursor) + 1 : 0;
    if (input.cursor && start === 0) throw new Error("Invalid file cursor");
    const page = files.slice(start, start + limit);
    return {
      files: page.map(({ path: _path, recoveryPath: _recovery, ...file }) => file),
      ...(start + limit < files.length ? { next: page.at(-1)!.id } : {}),
    };
  }

  /**
   * Opens a delivery on this Mac. The file the reader means is the product the reply named, so
   * this hands that path to its own app and refuses once it has moved: quietly opening the
   * receipt instead would show another version and send an edit where the reader never looks.
   * `version: "attachment"` asks for the receipt on purpose — history shows the version that
   * turn produced, not whatever sits at that path today.
   */
  async action(id: string, action: "open" | "reveal", version?: "source" | "attachment"): Promise<void> {
    if (process.platform !== "darwin") throw new Error("请下载文件后在本机打开");
    const path = await this.targetPath(id, version);
    await promisify(execFile)("/usr/bin/open", action === "reveal" ? ["-R", path] : [path]);
  }

  /**
   * Where an action on this file would land, before anything opens it. A file with no recorded
   * source — an attachment, an older delivery — answers with its receipt, which is all it had.
   */
  async targetPath(id: string, version?: "source" | "attachment"): Promise<string> {
    const { artifact } = await this.read(id);
    const source = version === "attachment" ? undefined : artifact.sourcePath;
    // A superseded receipt lives in Trash until the user empties it, and stays openable.
    const path = source ? await this.namedPath(artifact, source) : artifact.replacedPath ?? artifact.path;
    if (path && await stat(path).then((info) => info.isFile(), () => false)) return path;
    throw new Error(source ? "原件已不在原位置，可下载交付副本" : "文件已移出工作区，可重新下载");
  }

  /**
   * The path a reply named, as a real location. A Bot that works inside its workspace names
   * `tasks/...`, which only exists once the workspace root is put in front of it; reading it
   * as a path of the current directory made every workspace delivery answer "the original is
   * gone" while the file still sat where the reply said. A named path that is not there now
   * answers nothing, so the caller reports it missing instead of opening another version.
   */
  private async namedPath(artifact: Artifact, source: string): Promise<string | undefined> {
    if (isAbsolute(source)) return source;
    const bot = this.store.get<Bot>("bots", artifact.botId);
    if (!bot) return undefined;
    return this.workspaces.workspaceFile(bot.agentId, source).catch(() => undefined);
  }

  /**
   * A turn the reader took back also takes its file edits back. Whatever is on disk now goes to
   * the macOS Trash first, so the version the turn replaced is restored and the version it wrote
   * is still recoverable beside it. A change that created the file has nothing to put back.
   */
  async revertWorkspaceFile(agentId: string, change: { path: string; backup?: string }): Promise<void> {
    const target = await this.workspaces.workspaceFile(agentId, change.path);
    if (await stat(target).then(() => true, () => false)) {
      if (process.platform !== "darwin") throw new Error("无法使用 macOS 废纸篓，文件保持原位");
      const trash = join(homedir(), ".Trash");
      await mkdir(trash, { recursive: true, mode: 0o700 });
      const folder = await mkdtemp(join(trash, "LivingBot-edit-"));
      await rename(target, join(folder, basename(target)));
    }
    if (change.backup) await writeFile(target, await readFile(change.backup), { mode: 0o600 });
  }

  async workspaceAction(agentId: string, filePath: string, action: "open" | "reveal"): Promise<void> {
    if (process.platform !== "darwin") throw new Error("请下载文件后在本机打开");
    const path = await this.workspaces.workspaceFile(agentId, filePath);
    await promisify(execFile)("/usr/bin/open", action === "reveal" ? ["-R", path] : [path]);
  }

  /** User-initiated removal keeps the immutable bytes in macOS Trash. */
  async trash(id: string): Promise<{ original: string; recovery: string }> {
    const prior = this.store.get<Artifact>("artifacts", id);
    if (prior?.trashedAt && prior.recoveryPath) return { original: prior.path, recovery: prior.recoveryPath };
    if (process.platform !== "darwin") throw new Error("无法使用 macOS 废纸篓，文件保持原位");
    const { artifact } = await this.read(id);
    const trash = join(homedir(), ".Trash");
    await mkdir(trash, { recursive: true, mode: 0o700 });
    const folder = await mkdtemp(join(trash, "LivingBot-file-"));
    const recovery = join(folder, artifact.name);
    await rename(artifact.path, recovery);
    this.store.put("artifacts", { ...artifact, trashedAt: Date.now(), recoveryPath: recovery });
    await this.pruneEmpty(artifact.path);
    return { original: artifact.path, recovery };
  }

  private async persist(input: {
    id: string; botId: string; conversationId: string; taskId?: string;
    name: string; mediaType: string; bytes: Uint8Array; origin: "attachment" | "delivery";
    sourcePath?: string; supersedesId?: string; cloneFrom?: string;
    assertCurrent?: () => void;
  }): Promise<Artifact> {
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(input.id)) throw new Error("Invalid file identity");
    if (!input.name || input.name !== basename(input.name) || /[\\/\u0000-\u001f]/.test(input.name) ||
      input.name === "." || input.name === ".." || input.name.length > 240) throw new Error("Invalid file name");
    if (input.bytes.byteLength > maxFileBytes) throw new Error(`File exceeds ${fileLimitLabel}`);
    if (!/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(input.mediaType)) throw new Error("Invalid file media type");
    const hash = digest(input.bytes);
    const prior = this.writes.get(input.id);
    if (prior) await prior;
    const existing = this.store.get<Artifact>("artifacts", input.id);
    if (existing) {
      if (existing.digest !== hash || existing.botId !== input.botId ||
        existing.conversationId !== input.conversationId || existing.name !== input.name ||
        existing.mediaType !== input.mediaType || existing.origin !== input.origin ||
        existing.taskId !== input.taskId) throw new Error("File identity conflicts with existing content");
      await this.read(existing.id);
      return existing;
    }
    const bot = this.store.get<Bot>("bots", input.botId);
    if (!bot) throw new Error("Unknown Bot");
    const operation = (async () => {
      const area = input.origin === "attachment" ? "inbox" : "tasks";
      const name = `${input.origin === "delivery" ? `${input.taskId}/deliveries/` : ""}${input.id}/${input.name}`;
      let path: string;
      try {
        path = input.cloneFrom
          ? await this.workspaces.cloneInto(bot.agentId, area, name, input.cloneFrom)
          : await this.workspaces.write(bot.agentId, area, name, input.bytes);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        path = await this.workspaces.resolve(bot.agentId, area, name);
        if (digest(await this.workspaces.read(bot.agentId, `${area}/${name}`, maxFileBytes)) !== hash) {
          throw new Error("Existing file differs; it has been preserved");
        }
      }
      input.assertCurrent?.();
      this.store.engineSessionKey(input.conversationId, input.botId);
      return this.store.put<Artifact>("artifacts", {
        id: input.id, botId: bot.id, conversationId: input.conversationId, taskId: input.taskId,
        name: input.name, mediaType: input.mediaType, path, bytes: input.bytes.byteLength,
        digest: hash, origin: input.origin, createdAt: Date.now(),
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
        ...(input.supersedesId ? { supersedesId: input.supersedesId } : {}),
      });
    })();
    this.writes.set(input.id, operation);
    try { return await operation; }
    finally { if (this.writes.get(input.id) === operation) this.writes.delete(input.id); }
  }

  async read(id: string): Promise<{ artifact: Artifact; bytes: Buffer }> {
    const artifact = this.store.get<Artifact>("artifacts", id);
    const bot = artifact && this.store.get<Bot>("bots", artifact.botId);
    if (!artifact || !bot) throw new Error("Unknown file");
    if (artifact.trashedAt) throw new Error(`文件已移入废纸篓：${artifact.recoveryPath}`);
    if (artifact.replacedPath) {
      const kept = await readFile(artifact.replacedPath).catch(() => undefined);
      if (!kept) throw new Error("文件已移出工作区，且原路径已不可用");
      if (kept.byteLength !== artifact.bytes || digest(kept) !== artifact.digest) throw new Error("File integrity check failed");
      return { artifact, bytes: kept };
    }
    const root = await this.workspaces.prepare(bot.agentId);
    const bytes = await this.workspaces.read(bot.agentId, relative(root, artifact.path), maxFileBytes);
    if (bytes.byteLength !== artifact.bytes || digest(bytes) !== artifact.digest) throw new Error("File integrity check failed");
    return { artifact, bytes };
  }

  validateAttachments(ids: string[], botId: string, conversationId: string): Artifact[] {
    if (ids.length > maxAttachments || new Set(ids).size !== ids.length) throw new Error("Select up to 10 distinct files");
    const files = ids.map((id) => {
      return this.store.attachment(id, botId, conversationId);
    });
    if (files.reduce((total, file) => total + file.bytes, 0) > maxFileBytes) throw new Error(`Files exceed ${fileLimitLabel} per message`);
    return files;
  }

  /**
   * The bytes a delivery should carry. A Bot that works in the user's own folders produces the
   * file there; delivery copies it into an immutable version either way, so the copy is read
   * where the file lives. Refusing those paths only taught Bots to paste a path instead.
   */
  /**
   * The bytes a delivery will hand over, and where they came from. The path is returned for
   * the receipt to clone: a delivered copy belongs in tasks/, but it does not need extents of
   * its own when the file it copies is still on this volume.
   */
  private async deliverable(bot: Bot, source: string): Promise<{ bytes: Uint8Array; source: string }> {
    if (isAbsolute(source)) {
      const info = await stat(source).catch(() => undefined);
      if (!info?.isFile()) throw new Error("Nothing to deliver at that path");
      if (info.size > maxFileBytes) throw new Error(`File exceeds ${fileLimitLabel}`);
      return { bytes: await readFile(source), source };
    }
    if (!/^(tasks|projects)\//.test(source) ||
      source.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new Error("Deliver files from tasks/ or projects/, or give an absolute path");
    }
    const root = await this.workspaces.prepare(bot.agentId);
    return { bytes: await this.workspaces.read(bot.agentId, source, maxFileBytes), source: join(root, source) };
  }

  async deliver(input: NativeAuthority & { toolCallId: string; relativePath: string; name?: string; mediaType?: string; note?: string }): Promise<Artifact> {
    const run = this.store.get<Run>("runs", input.runId);
    const unattended = run ? undefined : this.unattendedTask(input);
    // A turn this shell did not schedule — started by a channel client, or still running
    // after the gateway restarted — has no run row here. Its session key still names the
    // exact conversation the file is for, and the reply it produced is already stored, so
    // the file is delivered onto that reply instead of being refused.
    if (unattended) return this.replyDelivery({ ...unattended, runId: input.runId, sourcePath: input.relativePath, name: input.name, mediaType: input.mediaType, note: input.note });
    const { bot, task } = nativeTask(this.store, input);
    const { bytes, source } = await this.deliverable(bot, input.relativePath);
    nativeTask(this.store, input);
    const id = createHash("sha256").update(`${input.runId}:${input.toolCallId}`).digest("hex");
    const artifact = await this.persist({
      id, botId: bot.id, taskId: task.id, conversationId: task.conversationId,
      name: input.name ?? basename(input.relativePath),
      mediaType: deliveredMediaType(input.name ?? basename(input.relativePath), input.mediaType),
      bytes, cloneFrom: source, origin: "delivery", ...await this.deliverySource(bot, task, input.relativePath),
      assertCurrent: () => { nativeTask(this.store, input); },
    });
    nativeTask(this.store, input);
    await this.retire(artifact.supersedesId);
    this.announce(bot, task, artifact, input.runId);
    this.announceToOwner(bot, task, artifact, input.note);
    return artifact;
  }

  /**
   * The file a finished reply named. The turn is over, so no live authority holds it; what
   * the reply said — that this file was being handed over — is the whole receipt.
   */
  async deliverFromReply(input: { botId: string; taskId: string; runId: string; sourcePath: string }): Promise<Artifact> {
    const bot = this.store.get<Bot>("bots", input.botId);
    const task = this.store.get<Task>("tasks", input.taskId);
    if (!bot || !task || task.botId !== bot.id) throw new Error("Unknown delivery context");
    return this.replyDelivery({ bot, task, runId: input.runId, sourcePath: input.sourcePath });
  }

  /**
   * The conversation a tool call belongs to, read back from its own session key. Only used
   * when this shell has no run row for that run: a run it did schedule is refused once it is
   * no longer live, because then the call is stale rather than foreign.
   */
  private unattendedTask(input: NativeAuthority): { bot: Bot; task: Task } | undefined {
    const match = /^agent:(.+):livingbot:group:(.+)$/.exec(input.sessionKey) ??
      /^agent:(.+):explicit:livingbot-(.+)$/.exec(input.sessionKey);
    const agentId = match?.[1];
    const conversationId = match?.[2];
    if (!agentId || !conversationId || agentId !== input.agentId) return undefined;
    const bot = this.store.list<Bot>("bots").find((item) => item.agentId === agentId);
    const conversation = this.store.get<Conversation>("conversations", conversationId);
    if (!bot || !conversation?.botIds.includes(bot.id)) return undefined;
    const task = this.store.find<Task>("tasks", "conversationId", conversationId)
      .filter((item) => item.botId === bot.id)
      .sort((left, right) => right.createdAt - left.createdAt)[0];
    return task ? { bot, task } : undefined;
  }

  /** One delivery, whether it arrives mid-turn or after the reply is already written. */
  private async replyDelivery(input: {
    bot: Bot; task: Task; runId: string; sourcePath: string; name?: string; mediaType?: string; note?: string;
  }): Promise<Artifact> {
    const source = input.sourcePath.replace(/^~(?=\/)/, homedir());
    const name = input.name ?? basename(source);
    const copied = await this.deliverable(input.bot, source);
    // Keyed by the file the reply named, so a retried call lands on one immutable version.
    const id = createHash("sha256").update(`reply:${input.runId}:${source}`).digest("hex");
    const artifact = await this.persist({
      id, botId: input.bot.id, taskId: input.task.id, conversationId: input.task.conversationId, name,
      mediaType: deliveredMediaType(name, input.mediaType), bytes: copied.bytes, cloneFrom: copied.source,
      origin: "delivery",
      ...await this.deliverySource(input.bot, input.task, source),
    });
    await this.retire(artifact.supersedesId);
    this.announce(input.bot, input.task, artifact, input.runId);
    this.announceToOwner(input.bot, input.task, artifact, input.note);
    return artifact;
  }

  /**
   * Revise exactly one located passage of a UTF-8 document and keep the source
   * as it was: the revision lands in a new immutable delivered version, so no
   * user original is overwritten and unrelated bytes cannot drift.
   */
  async revise(input: NativeAuthority & {
    toolCallId: string; relativePath: string; anchor: string; replacement: string;
    expectedDigest?: string; name?: string;
  }): Promise<RevisionResult> {
    const { bot, task } = nativeTask(this.store, input);
    if (!/^(tasks|projects)\//.test(input.relativePath) ||
      input.relativePath.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new Error("Revise documents under tasks/ or projects/");
    }
    const bytes = await this.workspaces.read(bot.agentId, input.relativePath, maxFileBytes);
    const source = bytes.toString("utf8");
    // Lossless decode is what makes "unrelated bytes survive" a checked fact.
    if (!Buffer.from(source, "utf8").equals(bytes)) throw new Error("Revise a UTF-8 text document");
    const sourceDigest = digest(bytes);
    if (input.expectedDigest !== undefined) {
      assertRevisionBase(source, input.expectedDigest, (text) => digest(Buffer.from(text, "utf8")));
    }
    nativeTask(this.store, input);
    const { text, receipt } = applyAnchoredRevision(source, input.anchor, input.replacement);
    const name = input.name ?? basename(input.relativePath);
    const id = createHash("sha256").update(`revise:${input.runId}:${input.toolCallId}`).digest("hex");
    const artifact = await this.persist({
      id, botId: bot.id, taskId: task.id, conversationId: task.conversationId, name,
      mediaType: textMediaTypes[extname(name).toLowerCase()] ?? "text/plain",
      bytes: Buffer.from(text, "utf8"), origin: "delivery", ...await this.deliverySource(bot, task, input.relativePath),
      assertCurrent: () => { nativeTask(this.store, input); },
    });
    nativeTask(this.store, input);
    await this.retire(artifact.supersedesId);
    this.announce(bot, task, artifact, input.runId);
    this.announceToOwner(bot, task, artifact);
    return {
      artifact, passage: receipt,
      source: { relativePath: input.relativePath, digest: sourceDigest, bytes: bytes.byteLength },
    };
  }

  /**
   * The version this delivery replaces. Scoped to the conversation, not the task: a user who
   * asks for another revision gets a new task every turn, so a task-scoped lookup never found
   * the earlier copy and every revision stayed on disk forever.
   */
  private async deliverySource(bot: Bot, task: Task, sourcePath: string) {
    const absolute = isAbsolute(sourcePath)
      ? sourcePath
      : join(await this.workspaces.prepare(bot.agentId), sourcePath);
    const previous = this.store.list<Artifact>("artifacts", -1).findLast((file) => file.botId === bot.id &&
      file.conversationId === task.conversationId && file.origin === "delivery" && !file.trashedAt &&
      (file.sourcePath === sourcePath || file.path === absolute));
    return { sourcePath, ...(previous ? { supersedesId: previous.id } : {}) };
  }

  /**
   * A superseded version stops occupying the workspace but stays readable: it is still the file
   * that reply handed over, and the receipt must not change because a later revision exists.
   * Only user-initiated removal makes a delivery unreadable.
   */
  private async retire(id?: string): Promise<void> {
    if (!id || process.platform !== "darwin") return;
    const prior = this.store.get<Artifact>("artifacts", id);
    if (!prior || prior.trashedAt || prior.replacedPath) return;
    try {
      const trash = join(homedir(), ".Trash");
      await mkdir(trash, { recursive: true, mode: 0o700 });
      const folder = await mkdtemp(join(trash, "LivingBot-replaced-"));
      const kept = join(folder, prior.name);
      await rename(prior.path, kept);
      this.store.put("artifacts", { ...prior, replacedAt: Date.now(), replacedPath: kept });
      await this.pruneEmpty(prior.path);
    } catch { /* A kept copy is not a failed delivery. */ }
  }

  /**
   * A receipt sits at tasks/<task>/deliveries/<id>/<name>; once the file moves out, the
   * directories above it usually hold nothing else. Empty levels are dropped one at a time,
   * stopping at the first one that still has content and never removing a workspace area
   * itself — tasks/ and inbox/ are fixed destinations, not leftovers.
   */
  private async pruneEmpty(filePath: string): Promise<void> {
    const areas = new Set(["profile", "memory", "skills", "projects", "tasks", "shared", "inbox", "archive"]);
    let dir = dirname(filePath);
    for (let depth = 0; depth < 6 && !areas.has(basename(dir)); depth++) {
      try { await rmdir(dir); } catch { return; }
      dir = dirname(dir);
    }
  }

  /** Final deliverables belong to the same reply, even when the file arrives first. */
  private announce(bot: Bot, task: Task, artifact: Artifact, runId: string): void {
    this.store.transaction(() => {
      for (const conversationId of new Set([task.conversationId, task.reportConversationId])) {
        const destination = this.store.get<Conversation>("conversations", conversationId);
        if (!destination?.botIds.includes(bot.id)) throw new Error("Invalid delivery destination");
        const canonical = conversationId === task.conversationId ? `engine:${runId}` : `report:${task.id}`;
        const existing = this.store.get<Message>("messages", canonical) ?? this.importedReply(conversationId, runId);
        const messageId = existing?.id ?? canonical;
        if (existing && (existing.runId !== runId || existing.botId !== bot.id)) throw new Error("Delivery reply ownership changed");
        const blocks = existing?.blocks.filter((block) => block.kind !== "file" ||
          (block.artifactId !== artifact.id && block.artifactId !== artifact.supersedesId)) ?? [];
        this.store.put<Message>("messages", {
          ...existing, id: messageId, conversationId, botId: bot.id, taskId: task.id, runId,
          role: "assistant", final: existing?.final ?? false,
          ...(task.routine ? { routine: true } : {}),
          createdAt: existing?.createdAt ?? artifact.createdAt, updatedAt: Date.now(),
          blocks: [...blocks, { id: artifact.id, kind: "file", artifactId: artifact.id, name: artifact.name, mediaType: artifact.mediaType }],
        });
      }
    });
  }

  /**
   * A peer letter wakes the Bot in its hidden inbox, so a file delivered while answering would
   * never reach the human who owns it. Copy the card into the Bot's own chat with its owner,
   * one message per letter task; further deliveries and revisions merge into it.
   */
  private announceToOwner(bot: Bot, task: Task, artifact: Artifact, note?: string): void {
    const source = this.store.get<Conversation>("conversations", task.conversationId);
    if (source?.peerInboxFor !== bot.id) return;
    const destination = this.store.privateConversation(bot.id);
    if (destination.id === task.conversationId || destination.id === task.reportConversationId) return;
    const id = `owner-files:${task.id}`;
    const history = this.store.find<Message>("messages", "conversationId", destination.id);
    const now = Math.max(Date.now(), ...history.map((message) => message.createdAt + 1));
    const existing = this.store.get<Message>("messages", id);
    const caption = note?.trim().slice(0, 500);
    const priorNote = existing?.blocks.find((block): block is Extract<Block, { kind: "text" }> =>
      block.kind === "text" && block.id === "owner-note");
    const noteBlock: Block | undefined = caption
      ? { id: "owner-note", kind: "text", text: caption }
      : priorNote;
    const remaining = (existing?.blocks ?? []).filter((block) =>
      block.kind === "file"
        ? block.artifactId !== artifact.id && block.artifactId !== artifact.supersedesId
        : block.id !== "owner-note");
    // No taskId or runId here: that turn belongs to the hidden inbox, and their turn number
    // would sort this message into the middle of the owner's history.
    this.store.put<Message>("messages", {
      ...existing, id, conversationId: destination.id, botId: bot.id, role: "assistant",
      final: true, createdAt: existing?.createdAt ?? now, updatedAt: now,
      blocks: [
        ...(noteBlock ? [noteBlock] : []),
        ...remaining,
        { id: artifact.id, kind: "file", artifactId: artifact.id, name: artifact.name, mediaType: artifact.mediaType },
      ],
    });
  }

  /**
   * A reply imported from another client keeps its own message id; the file has to land on
   * that message, or the reader would get a card they never see beside the text they read.
   */
  private importedReply(conversationId: string, runId: string): Message | undefined {
    return this.store.find<Message>("messages", "conversationId", conversationId)
      .filter((message) => message.runId === runId && message.role === "assistant" &&
        message.removedAt === undefined)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  }
}
