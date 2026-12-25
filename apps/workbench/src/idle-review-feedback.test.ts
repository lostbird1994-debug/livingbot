import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import type { HistoryPage, Submission } from "../../../packages/kernel-runtime/src/contracts.ts";
import type { IdleReviewRecord } from "../../../packages/workbench/src/idle-review.ts";
import { FEEDBACK_REVIEW_TRIGGER_MESSAGE } from "../../../packages/workbench/src/idle-review.ts";
import { SUPER_ADMIN_AGENT_ID } from "../../../packages/workbench/src/system-policy.ts";
import type { Message, SubmissionRecord, Task } from "../../../packages/workbench/src/contracts.ts";
import { WorkbenchService } from "../../../packages/workbench/src/service.ts";
import { WorkbenchStore } from "../../../packages/workbench/src/store.ts";
import { createWorkbenchApi } from "./http.ts";

class FeedbackKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  async request<T = unknown>(): Promise<T> {
    return {} as T;
  }
  async send(input: Submission) {
    return { runId: input.idempotencyKey, status: "started" };
  }
  async recoverHistory(): Promise<HistoryPage> {
    return { messages: [] };
  }
  async abort() {
    return { aborted: true };
  }
}

test("a down vote starts an immediate super admin review with the whole conversation", async () => {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Synthetic Bot" });
  const conversation = store.privateConversation(bot.id);
  const admin = store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
  const now = Date.now();
  const putMessage = (message: Message) => store.put("messages", message);
  putMessage({
    id: "q1",
    conversationId: conversation.id,
    role: "user",
    blocks: [{ id: "b-q1", kind: "text", text: "帮我整理这季度的报销" }],
    final: true,
    createdAt: now - 120_000,
    updatedAt: now - 120_000,
  });
  store.put<Task>("tasks", {
    id: "task-1",
    botId: bot.id,
    conversationId: conversation.id,
    reportConversationId: conversation.id,
    title: "整理报销",
    status: "completed",
    createdAt: now - 120_000,
    updatedAt: now - 60_000,
  });
  putMessage({
    id: "a1",
    conversationId: conversation.id,
    botId: bot.id,
    role: "assistant",
    taskId: "task-1",
    blocks: [{ id: "b-a1", kind: "text", text: "这是本季度报销汇总" }],
    final: true,
    createdAt: now - 60_000,
    updatedAt: now - 60_000,
  });
  const kernel = new FeedbackKernel();
  const service = new WorkbenchService(store, kernel);
  const token = "synthetic-feedback-test-token-at-least-32-characters";
  const api = createWorkbenchApi({
    service,
    token,
    kernelConfigPath: join(tmpdir(), "livingbot-idle-review-unused-config.json"),
  });
  const origin = await api.listen();
  try {
    const response = await fetch(`${origin}/api/messages/a1/feedback`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ sentiment: "down", reasons: ["forgot"], note: "第一章漏了" }),
    });
    assert.equal(response.status, 200);
    let record: IdleReviewRecord | undefined;
    for (let attempt = 0; attempt < 100 && !record?.taskId; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      record = store
        .list<IdleReviewRecord>("idleReviews", -1)
        .find((item) => item.trigger?.kind === "feedback");
    }
    assert.ok(record, "a feedback review record is written");
    assert.equal(record.trigger?.kind, "feedback");
    assert.equal(record.trigger?.messageId, "a1");
    assert.equal(record.evidence.focus?.messageId, "a1");
    assert.deepEqual(record.evidence.focus?.reasons, ["forgot"]);
    assert.equal(record.evidence.focus?.note, "第一章漏了");
    assert.deepEqual(
      record.evidence.candidates[0]?.transcript?.map((turn) => [turn.role, turn.text]),
      [
        ["user", "帮我整理这季度的报销"],
        ["bot", "这是本季度报销汇总"],
      ],
    );
    const reviewTask = record.taskId ? store.get<Task>("tasks", record.taskId) : undefined;
    assert.ok(reviewTask);
    assert.equal(reviewTask!.botId, admin.id);
    assert.equal(reviewTask!.conversationId, store.privateConversation(admin.id).id);
    const hidden = store
      .find<SubmissionRecord>("submissions", "taskId", reviewTask!.id)
      .find((submission) => submission.message === FEEDBACK_REVIEW_TRIGGER_MESSAGE);
    assert.ok(hidden, "the super admin private chat receives the hidden feedback trigger");
    assert.equal(hidden.hiddenInput, true);
    assert.equal(hidden.queueMode, "followup");
    assert.equal(
      store.messages(reviewTask!.conversationId).some((message) =>
        message.blocks.some(
          (block) => block.kind === "text" && block.text === FEEDBACK_REVIEW_TRIGGER_MESSAGE,
        ),
      ),
      false,
      "the hidden trigger does not appear as a visible chat bubble",
    );
  } finally {
    await api.close();
    service.detach();
    store.close();
  }
});
