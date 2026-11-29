import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

// Shared preparation and recoverable publication for native runtime adaptations.
export async function applyRuntimePatchPlans(plans, backupRoot, name) {
  plans = plans.filter((plan) => plan.before !== plan.after);
  for (const plan of plans) {
    const check = spawnSync(process.execPath, ["--input-type=module", "--check"], {
      input: plan.after, encoding: "utf8",
    });
    if (check.status !== 0) throw new Error(check.stderr || "Syntax check failed; nothing changed");
  }
  if (!plans.length) return { changed: [], backups: [] };
  const backups = join(backupRoot, `${name}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`);
  await mkdir(backups, { recursive: true, mode: 0o700 });
  for (const plan of plans) {
    plan.backup = join(backups, basename(plan.file));
    await copyFile(plan.file, plan.backup);
    if (await readFile(plan.backup, "utf8") !== plan.before)
      throw new Error("Runtime backup verification failed; nothing changed");
  }
  for (const plan of plans) {
    if (await readFile(plan.file, "utf8") !== plan.before)
      throw new Error("Runtime changed during patch preparation; nothing changed");
  }
  const written = [];
  try {
    for (const plan of plans) {
      written.push(plan);
      await writeFile(plan.file, plan.after);
      if (await readFile(plan.file, "utf8") !== plan.after)
        throw new Error("Runtime write verification failed");
    }
  } catch (error) {
    for (const plan of written) await copyFile(plan.backup, plan.file);
    throw error;
  }
  return { changed: plans.map((plan) => plan.file), backups: plans.map((plan) => plan.backup) };
}
