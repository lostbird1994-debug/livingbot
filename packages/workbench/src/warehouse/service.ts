import { createHash, randomUUID } from "node:crypto";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Interaction } from "../contracts.ts";
import type { WorkbenchStore } from "../store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../system-policy.ts";
import { connectedFeishuApps, type FeishuBotApp } from "./feishu-accounts.ts";
import {
  buildAuthorizeUrl,
  createOAuthState,
  createPkcePair,
  exchangeAuthorizationCode,
  FeishuOAuthError,
  fetchFeishuUserInfo,
  refreshFeishuUserToken,
} from "./feishu-oauth.ts";
import type {
  FeishuOAuthCallback,
  FeishuOAuthHost,
  FeishuOAuthReply,
} from "./feishu-oauth-host.ts";
import { classifyLink, feishuTarget, isMiaodaLink, MIAODA_UNREADABLE } from "./links.ts";
import {
  createFeishuClient,
  type FeishuAccess,
  FeishuApiError,
  type FeishuAuth,
  type FeishuClient,
  scanFeishu,
} from "./scanners/feishu.ts";
import { scanFiles, scanFolder } from "./scanners/local.ts";
import { projectMarkers, scanProject } from "./scanners/project.ts";
import { defaultFetchText, type FetchText, scanWeb } from "./scanners/web.ts";
import type {
  ExploreCompareRef,
  ExploreDraft,
  FeishuBitableRead,
  FeishuDocRead,
  FeishuReadIdentity,
  FeishuUserStatus,
  FeishuUserToken,
  HumanMapNode,
  MapNode,
  MapQuery,
  MapSlice,
  OpenTarget,
  OrganizeDraft,
  OrganizeHighlight,
  ReadOptions,
  ReadResult,
  RootCandidate,
  ScanResult,
  SourceKind,
  SourceSample,
  SourceStatus,
  WarehouseExplore,
  WarehouseMap,
  WarehouseOrganize,
  WarehouseRoot,
  WarehouseSource,
} from "./types.ts";
import { MissingSourceError, WarehouseFail } from "./types.ts";

const MAX_TITLE_LENGTH = 40;
const MAX_TAG_LENGTH = 20;
const MAX_TAGS = 8;

/** Single-line title from the curator or the human editor; empty falls back to the source name. */
function cleanTitle(raw: unknown, fallback: string): string {
  const title = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!title) return fallback;
  if (title.length > MAX_TITLE_LENGTH) {
    throw new WarehouseFail(400, `标题太长了，控制在 ${MAX_TITLE_LENGTH} 字以内`);
  }
  return title;
}

/** Trim, strip leading #, dedupe and cap free-form tags. */
function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const tags: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const tag = entry.replace(/^#+/, "").replace(/\s+/g, " ").trim().slice(0, MAX_TAG_LENGTH);
    if (!tag || tags.includes(tag)) continue;
    tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }
  return tags;
}

export type WarehouseDeps = {
  /** SSRF-safe page fetcher; defaults to a plain bounded fetch. */
  fetchText?: FetchText;
  now?: () => number;
  /** Called when a scan finds the source needs curating (new, or structure changed). */
  onOrganize?: (sourceId: string, reason: "new" | "changed") => void | Promise<void>;
  /** Reads the kernel config so Feishu apps connected via Bot settings → 渠道 can be reused. */
  readKernelConfig?: () => Record<string, unknown>;
  /** Feishu OAuth exchange/refresh/user-info fetch; tests inject a fake. */
  fetch?: typeof fetch;
  /** One-shot loopback listener for the Feishu OAuth callback (hosted by the workbench process). */
  oauthHost?: FeishuOAuthHost;
};

type StoredWarehouseSettings = {
  id: "warehouse";
  feishuAppId?: string;
  feishuAppSecret?: string;
  /** Bot whose connected Feishu app the warehouse borrows (cleared when manual credentials are saved). */
  feishuBotId?: string;
  /** User identity connected through 飞书 OAuth; stored only here (settings/warehouse is private). */
  feishuUserToken?: FeishuUserToken;
  /** Which identity reading uses; unset means: user if connected, otherwise the app credentials. */
  feishuIdentity?: "user" | "app";
  curatorBotId?: string;
  /** Whether a newly added source starts building its directory right away (default true). */
  autoScanOnAdd?: boolean;
};

export type FeishuIntegration = {
  configured: boolean;
  source: "connected" | "manual" | "none";
  /** The connected Bot currently borrowed, when `source` is "connected". */
  botId?: string;
  /** App ID of the Feishu app OAuth will authorize against; safe to show (not a secret). */
  appId?: string;
  /** Feishu apps already connected to a Bot; secrets stay on the server. */
  connected: FeishuBotApp[];
  /** The OAuth-connected user identity; never includes any token. */
  user: FeishuUserStatus;
  /** Whether the user can start OAuth right now (an app to authorize against is configured). */
  canAuthorize: boolean;
  /** The identity reads would use right now. */
  identity: "user" | "app";
};

const SAMPLE_TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".rst",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".csv",
  ".tsv",
  ".html",
  ".htm",
  ".xml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".rb",
  ".sh",
  ".sql",
  ".css",
  ".vue",
  ".svelte",
  ".ini",
  ".conf",
]);

const KIND_LABEL: Record<SourceKind, string> = {
  local_dir: "文件夹",
  files: "文件集",
  feishu_bitable: "飞书表格",
  feishu_doc: "飞书文档",
  web: "网页",
  miaoda: "妙搭应用",
  project: "本机项目",
};

export const SOURCE_KINDS = Object.keys(KIND_LABEL) as SourceKind[];

function isSourceKind(value: string): value is SourceKind {
  return (SOURCE_KINDS as string[]).includes(value);
}

function under(path: string, prefix: string): boolean {
  if (path === prefix) return true;
  return path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

function samePaths(left: string[] | undefined, right: string[] | undefined): boolean {
  const a = [...(left ?? [])].sort();
  const b = [...(right ?? [])].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function isoAt(ms: number): string {
  return new Date(ms).toISOString();
}

/** List views only carry a short guide excerpt; full text comes from the dedicated guide call. */
function guideBriefFields(guide: string | undefined): { guideBrief?: string; guideChars?: number } {
  const text = (guide ?? "").trim();
  if (!text) return {};
  return {
    guideBrief: text.length > 300 ? `${text.slice(0, 300)}…` : text,
    guideChars: text.length,
  };
}

/** Shared highlights parser: every path must exist in the source map. */
function parseHighlights(
  raw: unknown,
  map: WarehouseMap,
): OrganizeHighlight[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const paths = new Set(map.nodes.map((node) => node.path));
  const fold = (value: string) => value.replace(/\/+$/, "");
  const resolvePath = (value: string): string | undefined => {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (paths.has(trimmed)) return trimmed;
    if (paths.has(`${fold(trimmed)}/`)) return `${fold(trimmed)}/`;
    const match = map.nodes.find((node) => fold(node.path) === fold(trimmed));
    return match?.path;
  };
  const highlights: OrganizeHighlight[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { path?: unknown; note?: unknown };
    const rawPath = typeof record.path === "string" ? record.path : "";
    const note = typeof record.note === "string" ? record.note.trim() : "";
    if (!rawPath.trim() || !note) continue;
    const matched = resolvePath(rawPath);
    if (!matched) throw new WarehouseFail(400, `highlights 里的路径不在地图里：${rawPath}`);
    if (highlights.some((item) => item.path === matched)) continue;
    highlights.push({ path: matched, note: note.slice(0, 300) });
    if (highlights.length >= 40) break;
  }
  return highlights;
}

/**
 * The one door into stored sources and their maps. Every visibility decision for a Bot is
 * made here from the source's `botIds` only: a granted Bot sees the whole source.
 */
export class WarehouseService {
  private readonly store: WorkbenchStore;
  private readonly deps: WarehouseDeps;
  private readonly refreshing = new Map<string, Promise<WarehouseSource>>();
  private readonly maps = new Map<string, WarehouseMap>();
  private feishuRefresh?: Promise<FeishuAccess>;
  private oauthPending?: {
    state: string;
    verifier: string;
    redirectUri: string;
    expiresAt: number;
  };
  private rescanAfterConnect?: Promise<void>;

  constructor(store: WorkbenchStore, deps: WarehouseDeps = {}) {
    this.store = store;
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ---- sources ----------------------------------------------------------------

  listSources(): WarehouseSource[] {
    return this.store
      .list<WarehouseSource>("warehouseSources", -1)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }

  getSource(id: string): WarehouseSource {
    const source = this.store.get<WarehouseSource>("warehouseSources", id);
    if (!source) throw new WarehouseFail(404, "找不到这个来源");
    return source;
  }

  async addSource(input: {
    kind?: string;
    locator?: string;
    paths?: string[];
    link?: string;
    name?: string;
    botIds?: string[];
    /** Optional 备注 written by the user when adding; becomes the initial guide. */
    note?: string;
  }): Promise<WarehouseSource> {
    let kind: SourceKind | undefined;
    let locator = (input.locator ?? "").trim();
    let paths = input.paths;
    if (input.link) {
      const classified = classifyLink(input.link);
      if ("error" in classified) throw new WarehouseFail(400, classified.error);
      kind = classified.kind;
      locator = classified.locator;
    } else if (input.kind) {
      if (!isSourceKind(input.kind)) throw new WarehouseFail(400, "不认识的来源类型");
      kind = input.kind;
    }
    if (!kind) throw new WarehouseFail(400, "缺少来源类型");

    if (kind === "local_dir" || kind === "project") {
      if (!locator || !isAbsolute(locator)) throw new WarehouseFail(400, "需要一个绝对路径");
      locator = resolve(locator);
    } else if (kind === "files") {
      if (!paths?.length) throw new WarehouseFail(400, "还没有选文件");
      paths = [...new Set(paths.map((path) => resolve(path)))];
      if (!locator) locator = dirname(paths[0]!);
    } else if (
      kind === "web" ||
      kind === "miaoda" ||
      kind === "feishu_bitable" ||
      kind === "feishu_doc"
    ) {
      const classified = classifyLink(locator);
      if ("error" in classified) throw new WarehouseFail(400, classified.error);
      locator = classified.locator;
      kind = kind === "web" || kind === "miaoda" ? classified.kind : kind;
    }

    if (
      (kind === "feishu_bitable" || kind === "feishu_doc") &&
      !this.feishuConfigured() &&
      !this.hasFeishuUser()
    ) {
      const stored = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
      if (stored?.feishuBotId) {
        throw new WarehouseFail(400, "之前选的飞书应用已经断开连接，请重新选择或手动配置");
      }
      if (stored?.feishuUserToken) {
        throw new WarehouseFail(400, "飞书登录已过期，请重新连接我的飞书后再添加");
      }
      throw new WarehouseFail(400, "还没有连接飞书，先连接我的飞书（只读）再添加飞书来源");
    }

    const duplicate = this.listSources().find((source) =>
      kind === "files"
        ? source.kind === "files" && samePaths(source.paths, paths)
        : source.kind === kind && source.locator === locator,
    );
    if (duplicate) throw new WarehouseFail(409, `「${duplicate.name}」已经收过了`);

    const note = (input.note ?? "").trim();
    if (note.length > 20_000) throw new WarehouseFail(400, "备注太长了，控制在 20000 字以内");
    const autoScan = this.autoScanOnAdd();
    const id = `src_${randomUUID()}`;
    const source: WarehouseSource = {
      id,
      name: (input.name ?? "").trim() || this.defaultName(kind, locator),
      kind,
      locator,
      ...(paths ? { paths } : {}),
      botIds: this.grantsValid(input.botIds ?? []),
      status: autoScan ? "scanning" : "idle",
      missed: 0,
      stats: {},
      meta: {},
      createdAt: isoAt(this.now()),
    };
    this.store.put("warehouseSources", source);
    if (note) {
      // A note the person wrote before the curator ever looked: it lives in the guide so
      // the organizer sees and preserves it, but without a fingerprint the source still
      // counts as un-organized and gets its first automatic pass.
      this.saveOrganize({
        id,
        sourceId: id,
        status: "idle",
        active: { tags: [], pitch: "", guide: note, highlights: [], botIds: [], guideOnly: true },
        updatedAt: isoAt(this.now()),
      });
    }
    if (autoScan) void this.refresh(id).catch(() => undefined);
    return source;
  }

  /** Super admin reads every source on its own; it never belongs in a grant list. */
  isSuperAdminBot(botId: string): boolean {
    return this.store.get<{ agentId?: string }>("bots", botId)?.agentId === SUPER_ADMIN_AGENT_ID;
  }

  private canRead(source: WarehouseSource, botId: string): boolean {
    return source.botIds.includes(botId) || this.isSuperAdminBot(botId);
  }

  private grantsValid(ids: string[]): string[] {
    return [...new Set(ids)].filter((id) => !this.isSuperAdminBot(id));
  }

  async updateSource(
    id: string,
    patch: { name?: string; botIds?: string[] },
  ): Promise<WarehouseSource> {
    const source = this.getSource(id);
    const name = typeof patch.name === "string" ? patch.name.trim() : source.name;
    if (!name) throw new WarehouseFail(400, "名字不能是空的");
    const next: WarehouseSource = {
      ...source,
      name,
      botIds: patch.botIds ? this.grantsValid(patch.botIds) : this.grantsValid(source.botIds),
    };
    this.store.put("warehouseSources", next);
    return next;
  }

  /**
   * Grant one Bot access to a concrete local path (the second prompt after a fence approval).
   * A folder becomes a local_dir source; a file becomes a files source so its parent folder is
   * never granted by accident. An existing source for the same path only gains the Bot.
   */
  async addLocalPathForBot(input: {
    botId: string;
    path: string;
  }): Promise<{ source: WarehouseSource; created: boolean }> {
    const bot = this.store.get<{ id: string }>("bots", input.botId);
    if (!bot) throw new WarehouseFail(404, "找不到这个 Bot");
    const raw = (input.path ?? "").trim();
    if (!raw || !isAbsolute(raw)) throw new WarehouseFail(400, "需要一个绝对路径");
    const resolved = await realpath(raw).catch(() => resolve(raw));
    const info = await stat(resolved).catch(() => undefined);
    if (!info) throw new WarehouseFail(400, "找不到这个路径");
    const isDir = info.isDirectory();
    // Compare canonical paths so a folder registered through a symlinked path (e.g. /tmp) is
    // recognized as the same source instead of being added twice.
    let existing: WarehouseSource | undefined;
    for (const source of this.listSources()) {
      if (isDir) {
        if (
          (source.kind === "local_dir" || source.kind === "project") &&
          (await WarehouseService.realPath(source.locator)) === resolved
        ) {
          existing = source;
          break;
        }
      } else if (source.kind === "files") {
        for (const file of source.paths ?? []) {
          if ((await WarehouseService.realPath(file)) === resolved) {
            existing = source;
            break;
          }
        }
        if (existing) break;
      }
    }
    if (existing) {
      if (existing.botIds.includes(bot.id)) return { source: existing, created: false };
      const source = await this.updateSource(existing.id, {
        botIds: [...existing.botIds, bot.id],
      });
      return { source, created: false };
    }
    const source = await this.addSource(
      isDir
        ? { kind: "local_dir", locator: resolved, botIds: [bot.id] }
        : { kind: "files", paths: [resolved], botIds: [bot.id] },
    );
    return { source, created: true };
  }

  /** Whether a newly added source starts scanning right away. */
  autoScanOnAdd(): boolean {
    return this.warehouseSettings().autoScanOnAdd !== false;
  }

  async relocate(id: string, locator: string): Promise<WarehouseSource> {
    const source = this.getSource(id);
    const raw = (locator ?? "").trim();
    if (!raw) throw new WarehouseFail(400, "需要一个新位置");
    let nextLocator = raw;
    if (source.kind === "local_dir" || source.kind === "project" || source.kind === "files") {
      if (!isAbsolute(raw)) throw new WarehouseFail(400, "需要一个绝对路径");
      nextLocator = resolve(raw);
    } else {
      const classified = classifyLink(raw);
      if ("error" in classified) throw new WarehouseFail(400, classified.error);
      nextLocator = classified.locator;
    }
    const next: WarehouseSource = {
      ...source,
      locator: nextLocator,
      ...(source.kind === "files" ? { paths: [nextLocator] } : {}),
      status: "scanning",
      error: undefined,
    };
    this.store.put("warehouseSources", next);
    return this.refresh(id);
  }

  removeSource(id: string): void {
    this.getSource(id);
    this.maps.delete(id);
    this.store.remove("warehouseSources", id);
    this.store.remove("warehouseMaps", id);
    this.store.remove("warehouseOrganizes", id);
    // Another source's explore may have compared against this one; drop the dangling ref.
    for (const organize of this.store.list<WarehouseOrganize>("warehouseOrganizes")) {
      const compare = organize.explore?.compare;
      if (!compare?.some((entry) => entry.id === id)) continue;
      this.saveOrganize({
        ...organize,
        explore: { ...organize.explore!, compare: compare.filter((entry) => entry.id !== id) },
      });
    }
  }

  // ---- curating by a Bot ------------------------------------------------------

  organizeOf(sourceId: string): WarehouseOrganize {
    const stored = this.store.get<WarehouseOrganize>("warehouseOrganizes", sourceId);
    if (stored) return stored;
    const source = this.store.get<WarehouseSource>("warehouseSources", sourceId);
    return {
      id: sourceId,
      sourceId,
      status: "idle",
      updatedAt: source?.createdAt ?? isoAt(this.now()),
    };
  }

  private saveOrganize(next: WarehouseOrganize): WarehouseOrganize {
    const saved: WarehouseOrganize = { ...next, updatedAt: isoAt(this.now()) };
    this.store.put("warehouseOrganizes", saved);
    return saved;
  }

  /** The structure fingerprint the map currently has. */
  currentFingerprint(sourceId: string): string | undefined {
    const map = this.getMap(sourceId);
    return map ? this.structureFingerprint(map.nodes) : undefined;
  }

  private markOrganizing(
    sourceId: string,
    fingerprint: string | undefined,
    feedback?: string,
  ): WarehouseOrganize {
    const current = this.organizeOf(sourceId);
    return this.saveOrganize({
      ...current,
      status: "organizing",
      fingerprint: fingerprint ?? current.fingerprint,
      error: undefined,
      taskId: undefined,
      requestedAt: isoAt(this.now()),
      feedback: feedback?.trim() || undefined,
    });
  }

  beginOrganize(sourceId: string, feedback?: string): WarehouseOrganize {
    return this.markOrganizing(sourceId, this.currentFingerprint(sourceId), feedback);
  }

  attachOrganizeTask(sourceId: string, taskId: string): void {
    const current = this.organizeOf(sourceId);
    this.saveOrganize({ ...current, taskId });
  }

  failOrganize(sourceId: string, message: string): WarehouseOrganize {
    const current = this.organizeOf(sourceId);
    return this.saveOrganize({ ...current, status: "failed", error: message });
  }

  /** Undo a dispatch that never reached the curator (for example while the gateway was still down). */
  resetOrganize(sourceId: string): WarehouseOrganize {
    const current = this.organizeOf(sourceId);
    return this.saveOrganize({
      ...current,
      status: current.active ? "ok" : current.proposal ? "review" : "idle",
      taskId: undefined,
      error: undefined,
      requestedAt: undefined,
    });
  }

  /** A finished curator turn that never submitted a proposal leaves the source retryable. */
  reconcileOrganize(sourceId: string, task: { status: string; error?: string } | undefined): void {
    const current = this.organizeOf(sourceId);
    if (current.status !== "organizing" || !current.taskId) return;
    if (!task) {
      if (this.deps.onOrganize) {
        this.saveOrganize({
          ...current,
          status: "failed",
          error: "整理没有完成，可以再试一次",
        });
      }
      return;
    }
    if (task.status === "failed") {
      this.saveOrganize({
        ...current,
        status: "failed",
        error: task.error ?? "整理没有完成，可以再试一次",
      });
      return;
    }
    if (
      task.status === "completed" ||
      task.status === "cancelled" ||
      task.status === "interrupted"
    ) {
      this.saveOrganize({ ...current, status: "failed", error: "整理没有完成，可以再试一次" });
    }
  }

  /** Store the curator's proposal and wait for the human to confirm. */
  proposeOrganize(
    sourceRef: string,
    input: {
      title?: unknown;
      tags?: unknown;
      pitch?: unknown;
      guide?: unknown;
      highlights?: unknown;
      bots?: unknown;
      botIds?: unknown;
    },
    knownBots: Array<{ id: string; name: string }>,
    options: { taskId?: string } = {},
  ): WarehouseOrganize {
    const source = this.resolveSourceRef(sourceRef);
    const current = this.organizeOf(source.id);
    if (options.taskId && current.taskId && options.taskId !== current.taskId) {
      throw new WarehouseFail(409, "这次整理已经过期，请重新发起");
    }
    if (current.status !== "organizing") {
      throw new WarehouseFail(409, "现在没有在进行的整理，请重新发起");
    }
    const map = this.getMap(source.id);
    if (!map) throw new WarehouseFail(409, "地图还没建好，稍后再试");
    const title = cleanTitle(input.title, source.name);
    const tags = cleanTags(input.tags);
    const pitch = typeof input.pitch === "string" ? input.pitch.trim() : "";
    if (!pitch) throw new WarehouseFail(400, "pitch（一句话定位）不能为空");
    if (pitch.length > 200) throw new WarehouseFail(400, "pitch 太长了，控制在 40 字以内");
    const guide = typeof input.guide === "string" ? input.guide.trim() : "";
    if (!guide) throw new WarehouseFail(400, "guide（说明书）不能为空");
    if (guide.length > 20_000) throw new WarehouseFail(400, "guide 太长了");

    const parsedHighlights = parseHighlights(input.highlights, map);
    const highlights: OrganizeHighlight[] = parsedHighlights ?? [];

    const botCandidates = Array.isArray(input.botIds) ? input.botIds : input.bots;
    const botIds: string[] = [];
    const unknown: string[] = [];
    if (Array.isArray(botCandidates)) {
      for (const entry of botCandidates) {
        if (typeof entry !== "string") continue;
        const needle = entry.trim();
        if (!needle) continue;
        const byId = knownBots.find((bot) => bot.id === needle);
        const byName = knownBots.find((bot) => bot.name === needle);
        const bot = byId ?? byName;
        if (!bot) unknown.push(needle);
        else if (!this.isSuperAdminBot(bot.id) && !botIds.includes(bot.id)) botIds.push(bot.id);
        if (botIds.length >= 20) break;
      }
    }
    if (unknown.length) {
      throw new WarehouseFail(400, `找不到这些 Bot：${unknown.join("、")}（可用名字见候选列表）`);
    }

    const proposal: OrganizeDraft = { title, tags, pitch, guide, highlights, botIds };
    return this.saveOrganize({
      ...current,
      status: "review",
      proposal,
      fingerprint: this.structureFingerprint(map.nodes),
      error: undefined,
    });
  }

  /** Apply the proposal (optionally edited) and make it the active result. */
  confirmOrganize(
    sourceId: string,
    patch: {
      title?: string;
      tags?: string[];
      pitch?: string;
      guide?: string;
      botIds?: string[];
      guideOnly?: boolean;
    } = {},
  ): WarehouseOrganize {
    const source = this.getSource(sourceId);
    const current = this.organizeOf(sourceId);
    const base = current.proposal ?? current.active;
    if (!base) throw new WarehouseFail(404, "还没有可确认的整理结果");
    const title =
      patch.title === undefined
        ? (base.title ?? source.name)
        : cleanTitle(patch.title, source.name);
    const tags = patch.tags === undefined ? (base.tags ?? []) : cleanTags(patch.tags);
    const pitch = typeof patch.pitch === "string" ? patch.pitch.trim() : base.pitch;
    const allowGuideOnly = Boolean(patch.guideOnly) || Boolean(base.guideOnly);
    if (!pitch && !allowGuideOnly) throw new WarehouseFail(400, "一句话定位不能是空的");
    if (pitch.length > 200) throw new WarehouseFail(400, "一句话定位太长了");
    const guide = typeof patch.guide === "string" ? patch.guide.trim() : base.guide;
    const botIds = this.grantsValid(patch.botIds ? patch.botIds : base.botIds);
    const draft: OrganizeDraft = {
      title,
      tags,
      pitch,
      guide,
      highlights: base.highlights,
      botIds,
      ...(pitch ? {} : { guideOnly: true }),
    };
    const fingerprint = current.fingerprint ?? this.currentFingerprint(sourceId);

    // Highlights become map summaries so the drawer and Bot maps show them.
    const map = this.getMap(sourceId);
    if (map) {
      const notes = new Map(draft.highlights.map((item) => [item.path, item.note] as const));
      const nodes = map.nodes.map((node) => {
        const note = notes.get(node.path);
        return note ? { ...node, summary: note } : node;
      });
      const nextMap: WarehouseMap = { ...map, nodes };
      this.store.put("warehouseMaps", nextMap);
      this.maps.set(sourceId, nextMap);
    }
    if (patch.botIds || botIds.length) {
      const nextBotIds = patch.botIds ? botIds : this.grantsValid([...source.botIds, ...botIds]);
      if (
        nextBotIds.length !== source.botIds.length ||
        nextBotIds.some((id) => !source.botIds.includes(id))
      ) {
        this.store.put("warehouseSources", { ...source, botIds: nextBotIds });
      }
    }
    return this.saveOrganize({
      ...current,
      status: "ok",
      active: draft,
      activeFingerprint: pitch ? fingerprint : undefined,
      proposal: undefined,
      feedback: undefined,
      error: undefined,
    });
  }

  /**
   * The person's own note on a source. It lives in the guide text (there is no second file):
   * before any curator pass it sits in a guide-only active draft, later it edits the guide.
   */
  setNote(sourceId: string, text: string, baseUpdatedAt?: string): WarehouseOrganize {
    this.getSource(sourceId);
    const current = this.organizeOf(sourceId);
    if (baseUpdatedAt && current.updatedAt && baseUpdatedAt !== current.updatedAt) {
      throw new WarehouseFail(409, "这份资料刚被更新过，请刷新后再试");
    }
    const note = (text ?? "").trim();
    if (note.length > 20_000) throw new WarehouseFail(400, "备注太长了，控制在 20000 字以内");
    if (!current.active) {
      if (!note) return current;
      return this.saveOrganize({
        ...current,
        status: current.proposal ? current.status : "idle",
        active: { tags: [], pitch: "", guide: note, highlights: [], botIds: [], guideOnly: true },
      });
    }
    if (!note && current.active.guideOnly) {
      // Clearing a guide-only note leaves the source as if no note was written yet.
      return this.saveOrganize({
        ...current,
        status: current.proposal ? "review" : "idle",
        active: undefined,
      });
    }
    const active: OrganizeDraft = { ...current.active, guide: note };
    if (!active.pitch) active.guideOnly = true;
    return this.saveOrganize({ ...current, active });
  }

  /** Human edits the title, tags, one-liner or the guide directly; no curator round trip needed. */
  editOrganize(
    sourceId: string,
    patch: {
      title?: string;
      tags?: string[];
      pitch?: string;
      guide?: string;
      baseUpdatedAt?: string;
      guideOnly?: boolean;
    },
  ): WarehouseOrganize {
    const source = this.getSource(sourceId);
    const current = this.organizeOf(sourceId);
    if (patch.baseUpdatedAt && current.updatedAt && patch.baseUpdatedAt !== current.updatedAt) {
      throw new WarehouseFail(409, "这份资料刚被更新过，请刷新后再试");
    }
    const target = current.proposal && !current.active ? current.proposal : current.active;
    if (!target) throw new WarehouseFail(404, "还没有整理结果可以修改");
    const allowGuideOnly = Boolean(patch.guideOnly) || Boolean(target.guideOnly);
    const pitch = patch.pitch === undefined ? target.pitch : patch.pitch.trim();
    if (!pitch && !allowGuideOnly) throw new WarehouseFail(400, "一句话定位不能是空的");
    if (pitch.length > 200) throw new WarehouseFail(400, "一句话定位太长了");
    const guide = patch.guide === undefined ? target.guide : patch.guide.trim();
    if (guide.length > 20_000) throw new WarehouseFail(400, "说明书太长了");
    const edited: OrganizeDraft = {
      ...target,
      ...(patch.title === undefined ? {} : { title: cleanTitle(patch.title, source.name) }),
      ...(patch.tags === undefined ? {} : { tags: cleanTags(patch.tags) }),
      pitch,
      guide,
    };
    if (pitch) delete edited.guideOnly;
    else edited.guideOnly = true;
    if (current.proposal && !current.active) {
      return this.saveOrganize({ ...current, proposal: edited });
    }
    const activeFingerprint =
      current.activeFingerprint ?? (pitch ? this.currentFingerprint(sourceId) : undefined);
    return this.saveOrganize({ ...current, active: edited, activeFingerprint });
  }

  // ---- deep explore -----------------------------------------------------------

  exploreOf(sourceId: string): WarehouseExplore | undefined {
    return this.organizeOf(sourceId).explore;
  }

  /**
   * Start a deep explore on one source. Only the explore slot changes; the organize proposal
   * and the active result stay untouched until the human adopts the explore result.
   */
  beginExplore(sourceId: string, compareSourceIds?: string[]): WarehouseOrganize {
    const source = this.getSource(sourceId);
    const current = this.organizeOf(sourceId);
    if (
      current.explore &&
      (current.explore.status === "running" || current.explore.status === "waiting")
    ) {
      throw new WarehouseFail(409, "这份资料正在深度探索中");
    }
    if (source.status === "missing") throw new WarehouseFail(409, "原件找不到了，先重新定位再探索");
    if (source.status === "scanning") throw new WarehouseFail(409, "正在扫描这份资料，稍后再探索");
    if (current.status === "organizing") {
      throw new WarehouseFail(409, "正在整理这份资料，等整理完再深度探索");
    }
    if (!this.getMap(sourceId)) throw new WarehouseFail(409, "地图还没建好，先刷新这份资料");
    const requested = compareSourceIds ?? current.explore?.compare?.map((entry) => entry.id) ?? [];
    const compare: ExploreCompareRef[] = [];
    for (const raw of requested) {
      const id = typeof raw === "string" ? raw.trim() : "";
      if (!id || id === sourceId || compare.some((entry) => entry.id === id)) continue;
      const other = this.store.get<WarehouseSource>("warehouseSources", id);
      if (!other) continue;
      compare.push({ id: other.id, title: this.organizeOf(other.id).active?.title ?? other.name });
      if (compare.length >= 5) break;
    }
    const now = isoAt(this.now());
    const active = current.active;
    return this.saveOrganize({
      ...current,
      explore: {
        status: "running",
        requestedAt: now,
        baseGuide: active?.guide ?? "",
        ...(active ? { baseUpdatedAt: current.updatedAt } : {}),
        ...(compare.length ? { compare } : {}),
        updatedAt: now,
      },
    });
  }

  attachExploreTask(sourceId: string, taskId: string): void {
    const current = this.organizeOf(sourceId);
    if (!current.explore) return;
    this.saveOrganize({
      ...current,
      explore: { ...current.explore, taskId, updatedAt: isoAt(this.now()) },
    });
  }

  failExplore(sourceId: string, message: string): WarehouseOrganize {
    const current = this.organizeOf(sourceId);
    if (!current.explore) return current;
    return this.saveOrganize({
      ...current,
      explore: { ...current.explore, status: "failed", error: message, updatedAt: isoAt(this.now()) },
    });
  }

  /** Undo an explore dispatch that never reached the kernel (gateway still coming up). */
  resetExplore(sourceId: string): WarehouseOrganize {
    const current = this.organizeOf(sourceId);
    if (!current.explore || current.explore.status !== "running") return current;
    const { explore: _dropped, ...rest } = current;
    return this.saveOrganize({ ...rest });
  }

  /** A finished explore turn without a proposal leaves the card retryable instead of spinning. */
  reconcileExplore(sourceId: string, task: { status: string; error?: string } | undefined): void {
    const current = this.organizeOf(sourceId);
    const explore = current.explore;
    if (explore?.status !== "running" || !explore.taskId) return;
    const fail = (message: string) => {
      this.saveOrganize({
        ...current,
        explore: { ...explore, status: "failed", error: message, updatedAt: isoAt(this.now()) },
      });
    };
    if (!task) {
      fail("深度探索没有完成，可以再试一次");
      return;
    }
    if (task.status === "failed") {
      fail(task.error ?? "深度探索没有完成，可以再试一次");
      return;
    }
    if (task.status === "interrupted") {
      fail("应用重启后这次探索中断了，可以再试一次");
      return;
    }
    if (task.status === "completed" || task.status === "cancelled") {
      fail("深度探索没有完成，可以再试一次");
    }
  }

  /** Store the explore result. Only the explore slot changes; organize proposal is separate. */
  proposeExplore(
    sourceRef: string,
    input: {
      title?: unknown;
      tags?: unknown;
      pitch?: unknown;
      guide?: unknown;
      highlights?: unknown;
    },
  ): WarehouseOrganize {
    const source = this.resolveSourceRef(sourceRef);
    const current = this.organizeOf(source.id);
    const explore = current.explore;
    if (!explore || (explore.status !== "running" && explore.status !== "waiting")) {
      throw new WarehouseFail(409, "现在没有在进行的深度探索");
    }
    const guide = typeof input.guide === "string" ? input.guide.trim() : "";
    if (!guide) throw new WarehouseFail(400, "guide（说明书）不能为空");
    if (guide.length > 20_000) throw new WarehouseFail(400, "说明书太长了");
    const proposal: ExploreDraft = { guide };
    if (typeof input.title === "string" && input.title.trim()) {
      proposal.title = cleanTitle(input.title, source.name);
    }
    if (Array.isArray(input.tags)) proposal.tags = cleanTags(input.tags);
    if (typeof input.pitch === "string" && input.pitch.trim()) {
      const pitch = input.pitch.trim();
      if (pitch.length > 200) throw new WarehouseFail(400, "pitch 太长了，控制在 40 字以内");
      proposal.pitch = pitch;
    }
    const map = this.getMap(source.id);
    if (map) {
      const highlights = parseHighlights(input.highlights, map);
      if (highlights) proposal.highlights = highlights;
    }
    return this.saveOrganize({
      ...current,
      explore: {
        ...explore,
        status: "review",
        proposal,
        error: undefined,
        updatedAt: isoAt(this.now()),
      },
    });
  }

  /** Adopt the explore result: replaces the guide (and optional description fields), never botIds. */
  adoptExplore(
    sourceId: string,
    patch: { title?: string; tags?: string[]; pitch?: string; guide?: string } = {},
  ): WarehouseOrganize {
    const source = this.getSource(sourceId);
    const current = this.organizeOf(sourceId);
    const explore = current.explore;
    if (!explore?.proposal) throw new WarehouseFail(404, "还没有可采用的探索结果");
    const proposed = explore.proposal;
    const base = current.active;
    const guide = (patch.guide ?? proposed.guide ?? base?.guide ?? "").trim();
    if (guide.length > 20_000) throw new WarehouseFail(400, "说明书太长了");
    const title =
      patch.title === undefined
        ? (proposed.title ?? base?.title ?? source.name)
        : cleanTitle(patch.title, source.name);
    const tags = patch.tags === undefined ? (proposed.tags ?? base?.tags ?? []) : cleanTags(patch.tags);
    const pitch = (
      patch.pitch === undefined ? (proposed.pitch ?? base?.pitch ?? "") : patch.pitch
    ).trim();
    if (!pitch && !base?.guideOnly) throw new WarehouseFail(400, "一句话定位不能是空的");
    if (pitch.length > 200) throw new WarehouseFail(400, "一句话定位太长了");
    const highlights = proposed.highlights ?? base?.highlights ?? [];
    const draft: OrganizeDraft = {
      title,
      tags,
      pitch,
      guide,
      highlights,
      // The explore result never grants or removes access: Bot ids stay exactly as they were.
      botIds: base?.botIds ?? source.botIds,
      ...(pitch ? {} : { guideOnly: true }),
    };
    const map = this.getMap(sourceId);
    if (map && highlights.length) {
      const notes = new Map(highlights.map((item) => [item.path, item.note] as const));
      const nextMap: WarehouseMap = {
        ...map,
        nodes: map.nodes.map((node) => {
          const note = notes.get(node.path);
          return note ? { ...node, summary: note } : node;
        }),
      };
      this.store.put("warehouseMaps", nextMap);
      this.maps.set(sourceId, nextMap);
    }
    const fingerprint = current.activeFingerprint ?? this.currentFingerprint(sourceId);
    const { explore: _cleared, ...rest } = current;
    return this.saveOrganize({
      ...rest,
      ...(current.proposal ? {} : { status: "ok", feedback: undefined, error: undefined }),
      ...(current.proposal ? { status: "review" as const } : {}),
      active: draft,
      activeFingerprint: pitch ? fingerprint : undefined,
    });
  }

  /** Drop an explore result without touching the active guide. */
  discardExplore(sourceId: string): WarehouseOrganize {
    const current = this.organizeOf(sourceId);
    if (!current.explore) return current;
    const { explore: _dropped, ...rest } = current;
    return this.saveOrganize({ ...rest });
  }

  /** Mark a running explore cancelled and close its open question so it can no longer be answered. */
  cancelExplore(sourceId: string): { taskId?: string; organize: WarehouseOrganize } {
    const current = this.organizeOf(sourceId);
    const explore = current.explore;
    if (!explore) throw new WarehouseFail(404, "这份资料没有在深度探索");
    if (explore.status !== "running" && explore.status !== "waiting") {
      throw new WarehouseFail(409, "现在没有在进行的深度探索");
    }
    const taskId = explore.taskId;
    if (taskId) {
      for (const prompt of this.store.list<Interaction>("interactions")) {
        if (prompt.taskId !== taskId) continue;
        if (prompt.status !== "pending" && prompt.status !== "answering") continue;
        this.store.put("interactions", { ...prompt, status: "cancelled" });
      }
    }
    const saved = this.saveOrganize({
      ...current,
      explore: {
        ...explore,
        status: "cancelled",
        error: undefined,
        taskId: undefined,
        updatedAt: isoAt(this.now()),
      },
    });
    return { taskId, organize: saved };
  }

  /** The curator may read every source, even ones not granted to it. */
  sourcesForCurator(): Array<Record<string, unknown>> {
    return this.listSources().map((source) => {
      const organize = this.organizeOf(source.id);
      return {
        id: source.id,
        name: source.name,
        title: organize.active?.title ?? source.name,
        tags: organize.active?.tags ?? [],
        kind: source.kind,
        locator: source.locator,
        status: source.status,
        stats: source.stats,
        botIds: source.botIds,
        lastScannedAt: source.lastScannedAt,
        organized: organize.status,
        pitch: organize.active?.pitch,
        ...guideBriefFields(organize.active?.guide),
      };
    });
  }

  /** Full guide text for one source the Bot may read; list views only carry a brief. */
  guideForBot(botId: string, sourceRef: string): Record<string, unknown> {
    const source = this.resolveSourceRef(sourceRef);
    if (!this.canRead(source, botId)) {
      throw new WarehouseFail(404, "没有这个来源，或者还没授权给你");
    }
    return this.guidePayload(source);
  }

  guideForCurator(sourceRef: string): Record<string, unknown> {
    return this.guidePayload(this.resolveSourceRef(sourceRef));
  }

  private guidePayload(source: WarehouseSource): Record<string, unknown> {
    const organize = this.organizeOf(source.id);
    const guide = organize.active?.guide ?? "";
    return {
      id: source.id,
      name: source.name,
      title: organize.active?.title ?? source.name,
      kind: source.kind,
      ...(organize.active?.pitch ? { pitch: organize.active.pitch } : {}),
      tags: organize.active?.tags ?? [],
      guide,
      guideChars: guide.length,
      ...(organize.active?.highlights?.length ? { highlights: organize.active.highlights } : {}),
    };
  }

  mapForCurator(sourceRef: string, q: MapQuery = {}): MapSlice {
    const source = this.resolveSourceRef(sourceRef);
    const slice = this.slice(this.getMap(source.id), { ...q, depth: q.depth ?? 2 }, 400);
    return { ...slice, sourceId: source.id };
  }

  curatorOpen(sourceRef: string, ref: string): OpenTarget {
    const source = this.resolveSourceRef(sourceRef);
    return this.openTarget(source.id, ref.trim());
  }

  /** Small, bounded read of a folder: direct children plus short excerpts of 1–3 files. */
  async sampleForCurator(sourceRef: string, ref = "", maxFiles = 3): Promise<SourceSample> {
    const source = this.resolveSourceRef(sourceRef);
    const map = this.getMap(source.id);
    if (!map) throw new WarehouseFail(409, "地图还没建好，稍后再试");
    const cleanRef = ref.trim();
    const folderRef =
      cleanRef &&
      !cleanRef.endsWith("/") &&
      map.nodes.some((n) => n.path === cleanRef && n.kind === "folder")
        ? `${cleanRef}/`
        : cleanRef;
    const directory = map.nodes.find((node) => node.path === folderRef);
    const children = map.nodes.filter((node) => node.parent === folderRef);
    const result: SourceSample = {
      sourceId: source.id,
      name: source.name,
      kind: source.kind,
      ref: folderRef,
      entries: children.slice(0, 60).map((node) => node.path),
      total: children.length,
      samples: [],
    };
    if (children.length > 60) result.note = `这里共有 ${children.length} 项，只列了前 60 项`;

    const local =
      source.kind === "local_dir" || source.kind === "project" || source.kind === "files";
    if (!local) {
      if (source.kind === "miaoda") {
        result.note =
          "妙搭应用需要登录飞书才能打开，地图是空的；用浏览器打开链接看内容后再提交整理结果。";
      } else if (source.kind === "web") {
        result.note = "网页来源只能看地图节点；需要原文时用 warehouse_open 拿链接。";
      } else if (source.kind === "feishu_bitable" || source.kind === "feishu_doc") {
        result.note =
          "飞书来源看地图节点；需要正文时用 warehouse_read 读（表格按表名读记录，文档读正文）。";
      }
      return result;
    }

    const pick = children.filter((node) => {
      if (node.kind !== "file") return false;
      const dot = node.title.lastIndexOf(".");
      const ext = dot >= 0 ? node.title.slice(dot).toLowerCase() : "";
      return SAMPLE_TEXT_EXTENSIONS.has(ext);
    });
    const score = (title: string) => {
      const lower = title.toLowerCase();
      if (lower.startsWith("readme")) return 0;
      if (lower.startsWith("package.json") || lower.startsWith("index.")) return 1;
      if (lower.endsWith(".md") || lower.endsWith(".txt")) return 2;
      return 3;
    };
    const chosen: MapNode[] = [];
    const single = directory && directory.kind === "file" ? [directory] : [];
    for (const node of single.length
      ? single
      : [...pick].sort(
          (a, b) => score(a.title) - score(b.title) || a.title.localeCompare(b.title),
        )) {
      if (chosen.length >= Math.max(1, Math.min(5, maxFiles))) break;
      chosen.push(node);
    }
    let remaining = 9000;
    for (const node of chosen) {
      if (remaining <= 0) break;
      const location = this.localPath(source, node.path);
      const excerpt = await readExcerpt(location, Math.min(3000, remaining));
      if (!excerpt) continue;
      result.samples.push({
        path: node.path,
        excerpt: excerpt.text,
        ...(excerpt.truncated ? { truncated: true } : {}),
      });
      remaining -= excerpt.text.length;
    }
    if (!result.samples.length && result.entries.length) {
      result.note = "这个目录里没有可直接抽读的文本文件，看 entries 或换一个子目录再抽样。";
    }
    return result;
  }

  // ---- scanning ---------------------------------------------------------------

  refresh(id: string): Promise<WarehouseSource> {
    const running = this.refreshing.get(id);
    if (running) return running;
    const source = this.getSource(id);
    const next = this.runScan(source).finally(() => this.refreshing.delete(id));
    this.refreshing.set(id, next);
    return next;
  }

  private async runScan(source: WarehouseSource): Promise<WarehouseSource> {
    const scanning: WarehouseSource = { ...source, status: "scanning", error: undefined };
    this.store.put("warehouseSources", scanning);

    let status: SourceStatus = "ok";
    let result: ScanResult = { nodes: [], stats: {} };
    let error: string | undefined;
    let feishuError: string | undefined;
    try {
      result = await this.scanSource(source);
      if (result.missed && result.missed > 0) status = "partial";
      error = result.error;
    } catch (cause) {
      if (cause instanceof MissingSourceError) {
        status = "missing";
        error = cause.message;
      } else {
        status = "partial";
        error = cause instanceof Error ? cause.message : String(cause);
        result.missed = 1;
        if (cause instanceof WarehouseFail && cause.code?.startsWith("feishu_")) {
          feishuError = cause.code;
          // The source card needs the failure code to show the right action button; the
          // error itself stays a readable sentence with no token material.
          result.meta = { ...(result.meta ?? {}), feishuError };
        }
      }
    }

    const scannedAt = isoAt(this.now());
    let mapFingerprint: string | undefined;
    if (status !== "missing") {
      const previous = this.getMap(source.id);
      if (previous) {
        const summaries = new Map(
          previous.nodes
            .filter((node) => node.summary)
            .map((node) => [node.path, node.summary!] as const),
        );
        if (summaries.size) {
          result.nodes = result.nodes.map((node) =>
            node.summary
              ? node
              : summaries.has(node.path)
                ? { ...node, summary: summaries.get(node.path) }
                : node,
          );
        }
      }
      const map: WarehouseMap = {
        id: source.id,
        sourceId: source.id,
        scannedAt,
        nodes: result.nodes,
        ...(result.truncated ? { truncated: true } : {}),
      };
      this.store.put("warehouseMaps", map);
      this.maps.set(source.id, map);
      mapFingerprint = this.structureFingerprint(map.nodes);
    }

    const kind =
      typeof result.meta?.kind === "string" && isSourceKind(result.meta.kind)
        ? result.meta.kind
        : source.kind;
    const title = typeof result.meta?.title === "string" ? result.meta.title : "";
    const name =
      source.name === this.defaultName(source.kind, source.locator) && title
        ? title.slice(0, 80)
        : source.name;
    const baseMeta = { ...source.meta };
    delete baseMeta.feishuError;
    const updated: WarehouseSource = {
      ...source,
      name,
      kind,
      status,
      missed: result.missed ?? 0,
      stats: result.stats ?? {},
      meta: {
        ...baseMeta,
        ...(result.meta ?? {}),
        ...(feishuError ? { feishuError } : {}),
      },
      ...(error ? { error } : { error: undefined }),
      lastScannedAt: scannedAt,
    };
    this.store.put("warehouseSources", updated);
    this.maybeScheduleOrganize(updated, status, mapFingerprint, result.nodes.length);
    return updated;
  }

  /** Path-and-kind fingerprint: only structural changes (add/remove/rename/move) count. */
  private structureFingerprint(nodes: MapNode[]): string {
    const lines = nodes.map((node) => `${node.path}\u0001${node.kind}`).sort();
    return createHash("sha1").update(lines.join("\n")).digest("hex").slice(0, 16);
  }

  private maybeScheduleOrganize(
    source: WarehouseSource,
    status: SourceStatus,
    fingerprint: string | undefined,
    nodeCount: number,
  ): void {
    // Nothing to read (login-walled page, empty folder) is not worth a curator run.
    // A 妙搭 app is the exception: its map is empty too, but the curator can open the link.
    if (status === "missing" || !fingerprint) return;
    if (!nodeCount && source.kind !== "miaoda") return;
    const organize = this.organizeOf(source.id);
    // A guide-only active (the person's note before any curator pass) still counts as un-organized.
    const hasCurated = Boolean(organize.active && !organize.active.guideOnly);
    let reason: "new" | "changed" | undefined;
    if (!hasCurated && !organize.proposal) {
      if (organize.status !== "organizing" || organize.fingerprint !== fingerprint) {
        reason = "new";
      }
    } else {
      const baseline = organize.activeFingerprint ?? organize.fingerprint;
      if (baseline && baseline !== fingerprint) {
        const settled =
          organize.status === "review" && organize.fingerprint === fingerprint
            ? true
            : organize.status === "organizing" && organize.fingerprint === fingerprint;
        if (!settled) reason = "changed";
      }
    }
    if (!reason) return;
    this.markOrganizing(source.id, fingerprint);
    void Promise.resolve(this.deps.onOrganize?.(source.id, reason)).catch((error: unknown) => {
      this.failOrganize(source.id, error instanceof Error ? error.message : String(error));
    });
  }

  private async scanSource(source: WarehouseSource): Promise<ScanResult> {
    switch (source.kind) {
      case "local_dir":
        return scanFolder(source.locator);
      case "files":
        return scanFiles(source.paths ?? []);
      case "project":
        return scanProject(source.locator);
      case "web":
        // A 妙搭 link saved before it had its own kind becomes one now.
        if (isMiaodaLink(source.locator)) return this.scanMiaoda();
        return scanWeb(source.locator, this.deps.fetchText ?? defaultFetchText);
      case "miaoda":
        return this.scanMiaoda();
      case "feishu_bitable":
      case "feishu_doc":
        return scanFeishu(source.kind, source.locator, this.feishuClient());
    }
  }

  /** A 妙搭 app sits behind a Feishu login, so there is never a skeleton to read. */
  private scanMiaoda(): ScanResult {
    return { nodes: [], stats: {}, meta: { kind: "miaoda" }, error: MIAODA_UNREADABLE };
  }

  private defaultName(kind: SourceKind, locator: string): string {
    if (kind === "web" || kind === "miaoda") {
      try {
        return new URL(locator).hostname;
      } catch {
        return kind === "miaoda" ? "妙搭应用" : "网页";
      }
    }
    if (kind === "feishu_bitable") return "飞书多维表格";
    if (kind === "feishu_doc") return "飞书文档";
    return basename(locator) || KIND_LABEL[kind];
  }

  // ---- maps and visibility ----------------------------------------------------

  getMap(sourceId: string): WarehouseMap | undefined {
    const cached = this.maps.get(sourceId);
    if (cached) return cached;
    const stored = this.store.get<WarehouseMap>("warehouseMaps", sourceId);
    if (stored) this.maps.set(sourceId, stored);
    return stored;
  }

  private slice(map: WarehouseMap | undefined, q: MapQuery, maxNodes: number): MapSlice {
    if (!map) return { sourceId: "", nodes: [], total: 0, truncated: false };
    let nodes = map.nodes;
    const prefix = (q.path ?? "").trim();
    if (prefix) {
      nodes = nodes.filter((node) => under(node.path, prefix) || node.path === prefix);
      if (q.depth !== undefined) {
        const base = prefix.endsWith("/") ? prefix : `${prefix}/`;
        nodes = nodes.filter((node) => {
          if (node.path === prefix) return true;
          const relative = node.path.startsWith(base) ? node.path.slice(base.length) : node.path;
          const level = relative.split("/").filter(Boolean).length;
          return level <= q.depth!;
        });
      }
    } else if (q.depth !== undefined) {
      nodes = nodes.filter((node) => node.path.split("/").filter(Boolean).length <= q.depth!);
    }
    const needle = (q.q ?? "").trim().toLowerCase();
    if (needle) {
      const parents = new Map(nodes.map((node) => [node.path, node.parent] as const));
      const keep = new Set<string>();
      for (const node of nodes) {
        if (!node.title.toLowerCase().includes(needle) && !node.path.toLowerCase().includes(needle))
          continue;
        keep.add(node.path);
        let parent = node.parent;
        while (parent) {
          keep.add(parent);
          parent = parents.get(parent) ?? "";
        }
      }
      nodes = nodes.filter((node) => keep.has(node.path));
    }
    const total = nodes.length;
    const truncated = Boolean(map.truncated) || total > maxNodes;
    const visible = nodes.slice(0, maxNodes) as HumanMapNode[];
    return { sourceId: map.sourceId, nodes: visible, total, truncated };
  }

  mapForHuman(sourceId: string, q: MapQuery = {}): MapSlice {
    this.getSource(sourceId);
    const slice = this.slice(this.getMap(sourceId), q, 5000);
    return { ...slice, sourceId };
  }

  mapForBot(botId: string, sourceRef: string, q: MapQuery = {}): MapSlice {
    const source = this.resolveSourceRef(sourceRef);
    if (!this.canRead(source, botId)) {
      throw new WarehouseFail(404, "没有这个来源，或者还没授权给你");
    }
    const slice = this.slice(this.getMap(source.id), { ...q, depth: q.depth ?? 2 }, 300);
    return { ...slice, sourceId: source.id };
  }

  visibleSourcesForBot(botId: string): Array<Record<string, unknown>> {
    return this.listSources()
      .filter((source) => this.canRead(source, botId))
      .map((source) => {
        const organize = this.organizeOf(source.id);
        return {
          id: source.id,
          name: source.name,
          kind: source.kind,
          locator: source.locator,
          status: source.status,
          stats: source.stats,
          ...(organize.active?.title ? { title: organize.active.title } : {}),
          ...(organize.active?.tags?.length ? { tags: organize.active.tags } : {}),
          ...(organize.active?.pitch ? { summary: organize.active.pitch } : {}),
          ...guideBriefFields(organize.active?.guide),
          meta: source.kind === "project" ? { startCommand: source.meta.startCommand } : undefined,
          lastScannedAt: source.lastScannedAt,
        };
      });
  }

  resolveSourceRef(ref: string): WarehouseSource {
    const trimmed = ref.trim();
    const byId = this.listSources().find((source) => source.id === trimmed);
    if (byId) return byId;
    const byName = this.listSources().find((source) => source.name === trimmed);
    if (byName) return byName;
    const byTitle = this.listSources().find(
      (source) => this.organizeOf(source.id).active?.title === trimmed,
    );
    if (byTitle) return byTitle;
    throw new WarehouseFail(404, "没有这个来源");
  }

  // ---- opening originals ------------------------------------------------------

  /** The absolute local path for a node ref inside a local-ish source; refuses escaping paths. */
  localPath(source: WarehouseSource, ref: string): string {
    const root = resolve(source.locator);
    if (source.kind === "files") {
      if (!ref) return root;
      const node = this.getMap(source.id)?.nodes.find((entry) => entry.path === ref);
      const abs = typeof node?.meta?.abs === "string" ? node.meta.abs : undefined;
      if (!abs) throw new WarehouseFail(404, "地图里没有这一项");
      return abs;
    }
    if (source.kind !== "local_dir" && source.kind !== "project") {
      throw new WarehouseFail(400, "这个来源没有本地路径");
    }
    if (!ref) return root;
    const abs = resolve(root, ref);
    if (abs !== root && !abs.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) {
      throw new WarehouseFail(400, "这一项不在这个来源里");
    }
    return abs;
  }

  /** Where a human opening a card or a tree row should land. */
  openTarget(sourceId: string, ref = ""): OpenTarget {
    const source = this.getSource(sourceId);
    if (source.kind === "local_dir" || source.kind === "files" || source.kind === "project") {
      const location = this.localPath(source, ref);
      return {
        sourceId: source.id,
        name: source.name,
        kind: source.kind,
        ref,
        location,
        directory: source.kind !== "files" || !ref,
      };
    }
    if (
      (source.kind === "web" ||
        source.kind === "miaoda" ||
        source.kind === "feishu_bitable" ||
        source.kind === "feishu_doc") &&
      ref
    ) {
      const node = this.getMap(source.id)?.nodes.find((entry) => entry.path === ref);
      const url = typeof node?.meta?.url === "string" ? node.meta.url : undefined;
      if (url) {
        return {
          sourceId: source.id,
          name: source.name,
          kind: source.kind,
          ref,
          location: url,
          directory: false,
        };
      }
    }
    return {
      sourceId: source.id,
      name: source.name,
      kind: source.kind,
      ref,
      location: source.locator,
      directory: false,
    };
  }

  /** Where a Bot may open: an authorized source, and any node inside it. */
  openForBot(
    botId: string,
    sourceRef: string,
    ref: string,
  ): OpenTarget & { node?: Record<string, unknown> } {
    const source = this.resolveSourceRef(sourceRef);
    if (!this.canRead(source, botId)) {
      throw new WarehouseFail(404, "没有这个来源，或者还没授权给你");
    }
    const path = ref.trim();
    if (
      source.kind === "web" ||
      source.kind === "miaoda" ||
      source.kind === "feishu_bitable" ||
      source.kind === "feishu_doc"
    ) {
      const target = this.openTarget(source.id, path);
      if (target.location === source.locator) {
        const linkNode = this.getMap(source.id)?.nodes.find((node) => node.path === path);
        const url = typeof linkNode?.meta?.url === "string" ? linkNode.meta.url : undefined;
        if (url) {
          return {
            sourceId: source.id,
            name: source.name,
            kind: source.kind,
            ref: path,
            location: url,
            directory: false,
          };
        }
      }
      return target;
    }
    const location = this.localPath(source, path);
    const node = path
      ? this.getMap(source.id)?.nodes.find((entry) => entry.path === path)
      : undefined;
    return {
      sourceId: source.id,
      name: source.name,
      kind: source.kind,
      ref: path,
      location,
      directory: path ? node?.kind !== "file" : true,
    };
  }

  // ---- project roots ----------------------------------------------------------

  listRoots(): WarehouseRoot[] {
    return this.store
      .list<WarehouseRoot>("warehouseRoots", -1)
      .sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  }

  /**
   * Peek at a folder before it is added, so the dialog can suggest whether it looks like a
   * code project. Read-only: nothing is registered or stored.
   */
  async inspectFolder(path: string): Promise<{ project: boolean; markers: string[] }> {
    const raw = (path ?? "").trim();
    if (!raw || !isAbsolute(raw)) throw new WarehouseFail(400, "需要一个绝对路径");
    const target = resolve(raw);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(target);
    } catch {
      throw new WarehouseFail(400, "这个文件夹不存在");
    }
    if (!info.isDirectory()) throw new WarehouseFail(400, "这不是一个文件夹");
    const markers = await projectMarkers(target);
    return { project: markers.length > 0, markers };
  }

  async addRoot(path: string): Promise<WarehouseRoot> {
    const raw = (path ?? "").trim();
    if (!raw || !isAbsolute(raw)) throw new WarehouseFail(400, "需要一个目录的绝对路径");
    const rootPath = resolve(raw);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(rootPath);
    } catch {
      throw new WarehouseFail(400, "这个目录不存在");
    }
    if (!info.isDirectory()) throw new WarehouseFail(400, "这不是一个目录");
    const existing = this.listRoots().find((root) => root.path === rootPath);
    if (existing) return existing;
    const root: WarehouseRoot = {
      id: `root_${randomUUID()}`,
      path: rootPath,
      addedAt: isoAt(this.now()),
    };
    this.store.put("warehouseRoots", root);
    return root;
  }

  removeRoot(id: string): void {
    if (!this.store.get<WarehouseRoot>("warehouseRoots", id)) {
      throw new WarehouseFail(404, "找不到这个根目录");
    }
    this.store.remove("warehouseRoots", id);
  }

  /** Find project candidates one level under a code root; already-registered projects are left out. */
  async scanRoot(input: { rootId?: string; path?: string }): Promise<RootCandidate[]> {
    let root: WarehouseRoot | undefined;
    if (input.rootId) {
      root = this.listRoots().find((entry) => entry.id === input.rootId);
      if (!root) throw new WarehouseFail(404, "找不到这个根目录");
    } else {
      const raw = (input.path ?? "").trim();
      if (!raw || !isAbsolute(raw)) throw new WarehouseFail(400, "需要一个目录的绝对路径");
      const rootPath = resolve(raw);
      try {
        if (!(await stat(rootPath)).isDirectory()) throw new Error("not dir");
      } catch {
        throw new WarehouseFail(400, "这个目录不存在");
      }
      root = (await this.addRoot(rootPath)) ?? undefined;
    }
    if (!root) throw new WarehouseFail(400, "这个目录不可用");

    const entries = await readdir(root.path, { withFileTypes: true }).catch(() => []);
    const registered = new Set(
      this.listSources()
        .filter((source) => source.kind === "project")
        .map((source) => resolve(source.locator)),
    );
    const candidates: RootCandidate[] = [];
    const consider = async (dir: string, name: string) => {
      if (candidates.length >= 50) return;
      if (registered.has(resolve(dir))) return;
      const markers = await projectMarkers(dir);
      if (!markers.length) return;
      const candidate: RootCandidate = { path: dir, name, markers };
      try {
        const scanned = await scanProject(dir);
        const meta = scanned.meta ?? {};
        candidate.branch = typeof meta.branch === "string" ? meta.branch : undefined;
        candidate.dirtyCount = typeof meta.dirtyCount === "number" ? meta.dirtyCount : undefined;
        candidate.startCommand =
          typeof meta.startCommand === "string" && meta.startCommand
            ? meta.startCommand
            : undefined;
      } catch {
        // A candidate that cannot be read is still listed; its card reports the problem later.
      }
      candidates.push(candidate);
    };
    // The picked directory may itself be the project (e.g. a folder with .git at its root).
    await consider(root.path, basename(root.path) || root.path);
    for (const entry of entries) {
      if (candidates.length >= 50) break;
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      await consider(join(root.path, entry.name), entry.name);
    }
    const updated: WarehouseRoot = { ...root, lastScanAt: isoAt(this.now()) };
    this.store.put("warehouseRoots", updated);
    return candidates.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }

  // ---- reading Feishu content -------------------------------------------------

  /** Bot read: same visibility rule as map/open (source.botIds plus the super admin bypass). */
  async readForBot(
    botId: string,
    sourceRef: string,
    ref = "",
    options: ReadOptions = {},
  ): Promise<ReadResult> {
    const source = this.resolveSourceRef(sourceRef);
    if (!this.canRead(source, botId)) {
      throw new WarehouseFail(404, "没有这个来源，或者还没授权给你");
    }
    return this.readSource(source, ref, options);
  }

  /** Curator read: the curator may read every source even when not granted it. */
  async readForCurator(
    sourceRef: string,
    ref = "",
    options: ReadOptions = {},
  ): Promise<ReadResult> {
    const source = this.resolveSourceRef(sourceRef);
    return this.readSource(source, ref, options);
  }

  private async readSource(
    source: WarehouseSource,
    ref: string,
    options: ReadOptions,
  ): Promise<ReadResult> {
    if (source.kind !== "feishu_bitable" && source.kind !== "feishu_doc") {
      throw new WarehouseFail(
        400,
        "这个来源不是飞书来源，用 warehouse_open 拿到原件位置再读",
        "not_feishu",
      );
    }
    const target = feishuTarget(source.locator);
    if (!target) throw new WarehouseFail(400, "这个飞书链接认不出来");
    const client = this.readFeishuClient();
    let kind: "feishu_bitable" | "feishu_doc";
    let token: string;
    if (target.type === "wiki") {
      const node = await client.resolveWiki(target.token);
      kind = node.type === "bitable" ? "feishu_bitable" : "feishu_doc";
      token = node.token;
    } else if (target.type === "base") {
      kind = "feishu_bitable";
      token = target.token;
    } else {
      kind = "feishu_doc";
      token = target.token;
    }
    const readAs = await client.identity();
    return kind === "feishu_bitable"
      ? this.readBitable(client, source, token, ref.trim(), options, readAs)
      : this.readDoc(client, source, token, ref.trim(), options, readAs);
  }

  private async readBitable(
    client: FeishuClient,
    source: WarehouseSource,
    appToken: string,
    ref: string,
    options: ReadOptions,
    readAs: FeishuReadIdentity,
  ): Promise<FeishuBitableRead> {
    const map = this.getMap(source.id);
    if (!map || !map.nodes.length) {
      throw new WarehouseFail(409, "地图还没建好，先刷新一下这个来源");
    }
    const tables = map.nodes.filter((node) => node.kind === "table");
    let node: MapNode | undefined;
    if (ref) {
      node = map.nodes.find((entry) => entry.path === ref);
    } else if (tables.length === 1) {
      node = tables[0];
    } else {
      const names = tables
        .slice(0, 12)
        .map((table) => table.path)
        .join("、");
      throw new WarehouseFail(400, `要看哪张表？ref 填地图里的表名${names ? `（${names}）` : ""}`);
    }
    if (!node) throw new WarehouseFail(404, "地图里没有这一项；先用 warehouse_map 看有哪些表");
    let defaultFields: string[] | undefined;
    if (node.kind === "field") {
      defaultFields = [node.title];
      const parentPath = node.parent;
      node = map.nodes.find((entry) => entry.path === parentPath && entry.kind === "table");
    }
    if (!node || node.kind !== "table") {
      throw new WarehouseFail(404, "地图里没有这一项；先用 warehouse_map 看有哪些表");
    }
    const tableNode = node;
    let tableId = typeof tableNode.meta?.table_id === "string" ? tableNode.meta.table_id : "";
    let knownFields = map.nodes
      .filter((entry) => entry.parent === tableNode.path && entry.kind === "field")
      .map((entry) => entry.title);
    if (!tableId) {
      const listed = await client.listTables(appToken);
      const matched = listed.find((table) => table.name === tableNode.title);
      if (!matched) throw new WarehouseFail(404, "地图和飞书里的表对不上了，先刷新一下这个来源");
      tableId = matched.id;
    }
    if (!knownFields.length) knownFields = await client.listFields(appToken, tableId);

    const requested = (options.fields ?? defaultFields)
      ?.map((field) => field.trim())
      .filter(Boolean);
    let selectedFields = knownFields;
    const notes: string[] = [];
    if (requested?.length) {
      const unknown = requested.filter((field) => !knownFields.includes(field));
      const matched = [...new Set(requested)].filter((field) => knownFields.includes(field));
      if (!matched.length) {
        throw new WarehouseFail(
          400,
          `表里没有这些字段：${unknown.join("、")}${
            knownFields.length ? `（现有字段：${knownFields.join("、")}）` : ""
          }`,
        );
      }
      selectedFields = matched;
      if (unknown.length) notes.push(`表里没有这些字段，已忽略：${unknown.join("、")}`);
    }

    const limitRaw =
      typeof options.limit === "number" && Number.isFinite(options.limit)
        ? Math.floor(options.limit)
        : 50;
    const limit = Math.min(200, Math.max(1, limitRaw));
    const cursor = options.cursor?.trim() || undefined;
    const page = await client.listRecords(appToken, tableId, {
      limit,
      ...(cursor ? { pageToken: cursor } : {}),
    });
    const records = page.records.map((record) => {
      if (!selectedFields.length) {
        return { recordId: record.recordId, fields: record.fields };
      }
      const fields: Record<string, unknown> = {};
      for (const field of selectedFields) {
        if (Object.hasOwn(record.fields, field)) fields[field] = record.fields[field];
      }
      return { recordId: record.recordId, fields };
    });
    const hasMore = page.hasMore && Boolean(page.pageToken);
    if (hasMore) notes.push("还有更多记录，把 nextCursor 作为 cursor 再读下一页");
    else if (page.total > records.length) {
      notes.push(`这次返回了 ${records.length} 条，表里共有 ${page.total} 条`);
    }
    return {
      sourceId: source.id,
      name: source.name,
      kind: "feishu_bitable",
      readAs,
      table: tableNode.path,
      fields: knownFields,
      selectedFields,
      records,
      total: page.total,
      ...(hasMore ? { nextCursor: page.pageToken! } : {}),
      ...(notes.length ? { note: notes.join("；") } : {}),
    };
  }

  private async readDoc(
    client: FeishuClient,
    source: WarehouseSource,
    docToken: string,
    ref: string,
    options: ReadOptions,
    readAs: FeishuReadIdentity,
  ): Promise<FeishuDocRead> {
    const map = this.getMap(source.id);
    const notes: string[] = [];
    let sectionTitle: string | undefined;
    if (ref) {
      const node = map?.nodes.find((entry) => entry.path === ref || entry.title === ref);
      if (!node) throw new WarehouseFail(404, "地图里没有这一项；先用 warehouse_map 看有哪些标题");
      if (node.kind === "page" || node.kind === "file") sectionTitle = node.title;
    }
    const content = await client.docContent(docToken);
    const full = content.text ?? "";
    let baseStart = 0;
    let baseEnd = full.length;
    if (sectionTitle) {
      const first = full.indexOf(sectionTitle);
      if (first >= 0) {
        baseStart = first;
        const headings = (map?.nodes ?? [])
          .filter((entry) => entry.kind === "page")
          .map((entry) => entry.title);
        const currentIndex = headings.indexOf(sectionTitle);
        const later = currentIndex >= 0 ? headings.slice(currentIndex + 1) : headings;
        for (const heading of later) {
          if (heading === sectionTitle) continue;
          const at = full.indexOf(heading, first + sectionTitle.length);
          if (at >= 0 && at < baseEnd) {
            baseEnd = at;
            break;
          }
        }
      } else {
        notes.push("地图里的这段标题在正文里没找到，返回了整篇内容");
      }
    }
    const offset =
      options.cursor !== undefined && options.cursor !== "" ? Number(options.cursor) : 0;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new WarehouseFail(400, "cursor 不对，请传上次返回的 nextCursor");
    }
    const region = full.slice(baseStart, baseEnd);
    if (offset > region.length) {
      throw new WarehouseFail(400, "cursor 超出了正文范围");
    }
    const DOC_CHUNK = 15_000;
    let end = Math.min(region.length, offset + DOC_CHUNK);
    if (end < region.length) {
      const newline = region.lastIndexOf("\n", end);
      if (newline > offset + Math.floor(DOC_CHUNK * 0.6)) end = newline + 1;
    }
    const text = region.slice(offset, end);
    if (end < region.length) notes.push("后面还有内容，把 nextCursor 作为 cursor 继续读");
    return {
      sourceId: source.id,
      name: source.name,
      kind: "feishu_doc",
      readAs,
      title: content.title,
      text,
      ...(end < region.length ? { nextCursor: String(end) } : {}),
      ...(notes.length ? { note: notes.join("；") } : {}),
    };
  }

  // ---- feishu credentials -----------------------------------------------------

  private fetchImpl(): typeof fetch {
    return this.deps.fetch ?? fetch;
  }

  /** Feishu apps a Bot connected through Bot settings → 渠道 (secrets included; server-side only). */
  private connectedFeishuApps() {
    const config = this.deps.readKernelConfig?.() ?? {};
    const bots = this.store
      .list<{ id: string; name: string; agentId?: string; removedAt?: number }>("bots", -1)
      .filter((bot) => !bot.removedAt);
    return connectedFeishuApps(config, bots);
  }

  private feishuCredentials(): { appId: string; appSecret: string } | undefined {
    const stored = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
    if (!stored) return undefined;
    if (stored.feishuBotId) {
      const app = this.connectedFeishuApps().find((entry) => entry.botId === stored.feishuBotId);
      return app ? { appId: app.appId, appSecret: app.appSecret } : undefined;
    }
    if (stored.feishuAppId && stored.feishuAppSecret) {
      return { appId: stored.feishuAppId, appSecret: stored.feishuAppSecret };
    }
    return undefined;
  }

  feishuConfigured(): boolean {
    return Boolean(this.feishuCredentials());
  }

  private putSettings(next: StoredWarehouseSettings): void {
    this.store.put("settings", { ...next, id: "warehouse" });
  }

  /** Legacy records without a chosen identity keep their old behaviour: user when connected. */
  private feishuIdentityMode(stored = this.warehouseSettings()): "user" | "app" {
    if (stored.feishuIdentity === "app" || stored.feishuIdentity === "user") {
      return stored.feishuIdentity;
    }
    return stored.feishuUserToken ? "user" : "app";
  }

  feishuUserStatus(): FeishuUserStatus {
    const user = this.warehouseSettings().feishuUserToken;
    if (!user) return { connected: false, status: "none" };
    const expired =
      user.status !== "ok" ||
      (user.refreshExpiresAt !== undefined && user.refreshExpiresAt <= this.now());
    return {
      connected: true,
      ...(user.name ? { name: user.name } : {}),
      status: expired ? "expired" : "ok",
      expiresAt: isoAt(user.expiresAt),
    };
  }

  private hasFeishuUser(): boolean {
    return this.feishuUserStatus().status === "ok";
  }

  /** What the add-source dialog needs: whether Feishu works, and which apps it can borrow. */
  feishuIntegration(): FeishuIntegration {
    const stored = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
    const connected = this.connectedFeishuApps().map(({ botId, botName, appId }) => ({
      botId,
      botName,
      appId,
    }));
    const user = this.feishuUserStatus();
    const canAuthorize = this.feishuConfigured();
    const identity = this.feishuIdentityMode(stored ?? { id: "warehouse" });
    if (stored?.feishuBotId) {
      const active = connected.some((entry) => entry.botId === stored.feishuBotId);
      const activeApp = active
        ? connected.find((entry) => entry.botId === stored.feishuBotId)
        : undefined;
      return {
        configured: active,
        source: active ? "connected" : "none",
        ...(active && stored.feishuBotId ? { botId: stored.feishuBotId } : {}),
        ...(activeApp?.appId ? { appId: activeApp.appId } : {}),
        connected,
        user,
        canAuthorize,
        identity,
      };
    }
    if (stored?.feishuAppId && stored?.feishuAppSecret) {
      return {
        configured: true,
        source: "manual",
        appId: stored.feishuAppId,
        connected,
        user,
        canAuthorize,
        identity,
      };
    }
    return { configured: false, source: "none", connected, user, canAuthorize, identity };
  }

  /** Borrow the Feishu app of a Bot already connected through Bot settings → 渠道. */
  useFeishuBot(botId: string): void {
    const id = botId.trim();
    if (!id) throw new WarehouseFail(400, "选择一个已连接飞书的 Bot");
    const app = this.connectedFeishuApps().find((entry) => entry.botId === id);
    if (!app) throw new WarehouseFail(400, "这个 Bot 还没有连接飞书");
    const current = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
    const record: StoredWarehouseSettings = {
      ...current,
      id: "warehouse",
      feishuBotId: id,
      feishuIdentity: "app",
    };
    delete record.feishuAppId;
    delete record.feishuAppSecret;
    this.store.put("settings", record);
  }

  saveFeishuCredentials(credentials: { appId?: string; appSecret?: string }): void {
    const appId = (credentials.appId ?? "").trim();
    const appSecret = (credentials.appSecret ?? "").trim();
    if (!appId || !appSecret) throw new WarehouseFail(400, "App ID 和 App Secret 都要填");
    const current = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
    const record: StoredWarehouseSettings = {
      ...current,
      id: "warehouse",
      feishuAppId: appId,
      feishuAppSecret: appSecret,
      feishuIdentity: "app",
    };
    delete record.feishuBotId;
    this.store.put("settings", record);
  }

  /** Which Bot curates the warehouse (settings only; Bot existence is checked by the caller). */
  warehouseSettings(): StoredWarehouseSettings {
    return this.store.get<StoredWarehouseSettings>("settings", "warehouse") ?? { id: "warehouse" };
  }

  saveWarehouseSettings(patch: {
    curatorBotId?: string | null;
    autoScanOnAdd?: boolean;
  }): StoredWarehouseSettings {
    const current = this.warehouseSettings();
    const next: StoredWarehouseSettings = { ...current, id: "warehouse" };
    if (patch.curatorBotId === null) delete next.curatorBotId;
    else if (typeof patch.curatorBotId === "string") next.curatorBotId = patch.curatorBotId;
    if (typeof patch.autoScanOnAdd === "boolean") next.autoScanOnAdd = patch.autoScanOnAdd;
    this.store.put("settings", next);
    return next;
  }

  // ---- feishu user OAuth ------------------------------------------------------

  /** Start a one-shot OAuth flow; returns the Feishu authorize URL for the system browser. */
  async startFeishuOAuth(): Promise<{ authorizeUrl: string }> {
    const credentials = this.feishuCredentials();
    if (!credentials) {
      const stored = this.warehouseSettings();
      throw new WarehouseFail(
        400,
        stored.feishuBotId
          ? "之前选的飞书应用已经断开连接，请先重新连接飞书渠道，或在「高级」里填写 App ID / App Secret"
          : "还没有可用的飞书应用：先在 Bot 设置里连接飞书渠道，或在「高级」里填写 App ID / App Secret",
        "feishu_app_missing",
      );
    }
    const host = this.deps.oauthHost;
    if (!host) {
      throw new WarehouseFail(
        503,
        "当前环境无法启动飞书登录回调，请稍后再试",
        "feishu_oauth_unavailable",
      );
    }
    const state = createOAuthState();
    const pkce = createPkcePair();
    const onCallback = async (query: FeishuOAuthCallback): Promise<FeishuOAuthReply> => {
      const pending = this.oauthPending;
      if (
        !query.state ||
        !pending ||
        query.state !== pending.state ||
        pending.expiresAt <= this.now()
      ) {
        if (pending && pending.expiresAt <= this.now()) this.oauthPending = undefined;
        return {
          ok: false,
          title: "授权链接已失效",
          message: "请回到 LivingBot 重新点一次「连接我的飞书」。",
        };
      }
      if (query.error) {
        this.oauthPending = undefined;
        return query.error === "access_denied"
          ? {
              ok: false,
              title: "没有完成连接",
              message: "你取消了授权；回到 LivingBot 可以重新连接。",
            }
          : {
              ok: false,
              title: "没有完成连接",
              message: "飞书没有同意这次授权，请回到 LivingBot 重试。",
            };
      }
      if (!query.code) {
        this.oauthPending = undefined;
        return {
          ok: false,
          title: "没有完成连接",
          message: "飞书没有返回授权码，请回到 LivingBot 重试。",
        };
      }
      try {
        await this.completeFeishuOAuth({ code: query.code, state: query.state });
      } catch (cause) {
        return {
          ok: false,
          title: "连接没有完成",
          message:
            cause instanceof Error
              ? cause.message
              : "连接我的飞书没有成功，请回到 LivingBot 重试。",
        };
      }
      return {
        ok: true,
        title: "连接成功",
        message: "连接成功，可以关闭此页，回到 LivingBot 继续。",
      };
    };
    let redirectUri: string;
    try {
      ({ redirectUri } = await host.start({ onCallback }));
    } catch (cause) {
      throw new WarehouseFail(
        503,
        cause instanceof Error ? cause.message : "无法启动飞书登录回调",
        "feishu_oauth_unavailable",
      );
    }
    this.oauthPending = {
      state,
      verifier: pkce.verifier,
      redirectUri,
      expiresAt: this.now() + 5 * 60_000,
    };
    return {
      authorizeUrl: buildAuthorizeUrl({
        clientId: credentials.appId,
        redirectUri,
        state,
        codeChallenge: pkce.challenge,
      }),
    };
  }

  /** Exchange the callback code and store the user token (one-time state enforced). */
  async completeFeishuOAuth(input: { code: string; state: string }): Promise<FeishuUserStatus> {
    const pending = this.oauthPending;
    if (!pending || input.state !== pending.state || pending.expiresAt <= this.now()) {
      throw new WarehouseFail(
        400,
        "授权已失效，请回到 LivingBot 重新点一次「连接我的飞书」",
        "feishu_oauth_state",
      );
    }
    this.oauthPending = undefined;
    const credentials = this.feishuCredentials();
    if (!credentials) {
      throw new WarehouseFail(
        400,
        "飞书应用凭证已经不可用，请重新连接飞书渠道后再试",
        "feishu_app_missing",
      );
    }
    let tokens: Awaited<ReturnType<typeof exchangeAuthorizationCode>>;
    try {
      tokens = await exchangeAuthorizationCode(
        { appId: credentials.appId, appSecret: credentials.appSecret },
        { code: input.code, redirectUri: pending.redirectUri, codeVerifier: pending.verifier },
        this.fetchImpl(),
      );
    } catch (cause) {
      throw new WarehouseFail(
        400,
        cause instanceof FeishuOAuthError ? cause.message : "飞书授权没有通过，请重新连接我的飞书",
        "feishu_oauth_failed",
      );
    }
    const info = await fetchFeishuUserInfo(tokens.accessToken, this.fetchImpl());
    const nowMs = this.now();
    const userToken: FeishuUserToken = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: nowMs + tokens.expiresIn * 1000,
      ...(tokens.refreshExpiresIn !== undefined
        ? { refreshExpiresAt: nowMs + tokens.refreshExpiresIn * 1000 }
        : {}),
      ...(tokens.scope ? { scope: tokens.scope } : {}),
      ...(info.name ? { name: info.name } : {}),
      ...(info.openId ? { openId: info.openId } : {}),
      connectedAt: isoAt(nowMs),
      status: "ok",
    };
    const current = this.warehouseSettings();
    this.putSettings({ ...current, feishuUserToken: userToken, feishuIdentity: "user" });
    this.feishuRefresh = undefined;
    const rescan = this.rescanFeishuSourcesAfterConnect().catch(() => undefined);
    this.rescanAfterConnect = rescan;
    void rescan;
    return this.feishuUserStatus();
  }

  /** Disconnect the Feishu user; sources go back to "未连接" until connected again. */
  disconnectFeishuOAuth(): void {
    const current = this.warehouseSettings();
    const next: StoredWarehouseSettings = { ...current, feishuIdentity: "user" };
    delete next.feishuUserToken;
    this.putSettings(next);
    this.oauthPending = undefined;
    this.feishuRefresh = undefined;
    this.deps.oauthHost?.stop();
  }

  /** Re-scan Feishu sources that failed while no usable identity was connected. */
  async rescanFeishuSourcesAfterConnect(): Promise<void> {
    const targets = this.listSources().filter(
      (source) =>
        (source.kind === "feishu_bitable" || source.kind === "feishu_doc") &&
        (source.status === "partial" || source.status === "missing"),
    );
    await Promise.all(targets.map((source) => this.refresh(source.id).catch(() => undefined)));
  }

  /** Await the background rescan kicked off after a successful OAuth connection. */
  async waitForFeishuRescan(): Promise<void> {
    await this.rescanAfterConnect;
  }

  private markFeishuUserExpired(): void {
    const current = this.warehouseSettings();
    const user = current.feishuUserToken;
    if (!user || user.status === "expired") return;
    this.putSettings({ ...current, feishuUserToken: { ...user, status: "expired" } });
  }

  /** Default identity is the connected user; app credentials are only used when chosen explicitly. */
  private async feishuUserAccess(forceRefresh = false): Promise<FeishuAccess> {
    const stored = this.warehouseSettings();
    const user = stored.feishuUserToken;
    if (!user) {
      throw new WarehouseFail(409, "还没有连接飞书，去资料仓库连接后再试", "feishu_not_connected");
    }
    if (user.status !== "ok") {
      throw new WarehouseFail(401, "飞书登录已过期，请到资料仓库重新连接", "feishu_token_expired");
    }
    const nowMs = this.now();
    if (
      user.refreshExpiresAt !== undefined &&
      user.refreshExpiresAt <= nowMs &&
      user.expiresAt <= nowMs
    ) {
      this.markFeishuUserExpired();
      throw new WarehouseFail(401, "飞书登录已过期，请到资料仓库重新连接", "feishu_token_expired");
    }
    if (!forceRefresh && user.expiresAt - nowMs > 5 * 60_000) {
      return {
        accessToken: user.accessToken,
        via: "user",
        ...(user.name ? { name: user.name } : {}),
      };
    }
    if (this.feishuRefresh) return this.feishuRefresh;
    const refresh = this.refreshFeishuUserAccess(user).finally(() => {
      this.feishuRefresh = undefined;
    });
    this.feishuRefresh = refresh;
    return refresh;
  }

  private async refreshFeishuUserAccess(user: FeishuUserToken): Promise<FeishuAccess> {
    const credentials = this.feishuCredentials();
    if (!credentials) {
      this.markFeishuUserExpired();
      throw new WarehouseFail(401, "飞书登录已过期，请到资料仓库重新连接", "feishu_token_expired");
    }
    try {
      const tokens = await refreshFeishuUserToken(
        { appId: credentials.appId, appSecret: credentials.appSecret },
        user.refreshToken,
        this.fetchImpl(),
      );
      const nowMs = this.now();
      const next: FeishuUserToken = {
        ...user,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken || user.refreshToken,
        expiresAt: nowMs + tokens.expiresIn * 1000,
        ...(tokens.refreshExpiresIn !== undefined
          ? { refreshExpiresAt: nowMs + tokens.refreshExpiresIn * 1000 }
          : {}),
        ...(tokens.scope ? { scope: tokens.scope } : {}),
        status: "ok",
      };
      const current = this.warehouseSettings();
      const latest = current.feishuUserToken;
      // The user reconnected while this refresh was in flight; keep the newer connection.
      if (
        latest &&
        latest.refreshToken !== user.refreshToken &&
        latest.accessToken !== user.accessToken
      ) {
        if (latest.status === "ok") {
          return {
            accessToken: latest.accessToken,
            via: "user",
            ...(latest.name ? { name: latest.name } : {}),
          };
        }
      }
      this.putSettings({ ...current, feishuUserToken: next });
      return {
        accessToken: next.accessToken,
        via: "user",
        ...(next.name ? { name: next.name } : {}),
      };
    } catch {
      this.markFeishuUserExpired();
      throw new WarehouseFail(401, "飞书登录已过期，请到资料仓库重新连接", "feishu_token_expired");
    }
  }

  /** Turns a scanner failure into a product-level WarehouseFail with a machine code. */
  private feishuFailure(cause: unknown): unknown {
    if (cause instanceof WarehouseFail) return cause;
    if (!(cause instanceof FeishuApiError)) return cause;
    const stored = this.warehouseSettings();
    const mode = this.feishuIdentityMode(stored);
    if (cause.kind === "permission") {
      if (mode === "user") {
        const name = stored.feishuUserToken?.name;
        return new WarehouseFail(
          403,
          `你的飞书账号${name ? `（${name}）` : ""}看不到这份资料`,
          "feishu_no_permission",
        );
      }
      return new WarehouseFail(403, "飞书应用没有这个文档的权限", "feishu_no_permission");
    }
    if (cause.kind === "auth") {
      if (mode === "user") {
        return new WarehouseFail(
          401,
          "飞书登录已过期，请到资料仓库重新连接",
          "feishu_token_expired",
        );
      }
      return new WarehouseFail(400, cause.message, "feishu_app_invalid");
    }
    if (cause.kind === "not_found") {
      return new WarehouseFail(
        404,
        "飞书里找不到这份资料，可能已被删除或你的账号看不到",
        "feishu_not_found",
      );
    }
    return new WarehouseFail(503, cause.message, "feishu_unavailable");
  }

  private wrapFeishuClient(client: FeishuClient): FeishuClient {
    const fail = (cause: unknown): never => {
      const mapped = this.feishuFailure(cause);
      throw mapped instanceof Error ? mapped : cause;
    };
    const guard =
      <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        try {
          return await run(...args);
        } catch (cause) {
          return fail(cause);
        }
      };
    return {
      bitable: guard((appToken: string) => client.bitable(appToken)),
      doc: guard((docToken: string) => client.doc(docToken)),
      resolveWiki: guard((nodeToken: string) => client.resolveWiki(nodeToken)),
      listTables: guard((appToken: string) => client.listTables(appToken)),
      listFields: guard((appToken: string, tableId: string) =>
        client.listFields(appToken, tableId),
      ),
      listRecords: guard((appToken: string, tableId: string, options) =>
        client.listRecords(appToken, tableId, options),
      ),
      docContent: guard((docToken: string) => client.docContent(docToken)),
      identity: guard(() => client.identity()),
    };
  }

  private feishuClient(): FeishuClient {
    const stored = this.warehouseSettings();
    const fetchImpl = this.fetchImpl();
    if (this.feishuIdentityMode(stored) === "app") {
      const credentials = this.feishuCredentials();
      if (!credentials) {
        if (stored.feishuBotId) {
          throw new WarehouseFail(400, "之前选的飞书应用已经断开连接，请重新选择或手动配置");
        }
        throw new WarehouseFail(400, "还没有配置飞书应用凭证");
      }
      return this.wrapFeishuClient(createFeishuClient(credentials, fetchImpl));
    }
    const auth: FeishuAuth = {
      accessToken: (forceRefresh) => this.feishuUserAccess(Boolean(forceRefresh)),
    };
    return this.wrapFeishuClient(createFeishuClient(auth, fetchImpl));
  }

  private readFeishuClient(): FeishuClient {
    const stored = this.warehouseSettings();
    const mode = this.feishuIdentityMode(stored);
    if (mode === "app" && !this.feishuCredentials()) {
      throw new WarehouseFail(409, "还没有连接飞书，去资料仓库连接后再试", "feishu_not_connected");
    }
    if (mode === "user" && !stored.feishuUserToken) {
      throw new WarehouseFail(409, "还没有连接飞书，去资料仓库连接后再试", "feishu_not_connected");
    }
    return this.feishuClient();
  }

  /** Resolve symlinks for an existing path; used to compare project folders reliably. */
  static async realPath(path: string): Promise<string> {
    return realpath(path).catch(() => resolve(path));
  }
}

async function readExcerpt(
  path: string,
  limit: number,
): Promise<{ text: string; truncated: boolean } | undefined> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch {
    return undefined;
  }
  try {
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(buffer, 0, limit + 1, 0);
    if (!bytesRead) return undefined;
    const truncated = bytesRead > limit;
    const slice = buffer.subarray(0, Math.min(bytesRead, limit));
    if (slice.includes(0)) return undefined;
    const text = slice.toString("utf8").trim();
    if (!text) return undefined;
    return { text, truncated };
  } finally {
    await handle.close();
  }
}
