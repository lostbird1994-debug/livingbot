import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Bot, Message, Run, StoredFeedback, Task } from "./contracts.ts";
import { FeedbackTickets, feedbackTicketGuidance } from "./feedback-tickets.ts";
import type { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";
import { SUPER_ADMIN_AGENT_ID } from "./system-policy.ts";
import { Workspaces } from "./workspaces.ts";

const NOW = 1_800_000_000_000;

type Submission = {
  input: {
    submissionId: string;
    conversationId: string;
    botId: string;
    message: string;
    feedbackTicketId?: string;
    feedbackTicketRole?: "owner" | "reviewer";
    hiddenInput?: boolean;
  };
  task: Task;
  run: Run;
};

function fixture(options: { ownerIsAdmin?: boolean; withWorkspaces?: boolean } = {}) {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({
    name: options.ownerIsAdmin ? "超级管理员" : "Atlas",
    agentId: options.ownerIsAdmin ? SUPER_ADMIN_AGENT_ID : "atlas",
  });
  const admin = options.ownerIsAdmin
    ? bot
    : store.createBot({ name: "超级管理员", agentId: SUPER_ADMIN_AGENT_ID });
  const conversation = store.privateConversation(bot.id);
  const submissions: Submission[] = [];
  const cancelled: string[] = [];
  let workspaceRoot: string | undefined;
  const service = {
    store,
    async cancel(taskId: string): Promise<void> {
      cancelled.push(taskId);
      const task = store.get<Task>("tasks", taskId);
      if (task) store.put("tasks", { ...task, status: "cancelled" });
    },
    async submit(input: Submission["input"]): Promise<Task> {
      const index = submissions.length + 1;
      const task: Task = {
        id: `task-${index}`,
        botId: input.botId,
        conversationId: input.conversationId,
        reportConversationId: input.conversationId,
        title: input.feedbackTicketRole === "reviewer" ? "反馈复核" : "反馈处理",
        status: "running",
        createdAt: NOW + index,
        updatedAt: NOW + index,
        ...(input.feedbackTicketId
          ? {
              feedbackTicket: {
                ticketId: input.feedbackTicketId,
                role: input.feedbackTicketRole ?? "owner",
              },
            }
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
  const f = {
    store,
    bot,
    admin,
    conversation,
    submissions,
    cancelled,
    service: service as unknown as WorkbenchService,
    tickets: undefined as unknown as FeedbackTickets,
    workspaces: undefined as unknown as Workspaces,
    workspaceRoot,
  };
  if (options.withWorkspaces) {
    // Tests using this option must await prepareFixtureWorkspaces before use.
  }
  return f;
}

async function withWorkspaces(f: ReturnType<typeof fixture>) {
  const root = await mkdtemp(join(tmpdir(), "feedback-tickets-test-"));
  f.workspaces = new Workspaces(root);
  f.workspaceRoot = root;
  f.tickets = new FeedbackTickets(f.service, f.workspaces);
  return root;
}

function say(
  store: WorkbenchStore,
  conversationId: string,
  id: string,
  role: "user" | "assistant",
  text: string,
  createdAt: number,
  botId?: string,
) {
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
  return message;
}

function downFeedback(messageId: string, conversationId: string): StoredFeedback {
  return {
    id: "fb-1",
    conversationId,
    messageId,
    sentiment: "down",
    reasons: ["too_slow"],
    note: "等了很久",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function voteDown(f: ReturnType<typeof fixture>, feedback: StoredFeedback) {
  f.store.put("feedback", feedback);
  return f.tickets.feedbackDown(feedback);
}

function authority(f: ReturnType<typeof fixture>, role: "owner" | "reviewer") {
  const submission = [...f.submissions]
    .reverse()
    .find((item) => item.input.feedbackTicketRole === role);
  if (!submission) throw new Error(`no submission for ${role}`);
  const bot = role === "owner" ? f.bot : f.admin;
  return { agentId: bot.agentId, sessionKey: submission.run.sessionKey, runId: submission.run.id };
}

function letter(
  f: ReturnType<typeof fixture>,
  role: "owner" | "reviewer",
  verdict:
    | "提出方案"
    | "申请无法根因修复"
    | "声明无法安全复验"
    | "提交验证"
    | "需修改"
    | "同意"
    | "同意（无法根因修复）"
    | "同意（无法安全复验）"
    | "确认改动"
    | "验证通过"
    | "验证不通过",
  subject = "主题",
  body = `${verdict}：说明`,
) {
  return f.tickets.sendLetter({
    ...authority(f, role),
    toolCallId: `call-${f.submissions.length}`,
    verdict,
    subject,
    body,
  });
}

function setupReply(f: ReturnType<typeof fixture>) {
  say(f.store, f.conversation.id, "q1", "user", "导出月报", NOW - 10_000);
  say(f.store, f.conversation.id, "r1", "assistant", "月报已导出", NOW - 5_000, f.bot.id);
}

test("a down vote opens a hidden ticket and wakes the downvoted bot", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);

  const result = await voteDown(f, downFeedback("r1", f.conversation.id));
  assert.equal(result, "started");
  const tickets = f.tickets.list();
  assert.equal(tickets.length, 1);
  const ticket = tickets[0]!;
  assert.match(ticket.id, /^ft_[0-9a-f]{12}$/);
  assert.equal(ticket.stage, "discussion");
  assert.equal(ticket.awaiting, "owner");
  assert.equal(ticket.round, 0);
  assert.equal(ticket.reworkCount, 0);
  assert.equal(f.submissions.length, 1);
  assert.equal(f.submissions[0]!.input.feedbackTicketId, ticket.id);
  assert.equal(f.submissions[0]!.input.feedbackTicketRole, "owner");
  assert.equal(f.submissions[0]!.input.hiddenInput, true);

  const internal = f.tickets.internalConversation(ticket.id);
  assert.equal(internal?.feedbackTicketFor, ticket.id);
  assert.equal(internal?.kind, "group");
  assert.ok(f.store.snapshot().conversations.every((c) => c.feedbackTicketFor === undefined));
  assert.ok(f.store.snapshot().conversations.every((c) => c.id !== internal?.id));

  // Repeating the same vote changes nothing and does not wake the bot again.
  const again = await voteDown(f, downFeedback("r1", f.conversation.id));
  assert.equal(again, "updated");
  assert.equal(f.submissions.length, 1);
});

test("owner proposes, super admin agrees, owner fixes safely, admin verifies and the delivery lands in the original chat", async () => {
  const f = fixture({ withWorkspaces: true });
  const root = await withWorkspaces(f);
  try {
    setupReply(f);
    await voteDown(f, downFeedback("r1", f.conversation.id));
    const ticketId = f.tickets.list()[0]!.id;

    // Guidance for the owner turn carries role guide + ticket data.
    const ownerGuide = feedbackTicketGuidance(f.store, f.submissions[0]!.run.id, f.workspaces);
    assert.ok(ownerGuide?.includes("点踩反馈处理 · 被点踩 Bot"));
    assert.ok(ownerGuide?.includes(`处理单：${ticketId}`));
    assert.ok(ownerGuide?.includes("当前阶段：方案讨论"));
    assert.ok(ownerGuide?.includes("<<<END_FEEDBACK_TICKET>>>"));

    // Invalid verdict for the owner role is refused.
    await assert.rejects(() => letter(f, "owner", "验证通过"), /verdict/);

    // Round 1: proposal -> admin asks for changes -> owner revises -> admin agrees.
    await letter(f, "owner", "提出方案", "导出加速方案", "根因 + 修复动作 + 验收清单 + 安全边界");
    assert.equal(f.tickets.list()[0]!.round, 1);
    assert.equal(f.tickets.list()[0]!.stage, "discussion");
    assert.equal(f.tickets.list()[0]!.awaiting, "reviewer");

    const reviewerGuide = feedbackTicketGuidance(
      f.store,
      f.submissions.at(-1)!.run.id,
      f.workspaces,
    );
    assert.ok(reviewerGuide?.includes("点踩反馈复核 · 超级管理员"));
    assert.ok(reviewerGuide?.includes("本轮来信（来自被踩的 Bot，verdict=提出方案）"));

    await letter(f, "reviewer", "需修改", "需要补充数字", "需修改：请补充门槛数字");
    assert.equal(f.tickets.list()[0]!.awaiting, "owner");

    await letter(f, "owner", "提出方案", "修订方案", "补充：总耗时 ≤ 2 分钟");
    assert.equal(f.tickets.list()[0]!.round, 2);
    await letter(f, "reviewer", "同意", "同意方案", "同意：可以开工");
    let current = f.tickets.list()[0]!;
    assert.equal(current.stage, "fixing");
    assert.equal(current.awaiting, "owner");
    assert.equal(current.allowUnverified, undefined);

    // Fixing: only the dedicated write tool records changes; undo can restore a created file.
    const owner = authority(f, "owner");
    const written = await f.tickets.writeOwnFile({
      ...owner,
      path: "skills/export.md",
      content: "v1",
      expectedDigest: null,
    });
    assert.equal(written.created, true);
    assert.equal(written.bytes, 2);
    const target = join(root, f.bot.agentId, "skills/export.md");
    assert.equal(await readFile(target, "utf8"), "v1");

    await assert.rejects(
      () => f.tickets.writeOwnFile({ ...owner, path: "../escape.md", content: "x" }),
      /路径|相对/,
    );
    await assert.rejects(
      () => f.tickets.writeOwnFile({ ...owner, path: "feedback-evidence/x.md", content: "x" }),
      /证据目录/,
    );

    current = f.tickets.list()[0]!;
    assert.equal(current.changes.length, 1);
    assert.equal(current.changes[0]!.before, null);
    assert.equal(current.changes[0]!.after, "v1");

    // Second write to the same path keeps the original before.
    await f.tickets.writeOwnFile({ ...owner, path: "skills/export.md", content: "v2" });
    current = f.tickets.list()[0]!;
    assert.equal(current.changes.length, 1);
    assert.equal(current.changes[0]!.before, null);
    assert.equal(current.changes[0]!.after, "v2");
    assert.equal(await readFile(target, "utf8"), "v2");

    // Undo removes a file that was created, and marks the change undone.
    const undone = await f.tickets.undo(ticketId);
    assert.equal(undone.changes[0]!.undone, true);
    await assert.rejects(() => readFile(target, "utf8"));

    // Write again so the verification scenario has a change to accept.
    await f.tickets.writeOwnFile({ ...owner, path: "skills/export.md", content: "v3" });
    assert.equal(f.tickets.list()[0]!.changes.length, 2);

    await letter(f, "owner", "提交验证", "完成修复", "变更摘要 + 实测结果 + 证据位置");
    assert.equal(f.tickets.list()[0]!.stage, "verifying");
    assert.equal(f.tickets.list()[0]!.awaiting, "reviewer");

    await letter(f, "reviewer", "验证通过", "通过", "验证通过：全部达标");
    current = f.tickets.list()[0]!;
    assert.equal(current.stage, "delivering");
    assert.equal(current.outcome, "resolved");
    assert.equal(current.awaiting, "owner");

    const deliverGuide = feedbackTicketGuidance(
      f.store,
      f.submissions.at(-1)!.run.id,
      f.workspaces,
    );
    assert.ok(deliverGuide?.includes("已结案为「已解决」"));

    const finished = await f.tickets.finish({
      ...authority(f, "owner"),
      text: "你说应该 2 分钟就完成——之前用了 68 分钟，我改了两处，现在 2 分 05 秒。",
      viz: {
        kind: "compare",
        title: "同一请求复跑",
        before: { label: "修改前", value: "68 分钟" },
        after: { label: "修改后", value: "2 分 05 秒" },
      },
    });
    assert.deepEqual(finished, { ok: true, outcome: "resolved", mode: "delivery" });
    current = f.tickets.list()[0]!;
    assert.equal(current.stage, "closed");
    assert.equal(current.awaiting, undefined);
    assert.ok(current.deliveredMessageId);
    const delivered = f.store.get<Message>("messages", current.deliveredMessageId!);
    assert.equal(delivered?.conversationId, f.conversation.id);
    assert.equal(delivered?.botId, f.bot.id);
    assert.equal(delivered?.feedbackCard?.ticketId, ticketId);
    assert.equal(delivered?.feedbackCard?.viz?.kind, "compare");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("invalid diagram shapes are rejected and the verified-change path closes as unverifiable", async () => {
  const f = fixture({ withWorkspaces: true });
  const root = await withWorkspaces(f);
  try {
    setupReply(f);
    await voteDown(f, downFeedback("r1", f.conversation.id));
    await letter(f, "owner", "提出方案", "方案", "方案正文");
    await letter(f, "reviewer", "同意（无法安全复验）", "同意", "同意（无法安全复验）：只核对改动");
    const current = f.tickets.list()[0]!;
    assert.equal(current.stage, "fixing");
    assert.equal(current.allowUnverified, true);

    // Simulate an existing file before the fix so undo restores it.
    const target = join(root, f.bot.agentId, "memory", "note.md");
    await f.tickets.writeOwnFile({
      ...authority(f, "owner"),
      path: "memory/note.md",
      content: "before",
    });
    // The workspace write tool overwrites; reset the baseline by a fresh ticket is overkill —
    // here check undo restores the recorded before (created -> deleted).
    await f.tickets.undo(current.id);
    await assert.rejects(() => readFile(target, "utf8"));
    await f.tickets.writeOwnFile({
      ...authority(f, "owner"),
      path: "memory/note.md",
      content: "after",
    });

    await letter(f, "owner", "提交验证", "提交验证", "改动摘要");
    await letter(f, "reviewer", "确认改动", "确认改动", "确认改动：一致");
    const delivering = f.tickets.list()[0]!;
    assert.equal(delivering.outcome, "unverifiable");
    assert.equal(delivering.stage, "delivering");

    await assert.rejects(
      () =>
        f.tickets.finish({
          ...authority(f, "owner"),
          text: "说明",
          viz: { kind: "steps", steps: ["1", "2", "3", "4"] },
        }),
      /viz\.steps/,
    );
    const finished = await f.tickets.finish({
      ...authority(f, "owner"),
      text: "这个改动没办法安全地重新跑一遍验证，但我把改了什么说清楚。",
      viz: { kind: "checklist", items: [{ text: "只改了导出流程", result: "pass" }] },
    });
    assert.deepEqual(finished, { ok: true, outcome: "unverifiable", mode: "notice" });
    const closed = f.tickets.list()[0]!;
    assert.equal(closed.stage, "closed");
    assert.equal(closed.notice?.text.includes("没办法安全"), true);
    assert.equal(closed.deliveredMessageId, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("two failed reviews close as unresolved after the rework budget is used up", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  await letter(f, "owner", "提出方案", "方案", "方案正文");
  await letter(f, "reviewer", "同意", "同意", "同意");
  await letter(f, "owner", "提交验证", "提交", "第一次自验");
  await letter(f, "reviewer", "验证不通过", "不通过", "验证不通过：门槛没达到");
  assert.equal(f.tickets.list()[0]!.reworkCount, 1);
  assert.equal(f.tickets.list()[0]!.stage, "fixing");

  await letter(f, "owner", "提交验证", "提交", "第二次自验");
  await letter(f, "reviewer", "验证不通过", "不通过", "验证不通过：仍没达到");
  assert.equal(f.tickets.list()[0]!.reworkCount, 2);
  assert.equal(f.tickets.list()[0]!.stage, "fixing");

  await letter(f, "owner", "提交验证", "提交", "第三次自验");
  await letter(f, "reviewer", "验证不通过", "不通过", "验证不通过：仍然没达到");
  const delivering = f.tickets.list()[0]!;
  assert.equal(delivering.stage, "delivering");
  assert.equal(delivering.outcome, "unresolved");

  const finished = await f.tickets.finish({
    ...authority(f, "owner"),
    text: "这次没修好，原因如实说明。",
  });
  assert.equal(finished.mode, "notice");
  assert.equal(f.tickets.list()[0]!.stage, "closed");
});

test("three rounds without agreement close as no_agreement", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  for (let round = 1; round <= 3; round++) {
    await letter(f, "owner", "提出方案", `方案 ${round}`, "方案正文");
    await letter(f, "reviewer", "需修改", `修改 ${round}`, "需修改：还需要更多证据");
  }
  const ticket = f.tickets.list()[0]!;
  assert.equal(ticket.stage, "delivering");
  assert.equal(ticket.outcome, "no_agreement");
  assert.equal(ticket.round, 3);
});

test("root cause cannot be fixed: owner asks, admin agrees, notice only", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  await letter(f, "owner", "申请无法根因修复", "平台层限制", "依据说明…");
  assert.equal(f.tickets.list()[0]!.awaiting, "reviewer");
  await letter(f, "reviewer", "同意（无法根因修复）", "同意", "同意（无法根因修复）：确认成立");
  assert.equal(f.tickets.list()[0]!.outcome, "not_root_fixable");
  assert.equal(f.tickets.list()[0]!.stage, "delivering");
});

test("when the downvoted bot is the super admin there is no second review", async () => {
  const f = fixture({ ownerIsAdmin: true });
  f.tickets = new FeedbackTickets(f.service);
  const conversation = f.store.privateConversation(f.bot.id);
  say(f.store, conversation.id, "q1", "user", "问", NOW - 3000);
  say(f.store, conversation.id, "r1", "assistant", "答", NOW - 1000, f.bot.id);
  await voteDown(f, downFeedback("r1", conversation.id));
  const ticket = f.tickets.list()[0]!;
  assert.equal(ticket.noSecondReview, true);
  assert.equal(ticket.stage, "fixing");
  assert.equal(ticket.awaiting, "owner");
  assert.equal(f.submissions.length, 1);

  const guide = feedbackTicketGuidance(f.store, f.submissions[0]!.run.id, undefined);
  assert.ok(guide?.includes("本次没有第二人复核"));

  // It may declare the issue unfixable directly, which closes without a second reviewer.
  await letter(f, "owner", "申请无法根因修复", "根因在平台", "依据…");
  assert.equal(f.tickets.list()[0]!.outcome, "not_root_fixable");
  assert.equal(f.tickets.list()[0]!.stage, "delivering");
  // The same bot is woken as the owner to write the closing notice.
  assert.equal(f.submissions.at(-1)?.input.feedbackTicketRole, "owner");
  const noticeGuide = feedbackTicketGuidance(f.store, f.submissions.at(-1)!.run.id, undefined);
  assert.ok(noticeGuide?.includes("点踩反馈处理 · 被点踩 Bot"));
  assert.ok(noticeGuide?.includes("已结案为「无法根本修复"));
  const notice = await f.tickets.finish({
    ...authority(f, "owner"),
    text: "这是平台层面的限制，改不了。",
  });
  assert.deepEqual(notice, { ok: true, outcome: "not_root_fixable", mode: "notice" });
});

test("when the downvoted bot is the super admin it can declare it cannot re-verify, then close as unverifiable", async () => {
  const f = fixture({ ownerIsAdmin: true, withWorkspaces: true });
  const root = await withWorkspaces(f);
  try {
    const conversation = f.store.privateConversation(f.bot.id);
    say(f.store, conversation.id, "q1", "user", "帮我导出月报", NOW - 3000);
    say(f.store, conversation.id, "r1", "assistant", "月报已导出", NOW - 1000, f.bot.id);
    await voteDown(f, downFeedback("r1", conversation.id));
    assert.equal(f.tickets.list()[0]!.stage, "fixing");
    assert.equal(f.tickets.list()[0]!.allowUnverified, undefined);

    // A normal ticket cannot use the self-review declaration (covered below); here the owner
    // declares it cannot safely re-run verification and keeps the turn to fix the files.
    const declared = await letter(
      f,
      "owner",
      "声明无法安全复验",
      "无法安全复跑",
      "要复跑就得动正式数据，做不到安全复跑",
    );
    assert.equal(declared.stage, "fixing");
    assert.equal(declared.awaiting, "owner");
    let ticket = f.tickets.list()[0]!;
    assert.equal(ticket.allowUnverified, true);
    assert.equal(ticket.stage, "fixing");
    assert.equal(ticket.awaiting, "owner");
    assert.ok(ticket.log.some((entry) => entry.text.includes("声明无法安全复跑验证")));
    // Woken again as the owner, told not to re-run and told how to finish.
    assert.equal(f.submissions.at(-1)?.input.feedbackTicketRole, "owner");
    const fixingGuide = feedbackTicketGuidance(f.store, f.submissions.at(-1)!.run.id, f.workspaces);
    assert.ok(fixingGuide?.includes("已声明无法安全复验"));
    assert.ok(fixingGuide?.includes("不要复跑验证"));
    assert.ok(fixingGuide?.includes("是否允许安全复验：否"));

    // Declaring twice is refused.
    await assert.rejects(
      () => letter(f, "owner", "声明无法安全复验", "重复", "重复声明"),
      /已经声明过/,
    );

    await f.tickets.writeOwnFile({
      ...authority(f, "owner"),
      path: "memory/note.md",
      content: "改好了",
    });
    await letter(f, "owner", "提交验证", "改动摘要", "只改了一处，没有复跑");
    ticket = f.tickets.list()[0]!;
    assert.equal(ticket.stage, "verifying");
    assert.equal(ticket.awaiting, "reviewer");

    // Self-review as the reviewer: "验证通过" is refused, "确认改动" closes as unverifiable.
    await assert.rejects(() => letter(f, "reviewer", "验证通过", "通过", "通过"), /确认改动/);
    assert.equal(f.tickets.list()[0]!.stage, "verifying");
    await letter(f, "reviewer", "确认改动", "确认改动", "确认改动：改动与之前说的一致");
    ticket = f.tickets.list()[0]!;
    assert.equal(ticket.stage, "delivering");
    assert.equal(ticket.outcome, "unverifiable");
    assert.equal(ticket.awaiting, "owner");
    // Woken as the owner to write the closing notice.
    assert.equal(f.submissions.at(-1)?.input.feedbackTicketRole, "owner");

    const finished = await f.tickets.finish({
      ...authority(f, "owner"),
      text: "这次改动没法安全地重新跑一遍验证，我把改了什么说清楚。",
    });
    assert.deepEqual(finished, { ok: true, outcome: "unverifiable", mode: "notice" });
    const closed = f.tickets.list()[0]!;
    assert.equal(closed.stage, "closed");
    assert.equal(closed.outcome, "unverifiable");
    assert.equal(closed.deliveredMessageId, undefined);
    assert.ok(closed.notice?.text.includes("没法安全地重新跑"));
    // Nothing was sent to the user's original conversation.
    assert.ok(
      f.store.messages(conversation.id).every((message) => message.feedbackCard === undefined),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("declaring it cannot re-verify is refused on a normal ticket with a second reviewer", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  await assert.rejects(
    () => letter(f, "owner", "声明无法安全复验", "声明", "做不到"),
    /没有第二人复核/,
  );
  const ticket = f.tickets.list()[0]!;
  assert.equal(ticket.stage, "discussion");
  assert.equal(ticket.allowUnverified, undefined);
});

test("a closed ticket reopens with reset counters, and resend is idempotent while a task runs", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  const id = f.tickets.list()[0]!.id;
  await letter(f, "owner", "申请无法根因修复", "平台", "依据…");
  await letter(f, "reviewer", "同意（无法根因修复）", "同意", "同意（无法根因修复）");
  await f.tickets.finish({ ...authority(f, "owner"), text: "这是平台层面的限制，改不了。" });
  f.tickets.dismiss(id);
  assert.ok(f.tickets.list()[0]!.dismissedAt);

  // Reopen with the same vote.
  const reopened = await voteDown(f, {
    ...downFeedback("r1", f.conversation.id),
    reasons: ["vague_answer"],
    note: "还是不行",
  });
  assert.equal(reopened, "reopened");
  const ticket = f.tickets.list()[0]!;
  assert.equal(ticket.stage, "discussion");
  assert.equal(ticket.awaiting, "owner");
  assert.equal(ticket.round, 0);
  assert.equal(ticket.outcome, undefined);
  assert.equal(ticket.dismissedAt, undefined);
  assert.equal(ticket.reopenCount, 1);
  assert.deepEqual(ticket.reasons, ["vague_answer"]);

  // While the owner task is running, resend does not submit another turn.
  const before = f.submissions.length;
  const running = await f.tickets.resend(id);
  assert.equal(running.alreadyRunning, true);
  assert.equal(f.submissions.length, before);

  // Once every task of this ticket is terminal, resend wakes the awaiting side again.
  for (const item of f.submissions) {
    const latest = f.store.get<Task>("tasks", item.task.id);
    if (latest) f.store.put("tasks", { ...latest, status: "completed" });
  }
  const resent = await f.tickets.resend(id);
  assert.equal(resent.alreadyRunning, undefined);
  assert.equal(f.submissions.length, before + 1);
});

test("withdrawing the down vote closes an open ticket and stops its running task", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  const taskId = f.submissions[0]!.task.id;

  const saved = f.store.get<StoredFeedback>("feedback", "fb-1");
  assert.ok(saved);
  f.store.remove("feedback", saved.id);
  const withdrawn = f.tickets.withdraw("r1");
  assert.equal(withdrawn?.stage, "closed");
  assert.equal(withdrawn?.outcome, "withdrawn");
  assert.equal(withdrawn?.awaiting, undefined);
  assert.ok(withdrawn?.dismissedAt);
  assert.ok(withdrawn?.closedAt);
  assert.ok(withdrawn?.log.some((entry) => entry.text.includes("用户撤回了这次点踩")));
  assert.deepEqual(f.cancelled, [taskId]);
  assert.equal(f.store.get<Task>("tasks", taskId)?.status, "cancelled");

  // A late or repeated down vote for the withdrawn row opens nothing new.
  const late = await f.tickets.feedbackDown(downFeedback("r1", f.conversation.id));
  assert.equal(late, "skipped");
  assert.equal(f.submissions.length, 1);
  assert.equal(f.cancelled.length, 1);

  // The closed ticket refuses new letters and cannot be resurrected by resend.
  await assert.rejects(() => letter(f, "owner", "提出方案"));
  const resent = await f.tickets.resend(withdrawn!.id);
  assert.equal(resent.alreadyRunning, true);
  assert.equal(f.cancelled.length, 1);
  // Calling withdraw again is harmless.
  assert.equal(f.tickets.withdraw("r1")?.outcome, "withdrawn");
  assert.equal(f.cancelled.length, 1);
});

test("withdrawing a down vote that had already closed leaves the ticket as history", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  await letter(f, "owner", "申请无法根因修复", "平台", "依据…");
  await letter(f, "reviewer", "同意（无法根因修复）", "同意", "同意（无法根因修复）");
  await f.tickets.finish({ ...authority(f, "owner"), text: "这是平台层面的限制，改不了。" });
  const before = f.tickets.list()[0]!;
  assert.equal(before.outcome, "not_root_fixable");
  const after = f.tickets.withdraw("r1");
  assert.equal(after?.outcome, "not_root_fixable");
  assert.equal(after?.stage, "closed");
  assert.deepEqual(f.cancelled, []);
});

test("listPage returns compact rows, filters by bot, searches, and pages closed history", async () => {
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  const base = f.tickets.list()[0]!;
  const other = f.store.createBot({ name: "Other", agentId: "other" });
  f.store.put("feedbackTickets", {
    ...base,
    id: "ft_other",
    messageId: "m-other",
    botId: other.id,
    botName: other.name,
    stage: "discussion",
    awaiting: "owner",
    updatedAt: NOW + 5000,
  } as typeof base);
  for (let index = 0; index < 25; index += 1) {
    const at = NOW - index * 1000;
    f.store.put("feedbackTickets", {
      ...base,
      id: `ft_closed_${index}`,
      messageId: `m-closed-${index}`,
      stage: "closed",
      outcome: "resolved",
      awaiting: undefined,
      updatedAt: at,
      closedAt: at,
      createdAt: at,
      log: [{ at, text: `step ${index}`, tone: "info" }],
    } as typeof base);
  }

  const page = f.tickets.listPage({ limit: 20 });
  assert.equal(page.counts.total, 27);
  assert.equal(page.counts.active, 2);
  assert.equal(page.counts.closed, 25);
  // Active rows always come whole; closed history respects the page limit.
  assert.equal(page.items.filter((item) => item.stage !== "closed").length, 2);
  const closedPage = page.items.filter((item) => item.stage === "closed");
  assert.equal(closedPage.length, 20);
  assert.equal(closedPage[0]?.id, "ft_closed_0");
  assert.ok(page.nextCursor);
  // Rows are compact: no log or delivery payload travels with the list.
  assert.equal("log" in (page.items[0] as unknown as Record<string, unknown>), false);
  assert.equal("delivery" in (closedPage[0] as unknown as Record<string, unknown>), false);
  assert.equal(closedPage[0]?.changesCount, 0);
  assert.equal(typeof closedPage[0]?.botColor, "string");

  const rest = f.tickets.listPage({ limit: 20, cursor: page.nextCursor });
  assert.equal(rest.items.filter((item) => item.stage === "closed").length, 5);
  assert.equal(rest.nextCursor, undefined);

  // Bot scope narrows counts and rows.
  const scoped = f.tickets.listPage({ botId: other.id });
  assert.deepEqual(scoped.counts, { total: 1, active: 1, closed: 0 });
  assert.deepEqual(
    scoped.items.map((item) => item.id),
    ["ft_other"],
  );

  // Search covers bot name, reason label and note.
  assert.deepEqual(
    f.tickets.listPage({ q: "Other" }).items.map((item) => item.id),
    ["ft_other"],
  );
  assert.equal(f.tickets.listPage({ q: "等待很久" }).counts.total, 0);
  assert.equal(f.tickets.listPage({ q: "等了很久" }).counts.total, 27);
  assert.equal(f.tickets.listPage({ q: "nothing-matches" }).items.length, 0);

  // Status narrows rows without changing the overall counts.
  const activeOnly = f.tickets.listPage({ status: "active" });
  assert.equal(
    activeOnly.items.every((item) => item.stage !== "closed"),
    true,
  );
  assert.equal(activeOnly.items.length, 2);
  assert.equal(activeOnly.counts.total, 27);
  const closedOnly = f.tickets.listPage({ status: "closed", limit: 5 });
  assert.equal(
    closedOnly.items.every((item) => item.stage === "closed"),
    true,
  );
  assert.equal(closedOnly.items.length, 5);
  assert.ok(closedOnly.nextCursor);

  // Detail returns the whole ticket with letters trimmed to its own.
  const detail = f.tickets.detail(base.id);
  assert.equal(detail.id, base.id);
  assert.equal(typeof detail.botColor, "string");
});

test("feedback prompts guard up-voted practices and the daily review treats praise as a soft signal", async () => {
  const { DAILY_REVIEW_PROMPT } = await import("./daily-review.ts");
  const f = fixture();
  f.tickets = new FeedbackTickets(f.service);
  setupReply(f);
  await voteDown(f, downFeedback("r1", f.conversation.id));
  const ownerGuide = feedbackTicketGuidance(f.store, f.submissions[0]!.run.id, undefined)!;
  assert.ok(ownerGuide.includes("先看相关技能 / 记忆里有没有用户点赞确认过的做法"));
  assert.ok(ownerGuide.includes("修复不得把这些被认可的做法改没"));
  assert.ok(ownerGuide.includes("冲突与取舍"));
  assert.ok(DAILY_REVIEW_PROMPT.includes("纯赞赏"));
  assert.ok(DAILY_REVIEW_PROMPT.includes("不要为了交差硬写"));
  assert.ok(DAILY_REVIEW_PROMPT.includes("不因点赞改变诚实底线或变成讨好"));
});
