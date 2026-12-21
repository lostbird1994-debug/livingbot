import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The MiniSkydive desktop companion (the floating capsule that drives this Mac).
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

/** Launches MiniSkydive, or brings its running capsule back on screen. */
export async function openSkydive(home = homedir()): Promise<void> {
  const app = await skydiveAppPath(home);
  if (!app) throw new Error("MiniSkydive is not installed");
  await run("/usr/bin/open", [app]);
}
