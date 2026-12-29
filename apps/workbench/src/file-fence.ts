import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Bot } from "../../../packages/workbench/src/contracts.ts";
import { parseSharedSessionKey } from "../../../packages/workbench/src/shared-group-keys.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import type { WarehouseService } from "../../../packages/workbench/src/warehouse/index.ts";
import { WarehouseFail } from "../../../packages/workbench/src/warehouse/index.ts";
import type { Workspaces } from "../../../packages/workbench/src/workspaces.ts";
import {
  materializeSandboxProfile,
  pruneSandboxProfiles,
  type SandboxSpec,
  type SandboxTier,
  sandboxExecAvailable,
} from "./sandbox-profile.ts";

/**
 * 文件访问围栏 (file access fence): the host side of the native plugin's `before_tool_call`
 * guard for private chats and ordinary groups. Shared groups keep their own stricter fence.
 *
 * The plugin asks for a policy (workspace + local paths granted through 资料仓库), reports which
 * paths an approval is about (so the UI can offer adding them to 资料仓库 after "本次会话总是允许"),
 * and here we persist the two switches plus the "don't ask again" preference.
 */

export type FileFenceSettings = {
  enabled: boolean;
  /** "本次会话总是允许" skips the "add to warehouse?" question and joins directly. */
  autoAddToWarehouse: boolean;
  /** Whether the one-time "scan after adding?" question has been answered. */
  askedAutoScan: boolean;
  /** Per-Bot overrides keyed by Bot id; a missing key follows its group and then the global switch. */
  botOverrides: Record<string, boolean>;
  /** Per-group (space) overrides keyed by space id; a missing key follows the global switch. */
  groupOverrides: Record<string, boolean>;
};

type StoredFileFenceSettings = {
  id: "fileFence";
  enabled?: boolean;
  autoAddToWarehouse?: boolean;
  askedAutoScan?: boolean;
  botOverrides?: Record<string, boolean>;
  groupOverrides?: Record<string, boolean>;
};

export type FileFenceAllowedPath = { path: string; kind: "dir" | "file" };

export type FileFenceTier = SandboxTier;

export type FileFenceRequester = {
  channel?: string;
  accountId?: string;
  senderId?: string;
  senderIsOwner?: boolean;
};

export type FileFenceSandbox = {
  tier: FileFenceTier;
  /** Seatbelt profile for exec commands; null when sandbox-exec is unavailable on this host (legacy scan fallback). */
  profilePath: string | null;
  /** Roots the sandboxed command may read in addition to the system directories and temp dir. */
  readableRoots: string[];
  /** Whether sandboxed commands can use the network (owner/automation yes, external no). */
  network: boolean;
};

export type FileFencePolicy = {
  enabled: boolean;
  /** The super admin has every permission; the plugin lets its calls through untouched. */
  unrestricted: boolean;
  agentId: string;
  botId: string;
  botName: string;
  workspace: string;
  allowedPaths: FileFenceAllowedPath[];
  /** App-owned read-only roots (built-in skill packs) that Bots may read but never write. */
  readOnlyPaths: FileFenceAllowedPath[];
  /** Who is driving this turn (owner / automation / external). */
  tier: FileFenceTier;
  /** Human-readable origin shown on approval cards for external requests. */
  sourceLabel: string;
  /** Writable scratch directory for external sessions (channel guests). */
  scratch: string | null;
  sandbox: FileFenceSandbox;
};

export type FileFenceTarget = {
  /** The path exactly as the model wrote it, for the approval description. */
  raw?: string;
  /** Canonical absolute path (symlinks resolved on the deepest existing ancestor). */
  path: string;
  kind: "dir" | "file";
  access?: "read" | "write" | "exec";
};

export type FileFenceIntent = {
  sessionKey: string;
  agentId?: string;
  toolName: string;
  targets: FileFenceTarget[];
  createdAt: number;
};

const INTENT_TTL_MS = 10 * 60_000;
const MAX_INTENTS = 200;

const CHANNEL_LABELS: Record<string, string> = {
  feishu: "飞书",
  wecom: "企业微信",
  "openclaw-weixin": "微信",
  qqbot: "QQ",
};

/**
 * Who is driving this turn. Desktop and ordinary chats are owner; automatic runs
 * (cron, auto-continue) are automation; messages arriving through a chat channel from
 * anyone other than the verified owner are external (fail closed).
 */
export function classifyTier(
  requester: FileFenceRequester | undefined,
  trigger: string | undefined,
): FileFenceTier {
  const triggerText = typeof trigger === "string" ? trigger.trim() : "";
  if (triggerText && triggerText !== "user") return "automation";
  const channel =
    typeof requester?.channel === "string" ? requester.channel.trim().toLowerCase() : "";
  if (!channel || channel === "webchat" || channel === "desktop" || channel === "local") {
    return requester?.senderIsOwner === false ? "external" : "owner";
  }
  return requester?.senderIsOwner === true ? "owner" : "external";
}

function describeRequester(requester: FileFenceRequester | undefined): string {
  const channel =
    typeof requester?.channel === "string" ? requester.channel.trim().toLowerCase() : "";
  const label = CHANNEL_LABELS[channel] ?? (channel || "外部渠道");
  const sender = typeof requester?.senderId === "string" ? requester.senderId.trim() : "";
  return sender ? `${label}用户 ${sender.slice(0, 60)}` : `${label}的外部用户`;
}

async function statOf(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function canonical(raw: string): Promise<string> {
  return realpath(raw).catch(() => resolve(raw));
}

export class FileFence {
  private readonly store: WorkbenchStore;
  private readonly botWorkspaces: Workspaces | undefined;
  private readonly warehouse: WarehouseService | undefined;
  private readonly kernelConfigPath: string | undefined;
  private readonly dataRoot: string | undefined;
  private readonly channelOwners:
    | { isConfirmedOwner(channel: string, senderId: string): Promise<boolean> }
    | undefined;
  private readonly intents = new Map<string, FileFenceIntent>();

  constructor(deps: {
    store: WorkbenchStore;
    botWorkspaces?: Workspaces;
    warehouse?: WarehouseService;
    kernelConfigPath?: string;
    channelOwners?: { isConfirmedOwner(channel: string, senderId: string): Promise<boolean> };
  }) {
    this.store = deps.store;
    this.botWorkspaces = deps.botWorkspaces;
    this.warehouse = deps.warehouse;
    this.kernelConfigPath = deps.kernelConfigPath;
    this.channelOwners = deps.channelOwners;
    this.dataRoot = deps.botWorkspaces ? resolve(deps.botWorkspaces.root, "..") : undefined;
  }

  // ---- settings ---------------------------------------------------------------

  settings(): FileFenceSettings {
    const stored = this.store.get<StoredFileFenceSettings>("settings", "fileFence");
    const botOverrides: Record<string, boolean> = {};
    if (stored?.botOverrides && typeof stored.botOverrides === "object") {
      for (const [botId, value] of Object.entries(stored.botOverrides)) {
        if (typeof value === "boolean") botOverrides[botId] = value;
      }
    }
    const groupOverrides: Record<string, boolean> = {};
    if (stored?.groupOverrides && typeof stored.groupOverrides === "object") {
      for (const [spaceId, value] of Object.entries(stored.groupOverrides)) {
        if (typeof value === "boolean") groupOverrides[spaceId] = value;
      }
    }
    return {
      enabled: stored?.enabled !== false,
      autoAddToWarehouse: stored?.autoAddToWarehouse === true,
      askedAutoScan: stored?.askedAutoScan === true,
      botOverrides,
      groupOverrides,
    };
  }

  private writeSettings(next: FileFenceSettings): FileFenceSettings {
    this.store.put("settings", {
      id: "fileFence",
      enabled: next.enabled,
      autoAddToWarehouse: next.autoAddToWarehouse,
      askedAutoScan: next.askedAutoScan,
      botOverrides: next.botOverrides,
      groupOverrides: next.groupOverrides,
    } satisfies StoredFileFenceSettings);
    return this.settings();
  }

  saveSettings(
    patch: Partial<Omit<FileFenceSettings, "botOverrides" | "groupOverrides">>,
  ): FileFenceSettings {
    const current = this.settings();
    return this.writeSettings({
      enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
      autoAddToWarehouse:
        typeof patch.autoAddToWarehouse === "boolean"
          ? patch.autoAddToWarehouse
          : current.autoAddToWarehouse,
      askedAutoScan:
        typeof patch.askedAutoScan === "boolean" ? patch.askedAutoScan : current.askedAutoScan,
      botOverrides: current.botOverrides,
      groupOverrides: current.groupOverrides,
    });
  }

  /** Override one group's fence, or pass null to follow the global switch again. */
  setGroupOverride(spaceId: string, enabled: boolean | null): FileFenceSettings {
    if (!this.store.listSpaces().some((space) => space.id === spaceId)) {
      throw new WarehouseFail(404, "找不到这个分组");
    }
    const current = this.settings();
    const groupOverrides = { ...current.groupOverrides };
    if (enabled === null) delete groupOverrides[spaceId];
    else groupOverrides[spaceId] = enabled;
    return this.writeSettings({ ...current, groupOverrides });
  }

  /** Override one Bot's fence, or pass null to follow the global switch again. */
  setBotOverride(botId: string, enabled: boolean | null): FileFenceSettings {
    const bot = this.store
      .list<Bot>("bots", -1)
      .find((item) => item.id === botId && item.removedAt === undefined);
    if (!bot) throw new WarehouseFail(404, "找不到这个 Bot");
    const current = this.settings();
    const botOverrides = { ...current.botOverrides };
    if (enabled === null) delete botOverrides[botId];
    else botOverrides[botId] = enabled;
    return this.writeSettings({ ...current, botOverrides });
  }

  // ---- policy for the native plugin ------------------------------------------

  private botByAgent(agentId: string): Bot | undefined {
    return this.store
      .list<Bot>("bots", -1)
      .find((bot) => bot.agentId === agentId && bot.removedAt === undefined);
  }

  /** Built-in skill packs loaded by the kernel (`skills.load.extraDirs`) are readable by every Bot. */
  private async readOnlyPaths(): Promise<FileFenceAllowedPath[]> {
    if (!this.kernelConfigPath) return [];
    try {
      const config = JSON.parse(await readFile(this.kernelConfigPath, "utf8")) as {
        skills?: { load?: { extraDirs?: unknown } };
      };
      const dirs = config.skills?.load?.extraDirs;
      if (!Array.isArray(dirs)) return [];
      const result: FileFenceAllowedPath[] = [];
      for (const dir of dirs) {
        if (typeof dir !== "string" || !dir || !isAbsolute(dir)) continue;
        result.push({ path: await canonical(dir), kind: "dir" });
      }
      return result;
    } catch {
      return [];
    }
  }

  async policy(input: {
    agentId: string;
    sessionKey: string;
    requester?: FileFenceRequester;
    trigger?: string;
    grants?: { path?: string; kind?: string }[];
  }): Promise<FileFencePolicy> {
    if (parseSharedSessionKey(input.sessionKey)) {
      throw new WarehouseFail(400, "共享群会话有自己的围栏，不走文件访问围栏");
    }
    const bot = this.botByAgent(input.agentId);
    if (!bot) throw new WarehouseFail(403, "未知的 Bot");
    if (!this.botWorkspaces) throw new WarehouseFail(503, "Bot 工作区不可用");
    const prepared = await this.botWorkspaces.prepare(bot.agentId);
    const workspace = await canonical(prepared);
    const settings = this.settings();
    const override = settings.botOverrides[bot.id];
    // Bot override wins, then the Bot's group, then the global switch.
    const groupOverride = settings.groupOverrides[bot.spaceId ?? "local"];
    const enabled =
      typeof override === "boolean"
        ? override
        : typeof groupOverride === "boolean"
          ? groupOverride
          : settings.enabled;
    const allowedPaths: FileFenceAllowedPath[] = [];
    if (enabled && this.warehouse) {
      const superAdmin = this.warehouse.isSuperAdminBot(bot.id);
      for (const source of this.warehouse.listSources()) {
        if (!superAdmin && !source.botIds.includes(bot.id)) continue;
        if (source.kind === "local_dir" || source.kind === "project") {
          allowedPaths.push({ path: await canonical(source.locator), kind: "dir" });
        } else if (source.kind === "files") {
          for (const file of source.paths ?? []) {
            if (!isAbsolute(file)) continue;
            allowedPaths.push({ path: await canonical(file), kind: "file" });
          }
        }
      }
    }
    const readOnlyPaths = enabled ? await this.readOnlyPaths() : [];
    let tier = classifyTier(input.requester, input.trigger);
    // A channel account the desktop owner already confirmed ("this is me") is the owner even
    // before the kernel's own senderIsOwner flag catches up.
    if (
      tier === "external" &&
      this.channelOwners &&
      typeof input.requester?.channel === "string" &&
      typeof input.requester?.senderId === "string"
    ) {
      try {
        if (
          await this.channelOwners.isConfirmedOwner(
            input.requester.channel,
            input.requester.senderId,
          )
        ) {
          tier = "owner";
        }
      } catch {
        // stay on the fail-closed external tier
      }
    }
    const sourceLabel = tier === "external" ? describeRequester(input.requester) : "";
    // Workspaces live at <data>/workspaces/<agentId>; scratch and sandbox profiles sit beside
    // the workspaces directory in the data root (matching the shared-group fence).
    const dataRoot = this.dataRoot ?? resolve(workspace, "..", "..");
    if (enabled && tier !== "external") {
      // Attachments the kernel hands to the Bot live in its state directory, outside the
      // workspace. They are inputs for the turn: readable, never writable. External guests
      // stay away from this folder so they can never read someone else's attachments.
      const inbound = await realpath(join(dataRoot, "kernel-state", "media", "inbound")).catch(
        () => undefined,
      );
      if (inbound) readOnlyPaths.push({ path: inbound, kind: "dir" });
    }
    const scratchRoot =
      tier === "external"
        ? join(
            dataRoot,
            "file-fence-scratch",
            createHash("sha256").update(input.sessionKey).digest("hex").slice(0, 16),
          )
        : null;
    if (scratchRoot) await mkdir(scratchRoot, { recursive: true, mode: 0o700 });
    const scratch = scratchRoot ? await canonical(scratchRoot) : null;

    // Paths granted for this session by the user ("本次会话总是允许") are part of the fence too.
    const grants: FileFenceAllowedPath[] = [];
    for (const entry of Array.isArray(input.grants) ? input.grants : []) {
      if (!entry || typeof entry.path !== "string" || !entry.path || !isAbsolute(entry.path))
        continue;
      grants.push({
        path: await canonical(entry.path),
        kind: entry.kind === "dir" ? "dir" : "file",
      });
    }

    const privatePaths =
      tier === "external"
        ? await Promise.all(
            ["MEMORY.md", "USER.md", "memory", ".openclaw"].map(async (name) => {
              const raw = join(workspace, name);
              return realpath(raw).catch(() => raw);
            }),
          )
        : [];

    const extraReadable: FileFenceAllowedPath[] = [];
    if (tier !== "external") {
      // Git needs its global config; everything else in the home directory stays out of reach.
      for (const candidate of [join(homedir(), ".gitconfig"), join(homedir(), ".config", "git")]) {
        const real = await realpath(candidate).catch(() => undefined);
        if (!real) continue;
        const info = await statOf(real);
        extraReadable.push({ path: real, kind: info ? "dir" : "file" });
      }
    }

    const readableAll = [...allowedPaths, ...readOnlyPaths, ...grants, ...extraReadable];
    const writableRoots: { path: string; kind: "dir" | "file" }[] = [];
    if (scratch) writableRoots.push({ path: scratch, kind: "dir" });
    else {
      writableRoots.push({ path: workspace, kind: "dir" });
      for (const entry of [...allowedPaths, ...grants])
        writableRoots.push({ path: entry.path, kind: entry.kind });
    }

    let profilePath: string | null = null;
    // Only channel guests (external tier) run inside the Seatbelt sandbox. The owner and the
    // owner's automatic runs are trusted: their commands run directly on this computer, with
    // the tools and folders they normally use (no prompts, no silent denials).
    if (enabled && tier === "external" && sandboxExecAvailable()) {
      const profilesDir = join(dataRoot, "sandbox-profiles");
      const spec: SandboxSpec = {
        tier,
        readable: [{ path: workspace, kind: "dir" }, ...readableAll],
        writable: writableRoots,
        denyRead: privatePaths,
        network: tier !== "external",
      };
      try {
        const profile = await materializeSandboxProfile(profilesDir, spec);
        profilePath = profile.path;
        void pruneSandboxProfiles(profilesDir);
      } catch {
        profilePath = null;
      }
    }

    return {
      enabled,
      unrestricted:
        bot.agentId === SUPER_ADMIN_AGENT_ID || Boolean(this.warehouse?.isSuperAdminBot(bot.id)),
      agentId: bot.agentId,
      botId: bot.id,
      botName: bot.name ?? "Bot",
      workspace,
      allowedPaths,
      readOnlyPaths,
      tier,
      sourceLabel,
      scratch,
      sandbox: {
        tier,
        profilePath,
        readableRoots: [
          workspace,
          ...readableAll.filter((entry) => entry.kind === "dir").map((entry) => entry.path),
        ],
        network: tier !== "external",
      },
    };
  }

  // ---- audit trail ------------------------------------------------------------

  /**
   * Append one fence decision to `<data>/file-fence-audit.jsonl` (best effort, one JSON object
   * per line): time, session, tier, tool, verdict and the command/path summary.
   */
  async audit(input: {
    sessionKey?: string;
    agentId?: string;
    tier?: string;
    tool?: string;
    verdict?: string;
    command?: string;
    path?: string;
    detail?: string;
  }): Promise<{ ok: true }> {
    if (!this.dataRoot) return { ok: true };
    const clip = (value: unknown, limit: number): string | undefined => {
      if (typeof value !== "string") return undefined;
      const text = value.trim();
      if (!text) return undefined;
      return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
    };
    const record = {
      at: new Date().toISOString(),
      sessionKey: clip(input.sessionKey, 240),
      agentId: clip(input.agentId, 120),
      tier: clip(input.tier, 24),
      tool: clip(input.tool, 80),
      verdict: clip(input.verdict, 40),
      command: clip(input.command, 500),
      path: clip(input.path, 500),
      detail: clip(input.detail, 500),
    };
    try {
      await mkdir(this.dataRoot, { recursive: true, mode: 0o700 });
      await appendFile(
        join(this.dataRoot, "file-fence-audit.jsonl"),
        `${JSON.stringify(record)}\n`,
        { mode: 0o600 },
      );
    } catch {
      // The audit trail is best effort and never blocks a tool call.
    }
    return { ok: true };
  }

  // ---- approval intents (what an approval was about) --------------------------

  recordIntent(input: {
    sessionKey: string;
    agentId?: string;
    toolName?: string;
    targets?: unknown;
  }): { ok: true } {
    const sessionKey = typeof input.sessionKey === "string" ? input.sessionKey.trim() : "";
    if (!sessionKey) throw new WarehouseFail(400, "Missing sessionKey");
    const targets: FileFenceTarget[] = [];
    if (Array.isArray(input.targets)) {
      for (const entry of input.targets.slice(0, 20)) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const path = typeof record.path === "string" ? record.path.trim() : "";
        if (!path || !isAbsolute(path) || path.length > 1024) continue;
        targets.push({
          path: resolve(path),
          kind: record.kind === "dir" ? "dir" : "file",
          ...(typeof record.raw === "string" && record.raw.trim()
            ? { raw: record.raw.trim().slice(0, 1024) }
            : {}),
          ...(record.access === "read" || record.access === "write" || record.access === "exec"
            ? { access: record.access }
            : {}),
        });
      }
    }
    this.intents.set(sessionKey, {
      sessionKey,
      agentId: typeof input.agentId === "string" ? input.agentId : undefined,
      toolName: typeof input.toolName === "string" ? input.toolName.slice(0, 120) : "",
      targets,
      createdAt: Date.now(),
    });
    if (this.intents.size > MAX_INTENTS) {
      const oldest = this.intents.keys().next().value;
      if (oldest !== undefined) this.intents.delete(oldest);
    }
    return { ok: true };
  }

  /**
   * The latest fence approval intent for this session, if any. Kept until it expires or a
   * newer approval replaces it so a page reload mid-approval still sees the same paths.
   */
  pending(sessionKey: string): FileFenceIntent | null {
    const key = typeof sessionKey === "string" ? sessionKey.trim() : "";
    if (!key) return null;
    for (const [entry, intent] of this.intents) {
      if (Date.now() - intent.createdAt > INTENT_TTL_MS) this.intents.delete(entry);
    }
    return this.intents.get(key) ?? null;
  }

  /** Second prompt: add the approved folder/file to 资料仓库 and grant it to the Bot. */
  async addToWarehouse(input: {
    agentId: string;
    path: string;
  }): Promise<{
    source: Awaited<ReturnType<WarehouseService["addLocalPathForBot"]>>["source"];
    created: boolean;
  }> {
    if (!this.warehouse) throw new WarehouseFail(503, "资料仓库不可用");
    const bot = this.botByAgent(input.agentId);
    if (!bot) throw new WarehouseFail(404, "找不到这个 Bot");
    return this.warehouse.addLocalPathForBot({ botId: bot.id, path: input.path });
  }
}
