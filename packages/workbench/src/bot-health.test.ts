import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { BotHealth } from "./bot-health.ts";
import type { Bot, Message, Run, Task } from "./contracts.ts";
import { WorkbenchService } from "./service.ts";
import type { KernelControl } from "./service.ts";
import { WorkbenchStore } from "./store.ts";
import { Workspaces } from "./workspaces.ts";

async function fixture() {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/health-");
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example" });
  const conversation = store.privateConversation(bot.id);
  const sessionKey = store.engineSessionKey(conversation.id, bot.id);
  const task = store.put<Task>("tasks", {
    id: "task-health",
    botId: bot.id,
    conversationId: conversation.id,
    reportConversationId: conversation.id,
    title: "Bot 体检",
    status: "running",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  store.put<Run>("runs", {
    id: "run-health",
    taskId: task.id,
    sessionKey,
    generation: 1,
    state: "running",
    lastSequence: -1,
    createdAt: Date.now(),
  });
  const workspaces = new Workspaces(join(process.cwd(), root, "bots"));
  const workspace = join(workspaces.root, bot.agentId);
  await mkdir(workspace, { recursive: true });
  const kernel = Object.assign(new EventEmitter(), {
    generation: 1,
    phase: "ready",
    send: async () => ({ runId: "unused", status: "started" }),
    abort: async () => ({ aborted: true }),
    request: async () => [],
  }) as unknown as KernelControl;
  const service = new WorkbenchService(store, kernel);
  const health = new BotHealth(service, workspaces, {
    recoveryRoot: join(process.cwd(), root, "health-revisions"),
  });
  const authority = { agentId: bot.agentId, sessionKey, runId: "run-health" };
  return { store, bot: bot as Bot, conversation, workspace, health, authority };
}

test("a health write keeps the previous text, returns both sides and answers with a card", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.workspace, "notes.md"), "旧内容\n");
    const read = (await f.health.invoke({
      ...f.authority, operation: "read_file", path: "notes.md",
    })) as { digest: string; content: string };
    assert.equal(read.content, "旧内容\n");

    const written = (await f.health.invoke({
      ...f.authority, operation: "write_file", path: "notes.md",
      digest: read.digest, content: "新内容\n",
    })) as { before: string; after: string; backup: string; digest: string };
    assert.equal(written.before, "旧内容\n");
    assert.equal(written.after, "新内容\n");
    assert.equal(await readFile(join(f.workspace, "notes.md"), "utf8"), "新内容\n");
    assert.equal(await readFile(written.backup, "utf8"), "旧内容\n");

    const message = f.store
      .messages(f.conversation.id)
      .find((item: Message) => item.blocks.some((block) => block.kind === "file_change"));
    assert.ok(message, "expected a file change card");
    assert.deepEqual(message.blocks[0], {
      id: "file-change",
      kind: "file_change",
      path: "notes.md",
      backup: written.backup,
      before: "旧内容\n",
      after: "新内容\n",
    });

    await assert.rejects(
      f.health.invoke({
        ...f.authority, operation: "write_file", path: "notes.md",
        digest: read.digest, content: "覆盖\n",
      }),
      /文件已变化/,
    );
    assert.equal(await readFile(join(f.workspace, "notes.md"), "utf8"), "新内容\n");
  } finally {
    f.store.close();
  }
});

test("a new file needs the absent digest and still gets both sides", async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      f.health.invoke({
        ...f.authority, operation: "write_file", path: "created.md", content: "正文\n",
      }),
      /内容不完整|请提供/,
    );
    const created = (await f.health.invoke({
      ...f.authority, operation: "write_file", path: "created.md",
      digest: "absent", content: "正文\n",
    })) as { before: string; after: string; backup?: string };
    assert.equal(created.before, "");
    assert.equal(created.after, "正文\n");
    assert.equal(created.backup, undefined);
    assert.equal(await readFile(join(f.workspace, "created.md"), "utf8"), "正文\n");
  } finally {
    f.store.close();
  }
});
