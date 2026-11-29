import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launchWorkbench } from "./main.ts";
import { preparePaths, runtimePaths } from "../../../packages/kernel-runtime/src/paths.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";

// Deterministic native review with evidence larger than the former 32 KiB read cap.
// No external provider, production configuration, or user conversations are used.
await mkdir("local/test-fixtures", { recursive: true });
const root = await mkdtemp(resolve("local/test-fixtures/model-budgets-"));
const paths = runtimePaths(join(root, "application"));
await preparePaths(paths);
const seed = new WorkbenchStore(join(paths.root, "workbench.sqlite"));
const bot = seed.createBot({ name: "Atlas", agentId: "atlas" });
seed.close();
const requests: { review: boolean; maxTokens: number; bytes: number; tools: string[] }[] = [];
let reviewCalls = 0;
let resolveReview: () => void;
const reviewed = new Promise<void>((done) => { resolveReview = done; });
const content = [
  "---", "name: synthetic-ledger-check",
  "description: Verify a synthetic ledger before publishing it.", "---", "",
  "# Synthetic ledger check", "",
  "1. Read the source rows.", "2. Reconcile the row sum against the recorded total.",
  "3. Publish only the reconciled synthetic result.", "",
].join("\n");
const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const body = JSON.parse(Buffer.concat(chunks).toString());
  const review = body.messages.some((message: { content: unknown }) =>
    JSON.stringify(message.content).includes("Background skill review."));
  requests.push({
    review, maxTokens: body.max_tokens ?? body.max_completion_tokens,
    bytes: Buffer.byteLength(JSON.stringify(body.messages)),
    tools: (body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name),
  });
  let call: unknown;
  if (review) {
    reviewCalls++;
    if (reviewCalls <= 2) {
      const args = reviewCalls === 1 ? { action: "list" } : {
        action: "create", name: "synthetic-ledger-check", content,
        reason: "Preserve the synthetic reconciliation method.",
      };
      call = {
        index: 0, id: `synthetic-review-${reviewCalls}`, type: "function",
        function: { name: "skill_workshop", arguments: JSON.stringify(args) },
      };
    }
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const [delta, finishReason] of [
    [{ role: "assistant", ...(call ? { tool_calls: [call] } : { content: "Synthetic task completed." }) }, null],
    [{}, call ? "tool_calls" : "stop"],
  ]) response.write(`data: ${JSON.stringify({
    id: randomUUID(), object: "chat.completion.chunk", created: 1, model: "synthetic",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`);
  response.end("data: [DONE]\n\n");
  if (review && !call) resolveReview!();
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
let app: Awaited<ReturnType<typeof launchWorkbench>> | undefined;
const evidence: Record<string, unknown> = { root, requests };
try {
  app = await launchWorkbench({
    root: paths.root, nodeExecutable: process.execPath,
    kernelEntry: resolve("packages/kernel-runtime/node_modules/openclaw/openclaw.mjs"),
    localEmbeddings: false,
    connection: {
      id: "synthetic", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      api: "openai-completions", apiKey: "synthetic", model: "synthetic",
      contextWindow: 1_000_000, maxTokens: 65_536,
    },
  });
  const chat = app.store.privateConversation(bot.id);
  for (let index = 0; index < 10; index++) {
    const task = await app.service.submit({
      submissionId: randomUUID(), botId: bot.id, conversationId: chat.id,
      message: index === 0
        ? `SYNTHETIC-REVIEW-EVIDENCE\n${"Read source rows and reconcile their sum before publishing. ".repeat(850)}`
        : `Synthetic reconciliation step ${index}: confirm the recorded sum.`,
    });
    const deadline = Date.now() + 30_000;
    while (!["completed", "failed", "cancelled"].includes(app.service.task(task.id).status)) {
      assert.ok(Date.now() < deadline, "Synthetic foreground turn must finish");
      await delay(100);
    }
    assert.equal(app.service.task(task.id).status, "completed");
  }
  console.log("Ten native foreground iterations completed; waiting for the native idle review.");
  let timer: ReturnType<typeof setTimeout>;
  try {
    await Promise.race([
      reviewed,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Native background review did not finish")), 55_000);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
  const reviewRequests = requests.filter((request) => request.review);
  assert.ok(reviewRequests.length >= 3, "Review must list, create, and finish");
  assert.ok(reviewRequests[0].bytes > 32_768, "Review must include evidence above the old read limit");
  assert.ok(reviewRequests.every((request) => request.maxTokens === 65_536),
    "Review wire requests must inherit the configured output budget");
  assert.ok(reviewRequests.every((request) => request.tools.includes("skill_workshop")));
  assert.equal(await readFile(join(paths.state, "agents/atlas/agent/workshop-skills/synthetic-ledger-check/SKILL.md"), "utf8"), content);
  evidence.passed = true;
  evidence.reviewCalls = reviewCalls;
  console.log("Native review read long evidence, used the configured output budget, and saved a skill.");
} catch (error) {
  evidence.error = String(error);
  throw error;
} finally {
  if (app) await app.close();
  await new Promise<void>((done) => server.close(() => done()));
  await writeFile(join(root, "evidence.json"), JSON.stringify(evidence, null, 2), { mode: 0o600, flag: "wx" });
  console.log({ root });
}
