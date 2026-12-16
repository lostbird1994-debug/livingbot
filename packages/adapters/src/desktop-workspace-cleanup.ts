import { execFile, execFileSync } from "node:child_process";
import { lstatSync, statSync } from "node:fs";
import { lstat, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** App-managed trash is removed after this long. The macOS Trash is left for the person to empty. */
export const APP_TRASH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const APP_TRASH_DIR_NAME = ".livingbot-trash";

/**
 * Only the macOS desktop app (and the local API it launches) keeps deleted workspace files
 * recoverable. Servers, Linux, and tests delete in place.
 */
export function usesMacOSDesktopTrash(
  env: NodeJS.ProcessEnv = process.env,
  versions: { electron?: string } = process.versions as { electron?: string },
  platform: NodeJS.Platform = process.platform,
): boolean {
  return (
    platform === "darwin" && (Boolean(versions.electron) || Boolean(env.RAKAZO_DESKTOP_STACK_TOKEN))
  );
}

/** Directories this process may purge. The real macOS Trash is included only outside desktop mode. */
export function appTrashDirsToPurge(dataRoot: string, home = homedir()): string[] {
  const dirs = [path.join(dataRoot, APP_TRASH_DIR_NAME)];
  if (!usesMacOSDesktopTrash()) {
    dirs.push(
      path.join(home, ".Trash", "livingbot-native"),
      path.join(home, ".Trash", "rakazo-native"),
    );
  }
  return dirs;
}

interface TrashRecoveryRow {
  original: string;
  destination: string;
  time: string;
}

async function readLocalRecovery(directory: string): Promise<TrashRecoveryRow[]> {
  let text = "";
  try {
    text = await readFile(path.join(directory, "recovery.jsonl"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows: TrashRecoveryRow[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    const row = JSON.parse(line) as Partial<TrashRecoveryRow>;
    if (row.original && row.destination && row.time)
      rows.push({ original: row.original, destination: row.destination, time: row.time });
  }
  return rows;
}

/** Read this folder's recovery ledger, and the pre-rename `rakazo-native` ledger beside it. */
export async function readTrashRecovery(directory: string) {
  const directories =
    path.basename(directory) === "livingbot-native"
      ? [directory, path.join(path.dirname(directory), "rakazo-native")]
      : [directory];
  const rows: TrashRecoveryRow[] = [];
  for (const dir of directories) rows.push(...(await readLocalRecovery(dir)));
  return rows;
}

export async function purgeExpiredAppTrash(
  directories: string[],
  now = Date.now(),
  retentionMs = APP_TRASH_RETENTION_MS,
) {
  const cutoff = now - retentionMs;
  for (const directory of directories) {
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) continue;
    for (const name of await readdir(directory)) {
      if (name === "recovery.jsonl") continue;
      const full = path.join(directory, name);
      let entry: Awaited<ReturnType<typeof lstat>>;
      try {
        entry = await lstat(full);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      if (entry.mtimeMs > cutoff) continue;
      if (entry.isSymbolicLink()) await unlink(full);
      else await rm(full, { recursive: true, force: true });
    }
    const surviving = [];
    for (const row of await readLocalRecovery(directory)) {
      try {
        await stat(row.destination);
        surviving.push(row);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const ledger = path.join(directory, "recovery.jsonl");
    if (surviving.length === 0) {
      await rm(ledger, { force: true });
    } else {
      await writeFile(ledger, `${surviving.map((row) => JSON.stringify(row)).join("\n")}\n`, {
        mode: 0o600,
      });
    }
  }
}

// A helper process owns its cwd. Every descent verifies the opened directory's inode before
// touching its contents, so replacing an ancestor pathname with a link cannot redirect removal.
const REMOVE_CHILDREN = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const expected = JSON.parse(process.argv[1]);
const names = JSON.parse(process.argv[2]);
const policy = JSON.parse(process.argv[3]);
const same = (a, b) => String(a.dev) === String(b.dev) && String(a.ino) === String(b.ino);
const check = () => {
  if (!same(fs.statSync('.', { bigint: true }), expected)) throw new Error('directory changed');
};
const rmTree = (target) => {
  let st;
  try { st = fs.lstatSync(target); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (st.isSymbolicLink() || !st.isDirectory()) { fs.unlinkSync(target); return; }
  if ((st.mode & 0o200) === 0) fs.chmodSync(target, st.mode | 0o200);
  for (const entry of fs.readdirSync(target)) rmTree(path.join(target, entry));
  fs.rmdirSync(target);
};
const safeRemove = (target) => { check(); rmTree(target); };
const deviceOf = (dir) => {
  try { return String(fs.statSync(dir, { bigint: true }).dev); }
  catch { return ''; }
};
const hereDevice = () => String(fs.statSync('.', { bigint: true }).dev);
const appTrash = () => {
  let dir = path.dirname(process.cwd());
  const root = path.parse(dir).root;
  const here = hereDevice();
  while (true) {
    if (deviceOf(dir) === here) return path.join(dir, '.livingbot-trash');
    if (dir === root) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.join(process.cwd(), '.livingbot-trash');
};
const purge = (dir) => {
  let entries;
  try { entries = fs.readdirSync(dir); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const cutoff = Date.now() - policy.retentionMs;
  for (const name of entries) {
    if (name === 'recovery.jsonl') continue;
    const full = path.join(dir, name);
    let st;
    try { st = fs.lstatSync(full); } catch { continue; }
    if (st.mtimeMs > cutoff) continue;
    rmTree(full);
  }
};
try {
  check();
  const userTrash = policy.userTrash && policy.home && deviceOf(policy.home) === hereDevice()
    ? path.join(policy.home, '.Trash', 'livingbot-native')
    : '';
  const trash = policy.trash ? (userTrash || appTrash()) : '';
  if (trash) fs.mkdirSync(trash, { recursive: true, mode: 0o700 });
  for (const name of names) {
    if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) throw new Error('invalid child');
    check();
    try { fs.lstatSync(name); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!trash) { safeRemove(name); continue; }
    const destination = path.join(trash, Date.now() + '-' + crypto.randomUUID() + '-' + name);
    const original = path.resolve(name);
    try {
      if (deviceOf(trash) !== hereDevice()) throw Object.assign(new Error('trash is on another filesystem'), { code: 'EXDEV' });
      fs.renameSync(name, destination);
      const now = new Date();
      fs.utimesSync(destination, now, now);
      fs.appendFileSync(path.join(trash, 'recovery.jsonl'), JSON.stringify({ original, destination, time: now.toISOString() }) + '\n', { mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
      const fallback = appTrash();
      if (fallback !== trash && deviceOf(path.dirname(fallback)) === hereDevice()) {
        fs.mkdirSync(fallback, { recursive: true, mode: 0o700 });
        const alt = path.join(fallback, Date.now() + '-' + crypto.randomUUID() + '-' + name);
        try {
          fs.renameSync(name, alt);
          const now = new Date();
          fs.utimesSync(alt, now, now);
          fs.appendFileSync(path.join(fallback, 'recovery.jsonl'), JSON.stringify({ original, destination: alt, time: now.toISOString() }) + '\n', { mode: 0o600 });
          continue;
        } catch (again) {
          if (again.code !== 'EXDEV') throw again;
        }
      }
      safeRemove(name);
    }
  }
  if (trash && path.basename(trash) === '.livingbot-trash') purge(trash);
} catch (error) {
  const code = error && error.code ? String(error.code) : '';
  const message = error && error.message ? String(error.message) : String(error);
  process.stderr.write((code ? code + ': ' : '') + message + '\n');
  process.exitCode = 1;
}
`;

export interface WorkspaceRemovalOptions {
  /** Move aside instead of deleting. Defaults to macOS desktop local mode. */
  trash?: boolean;
  /** Use ~/.Trash when it is on the same volume. Tests leave this off. */
  userTrash?: boolean;
}

function removalPolicy(options: WorkspaceRemovalOptions = {}) {
  const trash = options.trash ?? usesMacOSDesktopTrash();
  const userTrash = options.userTrash ?? (trash && usesMacOSDesktopTrash());
  return {
    trash,
    userTrash,
    home: homedir(),
    retentionMs: APP_TRASH_RETENTION_MS,
  };
}

export async function removeOwnedWorkspaceChildren(
  parent: string,
  names: string[],
  identity: { dev: bigint; ino: bigint },
  signal: AbortSignal,
  options?: WorkspaceRemovalOptions,
) {
  await run(
    process.execPath,
    [
      "-e",
      REMOVE_CHILDREN,
      JSON.stringify({ dev: String(identity.dev), ino: String(identity.ino) }),
      JSON.stringify(names),
      JSON.stringify(removalPolicy(options)),
    ],
    {
      cwd: parent,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      signal,
      timeout: 20_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    },
  );
}

export async function moveNativePathToTrash(file: string, options?: WorkspaceRemovalOptions) {
  try {
    await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const parent = path.dirname(file);
  const identity = await stat(parent, { bigint: true });
  await removeOwnedWorkspaceChildren(
    parent,
    [path.basename(file)],
    identity,
    new AbortController().signal,
    options,
  );
}

export function moveNativePathToTrashSync(file: string, options?: WorkspaceRemovalOptions) {
  try {
    lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const parent = path.dirname(file);
  const identity = statSync(parent, { bigint: true });
  execFileSync(
    process.execPath,
    [
      "-e",
      REMOVE_CHILDREN,
      JSON.stringify({ dev: String(identity.dev), ino: String(identity.ino) }),
      JSON.stringify([path.basename(file)]),
      JSON.stringify(removalPolicy(options)),
    ],
    {
      cwd: parent,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      timeout: 20_000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    },
  );
}
