import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { MapNode, ScanResult } from "../types.ts";
import { MissingSourceError } from "../types.ts";

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export const scanLimits = { maxNodes: 5000, maxDepth: 6, maxEntriesPerDir: 2000 };

/** Directories that are never part of a map: generated or dependency trees. */
const SKIPPED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
  "target",
]);

function isoNow(now: () => number): string {
  return new Date(now()).toISOString();
}

/** Virtualenvs are local toolchains, never content (`.venv311`, `venv`, `.venv-prod`…). */
function skippedDir(name: string): boolean {
  return SKIPPED_DIRS.has(name) || /^\.?venv[\w.-]*$/i.test(name);
}

/**
 * Walk a folder into map nodes: folders first, natural name order, folders before files,
 * level by level (breadth first) so a deep or huge branch can never eat the budget before
 * the top of the tree is mapped.
 * Unreadable entries count as missed instead of failing the whole scan; the walk stops at
 * the node budget and reports `truncated`.
 */
export async function scanFolder(
  root: string,
  options: {
    maxNodes?: number;
    maxDepth?: number;
    maxEntriesPerDir?: number;
    now?: () => number;
  } = {},
): Promise<ScanResult> {
  const maxNodes = options.maxNodes ?? scanLimits.maxNodes;
  const maxDepth = options.maxDepth ?? scanLimits.maxDepth;
  const maxEntriesPerDir = options.maxEntriesPerDir ?? scanLimits.maxEntriesPerDir;
  const now = options.now ?? Date.now;

  let rootStat: Awaited<ReturnType<typeof stat>>;
  try {
    rootStat = await stat(root);
  } catch {
    throw new MissingSourceError("找不到这个文件夹");
  }
  if (!rootStat.isDirectory()) throw new MissingSourceError("这里已经不是一个文件夹了");

  const nodes: MapNode[] = [];
  const stamp = isoNow(now);
  let missed = 0;
  let truncated = false;
  let folders = 1;
  let files = 0;
  let bytes = 0;
  let updatedAt = rootStat.mtimeMs;

  const queue: Array<{ abs: string; rel: string; depth: number }> = [
    { abs: root, rel: "", depth: 0 },
  ];
  const directFiles = new Map<string, number>();

  while (queue.length) {
    const dir = queue.shift()!;
    let entries: Dirent[];
    try {
      entries = await readdir(dir.abs, { withFileTypes: true });
    } catch {
      missed++;
      continue;
    }
    if (entries.length > maxEntriesPerDir) {
      entries = entries.slice(0, maxEntriesPerDir);
      truncated = true;
    }
    entries.sort(
      (a, b) =>
        Number(b.isDirectory()) - Number(a.isDirectory()) || collator.compare(a.name, b.name),
    );
    let count = 0;
    let exhausted = false;
    for (const entry of entries) {
      if (nodes.length >= maxNodes) {
        truncated = true;
        exhausted = true;
        break;
      }
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (skippedDir(entry.name)) continue;
        const childRel = `${dir.rel}${entry.name}/`;
        nodes.push({
          path: childRel,
          parent: dir.rel,
          kind: "folder",
          title: entry.name,
          meta: { files: 0 },
          updatedAt: stamp,
        });
        folders++;
        if (dir.depth + 1 > maxDepth) {
          truncated = true;
          continue;
        }
        queue.push({ abs: join(dir.abs, entry.name), rel: childRel, depth: dir.depth + 1 });
      } else if (entry.isFile()) {
        let fileStat: Awaited<ReturnType<typeof stat>>;
        try {
          fileStat = await stat(join(dir.abs, entry.name));
        } catch {
          missed++;
          continue;
        }
        nodes.push({
          path: `${dir.rel}${entry.name}`,
          parent: dir.rel,
          kind: "file",
          title: entry.name,
          meta: { bytes: fileStat.size, mtime: fileStat.mtimeMs },
          updatedAt: stamp,
        });
        files++;
        bytes += fileStat.size;
        count++;
        if (fileStat.mtimeMs > updatedAt) updatedAt = fileStat.mtimeMs;
      }
    }
    directFiles.set(dir.rel, count);
    if (exhausted) break;
  }

  // A folder's `files` is its whole subtree; children always follow their parent in BFS order.
  const totals = new Map<string, number>(directFiles);
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index]!;
    if (node.kind !== "folder") continue;
    const total = totals.get(node.path) ?? 0;
    node.meta = { files: total };
    totals.set(node.parent, (totals.get(node.parent) ?? 0) + total);
  }

  return {
    nodes,
    stats: { folders, files, bytes, updatedAt: Math.round(updatedAt) },
    missed,
    truncated,
  };
}

/** A hand-picked set of files (or folders) shown as one flat list. */
export async function scanFiles(
  paths: string[],
  options: { now?: () => number } = {},
): Promise<ScanResult> {
  const now = options.now ?? Date.now;
  const stamp = isoNow(now);
  const nodes: MapNode[] = [];
  const used = new Map<string, number>();
  const unique = (name: string): string => {
    const index = used.get(name) ?? 0;
    used.set(name, index + 1);
    if (index === 0) return name;
    const dot = name.lastIndexOf(".");
    return dot > 0
      ? `${name.slice(0, dot)} (${index + 1})${name.slice(dot)}`
      : `${name} (${index + 1})`;
  };

  for (const path of paths) {
    let fileStat: Awaited<ReturnType<typeof stat>>;
    try {
      fileStat = await stat(path);
    } catch {
      continue;
    }
    const title = unique(basename(path));
    if (fileStat.isDirectory()) {
      nodes.push({
        path: `${title}/`,
        parent: "",
        kind: "folder",
        title,
        meta: { abs: path },
        updatedAt: stamp,
      });
    } else {
      nodes.push({
        path: title,
        parent: "",
        kind: "file",
        title,
        meta: { abs: path, bytes: fileStat.size, mtime: fileStat.mtimeMs },
        updatedAt: stamp,
      });
    }
  }
  if (!nodes.length) throw new MissingSourceError("找不到这些文件了");
  const files = nodes.filter((node) => node.kind === "file").length;
  const folders = nodes.length - files;
  let bytes = 0;
  let latest = 0;
  for (const node of nodes) {
    const meta = node.meta ?? {};
    if (typeof meta.bytes === "number") bytes += meta.bytes;
    if (typeof meta.mtime === "number" && meta.mtime > latest) latest = meta.mtime;
  }
  return {
    nodes,
    stats: { files, folders, bytes, updatedAt: Math.round(latest || now()) },
    missed: paths.length - nodes.length,
  };
}
