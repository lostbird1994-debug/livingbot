import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Bot, Task } from "./contracts.ts";
import type { WorkbenchStore } from "./store.ts";

/**
 * Version snapshot of everything that shapes one model run: the system prompt, the
 * product guidance, the Bot's skill files and the model. Stored beside the run so a
 * later change can be compared against the baseline the run actually saw.
 */
export type RunFingerprint = {
  id: string;
  runId: string;
  taskId: string;
  botId: string;
  createdAt: number;
  systemPromptVersion: string;
  guidanceVersion: string;
  skillsHash: string;
  model: string;
};

export type FingerprintVersions = Pick<
  RunFingerprint,
  "systemPromptVersion" | "guidanceVersion" | "skillsHash" | "model"
>;

export type FingerprintSource = (task: Task) => FingerprintVersions;

/**
 * Bumped by hand when the static work-method lines in `/api/kernel/product-guidance`
 * change. The user's own rules are hashed alongside it, so editing rules also moves
 * the version.
 */
export const GUIDANCE_VERSION = "guidance-2026-12-24";

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Hash every file under `<workspacesRoot>/<agentId>/skills`, sorted by path. */
export function skillsHashFor(workspacesRoot: string, agentId: string): string {
  const root = join(workspacesRoot, agentId, "skills");
  const hash = createHash("sha256");
  let files = 0;
  const visit = (directory: string, prefix: string): void => {
    if (files > 500) return;
    let entries: string[];
    try {
      entries = readdirSync(directory).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;
      const path = join(directory, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      let metadata;
      try {
        metadata = statSync(path);
      } catch {
        continue;
      }
      if (metadata.isDirectory()) {
        visit(path, rel);
      } else if (metadata.isFile()) {
        files += 1;
        hash.update(rel);
        hash.update("\0");
        try {
          hash.update(readFileSync(path));
        } catch {
          hash.update("unreadable");
        }
        hash.update("\0");
      }
    }
  };
  visit(root, "");
  if (!files) return "no-skills";
  return hash.digest("hex").slice(0, 16);
}

/** The model the kernel config names as primary, or "unknown" when it cannot be read. */
export function readPrimaryModel(configPath: string): string {
  const raw = readText(configPath);
  if (!raw) return "unknown";
  try {
    const config = JSON.parse(raw) as {
      agents?: { defaults?: { model?: unknown } };
    };
    const model = config.agents?.defaults?.model;
    if (typeof model === "string" && model.trim()) return model.trim();
    if (model && typeof model === "object") {
      const primary = (model as { primary?: unknown }).primary;
      if (typeof primary === "string" && primary.trim()) return primary.trim();
    }
  } catch {
    // Fall through to the unknown marker.
  }
  return "unknown";
}

/**
 * Reads the current versions from disk. Missing files degrade to stable markers
 * instead of failing a turn: a fingerprint is diagnostics, never a gate.
 */
export function createFingerprintSource(input: {
  store: WorkbenchStore;
  workspacesRoot: string;
  configPath: string;
  systemPromptPaths?: string[];
}): FingerprintSource {
  return (task: Task): FingerprintVersions => {
    const promptPath = (input.systemPromptPaths ?? []).find(
      (candidate) => readText(candidate) !== undefined,
    );
    const prompt = promptPath ? readText(promptPath) : undefined;
    const preferences =
      input.store.get<Record<string, unknown>>("settings", "preferences") ?? {};
    const bot = input.store.get<Bot>("bots", task.botId);
    return {
      systemPromptVersion: prompt ? shortHash(prompt) : "unavailable",
      guidanceVersion: shortHash(`${GUIDANCE_VERSION}\n${JSON.stringify(preferences)}`),
      skillsHash: bot ? skillsHashFor(input.workspacesRoot, bot.agentId) : "unknown-bot",
      model: readPrimaryModel(input.configPath),
    };
  };
}

/** Store a fingerprint computed by the service's source. A run keeps its first baseline. */
export function saveRunFingerprint(
  store: WorkbenchStore,
  input: { runId: string; task: Task; versions: FingerprintVersions; createdAt?: number },
): RunFingerprint {
  const existing = store.get<RunFingerprint>("runFingerprints", input.runId);
  if (existing) return existing;
  const record: RunFingerprint = {
    id: input.runId,
    runId: input.runId,
    taskId: input.task.id,
    botId: input.task.botId,
    createdAt: input.createdAt ?? Date.now(),
    ...input.versions,
  };
  return store.put("runFingerprints", record);
}
