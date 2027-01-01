import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SubmissionRecord, Task } from "../../../packages/workbench/src/contracts.ts";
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

test("organizer curates note-only sources with the whole note in the prompt", async () => {
  const dataDir = await tempDir("org-note");
  const sourceDir = await tempDir("org-note-src");
  const store = new WorkbenchStore(join(dataDir, "test.sqlite"));
  try {
    await writeFile(join(sourceDir, "a.md"), "# A");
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
    await new Promise((resolve) => setTimeout(resolve, 120));
    const organizeMessage = submitted.find((entry) => entry.message.includes(noted.id))?.message;
    assert.ok(organizeMessage);
    // A note-only source still triggers curation, and the whole note reaches the curator (not cut at 1200 chars).
    assert.ok(organizeMessage.includes("结尾标记XYZ"));
    assert.ok(organizeMessage.includes("用户自己写的备注"));
    assert.ok(organizeMessage.includes("不要丢掉用户说的信息"));
    assert.equal(warehouse.organizeOf(noted.id).status, "organizing");
    assert.ok(warehouse.organizeOf(noted.id).taskId);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  }
});
