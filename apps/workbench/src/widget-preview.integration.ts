import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { launchWorkbench } from "./main.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import type { Message, Task } from "../../../packages/workbench/src/contracts.ts";

// Verifies the deterministic widget preview check end to end:
// a pinned show_widget is rendered by workbench (360px + 960px) before the tool
// returns, and the report text plus two JPEG screenshots are appended to the
// tool result the model sees on its next turn.

const { values } = parseArgs({ options: { "kernel-entry": { type: "string" }, keep: { type: "boolean" } } });
if (!values["kernel-entry"]) throw new Error("--kernel-entry is required");
const kernelEntry = resolve(values["kernel-entry"]);
await mkdir("local/test-fixtures", { recursive: true });
const root = await mkdtemp(resolve("local/test-fixtures/native-widget-preview-"));
const application = join(root, "application");
await mkdir(application);
const seed = new WorkbenchStore(join(application, "workbench.sqlite"));
const bot = seed.createBot({ name: "Atlas", agentId: "atlas" });
const conversation = seed.privateConversation(bot.id);
seed.close();

const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const badSource = `<div class="card"><h2>每日帖子</h2>
<img src="/Users/someone/cover.jpg" alt="封面">
<p class="muted">一张没有转成 data URL 的封面图。</p></div>`;
const goodSource = `<div class="card"><h2>每日帖子</h2>
<img src="${pixel}" alt="封面" width="48" height="48">
<p class="muted">内嵌 data URL 的封面图。</p></div>`;

const requests: Record<string, unknown>[] = [];
const marker = (turn: number) => `把每日帖子组件固定到看板（第 ${turn} 次）。`;
let currentSource: string | undefined;
let currentTurn = 0;
const model = createServer(async (request, response) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const input = JSON.parse(Buffer.concat(chunks).toString()) as {
      messages: { role: string; content?: unknown }[];
    };
    requests.push(input as unknown as Record<string, unknown>);
    const asked = input.messages.findLastIndex(
      (message) => message.role === "user" && JSON.stringify(message.content ?? "").includes("把每日帖子组件固定到看板"),
    );
    const returned = asked >= 0 && input.messages.slice(asked + 1).some((message) => message.role === "tool");
    const delta = returned || !currentSource
      ? { role: "assistant", content: "看板组件已生成。" }
      : {
          role: "assistant",
          tool_calls: [{
            index: 0,
            id: randomUUID(),
            type: "function",
            function: {
              name: "dispatch_action",
              arguments: JSON.stringify({
                id: "show_widget",
                args: { title: "AI 信息源 · 每日帖子", name: "ai-feed", pin: true, widget_code: currentSource },
              }),
            },
          }],
        };
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [part, finish] of [[delta, null], [{}, returned || !currentSource ? "stop" : "tool_calls"]]) {
      response.write(`data: ${JSON.stringify({
        id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "synthetic",
        choices: [{ index: 0, delta: part, finish_reason: finish }],
      })}\n\n`);
    }
    response.end("data: [DONE]\n\n");
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
});
await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));

let app: Awaited<ReturnType<typeof launchWorkbench>> | undefined;
const scenarios: string[] = [];
let failure: string | undefined;

async function runTurn(source: string) {
  currentSource = source;
  currentTurn += 1;
  const since = requests.length;
  const task = await app!.service.submit({
    submissionId: randomUUID(), botId: bot.id, conversationId: conversation.id,
    message: marker(currentTurn),
  });
  await new Promise<void>((done, reject) => {
    const store = app!.store;
    const timer = setTimeout(() => { store.off("event", changed); reject(new Error("Widget task deadline exceeded")); }, 60_000);
    function changed() {
      const state = store.get<Task>("tasks", task.id)?.status;
      if (state !== "completed" && state !== "failed") return;
      clearTimeout(timer); store.off("event", changed);
      if (state === "completed") done(); else reject(new Error("Widget task failed"));
    }
    store.on("event", changed); changed();
  });
  const askedIn = (entry: Record<string, unknown>) => {
    const messages = (entry as { messages?: { role?: string; content?: unknown }[] }).messages ?? [];
    const index = messages.findLastIndex(
      (message) => message.role === "user" && JSON.stringify(message.content ?? "").includes(marker(currentTurn)),
    );
    return index >= 0 ? messages.slice(index + 1) : undefined;
  };
  const followed = requests.slice(since).find((entry) => {
    const fresh = askedIn(entry);
    return Boolean(fresh?.some((message) => message.role === "tool" && JSON.stringify(message.content ?? "").includes("看板组件自检")));
  });
  assert.ok(followed, "the next model request should carry the widget preview report");
  const fresh = askedIn(followed)!;
  const toolMessage = fresh.find((message) => message.role === "tool" && JSON.stringify(message.content ?? "").includes("看板组件自检"))!;
  const imageMessages = fresh.filter((message) => message.role === "user" && JSON.stringify(message.content ?? "").includes("image_url"));
  const imageMessage = imageMessages.at(-1);
  const images = ((imageMessage?.content as { type?: string; image_url?: { url?: string } }[]) ?? [])
    .filter((part) => part.type === "image_url")
    .map((part) => part.image_url?.url ?? "");
  return { toolText: String(toolMessage.content), images, message: app!.store.messages(conversation.id).at(-1) as Message };
}

try {
  app = await launchWorkbench({
    root: application, nodeExecutable: process.execPath, kernelEntry,
    connection: {
      id: "synthetic", api: "openai-completions", apiKey: "synthetic",
      baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
      model: "synthetic", input: ["text", "image"], contextWindow: 64_000, maxTokens: 1000,
    },
  });
  const nativeToken = (
    JSON.parse(await readFile(app.paths.config, "utf8")) as {
      plugins?: { entries?: { livingbot?: { config?: { token?: string } } } };
    }
  )?.plugins?.entries?.livingbot?.config?.token;

  // Route-level contract: unauthenticated rejected, malformed rejected, authenticated returns two shots.
  const checkUrl = `${app.url}/api/kernel/widget-preview-check`;
  assert.equal((await fetch(checkUrl, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  if (nativeToken) {
    const unauthorizedBody = await fetch(checkUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong" },
      body: JSON.stringify({ html: "<p>x</p>" }),
    });
    assert.equal(unauthorizedBody.status, 401);
    const badBody = await fetch(checkUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${nativeToken}` },
      body: JSON.stringify({}),
    });
    assert.equal(badBody.status, 400);
    const okBody = await fetch(checkUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${nativeToken}` },
      body: JSON.stringify({ html: "<div class='card'>ok</div>", title: "路由自检" }),
    });
    assert.equal(okBody.status, 200);
    const payload = (await okBody.json()) as { ok: boolean; problems: string[]; shots: { width: number; data: string; mimeType: string }[] };
    assert.equal(payload.ok, true, JSON.stringify(payload.problems));
    assert.deepEqual(payload.shots.map((shot) => shot.width), [360, 960]);
    assert.ok(payload.shots.every((shot) => shot.mimeType === "image/jpeg" && shot.data.length > 500));
    scenarios.push("widget-preview-route-authenticates-validates-and-returns-two-screenshots");
  } else {
    scenarios.push("widget-preview-route-token-unavailable-from-test-harness");
  }

  // Bad widget: non-data image is reported and the model still receives both screenshots.
  const bad = await runTurn(badSource);
  assert.match(bad.toolText, /【看板组件自检】/);
  assert.match(bad.toolText, /图片显示不出来：1 张图片的地址不是 data:/);
  assert.match(bad.toolText, /\/Users\/someone\/cover\.jpg/);
  assert.match(bad.toolText, /侧边栏分屏（360px）/);
  assert.match(bad.toolText, /看板全屏展开（960px）/);
  assert.match(bad.toolText, /先修好这些问题，再重新调用 show_widget/);
  assert.equal(bad.images.length, 2, JSON.stringify(bad.images.map((url) => url.slice(0, 40))));
  assert.ok(bad.images.every((url) => url.startsWith("data:image/jpeg;base64,") && url.length > 2000));
  scenarios.push("bad-widget-report-and-two-jpeg-screenshots-reach-the-model");

  // The widget itself still lands on the canvas with the sandbox CSP.
  const message = bad.message!;
  const widget = message.blocks.find((block) => block.kind === "widget");
  assert.ok(widget?.kind === "widget", JSON.stringify(message));
  const view = await app.kernel.request<{ html: string }>("canvas.document.view", {
    docId: widget.docId, sessionKey: widget.sessionKey,
  });
  assert.ok(view.html.includes("Content-Security-Policy"));
  scenarios.push("pinned-widget-persists-to-the-canvas");

  // Good widget: data URL image renders, the report says no problems found.
  const good = await runTurn(goodSource);
  assert.match(good.toolText, /自动检查没有发现坏图、横向溢出或脚本报错/);
  assert.doesNotMatch(good.toolText, /发现的问题/);
  assert.equal(good.images.length, 2);
  scenarios.push("good-widget-report-says-clean-and-includes-two-jpeg-screenshots");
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
