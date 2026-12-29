import { execFile } from "node:child_process";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The MiniSkydive desktop companion (drives this Mac by voice).
 * Its app bundle is looked up in the places an install can live, plus an explicit override.
 */
function candidates(home: string): string[] {
  return [
    process.env.LIVINGBOT_SKYDIVE_APP,
    join(home, "Applications/MiniSkydive.app"),
    "/Applications/MiniSkydive.app",
    join(home, "Desktop/MiniSkydive/app/build/MiniSkydive.app"),
  ].filter((path): path is string => Boolean(path));
}

/** The installed MiniSkydive.app, or null when this Mac has none. */
export async function skydiveAppPath(home = homedir()): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  for (const candidate of candidates(home)) {
    try {
      await access(join(candidate, "Contents/Info.plist"));
      return candidate;
    } catch {
      // try the next place
    }
  }
  return null;
}

/** Launches MiniSkydive, or brings its running instance forward. */
export async function openSkydive(home = homedir()): Promise<void> {
  const app = await skydiveAppPath(home);
  if (!app) throw new Error("MiniSkydive is not installed");
  await run("/usr/bin/open", [app]);
}

/**
 * MiniSkydive (the app, not its Python brain) publishes what it is doing through one small
 * file next to its own settings, and takes commands from another. Two files keep the sidebar
 * button alive without ports, logins or extra processes on either side.
 */
export function skydiveSupportDir(home = homedir()): string {
  return join(home, "Library", "Application Support", "Skydive-Agent");
}

export type SkydiveUiState = "starting" | "idle" | "active" | "error";
export type SkydiveUiActivity = "idle" | "listening" | "hearing" | "thinking" | "speaking";

export type SkydiveUiSnapshot = {
  state: SkydiveUiState;
  activity: SkydiveUiActivity;
};

const UI_STATE_FRESH_MS = 4000;

function parseActivity(value: unknown, state: SkydiveUiState): SkydiveUiActivity {
  if (state !== "active") return "idle";
  return value === "hearing" || value === "thinking" || value === "speaking" ? value : "listening";
}

/** What the running MiniSkydive app reports right now, or null when it is not running. */
export async function skydiveUiSnapshot(home = homedir()): Promise<SkydiveUiSnapshot | null> {
  try {
    const raw = JSON.parse(
      await readFile(join(skydiveSupportDir(home), "ui-state.json"), "utf8"),
    ) as { state?: unknown; activity?: unknown; at?: unknown };
    if (typeof raw.at !== "number" || Date.now() - raw.at > UI_STATE_FRESH_MS) return null;
    const state: SkydiveUiState =
      raw.state === "starting" || raw.state === "active" || raw.state === "error"
        ? raw.state
        : "idle";
    return { state, activity: parseActivity(raw.activity, state) };
  } catch {
    return null;
  }
}

/** What the running MiniSkydive app reports right now, or null when it is not running. */
export async function skydiveUiState(home = homedir()): Promise<SkydiveUiState | null> {
  return (await skydiveUiSnapshot(home))?.state ?? null;
}

export type SkydiveControlAction = "wake" | "stop" | "place-captions" | "open-settings";

/** Hands MiniSkydive one command. The app polls for it and ignores anything already handled. */
export async function sendSkydiveControl(
  action: SkydiveControlAction,
  home = homedir(),
): Promise<void> {
  const dir = skydiveSupportDir(home);
  await mkdir(dir, { recursive: true });
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const temp = join(dir, `.control-${stamp}.tmp`);
  const payload = `${JSON.stringify({ id: stamp, action, at: Date.now() })}\n`;
  await writeFile(temp, payload, { mode: 0o600 });
  await rename(temp, join(dir, "control.json"));
}
