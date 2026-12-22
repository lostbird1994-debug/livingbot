import { constants } from "node:fs";
import { copyFile, lstat, mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import type { Bot, Run, SubmissionRecord } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";
import type { Workspaces } from "./workspaces.ts";

/** A file the user pointed at outside the Bot workspace, copied in for editing. */
export type ImportedOfficeFile = {
  /** The path or path text the user wrote; the original is never modified. */
  source: string;
  /** Absolute location of the workspace copy. */
  target: string;
  /** The copy's path relative to the Bot workspace, e.g. `tasks/导入-…/预算.xlsx`. */
  relative: string;
};

const officeExtensions = new Set([
  ".xlsx", ".xlsm", ".xls", ".xlt", ".xltx", ".xltm", ".csv", ".tsv",
  ".docx", ".doc", ".wps", ".pdf", ".pptx", ".ppt",
]);

/** Local Office paths written into a message, quoted or bare, in either absolute or `~/` form. */
export function officePathsInMessage(message: string): string[] {
  const found: string[] = [];
  const consider = (raw: string) => {
    const value = raw.trim();
    if (!value.startsWith("/") && !value.startsWith("~/")) return;
    if (!officeExtensions.has(extname(value).toLowerCase())) return;
    if (!found.includes(value)) found.push(value);
  };
  // Quoted paths first, so a file name with spaces survives; then bare tokens.
  for (const match of message.matchAll(/['"“”‘’`]([^'"“”‘’`\n]+?)['"“”‘’`]/g)) consider(match[1]!);
  for (const match of message.matchAll(/(?:^|[\s：:，（(【\[])((?:~\/|\/)[^\s'"“”‘’`，。；;：:）)】\]<>]+)/g)) consider(match[1]!);
  return found;
}

function stamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

async function createTaskFolder(tasks: string, label: string): Promise<string> {
  for (let attempt = 1; attempt < 1000; attempt++) {
    const folder = join(tasks, attempt === 1 ? label : `${label}-${attempt}`);
    try {
      await mkdir(folder, { mode: 0o700 });
      return folder;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("Unable to create an import folder");
}

/**
 * Copies Office files a turn named outside the Bot workspace into `tasks/导入-…/`
 * so the local Office adapter can open them. The originals stay untouched. The mapping is
 * recorded per run so a retried guidance read reuses the same copies.
 */
export async function importExternalOfficeFiles(input: {
  store: WorkbenchStore;
  workspaces: Workspaces;
  bot: Bot;
  runId: string;
}): Promise<ImportedOfficeFile[]> {
  const { store, workspaces, bot, runId } = input;
  const run = store.get<Run>("runs", runId);
  if (!run) return [];
  const submission = store
    .find<SubmissionRecord>("submissions", "taskId", run.taskId)
    .find((candidate) => candidate.engineRunId === runId || candidate.id === runId);
  if (!submission) return [];
  const key = `external-office-import:${runId}`;
  const recorded = store.get<{ id: string; files: ImportedOfficeFile[] }>("settings", key);
  if (recorded) return recorded.files;
  const mentioned = officePathsInMessage(submission.message);
  if (!mentioned.length) return [];
  const base = await realpath(await workspaces.prepare(bot.agentId));
  const inside = (path: string) => path === base || path.startsWith(base + sep);
  const files: ImportedOfficeFile[] = [];
  for (const raw of mentioned) {
    try {
      const source = resolve(raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw);
      const real = await realpath(source);
      const info = await lstat(real);
      if (!info.isFile() || info.isSymbolicLink() || inside(real)) continue;
      const name = basename(real);
      const folder = await createTaskFolder(
        join(base, "tasks"),
        `导入-${stamp(new Date())}-${basename(name, extname(name))}`,
      );
      const target = join(folder, name);
      await copyFile(real, target, constants.COPYFILE_EXCL);
      files.push({ source: raw, target, relative: relative(base, target) });
    } catch {
      // A missing or unreadable path is left to the model's ordinary tools.
    }
  }
  store.put("settings", { id: key, files }, "office.external-import");
  return files;
}

/** The paragraph telling the turn to work on the workspace copy, or "" when nothing was imported. */
export function externalOfficeImportAppend(files: readonly ImportedOfficeFile[]): string {
  if (!files.length) return "";
  const listed = files.map((file) => `- 原路径「${file.source}」→ 工作区副本：${file.relative}（${file.target}）`);
  return [
    "用户这轮提到的文件在工作区之外，原件不动，系统已复制进工作区：",
    ...listed,
    "这轮只编辑工作区里的副本：调用表格/文档工具时用副本路径，不要用原路径，也不要修改原文件；结果另存为新文件名，再用 livingbot_deliver_file 交付。",
  ].join("\n");
}
