import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const USAGE = "Usage: script [--runtime /absolute/path/to/openclaw]";

export function parseRuntimeArg(argv = process.argv) {
  const args = argv.slice(2);
  if (args.length === 0) return undefined;
  if (args.length === 2 && args[0] === "--runtime") return resolve(args[1]);
  throw new Error(USAGE);
}

/** Numeric segments sort as numbers, so runtime 10 is newer than runtime 9. */
export function compareRuntimeNames(a, b) {
  const parts = (name) => {
    const match = name.match(/OpenClaw-runtime-(.+)$/);
    return (match?.[1] ?? name).split(/[.+_-]/);
  };
  const left = parts(a);
  const right = parts(b);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const x = left[index];
    const y = right[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
      const diff = Number(x) - Number(y);
      if (diff) return diff;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function packageRoot(start) {
  let dir = start;
  for (let depth = 0; depth < 8; depth += 1) {
    const file = join(dir, "package.json");
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        if (parsed.name === "openclaw" && existsSync(join(dir, "dist"))) return dir;
      } catch {
        /* keep walking */
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

function runtimeFromExecutable() {
  const found = spawnSync("which", ["openclaw"], { encoding: "utf8" });
  if (found.status !== 0) return undefined;
  const bin = found.stdout.trim();
  if (!bin) return undefined;
  try {
    return packageRoot(dirname(realpathSync(bin)));
  } catch {
    return undefined;
  }
}

function newestInstalledRuntime() {
  const roots = [
    join(homedir(), "Library/Application Support/Collection"),
    join(homedir(), ".local/share/Collection"),
    join(homedir(), "AppData/Roaming/Collection"),
  ];
  const found = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      if (!name.startsWith("OpenClaw-runtime-")) continue;
      const runtime = join(root, name, "lib/node_modules/openclaw");
      if (existsSync(join(runtime, "package.json"))) found.push({ name, runtime });
    }
  }
  found.sort((a, b) => compareRuntimeNames(a.name, b.name));
  return found.at(-1)?.runtime;
}

/**
 * Locate the installed OpenClaw package (the directory that contains dist/).
 * Priority: --runtime, OPENCLAW_RUNTIME, the openclaw executable, known install folders.
 */
export function resolveOpenClawRuntime(options = {}) {
  const explicit = options.explicit ?? parseRuntimeArg(options.argv);
  if (explicit) return explicit;
  if (process.env.OPENCLAW_RUNTIME) return resolve(process.env.OPENCLAW_RUNTIME);
  return runtimeFromExecutable() ?? newestInstalledRuntime();
}

/** Check syntax, back up, write, and restore the backup if the write does not stick. */
export async function writeCheckedFile(file, next, { backupPrefix, verify } = {}) {
  const backups = join(homedir(), ".openclaw/backups");
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const probe = join(backups, `.probe-${process.pid}.mjs`);
  await writeFile(probe, next);
  const check = spawnSync(process.execPath, ["--check", probe], { encoding: "utf8" });
  await rm(probe, { force: true });
  if (check.status !== 0) {
    throw new Error(`${(check.stderr || "Syntax check failed").trim()}; nothing changed`);
  }
  if (verify && !verify(next)) throw new Error("Patch verification failed; nothing changed");
  const backup = join(
    backups,
    `${backupPrefix}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}.js`,
  );
  await copyFile(file, backup);
  try {
    await writeFile(file, next);
    if ((await readFile(file, "utf8")) !== next) throw new Error("Write verification failed");
  } catch (error) {
    await copyFile(backup, file);
    throw error;
  }
  return backup;
}
