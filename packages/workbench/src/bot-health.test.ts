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
  store.put<Message>("messages", {
    id: "engine:run-health",
    conversationId: conversation.id,
    botId: bot.id,
    role: "assistant",
    taskId: task.id,
    runId: "run-health",
    blocks: [],
    final: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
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
    trashRoot: join(process.cwd(), root, "Trash"),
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
    assert.equal(message.id, "engine:run-health", "the change joins the turn's own reply");
    assert.equal(f.store.messages(f.conversation.id).length, 1, "no separate card message is created");
    const card = message.blocks[0];
    assert.ok(card && card.kind === "file_change");
    assert.match(card.id, /^file-change:/u);
    assert.deepEqual({ ...card, id: "file-change" }, {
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

test("a trash move checks the digest and keeps the file recoverable outside the workspace", async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.workspace, "tasks"), { recursive: true });
    await writeFile(join(f.workspace, "tasks", "old.md"), "旧版本\n");
    const info = (await f.health.invoke({
      ...f.authority, operation: "file_info", path: "tasks/old.md",
    })) as { digest: string };
    await writeFile(join(f.workspace, "tasks", "old.md"), "后来改过\n");
    await assert.rejects(
      f.health.invoke({
        ...f.authority, operation: "trash_file", path: "tasks/old.md", digest: info.digest,
      }),
      /文件已变化/,
    );
    assert.equal(await readFile(join(f.workspace, "tasks", "old.md"), "utf8"), "后来改过\n");

    const current = (await f.health.invoke({
      ...f.authority, operation: "file_info", path: "tasks/old.md",
    })) as { digest: string };
    const moved = (await f.health.invoke({
      ...f.authority, operation: "trash_file", path: "tasks/old.md", digest: current.digest,
    })) as { path: string; recovery: string };
    assert.equal(moved.path, "tasks/old.md");
    assert.equal(await readFile(moved.recovery, "utf8"), "后来改过\n");
    await assert.rejects(readFile(join(f.workspace, "tasks", "old.md"), "utf8"), /ENOENT/);
  } finally {
    f.store.close();
  }
});
