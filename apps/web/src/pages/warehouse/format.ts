import {
  Clock,
  Code2,
  Files,
  FileText,
  Folder,
  Globe,
  LayoutDashboard,
  Link2,
  type LucideIcon,
  Table2,
  Terminal,
  Type,
} from "lucide-react";
import type { MapNode, MapNodeKind, OrganizeDraft, SourceKind, WarehouseSource } from "./types";

export type KindVisual = {
  label: string;
  icon: LucideIcon;
  bg: string;
  fg: string;
};

export const SOURCE_KINDS: Record<SourceKind, KindVisual> = {
  local_dir: { label: "本地文件夹", icon: Folder, bg: "#fef3c7", fg: "#b45309" },
  project: { label: "本机项目", icon: Code2, bg: "#e0e7ff", fg: "#4338ca" },
  files: { label: "文件集", icon: Files, bg: "#ede9fe", fg: "#6d28d9" },
  feishu_bitable: { label: "飞书表格", icon: Table2, bg: "#dcfce7", fg: "#15803d" },
  feishu_doc: { label: "飞书文档", icon: FileText, bg: "#dbeafe", fg: "#1d4ed8" },
  web: { label: "网页", icon: Globe, bg: "#cffafe", fg: "#0e7490" },
  miaoda: { label: "妙搭应用", icon: LayoutDashboard, bg: "#ffe4e6", fg: "#be123c" },
};

/** Fixed order for the category dropdown. */
export const SOURCE_KIND_ORDER: SourceKind[] = [
  "local_dir",
  "project",
  "files",
  "feishu_bitable",
  "feishu_doc",
  "web",
  "miaoda",
];

/** What a card calls the source: the confirmed curator title, else the original name. */
export function displayTitle(source: WarehouseSource): string {
  return source.organize?.active?.title?.trim() || source.name;
}

/** Tags confirmed for the source, in the order the curator or human gave them. */
export function sourceTags(source: WarehouseSource): string[] {
  return source.organize?.active?.tags ?? [];
}

/**
 * Search across everything a person might remember about a source: title, tags,
 * one-liner, URL/file name and the guide text (both active and a pending proposal).
 */
export function matchesQuery(source: WarehouseSource, rawQuery: string): boolean {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const drafts = [source.organize?.active, source.organize?.proposal].filter(
    (draft): draft is OrganizeDraft => Boolean(draft),
  );
  const haystack = [
    source.name,
    source.locator,
    ...(source.paths ?? []),
    ...drafts.flatMap((draft) => [
      draft.title ?? "",
      draft.pitch,
      draft.guide,
      ...(draft.tags ?? []),
    ]),
  ]
    .join("\n")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/** Split the tag input on spaces / commas / 顿号 and dedupe. */
export function parseTags(text: string): string[] {
  const tags: string[] = [];
  for (const part of text.split(/[\s,，、;；]+/)) {
    const tag = part.replace(/^#+/, "").trim().slice(0, 20);
    if (!tag || tags.includes(tag)) continue;
    tags.push(tag);
    if (tags.length >= 8) break;
  }
  return tags;
}

export function nodeVisual(kind: MapNodeKind): { icon: LucideIcon; color: string } {
  switch (kind) {
    case "folder":
      return { icon: Folder, color: "#b45309" };
    case "table":
      return { icon: Table2, color: "#15803d" };
    case "field":
      return { icon: Type, color: "#6b7280" };
    case "page":
      return { icon: FileText, color: "#1d4ed8" };
    case "link":
      return { icon: Link2, color: "#0e7490" };
    default:
      return { icon: FileText, color: "#6b7280" };
  }
}

export const FACT_ICONS: Record<string, LucideIcon> = {
  git: Code2,
  terminal: Terminal,
  clock: Clock,
  folder: Folder,
};

export function formatCount(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0";
  return value.toLocaleString("en-US");
}

function elapsed(iso: string | undefined, nowMs: number): string {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const diff = Math.max(0, nowMs - then);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return new Date(then).toISOString().slice(0, 10);
}

/** "刚刚更新" / "3 天前更新" / "昨天更新" — the quiet default bottom line of a card. */
export function formatUpdated(iso: string | undefined, nowMs = Date.now()): string {
  const text = elapsed(iso, nowMs);
  return text ? `${text}更新` : "还没刷新";
}

export function formatRelative(iso: string | undefined, nowMs = Date.now()): string {
  return elapsed(iso, nowMs);
}

/** One-line fact summary for a source: "12 个文件夹 · 3,842 个文件". */
export function statsLine(source: WarehouseSource): string {
  const stats = source.stats ?? {};
  switch (source.kind) {
    case "local_dir": {
      const parts: string[] = [];
      if (typeof stats.folders === "number") parts.push(`${formatCount(stats.folders)} 个文件夹`);
      if (typeof stats.files === "number") parts.push(`${formatCount(stats.files)} 个文件`);
      return parts.join(" · ");
    }
    case "files":
      return `${formatCount(stats.files ?? source.paths?.length ?? 0)} 个文件`;
    case "project":
      return `${formatCount(stats.files ?? 0)} 个文件`;
    case "feishu_bitable": {
      const parts: string[] = [];
      if (typeof stats.tables === "number") parts.push(`${formatCount(stats.tables)} 张表`);
      if (typeof stats.rows === "number") parts.push(`${formatCount(stats.rows)} 行`);
      if (typeof stats.fields === "number") parts.push(`${formatCount(stats.fields)} 个字段`);
      return parts.join(" · ");
    }
    case "feishu_doc":
      return `1 篇 · ${formatCount(stats.headings ?? 0)} 个小节`;
    case "web": {
      const parts: string[] = [];
      if (typeof stats.headings === "number") parts.push(`${formatCount(stats.headings)} 个栏目`);
      if (typeof stats.links === "number") parts.push(`${formatCount(stats.links)} 个子链接`);
      return parts.join(" · ");
    }
    case "miaoda":
      return "";
    default:
      return "";
  }
}

/** Which single status line a card shows. Priority: scanning > missing > runtime > partial > updated. */
export type CardStatus =
  | "idle"
  | "scanning"
  | "missing"
  | "starting"
  | "running"
  | "failed"
  | "partial"
  | "updated";

export function cardStatus(source: WarehouseSource): CardStatus {
  if (source.status === "scanning") return "scanning";
  if (source.status === "idle") return "idle";
  if (source.status === "missing") return "missing";
  if (source.kind === "project") {
    const state = source.runtime?.state;
    if (state === "starting") return "starting";
    if (state === "running") return "running";
    if (state === "failed") return "failed";
  }
  if (source.status === "partial" && source.missed > 0) return "partial";
  return "updated";
}

export type FeishuIssue = "not_connected" | "no_permission" | "token_expired" | "unavailable";

/** Why a Feishu source failed its last refresh, or null when it's not a Feishu failure. */
export function feishuIssue(source: WarehouseSource): FeishuIssue | null {
  const code = typeof source.meta?.feishuError === "string" ? source.meta.feishuError : "";
  switch (code) {
    case "feishu_not_connected":
      return "not_connected";
    case "feishu_no_permission":
      return "no_permission";
    case "feishu_token_expired":
      return "token_expired";
    case "feishu_unavailable":
      return "unavailable";
    default:
      return null;
  }
}

export type FactRow = {
  icon: keyof typeof FACT_ICONS;
  name: string;
  sum: string;
};

/** The four fixed fact rows of a project card. */
export function projectFacts(source: WarehouseSource, nowMs = Date.now()): FactRow[] {
  const meta = source.meta ?? {};
  const markers = Array.isArray(meta.markers) ? meta.markers : [];
  const hasGit = markers.includes(".git") || Boolean(meta.branch);
  const branchRow: FactRow = !hasGit
    ? { icon: "git", name: "没有用 git", sum: "" }
    : meta.branch
      ? {
          icon: "git",
          name: meta.branch,
          sum:
            typeof meta.dirtyCount === "number" && meta.dirtyCount > 0
              ? `${meta.dirtyCount} 处未提交`
              : "工作区干净",
        }
      : { icon: "git", name: "还没有提交", sum: "" };

  const command = typeof meta.startCommand === "string" ? meta.startCommand.trim() : "";
  const port =
    typeof source.runtime?.port === "number"
      ? source.runtime.port
      : typeof meta.port === "number"
        ? meta.port
        : undefined;
  const commandRow: FactRow = command
    ? {
        icon: "terminal",
        name: command,
        sum: port !== undefined ? `跑在 ${port} 端口` : "端口启动后识别",
      }
    : { icon: "terminal", name: "没找到启动命令", sum: "" };

  const commit = meta.lastCommit;
  const commitRow: FactRow = commit?.subject
    ? { icon: "clock", name: commit.subject, sum: elapsed(commit.at, nowMs) }
    : { icon: "clock", name: "还没有提交记录", sum: "" };

  const dirs = Array.isArray(meta.dirs) ? meta.dirs.filter(Boolean) : [];
  const files = typeof source.stats?.files === "number" ? source.stats.files : 0;
  const dirsRow: FactRow = {
    icon: "folder",
    name: dirs.length ? dirs.join(" ") : "还没有子目录",
    sum: files ? `${formatCount(files)} 个文件` : "",
  };

  return [branchRow, commandRow, commitRow, dirsRow];
}

export type CardTone = "calm" | "busy" | "attention";

export type CardStatusInfo = { label: string; tone: CardTone };

/**
 * The quiet one-word state at the bottom-right of a card: what is going on with
 * this source right now, and whether anything is waiting for the person.
 */
export function cardStatusInfo(source: WarehouseSource): CardStatusInfo {
  const organize = source.organize;
  const explore = organize?.explore;
  if (organize?.status === "organizing") return { label: "整理中", tone: "busy" };
  if (organize?.proposal && (organize.status === "review" || organize.status === "failed")) {
    return { label: "待确认", tone: "attention" };
  }
  if (explore?.status === "waiting" && explore.pendingQuestion) {
    return { label: "等你回答", tone: "attention" };
  }
  if (explore?.status === "review") return { label: "探索待采用", tone: "attention" };
  if (explore?.status === "running" || explore?.status === "waiting") {
    return { label: "探索中", tone: "busy" };
  }
  if (explore?.status === "failed") return { label: "探索没完成", tone: "attention" };
  if (source.status === "scanning") return { label: "正在建立目录", tone: "busy" };
  if (source.status === "idle") return { label: "还没建立目录", tone: "attention" };
  if (source.status === "missing") return { label: "找不到原件", tone: "attention" };
  if (organize?.status === "failed") return { label: "整理没完成", tone: "attention" };
  switch (cardStatus(source)) {
    case "starting":
      return { label: "正在启动", tone: "busy" };
    case "running":
      return { label: "运行中", tone: "calm" };
    case "failed":
      return { label: "启动失败", tone: "attention" };
    case "partial":
      return {
        label: feishuIssue(source) ? "飞书要处理一下" : `有 ${source.missed} 项没读到`,
        tone: "attention",
      };
    default:
      return { label: "已就绪", tone: "calm" };
  }
}

/** What to show on the right of a tree row: summary, script list, row count, or nothing. */
export function nodeNote(node: MapNode): string {
  if (node.summary) return node.summary;
  const meta = node.meta ?? {};
  if (Array.isArray(meta.scripts) && meta.scripts.length) {
    return `脚本：${meta.scripts.join(" / ")}`;
  }
  if (node.kind === "table" && typeof meta.rows === "number") {
    return `${formatCount(meta.rows)} 条记录`;
  }
  if (node.kind === "folder" && typeof meta.files === "number") {
    return `${formatCount(meta.files)} 个文件`;
  }
  if (node.kind === "link" && typeof meta.url === "string") return meta.url;
  return "";
}

import { readableError, warehouseCopy } from "../../lib/readable-error";

/** Turn raw organizer failures (gateway not connected…) into something a person can act on. */
export function organizeErrorText(error: string | undefined): string {
  // The workbench wraps submit failures as 派给「X」整理失败：<raw kernel text> for the toast.
  const text = (error ?? "").trim().replace(/^派给「[^」]+」整理失败[：:]\s*/, "");
  const failed = warehouseCopy("This source couldn't be organized. Try again.");
  if (!text) return failed;
  if (
    /gateway not connected|kernel is not connected|econnrefused|econnreset|socket hang up/i.test(
      text,
    )
  ) {
    return warehouseCopy("Temporarily disconnected. It will retry automatically.");
  }
  if (/整理没有完成/.test(text)) return warehouseCopy("Organizing didn't finish. Try again.");
  return readableError(text, failed);
}

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
