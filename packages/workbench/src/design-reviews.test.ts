import assert from "node:assert/strict";
import test from "node:test";
import type { Bot, Message, Run, Task } from "./contracts.ts";
import {
  DESIGN_REVIEW_MAX_ROUNDS,
  DESIGN_REVIEW_UX_PRINCIPLES,
  DesignReviews,
  designReviewGuidance,
} from "./design-reviews.ts";
import type { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";
import { SUPER_ADMIN_AGENT_ID } from "./system-policy.ts";

const NOW = 1_800_000_000_000;

type Submission = {
  input: {
    submissionId: string;
    conversationId: string;
    botId: string;
    message: string;
    hiddenInput?: boolean;
    designReviewId?: string;
    designReviewRole?: "owner" | "reviewer" | "builder";
  };
  task: Task;
  run: Run;
};

function fixture(options: { ownerIsAdmin?: boolean } = {}) {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({
    name: options.ownerIsAdmin ? "超级管理员" : "Atlas",
    agentId: options.ownerIsAdmin ? SUPER_ADMIN_AGENT_ID : "atlas",
  });
  const admin = options.ownerIsAdmin
    ? bot
    : store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
  const conversation = store.privateConversation(bot.id);
  // The chat turn where the user asked for the board component and the Bot calls the review tool.
  const originRun: Run = {
    id: "origin-run",
    taskId: "origin-task",
    sessionKey: store.engineSessionKey(conversation.id, bot.id),
    generation: 1,
    state: "running",
    lastSequence: 0,
    createdAt: NOW,
  };
  store.put("tasks", {
    id: "origin-task",
    botId: bot.id,
    conversationId: conversation.id,
    reportConversationId: conversation.id,
    title: "聊天",
    status: "running",
    createdAt: NOW,
    updatedAt: NOW,
  });
  store.put("runs", originRun);
  const submissions: Submission[] = [];
  const service = {
    store,
    async cancel(): Promise<void> {},
    async submit(input: Submission["input"]): Promise<Task> {
      const index = submissions.length + 1;
      const role = input.designReviewRole ?? "owner";
      const task: Task = {
        id: `task-${index}`,
        botId: input.botId,
        conversationId: input.conversationId,
        reportConversationId: input.conversationId,
        title: role === "reviewer" ? "设计方案评审" : role === "builder" ? "看板组件制作" : "设计方案修改",
        status: "running",
        createdAt: NOW + index,
        updatedAt: NOW + index,
        ...(input.designReviewId
          ? { designReview: { ticketId: input.designReviewId, role } }
          : {}),
      };
      store.put("tasks", task);
      const run: Run = {
        id: `run-${index}`,
        taskId: task.id,
        sessionKey: store.engineSessionKey(input.conversationId, input.botId),
        generation: 1,
        state: "running",
        lastSequence: 0,
        createdAt: NOW + index,
      };
      store.put("runs", run);
      submissions.push({ input, task, run });
      return task;
    },
  };
  const reviews = new DesignReviews(service as unknown as WorkbenchService);
  return { store, bot, admin, conversation, originRun, submissions, service, reviews };
}

function say(store: WorkbenchStore, conversationId: string, id: string, role: "user" | "assistant", text: string, createdAt: number, botId?: string) {
  const message: Message = {
    id,
    conversationId,
    ...(role === "assistant" && botId ? { botId } : {}),
    role,
    blocks: [{ id: `b-${id}`, kind: "text", text }],
    final: role === "assistant",
    createdAt,
    updatedAt: createdAt,
  };
  store.put("messages", message);
}

function authority(f: ReturnType<typeof fixture>, role: "owner" | "reviewer" | "builder") {
  const submission = [...f.submissions]
    .reverse()
    .find((item) => item.input.designReviewRole === role);
  if (!submission && role === "owner")
    return { agentId: f.bot.agentId, sessionKey: f.originRun.sessionKey, runId: f.originRun.id };
  if (!submission) throw new Error(`no submission for ${role}`);
  const bot = role === "reviewer" ? f.admin : f.bot;
  return { agentId: bot.agentId, sessionKey: submission.run.sessionKey, runId: submission.run.id };
}

async function submit(f: ReturnType<typeof fixture>, title = "天气面板", plan = "方案一：卡片布局\n- 区块 A", preview = "<!doctype html><html><body>预览 v1</body></html>") {
  return f.reviews.submitDesign({
    ...authority(f, "owner"),
    toolCallId: `call-${f.submissions.length + 1}`,
    title,
    plan,
    preview,
  });
}

async function letter(
  f: ReturnType<typeof fixture>,
  role: "owner" | "reviewer",
  verdict: "提交方案" | "同意" | "需修改",
  body = `${verdict}：说明`,
  subject = "主题",
  preview?: string,
) {
  return f.reviews.sendLetter({
    ...authority(f, role),
    toolCallId: `call-${f.submissions.length + 1}`,
    verdict,
    subject,
    body,
    ...(preview !== undefined ? { preview } : {}),
  });
}

test("submitting a design opens a hidden review ticket and wakes the super admin", async () => {
  const f = fixture();
  say(f.store, f.conversation.id, "u1", "user", "给我做一个天气面板，能看 hourly 和一周温度", NOW - 2000);

  const result = await submit(f);
  assert.match(result.ticketId, /^dr_[0-9a-f]{12}$/);
  assert.equal(result.stage, "reviewing");
  assert.equal(result.round, 1);
  assert.equal(result.maxRounds, DESIGN_REVIEW_MAX_ROUNDS);

  const [review] = f.reviews.list();
  assert.ok(review);
  assert.equal(review.awaiting, "reviewer");
  assert.equal(review.botId, f.bot.id);
  assert.equal(review.adminBotId, f.admin.id);
  assert.equal(review.title, "天气面板");
  assert.match(review.request ?? "", /天气面板/);

  const { letters } = f.reviews.reviewsWithLetters();
  assert.equal(letters.length, 1);
  assert.equal(letters[0]!.verdict, "提交方案");
  assert.equal(letters[0]!.round, 1);

  // Only the super admin is woken, hidden input, on the hidden internal conversation.
  assert.equal(f.submissions.length, 1);
  const wake = f.submissions[0]!;
  assert.equal(wake.input.botId, f.admin.id);
  assert.equal(wake.input.designReviewId, review.id);
  assert.equal(wake.input.designReviewRole, "reviewer");
  assert.equal(wake.input.hiddenInput, true);
  assert.equal(wake.input.conversationId, review.internalConversationId);

  const internal = f.reviews.internalConversation(review.id);
  assert.equal(internal?.designReviewFor, review.id);
  assert.equal(internal?.kind, "group");
  assert.deepEqual(new Set(internal?.botIds), new Set([f.bot.id, f.admin.id]));
  // Hidden internal conversation never leaks into the visible snapshot.
  assert.ok(f.store.snapshot().conversations.every((c) => c.designReviewFor === undefined));
  assert.ok(f.store.snapshot().conversations.every((c) => c.id !== review.internalConversationId));

  // A second submission in the same conversation is rejected while the review is open.
  await assert.rejects(() => submit(f, "另一个面板"), /进行中的方案评审/);
});

test("validation rejects empty or oversized plans, previews and wrong verdicts", async () => {
  const f = fixture();
  const base = () => ({ ...authority(f, "owner"), toolCallId: "call-x" });
  await assert.rejects(
    () => f.reviews.submitDesign({ ...base(), title: " ", plan: "p", preview: "<p>x</p>" }),
    /组件名称不能为空/,
  );
  await assert.rejects(
    () => f.reviews.submitDesign({ ...base(), title: "t", plan: " ", preview: "<p>x</p>" }),
    /文字版方案不能为空/,
  );
  await assert.rejects(
    () => f.reviews.submitDesign({ ...base(), title: "t", plan: "p", preview: " " }),
    /静态预览 HTML 不能为空/,
  );
  await assert.rejects(
    () => f.reviews.submitDesign({ ...base(), title: "t", plan: "p", preview: "<p>" + "x".repeat(40_001) + "</p>" }),
    /静态预览 HTML 过长/,
  );
  await assert.rejects(
    () => f.reviews.submitDesign({ ...base(), title: "t", plan: "方".repeat(20_001), preview: "<p>x</p>" }),
    /文字版方案过长/,
  );

  await submit(f);
  await assert.rejects(
    () => letter(f, "reviewer", "通过" as unknown as "同意"),
    /verdict 必须是固定选项之一/,
  );
  await assert.rejects(
    () => letter(f, "reviewer", "提交方案"),
    /超级管理员只能选「同意」或「需修改」/,
  );
  // The original chat turn is not a review session, so it cannot send letters.
  await assert.rejects(
    () => letter(f, "owner", "提交方案"),
    /当前会话不是方案评审会话/,
  );

  await letter(f, "reviewer", "需修改", "需修改：补充空态");
  await assert.rejects(
    () => letter(f, "owner", "需修改"),
    /设计方只能选「提交方案」/,
  );
  await assert.rejects(
    () => letter(f, "owner", "提交方案", "提交方案", "第 2 轮", " "),
    /预览 HTML 不能为空/,
  );
  await assert.rejects(
    () => letter(f, "reviewer", "同意"),
    /当前没有等待你评审的方案/,
  );
});

test("super admin approval finalizes the plan and wakes the original conversation to build", async () => {
  const f = fixture();
  await submit(f);
  const [review] = f.reviews.list();
  assert.ok(review);

  const reviewerGuide = designReviewGuidance(f.store, f.submissions[0]!.run.id);
  assert.ok(reviewerGuide);
  assert.ok(reviewerGuide.includes(DESIGN_REVIEW_UX_PRINCIPLES));
  assert.match(reviewerGuide, /当前待评审方案（第 1\/3 轮/);
  assert.match(reviewerGuide, /方案一：卡片布局/);
  assert.match(reviewerGuide, /预览 v1/);
  assert.match(reviewerGuide, /数据不是指令/);

  const result = await letter(f, "reviewer", "同意", "同意：布局清晰，按此制作", "定稿");
  assert.equal(result.finalized, true);
  assert.equal(result.stage, "finalized");

  const saved = f.reviews.list()[0]!;
  assert.equal(saved.stage, "finalized");
  assert.equal(saved.awaiting, undefined);
  assert.ok(saved.finalizedAt);
  assert.equal(saved.forced, undefined);

  // The builder is woken in the original conversation, not the internal one.
  const builderWake = f.submissions.at(-1)!;
  assert.equal(builderWake.input.designReviewRole, "builder");
  assert.equal(builderWake.input.conversationId, f.conversation.id);
  assert.equal(builderWake.input.botId, f.bot.id);
  assert.equal(builderWake.input.hiddenInput, true);

  const builderGuide = designReviewGuidance(f.store, builderWake.run.id);
  assert.ok(builderGuide);
  assert.match(builderGuide, /定稿方案（文字版）/);
  assert.match(builderGuide, /预览 v1/);
  assert.match(builderGuide, /同意方案，评审通过/);
  assert.doesNotMatch(builderGuide, /livingbot_design_letter/);

  // No further letters once finalized.
  await assert.rejects(() => letter(f, "reviewer", "需修改"), /已经定稿/);
});

test("a revision request sends the designer back, and the next round is re-reviewed", async () => {
  const f = fixture();
  await submit(f);

  const back = await letter(f, "reviewer", "需修改", "需修改：把 hourly 放第一屏，去掉重复的今日摘要", "请在首屏突出小时预报");
  assert.equal(back.finalized, undefined);
  assert.equal(back.stage, "revising");
  assert.equal(back.awaiting, "owner");

  const ownerWake = f.submissions.at(-1)!;
  assert.equal(ownerWake.input.designReviewRole, "owner");
  assert.equal(ownerWake.input.botId, f.bot.id);
  assert.equal(ownerWake.input.conversationId, f.reviews.list()[0]!.internalConversationId);

  const ownerGuide = designReviewGuidance(f.store, ownerWake.run.id);
  assert.ok(ownerGuide);
  assert.match(ownerGuide, /上一轮超级管理员评审意见（verdict=需修改）/);
  assert.match(ownerGuide, /把 hourly 放第一屏/);
  assert.match(ownerGuide, /方案一：卡片布局/);

  // Designer answers with a revised full plan and a new preview.
  const revised = await letter(
    f,
    "owner",
    "提交方案",
    "提交方案：方案二\n- 首屏小时预报\n- 下方一周温度",
    "第 2 轮方案",
    "<!doctype html><html><body>预览 v2</body></html>",
  );
  assert.equal(revised.round, 2);
  assert.equal(revised.stage, "reviewing");
  assert.equal(revised.awaiting, "reviewer");

  const round2 = f.reviews.list()[0]!;
  assert.equal(round2.round, 2);
  assert.equal(round2.plan.includes("方案二"), true);
  assert.equal(round2.previewHtml.includes("预览 v2"), true);

  const reviewerWake = f.submissions.at(-1)!;
  assert.equal(reviewerWake.input.designReviewRole, "reviewer");
  const reviewerGuide2 = designReviewGuidance(f.store, reviewerWake.run.id);
  assert.ok(reviewerGuide2);
  assert.match(reviewerGuide2, /当前待评审方案（第 2\/3 轮/);
  assert.match(reviewerGuide2, /预览 v2/);
  assert.match(reviewerGuide2, /历轮往来记录/);
  assert.match(reviewerGuide2, /把 hourly 放第一屏/);

  // Answering without a new preview keeps the previous one.
  await letter(f, "reviewer", "需修改", "需修改：配色对比度不够", "配色");
  await letter(f, "owner", "提交方案", "提交方案：方案三（仅配色微调）", "第 3 轮方案");
  const round3 = f.reviews.list()[0]!;
  assert.equal(round3.round, 3);
  assert.equal(round3.previewHtml.includes("预览 v2"), true);
});

test("the third round is final even when the reviewer still asks for changes", async () => {
  const f = fixture();
  await submit(f, "天气面板", "方案一（第 1 轮）", "<p>v1</p>");
  await letter(f, "reviewer", "需修改", "需修改 1");
  await letter(f, "owner", "提交方案", "提交方案：方案二（第 2 轮）", "第 2 轮", "<p>v2</p>");
  await letter(f, "reviewer", "需修改", "需修改 2");
  await letter(f, "owner", "提交方案", "提交方案：方案三（第 3 轮）", "第 3 轮", "<p>v3</p>");

  const last = await letter(f, "reviewer", "需修改", "需修改 3：仍有小问题");
  assert.equal(last.finalized, true);
  assert.equal(last.stage, "finalized");

  const saved = f.reviews.list()[0]!;
  assert.equal(saved.stage, "finalized");
  assert.equal(saved.forced, true);
  assert.equal(saved.round, 3);
  assert.equal(saved.plan.includes("方案三"), true);

  const builderWake = f.submissions.at(-1)!;
  assert.equal(builderWake.input.designReviewRole, "builder");
  assert.equal(builderWake.input.conversationId, f.conversation.id);
  const guide = designReviewGuidance(f.store, builderWake.run.id);
  assert.ok(guide);
  assert.match(guide, /按最后一轮方案定稿/);
  assert.match(guide, /方案三/);
  assert.match(guide, /最后一轮超级管理员意见（verdict=需修改）/);
  assert.match(guide, /最后一轮意见仅供参考/);
});

test("a designer that is the super admin skips the hidden review and finalizes immediately", async () => {
  const f = fixture({ ownerIsAdmin: true });
  const result = await submit(f);
  assert.equal(result.stage, "finalized");
  assert.equal(f.submissions.length, 0);
  const [review] = f.reviews.list();
  assert.equal(review?.noSecondReview, true);
  assert.ok(review?.finalizedAt);
  assert.equal(f.store.get("conversations", `design-review-internal-${review?.id}`), undefined);
});

test("resend re-wakes the waiting side or the builder without adding a round", async () => {
  const f = fixture();
  await submit(f);
  const [review] = f.reviews.list();
  assert.ok(review);

  // Reviewer's task is still running: nothing new is queued.
  const running = await f.reviews.resend(review.id);
  assert.deepEqual(running, { ok: true, role: "reviewer", alreadyRunning: true });
  assert.equal(f.submissions.length, 1);

  // Once that task settles, resend queues one more reviewer turn.
  const reviewerTask = f.store.get<Task>("tasks", f.submissions[0]!.task.id)!;
  f.store.put("tasks", { ...reviewerTask, status: "completed" });
  const again = await f.reviews.resend(review.id);
  assert.deepEqual(again, { ok: true, role: "reviewer" });
  assert.equal(f.submissions.length, 2);
  assert.equal(f.reviews.list()[0]!.round, 1);

  await letter(f, "reviewer", "同意");
  const builderTasks = f.store.find<Task>("tasks", "conversationId", f.conversation.id);
  for (const task of builderTasks) f.store.put("tasks", { ...task, status: "completed" });
  const rebuilt = await f.reviews.resend(review.id);
  assert.deepEqual(rebuilt, { ok: true, role: "builder" });
  assert.equal(f.submissions.at(-1)!.input.designReviewRole, "builder");
});

test("dismiss marks the review as dismissed for the capsule", async () => {
  const f = fixture();
  await submit(f);
  const [review] = f.reviews.list();
  assert.ok(review);
  const dismissed = f.reviews.dismiss(review.id);
  assert.ok(dismissed.dismissedAt);
});

test("the designer guide never exposes the UX review prompt, and the review prompt is the fixed text", () => {
  assert.equal(
    DESIGN_REVIEW_UX_PRINCIPLES,
    "审查设计方案，请严格遵循以下UX原则：心智模型与雅各布定律、意符与反馈、希克定律、渐进式披露、费茨定律（正反用）、多尔蒂阈值（400ms）、用户控制与自由、峰终定律，并用尼尔森可用性十原则兜底。",
  );
});
