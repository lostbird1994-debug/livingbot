import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { launchWorkbench } from "./main.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import type { Task } from "../../../packages/workbench/src/contracts.ts";

const { values } = parseArgs({ options: { "kernel-entry": { type: "string" } } });
if (!values["kernel-entry"]) throw new Error("--kernel-entry is required");
await mkdir("local/test-fixtures", { recursive: true });
const root = await mkdtemp(resolve("local/test-fixtures/native-board-"));
const application = join(root, "application");
await mkdir(application);
const seed = new WorkbenchStore(join(application, "workbench.sqlite"));
const bot = seed.createBot({ name: "Atlas", agentId: "atlas" });
const conversation = seed.privateConversation(bot.id);
seed.close();

const source = (heading: string) => `<div class="card"><h2>${heading}</h2><button id="increment">增加</button><output id="count">0</output>
<script>let count=0;document.getElementById("increment").onclick=()=>document.getElementById("count").textContent=String(++count);</script></div>`;
const requests: unknown[] = [];
const model = createServer(async (request, response) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const input = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(input);
    const messages = input.messages as { role: string; content: unknown }[];
    const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
    const userTexts = messages
      .filter((message) => message.role === "user")
      .map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)));
    const refreshRequested = userTexts.some((text) => text.includes("刷新看板"));
    const pinRequested = userTexts.some((text) => text.includes("固定到看板"));
    const returned = messages.slice(lastUserIndex + 1).some((message) => message.role === "tool");
    let delta;
    if ((pinRequested || refreshRequested) && !returned) {
      delta = {
        role: "assistant", tool_calls: [{
          index: 0, id: randomUUID(), type: "function", function: {
            name: "dispatch_action", arguments: JSON.stringify({
              id: "show_widget",
              args: {
                title: "交互计数",
                widget_code: source(refreshRequested ? "看板计数 v2" : "看板计数"),
                pin: true, name: "counter", size: "md",
              },
            }),
          },
        }],
      };
    } else if (refreshRequested) {
      delta = { role: "assistant", content: "NO_REPLY" };
    } else {
      delta = { role: "assistant", content: "已把计数器固定到看板。" };
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [part, finish] of [[delta, null], [{}, returned || !(pinRequested || refreshRequested) ? "stop" : "tool_calls"]]) {
      response.write(`data: ${JSON.stringify({
        id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "synthetic",
        choices: [{ index: 0, delta: part, finish_reason: finish }],
      })}\n\n`);
    }
    response.end("data: [DONE]\n\n");
  } catch (error) { response.writeHead(500); response.end(String(error)); }
});
await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
let app: Awaited<ReturnType<typeof launchWorkbench>> | undefined;
const scenarios: string[] = [];
let failure: string | undefined;
async function waitForTask(taskId: string, timeoutMs = 60_000): Promise<void> {
  await new Promise<void>((done, reject) => {
    const store = app!.store;
    const timer = setTimeout(() => {
      store.off("event", changed);
      reject(new Error(`Task ${taskId} deadline exceeded`));
    }, timeoutMs);
    function changed() {
      const state = store.get<Task>("tasks", taskId)?.status;
      if (state !== "completed" && state !== "failed" && state !== "cancelled") return;
      clearTimeout(timer);
      store.off("event", changed);
      if (state === "completed") done();
      else reject(new Error(`Task ${taskId} ended ${state}`));
    }
    store.on("event", changed);
    changed();
  });
}
async function launch() {
  return launchWorkbench({
    root: application, nodeExecutable: process.execPath, kernelEntry: resolve(values["kernel-entry"]!),
    remote: false,
    connection: {
      id: "synthetic", api: "openai-completions", apiKey: "synthetic",
      baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
      model: "synthetic", contextWindow: 64_000, maxTokens: 1000,
    },
  });
}
try {
  app = await launch();
  const auth = JSON.parse(await readFile(app.authPath, "utf8"));
  const headers = { authorization: `Bearer ${auth.token}` };
  const jsonHeaders = { ...headers, "content-type": "application/json" };

  // 1. A pinned show_widget creates the session board.
  const pinTask = await app.service.submit({
    submissionId: randomUUID(), botId: bot.id, conversationId: conversation.id,
    message: "把这个计数器固定到看板。",
  });
  await waitForTask(pinTask.id);
  const boardPath = `${app.url}/api/conversations/${conversation.id}/board`;
  assert.equal((await fetch(boardPath)).status, 401);
  const boardResponse = await fetch(boardPath, { headers });
  assert.equal(boardResponse.status, 200);
  const board = await boardResponse.json();
  assert.equal(board.widgets.length, 1, JSON.stringify(board));
  const pinned = board.widgets[0];
  assert.equal(pinned.name, "counter");
  assert.equal(pinned.contentKind, "html");
  assert.equal(pinned.title, "交互计数");
  assert.equal(pinned.frameUrl, undefined);
  assert.equal(board.presentation, "split");
  scenarios.push("pinned-show-widget-creates-session-board-through-kernel");

  // 2. The product proxy serves the widget HTML; foreign and hidden targets stay closed.
  const documentPath = `${boardPath}/widgets/counter/document`;
  assert.equal((await fetch(documentPath)).status, 401);
  const documentResponse = await fetch(documentPath, { headers });
  assert.equal(documentResponse.status, 200);
  const boardDocument = await documentResponse.json();
  assert.ok(boardDocument.html.includes("看板计数"));
  assert.ok(typeof boardDocument.ticket === "string" && boardDocument.ticket.length > 0);
  assert.equal((await fetch(`${boardPath}/widgets/foreign/document`, { headers })).status, 404);
  const group = app.store.createConversation("group", [bot.id], "看板测试群");
  assert.equal((await fetch(`${app.url}/api/conversations/${group.id}/board`, { headers })).status, 404);
  const hidden = app.store.createConversation("private", [bot.id], "隐藏会话");
  app.store.put("conversations", { ...hidden, helperFor: bot.id });
  assert.equal((await fetch(`${app.url}/api/conversations/${hidden.id}/board`, { headers })).status, 404);
  const other = app.store.createConversation("private", [bot.id], "另一个私聊");
  const otherBoard = await (await fetch(`${app.url}/api/conversations/${other.id}/board`, { headers })).json();
  assert.equal(otherBoard.widgets.length, 0);
  assert.equal((await fetch(`${app.url}/api/conversations/${other.id}/board/widgets/counter/document`, { headers })).status, 404);
  scenarios.push("board-routes-reject-unauthenticated-groups-hidden-and-foreign-conversations");

  // 3. Layout writeback accepts only whitelisted geometry operations.
  const layoutResponse = await fetch(`${boardPath}/layout`, {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({ ops: [{ kind: "widget_resize", name: "counter", sizeW: 4, sizeH: 5 }] }),
  });
  assert.equal(layoutResponse.status, 200, await layoutResponse.clone().text());
  const laidOut = await layoutResponse.json();
  assert.equal(laidOut.widgets[0].sizeW, 4);
  assert.equal(laidOut.widgets[0].sizeH, 5);
  const forbidden = await fetch(`${boardPath}/layout`, {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({ ops: [{ kind: "widget_put", name: "x" }] }),
  });
  assert.equal(forbidden.status, 400);
  scenarios.push("board-layout-writeback-allows-only-whitelisted-ops");

  // 4. The default presentation is stored on the session row.
  const prefResponse = await fetch(`${boardPath}/presentation`, {
    method: "PATCH", headers: jsonHeaders,
    body: JSON.stringify({ presentation: "expanded" }),
  });
  assert.equal(prefResponse.status, 200);
  assert.deepEqual(await prefResponse.json(), { presentation: "expanded" });
  const boardAfterPref = await (await fetch(boardPath, { headers })).json();
  assert.equal(boardAfterPref.presentation, "expanded");
  scenarios.push("board-presentation-persists-in-session-metadata");

  // 5. A scheduled refresh updates the same-name widget and stays out of the chat.
  const messagesBefore = app.store.messages(conversation.id).length;
  const routine = await app.service.routines!.create({
    id: "board-refresh-test", botId: bot.id, conversationId: conversation.id,
    name: "刷新看板", message: "刷新看板计数器数据", schedule: { kind: "every", everyMs: 3_600_000 },
  });
  await app.service.routines!.testRun(routine.id, routine.revision!);
  const refreshDeadline = Date.now() + 90_000;
  let refreshedHtml = "";
  while (Date.now() < refreshDeadline) {
    const response = await fetch(documentPath, { headers });
    if (response.status === 200) {
      const body = await response.json();
      if (typeof body.html === "string" && body.html.includes("看板计数 v2")) {
        refreshedHtml = body.html;
        break;
      }
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  assert.ok(refreshedHtml.includes("看板计数 v2"), "scheduled refresh updated the board widget in place");
  const routineDone = Date.now() + 60_000;
  while (Date.now() < routineDone) {
    const task = app.store.list<Task>("tasks", -1).find((entry) => entry.routine?.id === routine.id);
    if (task && (task.status === "completed" || task.status === "failed")) break;
    await new Promise((done) => setTimeout(done, 300));
  }
  const messagesAfter = app.store.messages(conversation.id);
  assert.equal(
    messagesAfter.slice(messagesBefore).some((message) => JSON.stringify(message.blocks).includes("NO_REPLY")),
    false,
    "silent scheduled refresh must not surface a chat reply",
  );
  scenarios.push("scheduled-refresh-updates-widget-without-chat-reply");

  // 6. Board, layout, presentation and the refreshed widget survive a restart.
  const finalLayout = await fetch(`${boardPath}/layout`, {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({ ops: [{ kind: "widget_resize", name: "counter", sizeW: 4, sizeH: 5 }] }),
  });
  assert.equal(finalLayout.status, 200, await finalLayout.clone().text());
  await app.close();
  app = await launch();
  const restartedAuth = JSON.parse(await readFile(app.authPath, "utf8"));
  const restartedHeaders = { authorization: `Bearer ${restartedAuth.token}` };
  const persistedBoard = await (await fetch(`${app.url}/api/conversations/${conversation.id}/board`, {
    headers: restartedHeaders,
  })).json();
  assert.equal(persistedBoard.widgets.length, 1);
  assert.equal(persistedBoard.widgets[0].sizeW, 4);
  assert.equal(persistedBoard.widgets[0].sizeH, 5);
  assert.equal(persistedBoard.presentation, "expanded");
  const persistedDocument = await (await fetch(`${app.url}/api/conversations/${conversation.id}/board/widgets/counter/document`, {
    headers: restartedHeaders,
  })).json();
  assert.ok(persistedDocument.html.includes("看板计数 v2"));
  scenarios.push("board-layout-presentation-and-refreshed-widget-survive-restart");
} catch (error) {
  failure = error instanceof Error ? error.stack : String(error);
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  model.closeAllConnections();
  await new Promise<void>((done) => model.close(() => done()));
  await writeFile(join(root, "evidence.json"), JSON.stringify({ scenarios, failure, requests }, null, 2), { mode: 0o600, flag: "wx" });
  console.log({ root, scenarios, failure });
}
