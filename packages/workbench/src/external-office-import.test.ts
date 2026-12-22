import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  externalOfficeImportAppend,
  importExternalOfficeFiles,
  officePathsInMessage,
} from "./external-office-import.ts";
import type { Run, SubmissionRecord } from "./contracts.ts";
import { WorkbenchStore } from "./store.ts";
import { Workspaces } from "./workspaces.ts";

test("Office paths written in a message are read whether quoted or bare", () => {
  assert.deepEqual(
    officePathsInMessage("把 '/Users/me/Desktop/预算 2027.xlsx' 和 /tmp/清单.csv 合成一份，顺便看看 ~/Desktop/方案.pdf。忽略 notes.md"),
    ["/Users/me/Desktop/预算 2027.xlsx", "/tmp/清单.csv", "~/Desktop/方案.pdf"],
  );
});

test("an Office file outside the workspace is copied into tasks with its original untouched", async () => {
  const root = await mkdtemp(join(tmpdir(), "office-import-"));
  const desktop = join(root, "Desktop");
  await mkdir(desktop);
  const source = join(desktop, "预算.xlsx");
  await writeFile(source, "original-bytes");
  const store = new WorkbenchStore(":memory:");
  const workspaces = new Workspaces(join(root, "workspaces"));
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  store.put<SubmissionRecord>("submissions", {
    id: "submission-1",
    taskId: "task-1",
    sessionKey: "session",
    message: `帮我把 ${source} 填好`,
    state: "accepted",
    engineRunId: "run-1",
    createdAt: 1,
  });
  store.put<Run>("runs", {
    id: "run-1",
    taskId: "task-1",
    sessionKey: "session",
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: 1,
  });
  const imported = await importExternalOfficeFiles({ store, workspaces, bot, runId: "run-1" });
  assert.equal(imported.length, 1);
  const file = imported[0]!;
  assert.equal(file.source, source);
  assert.match(file.relative, /^tasks\/导入-\d{8}-\d{4}-预算\/预算\.xlsx$/);
  assert.equal(await readFile(file.target, "utf8"), "original-bytes");
  assert.equal(await readFile(source, "utf8"), "original-bytes");
  // A second guidance read for the same run reuses the same copy instead of adding another.
  const again = await importExternalOfficeFiles({ store, workspaces, bot, runId: "run-1" });
  assert.deepEqual(again, imported);
  const text = externalOfficeImportAppend(imported);
  assert.match(text, /原件不动/);
  assert.match(text, /工作区副本：tasks\/导入-/);
  assert.match(text, /不要用原路径/);
  assert.match(text, /livingbot_deliver_file/);
  store.close();
});

test("a file already inside the Bot workspace is not copied again", async () => {
  const root = await mkdtemp(join(tmpdir(), "office-import-inside-"));
  const workspaces = new Workspaces(join(root, "workspaces"));
  const base = await workspaces.prepare("atlas");
  const existing = join(base, "tasks", "已有.xlsx");
  await writeFile(existing, "inside");
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  store.put<SubmissionRecord>("submissions", {
    id: "submission-1",
    taskId: "task-1",
    sessionKey: "session",
    message: `继续改 ${existing}`,
    state: "accepted",
    engineRunId: "run-1",
    createdAt: 1,
  });
  store.put<Run>("runs", {
    id: "run-1",
    taskId: "task-1",
    sessionKey: "session",
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: 1,
  });
  assert.deepEqual(await importExternalOfficeFiles({ store, workspaces, bot, runId: "run-1" }), []);
  store.close();
});
