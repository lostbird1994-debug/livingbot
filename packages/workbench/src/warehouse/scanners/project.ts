import { execFile } from "node:child_process";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ProjectMeta, ScanResult } from "../types.ts";
import { MissingSourceError } from "../types.ts";
import { scanFolder } from "./local.ts";

const run = promisify(execFile);

const MARKER_FILES = [
  ".git",
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "go.mod",
  "Cargo.toml",
];

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** Runs git in the project; an empty string means the field is simply unknown. */
async function git(dir: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await run("git", ["-C", dir, ...args], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    return stdout.trim();
  } catch {
    return "";
  }
}

export async function projectMarkers(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const marker of MARKER_FILES) {
    if (await exists(join(dir, marker))) found.push(marker);
  }
  return found;
}

async function packageManager(dir: string): Promise<"pnpm" | "yarn" | "bun" | "npm"> {
  for (const [file, manager] of [
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
    ["bun.lockb", "bun"],
    ["package-lock.json", "npm"],
  ] as const) {
    if (await exists(join(dir, file))) return manager;
  }
  return "npm";
}

/** Pull an explicit port out of a script string, or fall back to the framework default. */
export function portFromCommand(command: string): number | undefined {
  const explicit = /(?:--port[=\s]+|-p\s+|PORT=)(\d{2,5})/.exec(command);
  if (explicit) return Number(explicit[1]);
  if (/\bvite\b/.test(command)) return 5173;
  if (/\b(next|react-scripts)\b/.test(command)) return 3000;
  if (/\bng serve\b/.test(command)) return 4200;
  return undefined;
}

async function packageScripts(
  dir: string,
): Promise<{ scripts: Record<string, string>; command?: string; scriptBody?: string }> {
  try {
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const scripts = pkg.scripts ?? {};
    const picked = ["dev", "start", "serve"].find((name) => typeof scripts[name] === "string");
    if (!picked) return { scripts };
    const manager = await packageManager(dir);
    const script = scripts[picked]!;
    const command =
      manager === "npm"
        ? picked === "start"
          ? "npm start"
          : `npm run ${picked}`
        : `${manager} ${picked}`;
    return { scripts, command, scriptBody: script };
  } catch {
    return { scripts: {} };
  }
}

async function pythonCommand(dir: string, dirNames: string[]): Promise<string | undefined> {
  if (dirNames.includes("manage.py")) return "python manage.py runserver";
  for (const name of dirNames) {
    if (await exists(join(dir, name, "__main__.py"))) return `python -m ${name}`;
  }
  return undefined;
}

export function readmeSummary(markdown: string): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s{0,3}[-*+]\s+/gm, "")
    .replace(/[`*_>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 200 ? `${plain.slice(0, 200)}…` : plain;
}

/** A project folder: the same tree as a folder plus branch, start command and last commit. */
export async function scanProject(
  root: string,
  options: { now?: () => number } = {},
): Promise<ScanResult> {
  let rootStat: Awaited<ReturnType<typeof stat>>;
  try {
    rootStat = await stat(root);
  } catch {
    throw new MissingSourceError("找不到这个项目文件夹");
  }
  if (!rootStat.isDirectory()) throw new MissingSourceError("这里已经不是一个项目文件夹了");
  const markers = await projectMarkers(root);
  if (!markers.length) throw new MissingSourceError("这里已经不是一个项目了");

  const dirEntries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const dirNames = dirEntries.map((entry) => entry.name);
  const tree = await scanFolder(root, {
    maxNodes: 1500,
    maxDepth: 4,
    maxEntriesPerDir: 500,
    now: options.now,
  });

  const [branch, statusOut, logOut] = await Promise.all([
    markers.includes(".git")
      ? git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
      : Promise.resolve(""),
    markers.includes(".git") ? git(root, ["status", "--porcelain=v1"]) : Promise.resolve(""),
    markers.includes(".git") ? git(root, ["log", "-1", "--format=%s%n%cI"]) : Promise.resolve(""),
  ]);
  const pkg: { scripts: Record<string, string>; command?: string; scriptBody?: string } =
    markers.includes("package.json") ? await packageScripts(root) : { scripts: {} };

  let startCommand = pkg.command;
  if (
    !startCommand &&
    (markers.includes("pyproject.toml") || markers.includes("requirements.txt"))
  ) {
    startCommand = await pythonCommand(root, dirNames);
  }
  if (!startCommand && markers.includes("go.mod") && dirNames.includes("main.go")) {
    startCommand = "go run .";
  }
  if (!startCommand && markers.includes("Cargo.toml")) startCommand = "cargo run";

  const logLines = logOut.split("\n").filter(Boolean);
  const lastCommit = logLines.length ? { subject: logLines[0]!, at: logLines[1] ?? "" } : undefined;
  const dirtyCount = statusOut ? statusOut.split("\n").filter(Boolean).length : 0;
  const topDirs = tree.nodes
    .filter((node) => node.kind === "folder" && node.parent === "")
    .map((node) => node.path);
  const dirs = topDirs.slice(0, 6);
  const port = startCommand
    ? portFromCommand(`${startCommand} ${pkg.scriptBody ?? ""}`)
    : undefined;

  const meta: ProjectMeta & Record<string, unknown> = {
    branch: branch || undefined,
    dirtyCount,
    startCommand: startCommand ?? "",
    port,
    lastCommit,
    dirs,
    markers,
  };

  const nodes = tree.nodes.map((node) => {
    if (node.path === "package.json") {
      return { ...node, meta: { ...node.meta, scripts: Object.keys(pkg.scripts) } };
    }
    if (/^readme(\.md|\.txt)?$/i.test(node.title) && node.kind === "file") return node;
    return node;
  });
  const readmeNode = nodes.find(
    (node) =>
      node.kind === "file" && node.parent === "" && /^readme(\.md|\.txt)?$/i.test(node.title),
  );
  if (readmeNode) {
    try {
      const text = await readFile(join(root, readmeNode.title), "utf8");
      readmeNode.summary = readmeSummary(text);
    } catch {
      // An unreadable README just leaves its summary empty.
    }
  }

  return {
    nodes,
    stats: { ...tree.stats },
    meta: meta as Record<string, unknown>,
    missed: tree.missed,
    truncated: tree.truncated,
  };
}
