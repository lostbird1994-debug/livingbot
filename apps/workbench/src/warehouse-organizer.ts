import { randomUUID } from "node:crypto";
import type {
  Bot,
  Run,
  SubmissionRecord,
  Task,
} from "../../../packages/workbench/src/contracts.ts";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import type { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import {
  buildExplorePrompt,
  buildOrganizePrompt,
  WarehouseFail,
  type WarehouseService,
  type WarehouseSource,
} from "../../../packages/workbench/src/warehouse/index.ts";

export type OrganizeReason = "new" | "changed" | "manual" | "feedback";

/** The kernel gateway takes a while to come up after launch; a submit then fails loudly. */
function isWakeUpError(text: string): boolean {
  return /gateway not connected|kernel is not connected|econnrefused|econnreset|socket hang up/i.test(
    text,
  );
}

/**
 * Runs the "curator" side of the warehouse: picks which Bot curates, sends it a hidden
 * task turn in its private chat, and notices when that turn ends without a proposal.
 */
export class WarehouseOrganizer {
  private readonly service: WorkbenchService;
  private readonly warehouse: WarehouseService;
  private readonly store: WorkbenchStore;
  private backfilled = false;
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly exploreRetries = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly retryDelayMs: number;

  constructor(
    service: WorkbenchService,
    warehouse: WarehouseService,
    store: WorkbenchStore,
    options: { retryDelayMs?: number } = {},
  ) {
    this.service = service;
    this.warehouse = warehouse;
    this.store = store;
    this.retryDelayMs = options.retryDelayMs ?? 5000;
  }

  private allBots(): Bot[] {
    return this.store
      .list<Bot>("bots", -1)
      .filter((bot) => bot.archivedAt === undefined && bot.removedAt === undefined);
  }

  curatorBot(): Bot | undefined {
    const saved = this.warehouse.warehouseSettings();
    const bots = this.allBots();
    if (saved.curatorBotId) {
      const chosen = bots.find((bot) => bot.id === saved.curatorBotId);
      if (chosen) return chosen;
    }
    return bots.find((bot) => bot.agentId === SUPER_ADMIN_AGENT_ID) ?? bots[0];
  }

  isCurator(botId: string): boolean {
    return this.curatorBot()?.id === botId;
  }

  settings(): {
    curatorBotId: string | null;
    bots: Array<{ id: string; name: string }>;
    superAdminBotId: string | null;
    autoScanOnAdd: boolean;
  } {
    const superAdmin = this.allBots().find((bot) => bot.agentId === SUPER_ADMIN_AGENT_ID);
    return {
      curatorBotId: this.curatorBot()?.id ?? null,
      superAdminBotId: superAdmin?.id ?? null,
      autoScanOnAdd: this.warehouse.autoScanOnAdd(),
      bots: this.allBots()
        .filter((bot) => bot.agentId !== SUPER_ADMIN_AGENT_ID)
        .map((bot) => ({ id: bot.id, name: bot.name })),
    };
  }

  setCurator(botId: string): {
    curatorBotId: string | null;
    bots: Array<{ id: string; name: string }>;
    superAdminBotId: string | null;
    autoScanOnAdd: boolean;
  } {
    const bot = this.allBots().find((entry) => entry.id === botId);
    if (!bot) throw new WarehouseFail(400, "找不到这个 Bot");
    this.warehouse.saveWarehouseSettings({ curatorBotId: bot.id });
    return this.settings();
  }

  setAutoScanOnAdd(enabled: boolean): {
    curatorBotId: string | null;
    bots: Array<{ id: string; name: string }>;
    superAdminBotId: string | null;
    autoScanOnAdd: boolean;
  } {
    this.warehouse.saveWarehouseSettings({ autoScanOnAdd: enabled });
    return this.settings();
  }

  /** Turn finished without a proposal? Make the source retryable instead of spinning forever. */
  reconcile(sourceId: string): void {
    const organize = this.warehouse.organizeOf(sourceId);
    if (organize.status === "organizing" && organize.taskId) {
      const task = this.store.get<Task>("tasks", organize.taskId);
      this.warehouse.reconcileOrganize(
        sourceId,
        task ? { status: task.status, ...(task.error ? { error: task.error } : {}) } : undefined,
      );
    }
    const explore = organize.explore;
    if (explore && explore.status === "running" && explore.taskId) {
      const task = this.store.get<Task>("tasks", explore.taskId);
      this.warehouse.reconcileExplore(
        sourceId,
        task ? { status: task.status, ...(task.error ? { error: task.error } : {}) } : undefined,
      );
    }
  }

  /** Sources that were scanned before curating existed get a first pass once the app is up. */
  backfill(): void {
    if (this.backfilled) return;
    this.backfilled = true;
    for (const source of this.warehouse.listSources()) {
      if (source.status === "scanning" || source.status === "missing") continue;
      const organize = this.warehouse.organizeOf(source.id);
      const curated = Boolean(organize.active && !organize.active.guideOnly);
      if (curated || organize.proposal || organize.requestedAt) continue;
      if (!this.warehouse.getMap(source.id)) continue;
      void this.request(source.id, { reason: "new" }).catch(() => undefined);
    }
  }

  private retryLater(
    sourceId: string,
    options: { reason?: OrganizeReason; feedback?: string },
    attempt: number,
  ): void {
    if (attempt >= 24) return;
    const previous = this.retries.get(sourceId);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      this.retries.delete(sourceId);
      void this.request(sourceId, options, attempt + 1).catch(() => undefined);
    }, this.retryDelayMs);
    timer.unref?.();
    this.retries.set(sourceId, timer);
  }

  async request(
    sourceId: string,
    options: { reason?: OrganizeReason; feedback?: string } = {},
    attempt = 0,
  ): Promise<{ taskId: string }> {
    const reason = options.reason ?? "manual";
    const source = this.warehouse.getSource(sourceId);
    const map = this.warehouse.getMap(sourceId);
    if (!map) throw new WarehouseFail(409, "地图还没建好，稍后再试");
    const current = this.warehouse.organizeOf(sourceId);
    if (
      reason !== "feedback" &&
      reason !== "manual" &&
      current.status === "organizing" &&
      current.taskId
    ) {
      // Already dispatched to the curator and not known to be finished: this trigger is a duplicate.
      const task = this.store.get<Task>("tasks", current.taskId);
      if (!task || ["queued", "running", "waiting", "stopping"].includes(task.status)) {
        return { taskId: current.taskId };
      }
    }
    const curator = this.curatorBot();
    if (!curator) {
      const message = "还没有可以负责整理的 Bot，请先建一个 Bot";
      this.warehouse.failOrganize(sourceId, message);
      throw new WarehouseFail(400, message);
    }
    const message = buildOrganizePrompt({
      source,
      nodes: map.nodes,
      ...(current.active ? { active: current.active } : {}),
      reason,
      ...(options.feedback?.trim() ? { feedback: options.feedback.trim() } : {}),
      bots: this.allBots()
        .filter((bot) => bot.agentId !== SUPER_ADMIN_AGENT_ID)
        .map((bot) => ({ id: bot.id, name: bot.name })),
    });
    this.warehouse.beginOrganize(sourceId, options.feedback);
    const submissionId = `warehouse-organize:${sourceId}:${randomUUID()}`;
    try {
      const task = await this.service.submit({
        submissionId,
        botId: curator.id,
        conversationId: this.store.privateConversation(curator.id).id,
        message,
        hiddenInput: true,
        queueMode: "followup",
      });
      this.warehouse.attachOrganizeTask(sourceId, task.id);
      return { taskId: task.id };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.abandonFailedAttempt(submissionId);
      if (isWakeUpError(text)) {
        this.warehouse.resetOrganize(sourceId);
        this.retryLater(sourceId, options, attempt);
        return { taskId: "" };
      }
      this.warehouse.failOrganize(sourceId, text);
      throw new WarehouseFail(500, `派给「${curator.name}」整理失败：${text}`);
    }
  }

  private retryExploreLater(
    sourceId: string,
    compareSourceIds: string[],
    attempt: number,
  ): void {
    if (attempt >= 24) return;
    const previous = this.exploreRetries.get(sourceId);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => {
      this.exploreRetries.delete(sourceId);
      void this.requestExplore(sourceId, { compareSourceIds }, attempt + 1).catch(() => undefined);
    }, this.retryDelayMs);
    timer.unref?.();
    this.exploreRetries.set(sourceId, timer);
  }

  /** Run a deep explore for one source in its own hidden conversation (never the curator chat). */
  async requestExplore(
    sourceId: string,
    options: { compareSourceIds?: string[] } = {},
    attempt = 0,
  ): Promise<{ taskId: string }> {
    const source = this.warehouse.getSource(sourceId);
    const map = this.warehouse.getMap(sourceId);
    if (!map) throw new WarehouseFail(409, "地图还没建好，稍后再试");
    const current = this.warehouse.organizeOf(sourceId);
    const compareSourceIds =
      options.compareSourceIds ?? current.explore?.compare?.map((entry) => entry.id) ?? [];
    const curator = this.curatorBot();
    if (!curator) {
      const message = "还没有可以负责探索的 Bot，请先建一个 Bot";
      this.warehouse.failExplore(sourceId, message);
      throw new WarehouseFail(400, message);
    }
    // beginExplore validates the source status and records the base guide before dispatch.
    const begun = this.warehouse.beginExplore(sourceId, compareSourceIds);
    const compare = (begun.explore?.compare ?? [])
      .map((ref) => {
        const other = this.store.get<WarehouseSource>("warehouseSources", ref.id);
        if (!other) return undefined;
        const otherOrganize = this.warehouse.organizeOf(other.id);
        return {
          id: other.id,
          title: otherOrganize.active?.title ?? other.name,
          kind: other.kind,
          pitch: otherOrganize.active?.pitch ?? "",
          guide: otherOrganize.active?.guide ?? "",
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    const message = buildExplorePrompt({
      source,
      nodes: map.nodes,
      ...(current.active ? { active: current.active } : {}),
      compare,
    });
    const submissionId = `warehouse-explore:${sourceId}:${randomUUID()}`;
    try {
      const conversation = this.store.warehouseExploreConversation(curator.id, sourceId);
      const task = await this.service.submit({
        submissionId,
        botId: curator.id,
        conversationId: conversation.id,
        message,
        hiddenInput: true,
        queueMode: "followup",
      });
      this.warehouse.attachExploreTask(sourceId, task.id);
      return { taskId: task.id };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.abandonFailedAttempt(submissionId);
      if (isWakeUpError(text)) {
        this.warehouse.resetExplore(sourceId);
        this.retryExploreLater(sourceId, compareSourceIds, attempt);
        return { taskId: "" };
      }
      this.warehouse.failExplore(sourceId, text);
      throw new WarehouseFail(500, `派给「${curator.name}」深度探索失败：${text}`);
    }
  }

  /** Stop a running explore: close the open question first, then cancel its task. */
  async cancelExplore(sourceId: string): Promise<{ taskId?: string }> {
    const { taskId } = this.warehouse.cancelExplore(sourceId);
    if (taskId) {
      try {
        await this.service.cancel(taskId);
      } catch {
        // The task may already have finished; the explore slot is cancelled either way.
      }
    }
    return { taskId };
  }

  /**
   * A submit that threw leaves its task queued and its submission pending; the retry (or the
   * failure report) owns a new attempt, so retire this one instead of leaving a stale task
   * that would keep the Bot looking busy forever.
   */
  private abandonFailedAttempt(submissionId: string): void {
    const submission = this.store.get<SubmissionRecord>("submissions", submissionId);
    if (!submission || submission.state !== "pending") return;
    const task = this.store.get<Task>("tasks", submission.taskId);
    if (!task || task.status !== "queued") return;
    // A run may already exist if the kernel accepted the input but the acknowledgment was lost;
    // that attempt is real work and belongs to recovery, not to us.
    if (this.store.find<Run>("runs", "taskId", task.id).length) return;
    this.store.transaction(() => {
      this.store.put("submissions", { ...submission, state: "rejected" });
      this.store.updateTask(task.id, "cancelled");
    });
  }
}
