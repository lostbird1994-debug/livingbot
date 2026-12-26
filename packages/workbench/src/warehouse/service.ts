import { createHash, randomUUID } from "node:crypto";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { WorkbenchStore } from "../store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../system-policy.ts";
import { connectedFeishuApps, type FeishuBotApp } from "./feishu-accounts.ts";
import { classifyLink, isMiaodaLink, MIAODA_UNREADABLE } from "./links.ts";
import { createFeishuClient, type FeishuClient, scanFeishu } from "./scanners/feishu.ts";
import { scanFiles, scanFolder } from "./scanners/local.ts";
import { projectMarkers, scanProject } from "./scanners/project.ts";
import { defaultFetchText, type FetchText, scanWeb } from "./scanners/web.ts";
import type {
  HumanMapNode,
  MapNode,
  MapQuery,
  MapSlice,
  OpenTarget,
  OrganizeDraft,
  OrganizeHighlight,
  RootCandidate,
  ScanResult,
  SourceKind,
  SourceSample,
  SourceStatus,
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
};

type StoredWarehouseSettings = {
  id: "warehouse";
  feishuAppId?: string;
  feishuAppSecret?: string;
  /** Bot whose connected Feishu app the warehouse borrows (cleared when manual credentials are saved). */
  feishuBotId?: string;
  curatorBotId?: string;
  /** Whether a newly added source starts building its directory right away (default true). */
  autoScanOnAdd?: boolean;
};

export type FeishuIntegration = {
  configured: boolean;
  source: "connected" | "manual" | "none";
  /** The connected Bot currently borrowed, when `source` is "connected". */
  botId?: string;
  /** Feishu apps already connected to a Bot; secrets stay on the server. */
  connected: FeishuBotApp[];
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

/**
 * The one door into stored sources and their maps. Every visibility decision for a Bot is
 * made here from the source's `botIds` only: a granted Bot sees the whole source.
 */
export class WarehouseService {
  private readonly store: WorkbenchStore;
  private readonly deps: WarehouseDeps;
  private readonly refreshing = new Map<string, Promise<WarehouseSource>>();
  private readonly maps = new Map<string, WarehouseMap>();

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

    if ((kind === "feishu_bitable" || kind === "feishu_doc") && !this.feishuConfigured()) {
      const stored = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
      throw new WarehouseFail(
        400,
        stored?.feishuBotId
          ? "之前选的飞书应用已经断开连接，请重新选择或手动配置"
          : "还没有配置飞书应用凭证",
      );
    }

    const duplicate = this.listSources().find((source) =>
      kind === "files"
        ? source.kind === "files" && samePaths(source.paths, paths)
        : source.kind === kind && source.locator === locator,
    );
    if (duplicate) throw new WarehouseFail(409, `「${duplicate.name}」已经收过了`);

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
  ): WarehouseOrganize {
    const source = this.resolveSourceRef(sourceRef);
    const map = this.getMap(source.id);
    if (!map) throw new WarehouseFail(409, "地图还没建好，稍后再试");
    const title = cleanTitle(input.title, source.name);
    const tags = cleanTags(input.tags);
    const paths = new Set(map.nodes.map((node) => node.path));
    const fold = (value: string) => value.replace(/\/+$/, "");
    const resolvePath = (raw: string): string | undefined => {
      const trimmed = raw.trim();
      if (!trimmed) return undefined;
      if (paths.has(trimmed)) return trimmed;
      if (paths.has(`${fold(trimmed)}/`)) return `${fold(trimmed)}/`;
      const match = map.nodes.find((node) => fold(node.path) === fold(trimmed));
      return match?.path;
    };

    const pitch = typeof input.pitch === "string" ? input.pitch.trim() : "";
    if (!pitch) throw new WarehouseFail(400, "pitch（一句话定位）不能为空");
    if (pitch.length > 200) throw new WarehouseFail(400, "pitch 太长了，控制在 40 字以内");
    const guide = typeof input.guide === "string" ? input.guide.trim() : "";
    if (!guide) throw new WarehouseFail(400, "guide（说明书）不能为空");
    if (guide.length > 20_000) throw new WarehouseFail(400, "guide 太长了");

    const highlights: OrganizeHighlight[] = [];
    if (Array.isArray(input.highlights)) {
      for (const entry of input.highlights) {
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
    }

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

    const current = this.organizeOf(source.id);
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
    } = {},
  ): WarehouseOrganize {
    const source = this.getSource(sourceId);
    const current = this.organizeOf(sourceId);
    const base = current.proposal ?? current.active;
    if (!base) throw new WarehouseFail(404, "还没有可确认的整理结果");
    const title = patch.title === undefined ? (base.title ?? source.name) : cleanTitle(patch.title, source.name);
    const tags = patch.tags === undefined ? (base.tags ?? []) : cleanTags(patch.tags);
    const pitch = typeof patch.pitch === "string" ? patch.pitch.trim() : base.pitch;
    if (!pitch) throw new WarehouseFail(400, "一句话定位不能是空的");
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
      activeFingerprint: fingerprint,
      proposal: undefined,
      feedback: undefined,
      error: undefined,
    });
  }

  /** Human edits the title, tags, one-liner or the guide directly; no curator round trip needed. */
  editOrganize(
    sourceId: string,
    patch: { title?: string; tags?: string[]; pitch?: string; guide?: string },
  ): WarehouseOrganize {
    const source = this.getSource(sourceId);
    const current = this.organizeOf(sourceId);
    const target = current.proposal && !current.active ? current.proposal : current.active;
    if (!target) throw new WarehouseFail(404, "还没有整理结果可以修改");
    const pitch = patch.pitch === undefined ? target.pitch : patch.pitch.trim();
    if (!pitch) throw new WarehouseFail(400, "一句话定位不能是空的");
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
    if (current.proposal && !current.active) {
      return this.saveOrganize({ ...current, proposal: edited });
    }
    return this.saveOrganize({ ...current, active: edited });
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
      };
    });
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
      } else if (
        source.kind === "web" ||
        source.kind === "feishu_bitable" ||
        source.kind === "feishu_doc"
      ) {
        result.note = "网页/飞书来源只能看地图节点；需要原文时用 warehouse_open 拿链接。";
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
    const updated: WarehouseSource = {
      ...source,
      name,
      kind,
      status,
      missed: result.missed ?? 0,
      stats: result.stats ?? {},
      meta: { ...source.meta, ...(result.meta ?? {}) },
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
    let reason: "new" | "changed" | undefined;
    if (!organize.active && !organize.proposal) {
      if (organize.status === "idle" || organize.status === "failed") {
        reason = "new";
      } else if (organize.status === "organizing" && organize.fingerprint !== fingerprint) {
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

  // ---- feishu credentials -----------------------------------------------------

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

  /** What the add-source dialog needs: whether Feishu works, and which apps it can borrow. */
  feishuIntegration(): FeishuIntegration {
    const stored = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
    const connected = this.connectedFeishuApps().map(({ botId, botName, appId }) => ({
      botId,
      botName,
      appId,
    }));
    if (stored?.feishuBotId) {
      const active = connected.some((entry) => entry.botId === stored.feishuBotId);
      return active
        ? { configured: true, source: "connected", botId: stored.feishuBotId, connected }
        : { configured: false, source: "none", connected };
    }
    if (stored?.feishuAppId && stored?.feishuAppSecret) {
      return { configured: true, source: "manual", connected };
    }
    return { configured: false, source: "none", connected };
  }

  /** Borrow the Feishu app of a Bot already connected through Bot settings → 渠道. */
  useFeishuBot(botId: string): void {
    const id = botId.trim();
    if (!id) throw new WarehouseFail(400, "选择一个已连接飞书的 Bot");
    const app = this.connectedFeishuApps().find((entry) => entry.botId === id);
    if (!app) throw new WarehouseFail(400, "这个 Bot 还没有连接飞书");
    const current = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
    const record: StoredWarehouseSettings = { ...current, id: "warehouse", feishuBotId: id };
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

  private feishuClient(): FeishuClient {
    const credentials = this.feishuCredentials();
    if (!credentials) {
      const stored = this.store.get<StoredWarehouseSettings>("settings", "warehouse");
      if (stored?.feishuBotId) {
        throw new WarehouseFail(400, "之前选的飞书应用已经断开连接，请重新选择或手动配置");
      }
      throw new WarehouseFail(400, "还没有配置飞书应用凭证");
    }
    return createFeishuClient(credentials);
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
