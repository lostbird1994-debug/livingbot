import { readdir, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Every desktop build stages a complete application plus its archive, so a worktree
// that packages repeatedly grows by a few gigabytes each run. Keep only the newest
// builds; the staged directory of the run that just finished is always newest.
export async function pruneLocalReleases({ root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), keep = 2 } = {}) {
  const releases = join(root, "local/releases");
  const builds = [];
  for (const entry of await readdir(releases, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(releases, entry.name);
    builds.push({ path, builtAt: (await stat(path)).mtimeMs });
  }
  builds.sort((a, b) => b.builtAt - a.builtAt);
  const removed = builds.slice(keep);
  for (const { path } of removed) await rm(path, { recursive: true });
  if (removed.length) console.log(`pruned ${removed.length} old build(s), keeping ${keep}`);
  return removed.map((build) => build.path);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await pruneLocalReleases({ keep: Number(process.argv[2] ?? 2) });
}
