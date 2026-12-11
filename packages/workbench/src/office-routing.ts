import type { Artifact, Run, SubmissionRecord, Task } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";

/**
 * Names the local Office skill for the file this turn is about, at the end of the turn.
 *
 * A file arrives as an attachment or as a name in the message, and nothing in the skill catalogue
 * says which of the five Office skills that extension belongs to. Left to infer it, a model that
 * cannot see the method reaches for a shell command, writes the workbook by hand, or answers about
 * the file from its text alone — all of which lose formulas, styles and validation the skill would
 * have kept. WorkBuddy states the route in the request instead of hoping the model notices, and
 * so does this: the sentence below is generated per turn, not stored in a prompt.
 *
 * Reading only the current message left every follow-up unrouteable, and a long task is almost
 * entirely follow-ups: "delete those two rows", "make the tax rate 25%". Those name no file, so
 * the turn that carried the file was the only one ever routed. What the conversation is working
 * on is therefore read from the conversation, not from the message: a file stays named for an
 * hour after the conversation last touched it, whether the user handed it over or the answer
 * delivered it. Past that hour it is history, and guessing it would route a turn that has moved on.
 *
 * The catalogue still carries the skills. This only says which one this turn already owes.
 */
type OfficeRoute = {
  readonly extensions: readonly string[];
  readonly skill: string;
  readonly label: string;
  readonly scope: string;
};

/** A file this turn is responsible for, and whether the turn itself named it. */
export type OfficeFile = { readonly name: string; readonly recalled: boolean };

const routes: readonly OfficeRoute[] = [
  {
    extensions: [".xlsx", ".xlsm", ".xls", ".csv", ".tsv"],
    skill: "local-office-tables",
    label: "表格",
    scope: "读取、清洗、编辑、从零生成、公式重算与版式",
  },
  {
    extensions: [".docx", ".doc", ".wps"],
    skill: "local-office-documents",
    label: "Word 文档",
    scope: "创建、排版、按原文锚点精确修改",
  },
  {
    extensions: [".pdf"],
    skill: "local-office-pdf",
    label: "PDF",
    scope: "抽取文字、表格与图片页，核对扫描件",
  },
  {
    extensions: [".pptx", ".ppt"],
    skill: "local-office-pptx",
    label: "PowerPoint",
    scope: "读取分页文字、结构与备注",
  },
];

/** A file stops being the one the conversation is working on this long after it was last touched. */
const workingWindowMs = 60 * 60 * 1000;

/** A file the user typed into the message counts exactly like one they attached. */
const mentionedOfficeFile =
  /[^\s，。、；：""''（）()【】\[\]<>《》「」『』"'`]+\.(?:xlsx|xlsm|xls|csv|tsv|docx|doc|wps|pdf|pptx|ppt)(?![0-9a-zA-Z])/gi;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

function routeOf(name: string): OfficeRoute | undefined {
  const extension = extensionOf(name);
  if (!extension) return undefined;
  return routes.find((route) => route.extensions.includes(extension));
}

/** File names written in the message, so a mention routes the same way an attachment does. */
export function namedOfficeFiles(message: string): string[] {
  return message.match(mentionedOfficeFile) ?? [];
}

/** The paragraph for these files, or "" when none of them is a local Office format. */
export function officeRoutingSection(files: readonly OfficeFile[]): string {
  const byRoute = new Map<OfficeRoute, { names: string[]; recalled: boolean }>();
  for (const file of files) {
    const route = routeOf(file.name);
    if (!route) continue;
    const group = byRoute.get(route) ?? { names: [], recalled: file.recalled };
    if (!group.names.includes(file.name)) group.names.push(file.name);
    group.recalled &&= file.recalled;
    byRoute.set(route, group);
  }
  return [...byRoute]
    .map(([route, group]) => {
      const shown = group.names.slice(0, 3).join("、");
      const rest = group.names.length > 3 ? ` 等 ${group.names.length} 个文件` : "";
      const opening = group.recalled ? "本会话刚在改本地" : "这轮碰到本地";
      return `${opening}${route.label}「${shown}${rest}」：先读 ${route.skill}（能力清单里的「${route.label}」），${route.scope}都在它正文里，照它写的做法执行。不要用 exec 拼脚本或直接读写这类文件。`;
    })
    .join("\n");
}

/** The files one submission put in front of the model: its attachments plus the names it wrote. */
function officeFilesIn(store: WorkbenchStore, submission: SubmissionRecord | undefined): string[] {
  if (!submission) return [];
  const attached = (submission.attachmentIds ?? []).map(
    (id) => store.get<Artifact>("artifacts", id)?.name ?? "",
  );
  return [...attached, ...namedOfficeFiles(submission.message)].filter(Boolean);
}

/**
 * The newest file of each format the conversation touched inside the window, newest first.
 *
 * Both directions count: what the user handed over or named, and what the answer delivered back.
 * One name per format, not every name ever mentioned — a conversation that exported a dozen
 * scratch workbooks should still be routed to the one it is actually editing.
 */
function workingOfficeFiles(
  store: WorkbenchStore,
  run: Run,
  own: SubmissionRecord | undefined,
): string[] {
  const since = run.createdAt - workingWindowMs;
  const touched: { at: number; name: string }[] = [];
  for (const submission of store.find<SubmissionRecord>("submissions", "sessionKey", run.sessionKey)) {
    if (submission.id === own?.id) continue;
    // Only the conversation as it stood when this turn began: a message sent while it runs is a
    // later turn of its own, and it may already have named a different file.
    if (submission.createdAt < since || submission.createdAt > run.createdAt) continue;
    for (const name of officeFilesIn(store, submission)) {
      touched.push({ at: submission.createdAt, name });
    }
  }
  // The file the last answer handed back is the one the next sentence is about; the user rarely
  // types its name, and the engine records the delivery even when the model never repeats it.
  // Only what existed when this turn began counts: the file this same turn delivers is its result,
  // not the subject it was asked about.
  const task = store.get<Task>("tasks", run.taskId);
  if (task) {
    for (const artifact of store.find<Artifact>("artifacts", "conversationId", task.conversationId)) {
      if (artifact.origin !== "delivery") continue;
      if (artifact.createdAt < since || artifact.createdAt > run.createdAt) continue;
      touched.push({ at: artifact.createdAt, name: artifact.name });
    }
  }
  touched.sort((left, right) => right.at - left.at);
  const working: string[] = [];
  const seen = new Set<OfficeRoute>();
  for (const { name } of touched) {
    const route = routeOf(name);
    if (!route || seen.has(route)) continue;
    seen.add(route);
    working.push(name);
    if (seen.size === routes.length) break;
  }
  return working;
}

/** Files this run answers for: the ones it was handed, then any the conversation is still on. */
export function turnOfficeFiles(store: WorkbenchStore, runId: string): OfficeFile[] {
  const run = store.get<Run>("runs", runId);
  if (!run) return [];
  const own = store
    .find<SubmissionRecord>("submissions", "taskId", run.taskId)
    .find((candidate) => candidate.engineRunId === runId || candidate.id === runId);
  const named: OfficeFile[] = officeFilesIn(store, own).map((name) => ({
    name,
    recalled: false,
  }));
  // A format this turn already named is routed by the turn itself; naming a second file of the
  // same format in one sentence would leave the model to pick between them.
  const covered = new Set(named.map((file) => routeOf(file.name)));
  const recalled: OfficeFile[] = workingOfficeFiles(store, run, own)
    .filter((name) => !covered.has(routeOf(name)))
    .map((name) => ({ name, recalled: true }));
  return [...named, ...recalled];
}

/** What the turn receives, or "" when it touches no local Office file. */
export function officeRoutingAppend(store: WorkbenchStore, runId: string): string {
  return officeRoutingSection(turnOfficeFiles(store, runId));
}
