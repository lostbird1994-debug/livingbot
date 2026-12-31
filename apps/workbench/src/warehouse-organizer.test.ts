import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Conversation, SubmissionRecord, Task } from "../../../packages/workbench/src/contracts.ts";
import type { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import { WarehouseService } from "../../../packages/workbench/src/warehouse/index.ts";
import { WarehouseOrganizer } from "./warehouse-organizer.ts";

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `livingbot-${prefix}-`));
}

test("organizer dispatches a new source, waits out a cold gateway, and dedupes duplicates", async () => {
  const dataDir = await tempDir("org-dispatch");
  const sourceDir = await tempDir("org-dispatch-src");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
    const superAdmin = store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
    const member = store.createBot({ name: "小王", agentId: "xiaowang" });
    let cold = true;
    const messages: string[] = [];
    const service = {
      submit: async (input: {
        submissionId: string;
        botId: string;
        conversationId: string;
        message: string;
        hiddenInput?: boolean;
        queueMode?: "followup" | "steer";
      }) => {
        if (cold) {
          cold = false;
          // Reproduce the real failure: the task and pending submission were already stored
          // before the kernel refused the wake-up.
          store.beginSubmission({
            submissionId: input.submissionId,
            botId: input.botId,
            conversationId: input.conversationId,
            message: input.message,
            ...(input.hiddenInput ? { hiddenInput: true } : {}),
            ...(input.queueMode ? { queueMode: input.queueMode } : {}),
          });
          throw new Error("gateway not connected");
        }
        messages.push(input.message);
        return { id: `task-${messages.length}`, status: "queued" };
      },
    } as unknown as WorkbenchService;
    let organizer: WarehouseOrganizer;
    const warehouse = new WarehouseService(store, {
      onOrganize: async (sourceId, reason) => {
        await organizer.request(sourceId, { reason });
      },
    });
    organizer = new WarehouseOrganizer(service, warehouse, store, { retryDelayMs: 10 });

    // The first submit fails while the kernel gateway is still warming up: the source is not
    // marked failed, and the retry lands a task a moment later.
    await warehouse.addSource({ kind: "local_dir", locator: sourceDir });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const source = warehouse.listSources()[0]!;
    const organize = warehouse.organizeOf(source.id);
    assert.equal(organize.status, "organizing");
    assert.equal(organize.taskId, "task-1");
    assert.equal(organize.error, undefined);
    assert.equal(messages.length, 1);
    assert.ok(messages[0]?.includes(source.id));
    assert.ok(messages[0]?.includes("已提交"));
    // The curator is asked for a title and tags, and to report back what it did.
    assert.ok(messages[0]?.includes("title"));
    assert.ok(messages[0]?.includes("tags"));
    assert.ok(messages[0]?.includes("汇报"));
    assert.ok(messages[0]?.includes("不要只回一句「已提交」"));
    // Candidates offered to the curator leave the super admin out (it reads everything anyway).
    assert.ok(messages[0]?.includes("候选 Bot：「小王」"));
    assert.ok(!messages[0]?.includes("「超级管理员」"));
    const settings = organizer.settings();
    assert.equal(settings.superAdminBotId, superAdmin.id);
    assert.deepEqual(settings.bots, [{ id: member.id, name: "小王" }]);
    // The failed first attempt is retired instead of lingering as a queued task.
    const tasks = store.list<Task>("tasks");
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.status, "cancelled");
    const submissions = store.list<SubmissionRecord>("submissions");
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0]!.state, "rejected");

    // A second automatic trigger for the same source does not dispatch again.
    await organizer.request(source.id, { reason: "changed" });
    assert.equal(messages.length, 1);

    // A turn that ends without a proposal becomes retryable instead of spinning forever.
    organizer.reconcile(source.id);
    assert.equal(warehouse.organizeOf(source.id).status, "failed");

    // Feedback is kept on the record so the card can echo what the rewrite is answering.
    await organizer.request(source.id, { reason: "feedback", feedback: "定位再短一点" });
    assert.equal(warehouse.organizeOf(source.id).feedback, "定位再短一点");
    assert.ok(messages[1]?.includes("定位再短一点"));

    // A 妙搭 app has an empty map, but the curator still gets a turn and is told to open it.
    const miaoda = await warehouse.addSource({
      link: "https://hon-flex.feishuapp.com/app/app_17kyfgqgunm",
    });
    await warehouse.refresh(miaoda.id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(messages.length, 3);
    assert.ok(messages[2]?.includes("这是妙搭应用"));
    assert.ok(messages[2]?.includes("https://hon-flex.feishuapp.com/app/app_17kyfgqgunm"));
    assert.equal(warehouse.organizeOf(miaoda.id).status, "organizing");
    assert.ok(warehouse.organizeOf(miaoda.id).taskId);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});

test("organizer keeps note-only sources in queue, explores in hidden conversations and cancels tasks", async () => {
  const dataDir = await tempDir("org-explore");
  const sourceDir = await tempDir("org-explore-src");
  const otherDir = await tempDir("org-explore-other");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
    await writeFile(join(otherDir, "b.md"), "# B");
    store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
    const longNote = `背景口径：${"重点说明".repeat(700)}结尾标记XYZ`;
    const submitted: Array<{
      submissionId: string;
      botId: string;
      conversationId: string;
      message: string;
      hiddenInput?: boolean;
      queueMode?: string;
    }> = [];
    const cancelled: string[] = [];
    const service = {
      submit: async (input: {
        submissionId: string;
        botId: string;
        conversationId: string;
        message: string;
        hiddenInput?: boolean;
        queueMode?: "followup" | "steer";
      }) => {
        const { task } = store.beginSubmission(input);
        submitted.push(input);
        return { id: task.id, status: task.status };
      },
      cancel: async (taskId: string) => {
        cancelled.push(taskId);
        store.updateTask(taskId, "cancelled");
      },
    } as unknown as WorkbenchService;
    let organizer: WarehouseOrganizer;
    const warehouse = new WarehouseService(store, {
      onOrganize: async (sourceId, reason) => {
        await organizer.request(sourceId, { reason });
      },
    });
    organizer = new WarehouseOrganizer(service, warehouse, store, { retryDelayMs: 10 });

    const noted = await warehouse.addSource({
      kind: "local_dir",
      locator: sourceDir,
      name: "合同",
      note: longNote,
    });
    const other = await warehouse.addSource({
      kind: "local_dir",
      locator: otherDir,
      name: "报价单",
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const organizeMessage = submitted.find((entry) => entry.message.includes(noted.id))?.message;
    assert.ok(organizeMessage);
    // A note-only source still triggers curation, and the whole note reaches the curator (not cut at 1200 chars).
    assert.ok(organizeMessage.includes("结尾标记XYZ"));
    assert.ok(organizeMessage.includes("用户自己写的备注"));
    assert.ok(organizeMessage.includes("不要丢掉用户说的信息"));
    assert.equal(warehouse.organizeOf(noted.id).status, "organizing");
    assert.ok(warehouse.organizeOf(noted.id).taskId);
    assert.ok(warehouse.organizeOf(other.id).taskId);
    assert.notEqual(warehouse.organizeOf(noted.id).taskId, warehouse.organizeOf(other.id).taskId);

    // Make both sources idle again and give the other one a guide so compare can include it.
    warehouse.resetOrganize(noted.id);
    warehouse.resetOrganize(other.id);
    warehouse.setNote(other.id, "报价单说明书原文ABC");
    const exclude = submitted.length;

    const started = await organizer.requestExplore(noted.id, {
      compareSourceIds: [noted.id, other.id],
    });
    const exploreMessage = submitted.at(-1)!;
    assert.ok(exploreMessage.submissionId.startsWith(`warehouse-explore:${noted.id}:`));
    assert.equal(exploreMessage.hiddenInput, true);
    assert.equal(exploreMessage.queueMode, "followup");
    assert.notEqual(exploreMessage.conversationId, submitted[0]!.conversationId);
    const hidden = store.get<Conversation>("conversations", exploreMessage.conversationId);
    assert.equal(hidden?.warehouseExploreFor, noted.id);
    assert.equal(hidden?.title, "深度探索资料");
    assert.notEqual(hidden?.id, store.privateConversation(store.list<{ id: string }>("bots")[0]!.id).id);
    assert.ok(exploreMessage.message.includes("报价单"));
    assert.ok(exploreMessage.message.includes("报价单说明书原文ABC"));
    assert.ok(exploreMessage.message.includes("ask_user"));
    assert.ok(exploreMessage.message.includes("一次只问一个"));
    assert.ok(exploreMessage.message.includes("2~4 个选项"));
    assert.ok(exploreMessage.message.includes("timeoutSeconds"));
    assert.ok(exploreMessage.message.includes("不要改动这些被对比的资料"));
    const task = store.get<Task>("tasks", started.taskId);
    assert.equal(task?.title, "深度探索资料");
    assert.equal(warehouse.organizeOf(noted.id).explore?.status, "running");
    assert.equal(warehouse.organizeOf(noted.id).explore?.baseGuide, longNote);
    assert.equal(warehouse.organizeOf(noted.id).explore?.taskId, started.taskId);
    assert.equal(submitted.length, exclude + 1);

    // A second source explores at the same time without waiting on the first.
    const second = await organizer.requestExplore(other.id);
    const otherMessage = submitted.at(-1)!;
    assert.notEqual(otherMessage.conversationId, exploreMessage.conversationId);
    assert.ok(otherMessage.message.includes("只看这一份"));
    assert.ok(!otherMessage.message.includes("结尾标记XYZ"));
    assert.notEqual(second.taskId, started.taskId);
    assert.equal(warehouse.organizeOf(other.id).explore?.status, "running");

    // A task interrupted by an app restart becomes retryable with a clear reason.
    store.updateTask(started.taskId, "interrupted");
    organizer.reconcile(noted.id);
    const failed = warehouse.organizeOf(noted.id).explore;
    assert.equal(failed?.status, "failed");
    assert.equal(failed?.error, "应用重启后这次探索中断了，可以再试一次");

    // Retrying reuses the hidden conversation and the saved compare list.
    const retried = await organizer.requestExplore(noted.id);
    assert.equal(submitted.at(-1)!.conversationId, exploreMessage.conversationId);
    assert.ok(submitted.at(-1)!.message.includes("报价单说明书原文ABC"));
    assert.equal(warehouse.organizeOf(noted.id).explore?.status, "running");

    // Cancelling marks the explore cancelled and asks the service to cancel the task.
    const stopped = await organizer.cancelExplore(noted.id);
    assert.equal(stopped.taskId, retried.taskId);
    assert.deepEqual(cancelled, [retried.taskId]);
    assert.equal(warehouse.organizeOf(noted.id).explore?.status, "cancelled");
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
    await rm(otherDir, { recursive: true, force: true });
  }
});
