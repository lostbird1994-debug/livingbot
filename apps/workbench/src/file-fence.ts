import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { Bot } from "../../../packages/workbench/src/contracts.ts";
import { parseSharedSessionKey } from "../../../packages/workbench/src/shared-group-keys.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { WarehouseFail } from "../../../packages/workbench/src/warehouse/index.ts";
import type { WarehouseService } from "../../../packages/workbench/src/warehouse/index.ts";
import type { Workspaces } from "../../../packages/workbench/src/workspaces.ts";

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

export type FileFencePolicy = {
  enabled: boolean;
  /** The super admin has every permission; the plugin lets its calls through untouched. */
  unrestricted: boolean;
  agentId: string;
  botId: string;
  botName: string;
  workspace: string;
  allowedPaths: FileFenceAllowedPath[];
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

async function canonical(raw: string): Promise<string> {
  return realpath(raw).catch(() => resolve(raw));
}

export class FileFence {
  private readonly store: WorkbenchStore;
  private readonly botWorkspaces: Workspaces | undefined;
  private readonly warehouse: WarehouseService | undefined;
  private readonly intents = new Map<string, FileFenceIntent>();

  constructor(deps: {
    store: WorkbenchStore;
    botWorkspaces?: Workspaces;
    warehouse?: WarehouseService;
  }) {
    this.store = deps.store;
    this.botWorkspaces = deps.botWorkspaces;
    this.warehouse = deps.warehouse;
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

  async policy(input: { agentId: string; sessionKey: string }): Promise<FileFencePolicy> {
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
    return {
      enabled,
      unrestricted:
        bot.agentId === SUPER_ADMIN_AGENT_ID || Boolean(this.warehouse?.isSuperAdminBot(bot.id)),
      agentId: bot.agentId,
      botId: bot.id,
      botName: bot.name ?? "Bot",
      workspace,
      allowedPaths,
    };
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
  }): Promise<{ source: Awaited<ReturnType<WarehouseService["addLocalPathForBot"]>>["source"]; created: boolean }> {
    if (!this.warehouse) throw new WarehouseFail(503, "资料仓库不可用");
    const bot = this.botByAgent(input.agentId);
    if (!bot) throw new WarehouseFail(404, "找不到这个 Bot");
    return this.warehouse.addLocalPathForBot({ botId: bot.id, path: input.path });
  }
}
