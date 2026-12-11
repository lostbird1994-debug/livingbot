import assert from "node:assert/strict";
import test from "node:test";
import type { Artifact, Run, SubmissionRecord, Task } from "./contracts.ts";
import {
  namedOfficeFiles,
  officeRoutingAppend,
  officeRoutingSection,
  turnOfficeFiles,
} from "./office-routing.ts";
import { WorkbenchStore } from "./store.ts";

/** The section for files a single turn named. */
function named(...names: string[]) {
  return officeRoutingSection(names.map((name) => ({ name, recalled: false })));
}

test("an attached workbook names the table skill instead of leaving the extension to be guessed", () => {
  const section = named("预算-2027.xlsx");
  assert.match(section, /这轮碰到本地表格「预算-2027\.xlsx」/);
  assert.match(section, /local-office-tables/);
  assert.match(section, /不要用 exec/);
});

test("each local format routes to its own skill", () => {
  assert.match(named("方案.docx"), /local-office-documents/);
  assert.match(named("合同.pdf"), /local-office-pdf/);
  assert.match(named("汇报.pptx"), /local-office-pptx/);
});

test("comma-separated data routes to the table skill, so it is not read with a hand-written parser", () => {
  assert.match(named("导出.csv"), /local-office-tables/);
  assert.match(named("台账.tsv"), /local-office-tables/);
});

test("two formats in one turn are both named, one line each", () => {
  const lines = named("报价.pdf", "清单.xlsx").split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /local-office-pdf/);
  assert.match(lines[1]!, /local-office-tables/);
});

test("repeats collapse and a long list is counted, not dumped", () => {
  const section = named("一月.xlsx", "一月.xlsx", "二月.xlsx", "三月.xlsx", "四月.xlsx");
  assert.match(section, /一月\.xlsx、二月\.xlsx、三月\.xlsx 等 4 个文件/);
  assert.equal(section.split("\n").length, 1);
});

test("a turn without a local Office file says nothing at all", () => {
  assert.equal(named(), "");
  assert.equal(named("笔记.md", "日志.txt", "图.png"), "");
});

test("a file named in the message routes the same way an attachment does", () => {
  assert.deepEqual(namedOfficeFiles("把「季度复盘.xlsx」里的公式补完"), ["季度复盘.xlsx"]);
  assert.deepEqual(namedOfficeFiles("按 D:\\报表\\8月.xlsm 的口径重算"), ["D:\\报表\\8月.xlsm"]);
  assert.deepEqual(namedOfficeFiles("看看 notes.md 就行"), []);
});

const minute = 60 * 1000;
const hour = 60 * minute;

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const sessionKey = `agent:atlas:explicit:livingbot-${conversation.id}`;
  const taskId = "task-1";
  const at = Date.UTC(2026, 11, 9, 1, 0);
  store.put<Task>("tasks", {
    id: taskId,
    botId: bot.id,
    conversationId: conversation.id,
    reportConversationId: conversation.id,
    title: "把费用明细做成预算表",
    status: "completed",
    createdAt: at,
    updatedAt: at,
  });
  store.put<Artifact>("artifacts", {
    id: "file-1",
    botId: bot.id,
    conversationId: conversation.id,
    name: "费用明细.xlsx",
    path: "/tmp/费用明细.xlsx",
    mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes: 1024,
    digest: "0".repeat(64),
    createdAt: at,
    origin: "attachment",
  });
  store.put<SubmissionRecord>("submissions", {
    id: "submission-1",
    taskId,
    sessionKey,
    message: "顺手把「补充表.csv」也整理了",
    state: "accepted",
    engineRunId: "run-1",
    createdAt: at,
    attachmentIds: ["file-1"],
  });
  store.put<Run>("runs", {
    id: "run-1",
    taskId,
    sessionKey,
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: at,
  });
  return { store, bot, conversation, sessionKey, at };
}

/** A later message in the same conversation, which is its own task and names no file by default. */
function followUp(
  store: WorkbenchStore,
  owner: { botId: string; conversationId: string; sessionKey: string },
  turn: { id: string; message: string; at: number; attachmentIds?: string[] },
) {
  const taskId = `task-${turn.id}`;
  const runId = `run-${turn.id}`;
  store.put<Task>("tasks", {
    id: taskId,
    botId: owner.botId,
    conversationId: owner.conversationId,
    reportConversationId: owner.conversationId,
    title: turn.message,
    status: "completed",
    createdAt: turn.at,
    updatedAt: turn.at,
  });
  store.put<SubmissionRecord>("submissions", {
    id: turn.id,
    taskId,
    sessionKey: owner.sessionKey,
    message: turn.message,
    state: "accepted",
    engineRunId: runId,
    createdAt: turn.at,
    ...(turn.attachmentIds ? { attachmentIds: turn.attachmentIds } : {}),
  });
  store.put<Run>("runs", {
    id: runId,
    taskId,
    sessionKey: owner.sessionKey,
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: turn.at,
  });
  return runId;
}

/** What the previous answer handed back. */
function delivered(
  store: WorkbenchStore,
  botId: string,
  conversationId: string,
  file: { name: string; at: number },
) {
  store.put<Artifact>("artifacts", {
    id: `delivered-${file.name}`,
    botId,
    conversationId,
    name: file.name,
    path: `/tmp/${file.name}`,
    mediaType: "application/octet-stream",
    bytes: 1024,
    digest: "1".repeat(64),
    createdAt: file.at,
    origin: "delivery",
  });
}

test("the turn's own files are the attachments plus the names in its message", () => {
  const { store } = fixture();
  assert.deepEqual(
    turnOfficeFiles(store, "run-1").map((file) => file.name),
    ["费用明细.xlsx", "补充表.csv"],
  );
  const append = officeRoutingAppend(store, "run-1");
  assert.match(append, /local-office-tables/);
  assert.match(append, /费用明细\.xlsx、补充表\.csv/);
  assert.match(append, /这轮碰到/);
});

test("a run the store has never seen contributes nothing", () => {
  const { store } = fixture();
  assert.deepEqual(turnOfficeFiles(store, "run-unknown"), []);
  assert.equal(officeRoutingAppend(store, "run-unknown"), "");
});

test("a follow-up that names no file still routes to the file the last answer delivered", () => {
  const { store, bot, conversation, sessionKey, at } = fixture();
  const owner = { botId: bot.id, conversationId: conversation.id, sessionKey };
  delivered(store, bot.id, conversation.id, { name: "归口_公式版_v15.xlsx", at: at + 5 * minute });
  const runId = followUp(store, owner, {
    id: "submission-2",
    message: "其中：考核目标；差异（扣非 − 目标） 这两行删除",
    at: at + 6 * minute,
  });
  const append = officeRoutingAppend(store, runId);
  assert.match(append, /本会话刚在改本地表格「归口_公式版_v15\.xlsx」/);
  assert.match(append, /local-office-tables/);
  assert.doesNotMatch(append, /这轮碰到/);
});

test("a file the conversation only named earlier is still routed to", () => {
  const { store, bot, conversation, sessionKey, at } = fixture();
  const owner = { botId: bot.id, conversationId: conversation.id, sessionKey };
  const runId = followUp(store, owner, {
    id: "submission-2",
    message: "这两行删除",
    at: at + 20 * minute,
  });
  assert.match(officeRoutingAppend(store, runId), /本会话刚在改本地表格「费用明细\.xlsx」/);
});

test("a conversation that has moved on to another format keeps both routes, one line each", () => {
  const { store, bot, conversation, sessionKey, at } = fixture();
  const owner = { botId: bot.id, conversationId: conversation.id, sessionKey };
  delivered(store, bot.id, conversation.id, { name: "说明.docx", at: at + 5 * minute });
  const runId = followUp(store, owner, {
    id: "submission-2",
    message: "第三条改一下",
    at: at + 6 * minute,
  });
  const lines = officeRoutingAppend(store, runId).split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /本会话刚在改本地Word 文档「说明\.docx」/);
  assert.match(lines[1]!, /本会话刚在改本地表格/);
});

test("a file the turn named itself is not shadowed by an older one of the same format", () => {
  const { store, bot, conversation, sessionKey, at } = fixture();
  const owner = { botId: bot.id, conversationId: conversation.id, sessionKey };
  const runId = followUp(store, owner, {
    id: "submission-2",
    message: "按「新表.xlsx」的口径重算",
    at: at + minute,
  });
  const append = officeRoutingAppend(store, runId);
  assert.match(append, /这轮碰到本地表格「新表\.xlsx」/);
  assert.doesNotMatch(append, /费用明细\.xlsx/);
});

test("a turn that arrives long after the file was last touched routes nothing", () => {
  const { store, bot, conversation, sessionKey, at } = fixture();
  const owner = { botId: bot.id, conversationId: conversation.id, sessionKey };
  delivered(store, bot.id, conversation.id, { name: "归口_v15.xlsx", at: at + 5 * minute });
  const runId = followUp(store, owner, {
    id: "submission-2",
    message: "看一下 11 月的存货库龄表和科目余额表对得上吗",
    at: at + 5 * minute + 2 * hour,
  });
  assert.equal(officeRoutingAppend(store, runId), "");
});

test("a delivered picture is not an Office file, so the table stays the one being named", () => {
  const { store, bot, conversation, sessionKey, at } = fixture();
  const owner = { botId: bot.id, conversationId: conversation.id, sessionKey };
  delivered(store, bot.id, conversation.id, { name: "截图.png", at: at + 5 * minute });
  const runId = followUp(store, owner, {
    id: "submission-2",
    message: "这两处改一下",
    at: at + 6 * minute,
  });
  const append = officeRoutingAppend(store, runId);
  assert.doesNotMatch(append, /截图\.png/);
  assert.match(append, /本会话刚在改本地表格「费用明细\.xlsx」/);
});
