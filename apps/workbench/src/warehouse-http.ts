import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  Bot,
  Conversation,
  Interaction,
  Run,
} from "../../../packages/workbench/src/contracts.ts";
import { parseSharedSessionKey } from "../../../packages/workbench/src/shared-group-keys.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import type {
  ExplorePendingQuestion,
  MapQuery,
  WarehouseService,
  WarehouseSource,
} from "../../../packages/workbench/src/warehouse/index.ts";
import { WarehouseFail } from "../../../packages/workbench/src/warehouse/index.ts";
import { type LocalAction, openLocalAction } from "./warehouse-actions.ts";
import { assertStartCommand, type WarehouseRuntime } from "./warehouse-runtime.ts";

/** Curator operations the warehouse routes depend on (implemented by WarehouseOrganizer). */
export type WarehouseCurator = {
  isCurator(botId: string): boolean;
  settings(): {
    curatorBotId: string | null;
    bots: Array<{ id: string; name: string }>;
    superAdminBotId?: string | null;
    autoScanOnAdd?: boolean;
  };
  setCurator(botId: string): unknown;
  setAutoScanOnAdd?(enabled: boolean): unknown;
  reconcile(sourceId: string): void;
  backfill?(): void;
  request(
    sourceId: string,
    options?: { reason?: "new" | "changed" | "manual" | "feedback"; feedback?: string },
  ): Promise<{ taskId: string }>;
  requestExplore?(
    sourceId: string,
    options?: { compareSourceIds?: string[] },
  ): Promise<{ taskId: string }>;
  cancelExplore?(sourceId: string): Promise<{ taskId?: string }>;
};

export type WarehouseBundle = {
  service: WarehouseService;
  runtime: WarehouseRuntime;
  organizer?: WarehouseCurator;
};

export type WarehouseHttpDeps = {
  warehouse: WarehouseService;
  runtime: WarehouseRuntime;
  organizer?: WarehouseCurator;
  store: WorkbenchStore;
  token: string;
  nativeToolToken?: string;
  authenticate(request: IncomingMessage, token: string): void;
  input(request: IncomingMessage): Promise<Record<string, unknown>>;
  send(response: ServerResponse, status: number, value: unknown): void;
  /** Builds the thrown error; optional `code` lets clients branch on the reason. */
  fail(status: number, message: string, code?: string): Error;
};

/** Sources opened as a URL rather than a local path. */
function isLinkKind(kind: string): boolean {
  return kind === "web" || kind === "miaoda" || kind === "feishu_bitable" || kind === "feishu_doc";
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`Invalid ${name}`);
  return value;
}

function stringList(value: unknown, name: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new Error(`Invalid ${name}`);
  }
  return value as string[];
}

/**
 * Routes for the 资料仓库: the human-facing `/api/warehouse/*` and the Bot tool callback
 * `/api/kernel/warehouse`. Returns `true` when it handled the request.
 */
export function createWarehouseHttp(deps: WarehouseHttpDeps) {
  const { warehouse, runtime, store, organizer } = deps;

  const pendingQuestionFor = (taskId: string | undefined): ExplorePendingQuestion | undefined => {
    if (!taskId) return undefined;
    const prompt = store
      .list<Interaction>("interactions")
      .filter(
        (item) =>
          item.taskId === taskId &&
          item.kind === "question" &&
          (item.status === "pending" || item.status === "answering"),
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!prompt) return undefined;
    return {
      id: prompt.id,
      taskId,
      createdAt: prompt.createdAt,
      expiresAt: prompt.expiresAt,
      questions: prompt.questions.map((question) => ({
        id: question.id,
        header: question.header,
        question: question.question,
        multiSelect: question.multiSelect,
        allowOther: question.allowOther,
        options: question.options.map((option) => ({
          label: option.label,
          value: option.value,
          ...(option.description ? { description: option.description } : {}),
        })),
      })),
    };
  };

  const decorate = (source: WarehouseSource) => {
    organizer?.reconcile(source.id);
    const organize = warehouse.organizeOf(source.id);
    let decoratedOrganize = organize;
    if (
      organize.explore &&
      (organize.explore.status === "running" || organize.explore.status === "waiting")
    ) {
      const pending = pendingQuestionFor(organize.explore.taskId);
      if (pending) {
        decoratedOrganize = {
          ...organize,
          explore: { ...organize.explore, status: "waiting", pendingQuestion: pending },
        };
      } else if (organize.explore.status === "waiting") {
        decoratedOrganize = { ...organize, explore: { ...organize.explore, status: "running" } };
      }
    }
    if (source.kind !== "project") return { ...source, organize: decoratedOrganize };
    return { ...source, runtime: runtime.view(source.id), organize: decoratedOrganize };
  };

  const mapQuery = (url: URL): MapQuery => {
    const depthRaw = url.searchParams.get("depth");
    const depth = depthRaw && Number.isFinite(Number(depthRaw)) ? Number(depthRaw) : undefined;
    return {
      ...(url.searchParams.get("path") ? { path: url.searchParams.get("path")! } : {}),
      ...(url.searchParams.get("q") ? { q: url.searchParams.get("q")! } : {}),
      ...(depth !== undefined ? { depth } : {}),
    };
  };

  const handleBot = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!deps.nativeToolToken) throw deps.fail(404, "资料仓库工具不可用");
    deps.authenticate(request, deps.nativeToolToken);
    const input = await deps.input(request);
    const agentId = optionalString(input.agentId, "agentId");
    const sessionKey = optionalString(input.sessionKey, "sessionKey") ?? "";
    const runId = optionalString(input.runId, "runId");
    if (!agentId) throw deps.fail(400, "Missing agentId");
    const bot = store.list<Bot>("bots", -1).find((candidate) => candidate.agentId === agentId);
    if (!bot) throw deps.fail(403, "未知的 Bot");
    const operation = typeof input.operation === "string" ? input.operation : "";
    const curator = organizer?.isCurator(bot.id) ?? false;
    if (operation === "list") {
      deps.send(response, 200, {
        sources: curator ? warehouse.sourcesForCurator() : warehouse.visibleSourcesForBot(bot.id),
      });
      return;
    }
    if (operation === "sample") {
      if (!curator) throw deps.fail(403, "只有负责整理仓库的 Bot 可以用来抽样阅读");
      const source = optionalString(input.source, "source")?.trim();
      if (!source) throw deps.fail(400, "缺少 source（先用 warehouse_list 看有哪些来源）");
      const sample = await warehouse.sampleForCurator(
        source,
        optionalString(input.path, "path") ?? "",
      );
      deps.send(response, 200, sample);
      return;
    }
    if (operation === "guide") {
      const source = optionalString(input.source, "source")?.trim();
      if (!source) throw deps.fail(400, "缺少 source（先用 warehouse_list 看有哪些来源）");
      const guide = curator
        ? warehouse.guideForCurator(source)
        : warehouse.guideForBot(bot.id, source);
      deps.send(response, 200, guide);
      return;
    }
    if (operation === "propose") {
      if (!curator) throw deps.fail(403, "只有负责整理仓库的 Bot 可以提交整理结果");
      const source = optionalString(input.source, "source")?.trim();
      if (!source) throw deps.fail(400, "缺少 source");
      const run = runId ? store.get<Run>("runs", runId) : undefined;
      const taskId = run?.taskId;
      const resolved = warehouse.resolveSourceRef(source);
      const explore = warehouse.organizeOf(resolved.id).explore;
      if (explore && taskId && explore.taskId === taskId) {
        // A deep explore submits into its own slot; the organize proposal stays untouched.
        const organized = warehouse.proposeExplore(source, {
          title: input.title,
          tags: input.tags,
          pitch: input.pitch,
          guide: input.guide,
          highlights: input.highlights,
        });
        deps.send(response, 200, {
          ok: true,
          kind: "explore",
          status: organized.explore?.status ?? "review",
        });
        return;
      }
      const superAdmin = store
        .list<Bot>("bots", -1)
        .find((bot) => bot.agentId === SUPER_ADMIN_AGENT_ID);
      const superNames = new Set([superAdmin?.id, superAdmin?.name].filter(Boolean));
      const stripSuper = (value: unknown) =>
        Array.isArray(value) ? value.filter((entry) => !superNames.has(entry as string)) : value;
      const knownBots = store
        .list<Bot>("bots", -1)
        .filter(
          (bot) =>
            bot.archivedAt === undefined &&
            bot.removedAt === undefined &&
            bot.agentId !== SUPER_ADMIN_AGENT_ID,
        )
        .map((bot) => ({ id: bot.id, name: bot.name }));
      const organize = warehouse.proposeOrganize(
        source,
        {
          title: input.title,
          tags: input.tags,
          pitch: input.pitch,
          guide: input.guide,
          highlights: input.highlights,
          bots: stripSuper(input.bots),
          botIds: stripSuper(input.botIds),
        },
        knownBots,
        taskId ? { taskId } : {},
      );
      deps.send(response, 200, { ok: true, status: organize.status });
      return;
    }
    if (operation === "map") {
      const source = optionalString(input.source, "source")?.trim();
      if (!source) throw deps.fail(400, "缺少 source（先用 warehouse_list 看有哪些来源）");
      const depth =
        typeof input.depth === "number" && Number.isFinite(input.depth)
          ? Math.max(1, Math.min(4, Math.round(input.depth)))
          : undefined;
      const query = {
        ...(optionalString(input.path, "path") ? { path: input.path as string } : {}),
        ...(optionalString(input.q, "q") ? { q: input.q as string } : {}),
        ...(depth !== undefined ? { depth } : {}),
      };
      const slice = curator
        ? warehouse.mapForCurator(source, query)
        : warehouse.mapForBot(bot.id, source, query);
      deps.send(response, 200, slice);
      return;
    }
    if (operation === "open") {
      const source = optionalString(input.source, "source")?.trim();
      if (!source) throw deps.fail(400, "缺少 source");
      const ref = optionalString(input.ref, "ref") ?? "";
      const target = curator
        ? warehouse.curatorOpen(source, ref)
        : warehouse.openForBot(bot.id, source, ref);
      const feishu = target.kind === "feishu_bitable" || target.kind === "feishu_doc";
      const link = isLinkKind(target.kind);
      deps.send(response, 200, {
        ...target,
        how: link ? "web" : "local",
        hint: feishu
          ? "用 warehouse_read 读这份来源的正文，不要用你自己的飞书工具或 exec 去读"
          : link
            ? "用你已有的网页能力打开这个地址，只读需要的内容"
            : "用你已有的文件能力读取这个位置，不要一次读整个文件夹",
      });
      return;
    }
    if (operation === "read") {
      // Feishu content is read as the connected user; group members must not borrow that identity.
      const shared = Boolean(parseSharedSessionKey(sessionKey));
      const group = /^agent:[^:\s]+:livingbot:group:/.test(sessionKey);
      if (shared || group) {
        throw deps.fail(403, "飞书资料只能在和 Bot 的私聊里读取", "group_forbidden");
      }
      const source = optionalString(input.source, "source")?.trim();
      if (!source) throw deps.fail(400, "缺少 source（先用 warehouse_list 看有哪些来源）");
      const ref = optionalString(input.ref, "ref") ?? "";
      const fields = stringList(input.fields, "fields");
      const cursor = optionalString(input.cursor, "cursor");
      // `query` is reserved for P1 search; accept it so the schema stays forward compatible.
      optionalString(input.query, "query");
      let limit: number | undefined;
      if (input.limit !== undefined && input.limit !== null) {
        if (typeof input.limit !== "number" || !Number.isFinite(input.limit)) {
          throw new Error("Invalid limit");
        }
        limit = Math.max(1, Math.min(200, Math.floor(input.limit)));
      }
      const options = {
        ...(fields ? { fields } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(cursor ? { cursor } : {}),
      };
      const result = curator
        ? await warehouse.readForCurator(source, ref, options)
        : await warehouse.readForBot(bot.id, source, ref, options);
      deps.send(response, 200, result);
      return;
    }
    throw deps.fail(400, "Unknown operation");
  };

  const handleHuman = async (
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    method: string | undefined,
  ): Promise<void> => {
    const pathname = url.pathname;

    if (pathname === "/api/warehouse/sources" && method === "GET") {
      organizer?.backfill?.();
      deps.send(response, 200, { sources: warehouse.listSources().map(decorate) });
      return;
    }
    if (pathname === "/api/warehouse/sources" && method === "POST") {
      const input = await deps.input(request);
      const source = await warehouse.addSource({
        kind: optionalString(input.kind, "kind"),
        locator: optionalString(input.locator, "locator"),
        link: optionalString(input.link, "link"),
        paths: stringList(input.paths, "paths"),
        name: optionalString(input.name, "name"),
        botIds: stringList(input.botIds, "botIds"),
        note: optionalString(input.note, "note"),
      });
      deps.send(response, 201, { source: decorate(source) });
      return;
    }

    // 私聊输入框里选中的资料仓库来源：会话的语境。选择即授权，写在来源的 botIds 上。
    const contextRoute = /^\/api\/warehouse\/conversations\/([^/]+)\/context$/.exec(pathname);
    if (contextRoute) {
      const conversationId = decodeURIComponent(contextRoute[1]!);
      const conversation = store.get<Conversation>("conversations", conversationId);
      if (!conversation || conversation.kind !== "private") {
        throw deps.fail(404, "只有和 Bot 的私聊可以选择语境来源");
      }
      if (method === "GET") {
        const known = new Set(warehouse.listSources().map((source) => source.id));
        deps.send(response, 200, {
          sourceIds: (conversation.contextSourceIds ?? []).filter((id) => known.has(id)),
        });
        return;
      }
      if (method === "PUT") {
        const input = await deps.input(request);
        const requested = stringList(input.sourceIds, "sourceIds");
        if (!requested) throw deps.fail(400, "Missing sourceIds");
        const byId = new Map(warehouse.listSources().map((source) => [source.id, source]));
        const sourceIds = [...new Set(requested)].filter((id) => byId.has(id));
        const botId = conversation.botIds[0];
        if (botId) {
          for (const id of sourceIds) {
            const source = byId.get(id)!;
            if (source.botIds.includes(botId)) continue;
            await warehouse.updateSource(id, { botIds: [...source.botIds, botId] });
          }
        }
        const saved = store.put<Conversation>("conversations", {
          ...conversation,
          contextSourceIds: sourceIds.length ? sourceIds : undefined,
        });
        deps.send(response, 200, { sourceIds: saved.contextSourceIds ?? [] });
        return;
      }
      throw deps.fail(404, "Unknown endpoint");
    }

    const organizeConfirm = /^\/api\/warehouse\/sources\/([^/]+)\/organize\/confirm$/.exec(
      pathname,
    );
    if (organizeConfirm && method === "POST") {
      const id = decodeURIComponent(organizeConfirm[1]!);
      const input = await deps.input(request);
      warehouse.confirmOrganize(id, {
        ...(optionalString(input.title, "title") !== undefined
          ? { title: input.title as string }
          : {}),
        ...(stringList(input.tags, "tags") !== undefined ? { tags: input.tags as string[] } : {}),
        ...(optionalString(input.pitch, "pitch") !== undefined
          ? { pitch: input.pitch as string }
          : {}),
        ...(optionalString(input.guide, "guide") !== undefined
          ? { guide: input.guide as string }
          : {}),
        ...(stringList(input.botIds, "botIds") !== undefined
          ? { botIds: input.botIds as string[] }
          : {}),
        ...(typeof input.guideOnly === "boolean" ? { guideOnly: input.guideOnly } : {}),
      });
      deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
      return;
    }

    const exploreRoute = /^\/api\/warehouse\/sources\/([^/]+)\/explore(?:\/(cancel|adopt|discard|retry))?$/.exec(
      pathname,
    );
    if (exploreRoute && method === "POST") {
      const id = decodeURIComponent(exploreRoute[1]!);
      const sub = exploreRoute[2];
      if (!sub) {
        if (!organizer?.requestExplore) throw deps.fail(400, "还没有可以负责探索的 Bot");
        const input = await deps.input(request);
        const compareSourceIds = stringList(input.compareSourceIds, "compareSourceIds");
        await organizer.requestExplore(id, compareSourceIds ? { compareSourceIds } : {});
        deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
        return;
      }
      if (sub === "cancel") {
        if (!organizer?.cancelExplore) throw deps.fail(400, "还没有可以负责探索的 Bot");
        await organizer.cancelExplore(id);
        deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
        return;
      }
      if (sub === "retry") {
        if (!organizer?.requestExplore) throw deps.fail(400, "还没有可以负责探索的 Bot");
        await organizer.requestExplore(id);
        deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
        return;
      }
      if (sub === "adopt") {
        const input = await deps.input(request);
        warehouse.adoptExplore(id, {
          ...(optionalString(input.title, "title") !== undefined
            ? { title: input.title as string }
            : {}),
          ...(stringList(input.tags, "tags") !== undefined ? { tags: input.tags as string[] } : {}),
          ...(optionalString(input.pitch, "pitch") !== undefined
            ? { pitch: input.pitch as string }
            : {}),
          ...(optionalString(input.guide, "guide") !== undefined
            ? { guide: input.guide as string }
            : {}),
        });
        deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
        return;
      }
      warehouse.discardExplore(id);
      deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
      return;
    }

    const sourceRoute = /^\/api\/warehouse\/sources\/([^/]+)(?:\/([a-z]+))?$/.exec(pathname);
    if (sourceRoute) {
      const id = decodeURIComponent(sourceRoute[1]!);
      const action = sourceRoute[2];

      if (action === "organize" && (method === "POST" || method === "PUT")) {
        const input = await deps.input(request);
        if (method === "PUT") {
          warehouse.editOrganize(id, {
            ...(optionalString(input.title, "title") !== undefined
              ? { title: input.title as string }
              : {}),
            ...(stringList(input.tags, "tags") !== undefined
              ? { tags: input.tags as string[] }
              : {}),
            ...(optionalString(input.pitch, "pitch") !== undefined
              ? { pitch: input.pitch as string }
              : {}),
            ...(optionalString(input.guide, "guide") !== undefined
              ? { guide: input.guide as string }
              : {}),
            ...(optionalString(input.baseUpdatedAt, "baseUpdatedAt") !== undefined
              ? { baseUpdatedAt: input.baseUpdatedAt as string }
              : {}),
            ...(typeof input.guideOnly === "boolean" ? { guideOnly: input.guideOnly } : {}),
          });
          deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
          return;
        }
        if (!organizer) throw deps.fail(400, "还没有可以负责整理的 Bot");
        warehouse.getSource(id);
        const feedback = optionalString(input.feedback, "feedback");
        await organizer.request(
          id,
          feedback ? { reason: "feedback", feedback } : { reason: "manual" },
        );
        deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
        return;
      }

      if (!action && method === "PATCH") {
        const input = await deps.input(request);
        const source = await warehouse.updateSource(id, {
          name: optionalString(input.name, "name"),
          botIds: stringList(input.botIds, "botIds"),
        });
        deps.send(response, 200, { source: decorate(source) });
        return;
      }
      if (!action && method === "DELETE") {
        const source = warehouse.getSource(id);
        if (source.kind === "project") await runtime.stop(id);
        warehouse.removeSource(id);
        // A removed source must not linger as a dangling context in any private chat.
        for (const conversation of store.list<Conversation>("conversations", -1)) {
          if (!conversation.contextSourceIds?.includes(id)) continue;
          const rest = conversation.contextSourceIds.filter((entry) => entry !== id);
          store.put<Conversation>("conversations", {
            ...conversation,
            contextSourceIds: rest.length ? rest : undefined,
          });
        }
        deps.send(response, 200, { ok: true });
        return;
      }
      if (action === "note" && (method === "PUT" || method === "POST")) {
        const input = await deps.input(request);
        const text =
          optionalString(input.note, "note") ?? optionalString(input.text, "text") ?? "";
        warehouse.setNote(id, text, optionalString(input.baseUpdatedAt, "baseUpdatedAt"));
        deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
        return;
      }
      if (action === "refresh" && method === "POST") {
        warehouse.getSource(id);
        void warehouse.refresh(id).catch(() => undefined);
        deps.send(response, 200, { source: decorate(warehouse.getSource(id)) });
        return;
      }
      if (action === "relocate" && method === "POST") {
        const input = await deps.input(request);
        const locator = optionalString(input.locator, "locator") ?? "";
        const source = await warehouse.relocate(id, locator);
        deps.send(response, 200, { source: decorate(source) });
        return;
      }
      if (action === "action" && method === "POST") {
        const input = await deps.input(request);
        const actionName = optionalString(input.action, "action") ?? "open";
        const ref = optionalString(input.ref, "ref") ?? "";
        const source = warehouse.getSource(id);
        const local =
          source.kind === "local_dir" || source.kind === "files" || source.kind === "project";
        if (actionName === "browser") {
          if (source.kind !== "project") throw deps.fail(400, "只有本机项目需要在浏览器里打开");
          const view = runtime.view(id);
          if (view.state !== "running" || !view.port) {
            throw deps.fail(409, "项目还没跑起来");
          }
          deps.send(response, 200, { url: `http://localhost:${view.port}` });
          return;
        }
        if (actionName === "editor" || actionName === "terminal") {
          if (!local) throw deps.fail(400, "只有本地的来源可以在编辑器或终端里打开");
          const target = warehouse.openTarget(id);
          await openLocalAction(target.location, actionName as LocalAction);
          deps.send(response, 200, { opened: true });
          return;
        }
        if (actionName === "reveal") {
          if (!local) {
            const target = warehouse.openTarget(id);
            deps.send(response, 200, { url: target.location });
            return;
          }
          const target = warehouse.openTarget(id);
          await openLocalAction(target.location, "reveal");
          deps.send(response, 200, { opened: true });
          return;
        }
        if (actionName === "open") {
          const target = warehouse.openTarget(id, ref);
          if (isLinkKind(source.kind)) {
            deps.send(response, 200, { url: target.location });
            return;
          }
          await openLocalAction(target.location, "open");
          deps.send(response, 200, { opened: true });
          return;
        }
        throw deps.fail(400, "不认识的打开方式");
      }
      if (action === "map" && method === "GET") {
        deps.send(response, 200, warehouse.mapForHuman(id, mapQuery(url)));
        return;
      }
      if (action === "run" && method === "POST") {
        const source = warehouse.getSource(id);
        if (source.kind !== "project") throw deps.fail(400, "只有本机项目可以启动");
        const command =
          typeof source.meta?.startCommand === "string" ? source.meta.startCommand : "";
        if (!command) throw deps.fail(422, "这个项目没找到启动命令");
        let safe: string;
        try {
          safe = assertStartCommand(command);
        } catch (error) {
          throw deps.fail(422, error instanceof Error ? error.message : String(error));
        }
        const knownPort = typeof source.meta?.port === "number" ? source.meta.port : undefined;
        const view = await runtime.start(id, source.locator, safe, knownPort);
        deps.send(response, 200, { runtime: view });
        return;
      }
      if (action === "stop" && method === "POST") {
        warehouse.getSource(id);
        const view = await runtime.stop(id);
        deps.send(response, 200, { runtime: view });
        return;
      }
      throw deps.fail(404, "Unknown endpoint");
    }

    if (pathname === "/api/warehouse/inspect" && method === "POST") {
      const input = await deps.input(request);
      const inspected = await warehouse.inspectFolder(optionalString(input.path, "path") ?? "");
      deps.send(response, 200, inspected);
      return;
    }
    if (pathname === "/api/warehouse/roots") {
      if (method === "GET") {
        deps.send(response, 200, { roots: warehouse.listRoots() });
        return;
      }
      if (method === "POST") {
        const input = await deps.input(request);
        const root = await warehouse.addRoot(optionalString(input.path, "path") ?? "");
        deps.send(response, 200, { root });
        return;
      }
    }
    const rootRoute = /^\/api\/warehouse\/roots\/([^/]+)$/.exec(pathname);
    if (rootRoute && method === "DELETE") {
      warehouse.removeRoot(decodeURIComponent(rootRoute[1]!));
      deps.send(response, 200, { ok: true });
      return;
    }
    if (pathname === "/api/warehouse/roots/scan" && method === "POST") {
      const input = await deps.input(request);
      const candidates = await warehouse.scanRoot({
        rootId: optionalString(input.rootId, "rootId"),
        path: optionalString(input.path, "path"),
      });
      deps.send(response, 200, { candidates });
      return;
    }

    if (pathname === "/api/warehouse/settings" && method === "GET") {
      const settings = organizer?.settings() ?? { curatorBotId: null, bots: [] };
      const superAdmin = store
        .list<Bot>("bots", -1)
        .find((bot) => bot.agentId === SUPER_ADMIN_AGENT_ID);
      deps.send(response, 200, {
        ...settings,
        superAdminBotId: settings.superAdminBotId ?? superAdmin?.id ?? null,
        autoScanOnAdd: warehouse.autoScanOnAdd(),
      });
      return;
    }
    if (pathname === "/api/warehouse/settings" && method === "PUT") {
      const input = await deps.input(request);
      const hasCurator = typeof input.curatorBotId === "string" && input.curatorBotId.trim() !== "";
      const hasAutoScan = typeof input.autoScanOnAdd === "boolean";
      if (!hasCurator && !hasAutoScan) throw deps.fail(400, "Missing settings");
      if (hasCurator) {
        if (!organizer) throw deps.fail(400, "还没有可以负责整理的 Bot");
        organizer.setCurator(String(input.curatorBotId));
      }
      if (hasAutoScan) {
        if (organizer?.setAutoScanOnAdd) organizer.setAutoScanOnAdd(input.autoScanOnAdd === true);
        else warehouse.saveWarehouseSettings({ autoScanOnAdd: input.autoScanOnAdd === true });
      }
      if (organizer) {
        deps.send(response, 200, {
          ...organizer.settings(),
          autoScanOnAdd: warehouse.autoScanOnAdd(),
        });
      } else {
        const superAdmin = store
          .list<Bot>("bots", -1)
          .find((bot) => bot.agentId === SUPER_ADMIN_AGENT_ID);
        deps.send(response, 200, {
          curatorBotId: null,
          bots: [],
          superAdminBotId: superAdmin?.id ?? null,
          autoScanOnAdd: warehouse.autoScanOnAdd(),
        });
      }
      return;
    }
    if (pathname === "/api/warehouse/integrations" && method === "GET") {
      deps.send(response, 200, { feishu: warehouse.feishuIntegration() });
      return;
    }
    if (pathname === "/api/warehouse/feishu/oauth/start" && method === "POST") {
      const started = await warehouse.startFeishuOAuth();
      deps.send(response, 200, { authorizeUrl: started.authorizeUrl });
      return;
    }
    if (pathname === "/api/warehouse/feishu/oauth" && method === "DELETE") {
      warehouse.disconnectFeishuOAuth();
      deps.send(response, 200, { feishu: warehouse.feishuIntegration() });
      return;
    }
    if (pathname === "/api/warehouse/integrations/feishu" && method === "PUT") {
      const input = await deps.input(request);
      const botId = optionalString(input.botId, "botId");
      if (botId !== undefined) {
        warehouse.useFeishuBot(botId);
      } else {
        warehouse.saveFeishuCredentials({
          appId: optionalString(input.appId, "appId"),
          appSecret: optionalString(input.appSecret, "appSecret"),
        });
      }
      deps.send(response, 200, { feishu: warehouse.feishuIntegration() });
      return;
    }
    throw deps.fail(404, "Unknown endpoint");
  };

  return async function handleWarehouse(
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    method: string | undefined,
  ): Promise<boolean> {
    const pathname = url.pathname;
    if (!pathname.startsWith("/api/warehouse") && pathname !== "/api/kernel/warehouse") {
      return false;
    }
    try {
      if (pathname === "/api/kernel/warehouse") {
        if (method !== "POST") throw deps.fail(404, "Unknown endpoint");
        await handleBot(request, response);
        return true;
      }
      deps.authenticate(request, deps.token);
      await handleHuman(url, request, response, method);
      return true;
    } catch (error) {
      if (error instanceof WarehouseFail) throw deps.fail(error.status, error.message, error.code);
      if (error instanceof Error && /^(Invalid|Missing) /.test(error.message)) {
        throw deps.fail(400, error.message);
      }
      throw error;
    }
  };
}
