import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { Acceptance, HistoryPage, RuntimeObservation, Submission } from "../../kernel-runtime/src/contracts.ts";
import type { Bot, Message, PeerLetter, Run, Task } from "./contracts.ts";
import {
  PEER_LETTER_LIMIT,
  excerptForHandoff,
  mentionedBotIds,
  pauseLineText,
  peerLetterAnswerMessage,
  peerLetterRequestMessage,
  peerLineText,
  peerSentLineText,
  readsAsQuestion,
} from "./peer-letters.ts";
import { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";

class PeerKernel extends EventEmitter {
  generation = 1;
  phase = "ready";
  sent: Submission[] = [];
  aborted: { sessionKey: string; runId?: string }[] = [];
  async request<T = unknown>(method: string): Promise<T> {
    return (method === "question.list" ? { questions: [] } : []) as T;
  }
  async send(input: Submission): Promise<Acceptance> {
    this.sent.push(input);
    return { runId: input.idempotencyKey, status: "started" };
  }
  async recoverHistory(): Promise<HistoryPage> { return { messages: [] }; }
  async abort(sessionKey: string, runId?: string) {
    this.aborted.push({ sessionKey, runId });
    return {};
  }
  observe(observation: RuntimeObservation): void { this.emit("observation", observation); }
}

function fixture(names: string[]) {
  const store = new WorkbenchStore(":memory:");
  const bots = names.map((name) => store.createBot({ name }));
  const kernel = new PeerKernel();
  const service = new WorkbenchService(store, kernel);
  return { store, bots, kernel, service };
}

async function waitFor(check: () => boolean, timeout = 1500): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error("timed out waiting for peer letter state");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Moves the accepted run to `running`, as the kernel lifecycle frame does in production. */
function startRun(kernel: PeerKernel, index: number): void {
  const sent = kernel.sent[index]!;
  kernel.observe({ type: "frame", generation: 1, frame: { event: "agent", payload: {
    runId: sent.idempotencyKey, sessionKey: sent.sessionKey, seq: 1,
    stream: "lifecycle", data: { phase: "start" },
  } } });
}

/** Ends the turn for the accepted run at `index` with its final reply. */
function finishTurn(kernel: PeerKernel, index: number, text: string, state: "final" | "error" = "final"): void {
  const sent = kernel.sent[index]!;
  kernel.observe({ type: "frame", generation: 1, frame: { event: "chat", payload: {
    runId: sent.idempotencyKey, sessionKey: sent.sessionKey, seq: 2, state,
    ...(state === "final" ? { message: { content: [{ type: "text", text }] } } : { errorMessage: "failed" }),
  } } });
}

function messageText(message: { blocks: { kind: string; text?: string }[] }): string {
  return message.blocks.flatMap((block) => (block.kind === "text" ? [block.text ?? ""] : [])).join("\n");
}

test("peer-letter wording names the peer as another Bot and keeps envelopes out of the answer", () => {
  const request = peerLetterRequestMessage({
    fromBotName: "销售", type: "handoff", subject: "合同条款", body: "请看一下第三条", source: "tool",
  });
  assert.match(request, /【伙伴来信】来自「销售」/);
  assert.match(request, /移交/);
  assert.match(request, /主题：合同条款/);
  assert.match(request, /不是用户/);
  assert.match(request, /livingbot_deliver_file/);
  const group = peerLetterRequestMessage({
    fromBotName: "销售", type: "question", subject: "", body: "原文", source: "group-mention", excerpt: "请 @法务 确认",
  });
  assert.match(group, /【同群伙伴接力】/);
  assert.match(group, /请 @法务 确认/);
  assert.match(group, /请直接回复在群里/);
  const answered = peerLetterAnswerMessage({
    fromBotName: "法务", letter: { type: "question", subject: "合同条款", status: "answered" }, answer: "没问题",
  });
  assert.match(answered, /【伙伴回信】/);
  assert.match(answered, /没问题/);
  assert.match(answered, /不要.*内部流程/);
  const failed = peerLetterAnswerMessage({
    fromBotName: "法务", letter: { type: "question", subject: "合同条款", status: "cancelled" },
  });
  assert.match(failed, /没有给出答复/);
  assert.match(failed, /不要编造/);
  assert.equal(peerLineText({ fromName: "销售", toName: "法务", type: "question", phase: "sent" }), "销售 向 法务 提问");
  assert.equal(peerLineText({ fromName: "销售", toName: "法务", type: "handoff", phase: "answered" }), "销售 已收到 法务 的回复");
  assert.equal(pauseLineText(), "已在 3 次移交后暂停。回复即可继续");
  assert.equal(peerSentLineText({ fromName: "销售", toName: "法务", type: "handoff", subject: "条款" }), "销售 向 法务 移交：条款");
});

test("mentioned bots resolve from tokens, @names and explicit chips", () => {
  const bots = [
    { id: "a", name: "Atlas" },
    { id: "b", name: "法务" },
    { id: "c", name: "Writer" },
  ] as unknown as Bot[];
  assert.deepEqual(mentionedBotIds({ text: "请 [Bot: 法务](bot:b) 看一下", bots }), ["b"]);
  assert.deepEqual(mentionedBotIds({ text: "请 @法务 看一下", bots }), ["b"]);
  assert.deepEqual(mentionedBotIds({ text: "请看一下", bots, mentions: [{ kind: "bot", id: "c" }] }), ["c"]);
  assert.deepEqual(mentionedBotIds({ text: "找 @不存在 的 Bot", bots }), []);
});

test("handoff excerpt drops fenced code and trims a long reply around the mention", () => {
  assert.equal(excerptForHandoff("你好\n```js\nconst a = 1;\n```\n@Web 请处理", "Web"), "你好\n \n@Web 请处理");
  const filler = "前文".repeat(400);
  const long = `${filler}\n\n这一段是要交给 @Web 的重点。\n\n${filler}`;
  const excerpt = excerptForHandoff(long, "Web");
  assert.ok(excerpt.includes("@Web 的重点"));
  assert.ok(excerpt.length <= 1200);
});

test("a mention sentence reads as a question only when it asks", () => {
  assert.equal(readsAsQuestion("这个交给你处理。@Web 请确认一下这个版本。", "Web"), true);
  assert.equal(readsAsQuestion("@Web 麻烦确认一下这个版本。", "Web"), true);
  assert.equal(readsAsQuestion("@Web 已经处理完了。", "Web"), false);
  assert.equal(readsAsQuestion("没有问题", "Web"), false);
});

test("a plain group message naming no Bot stays in the room and wakes nobody", async () => {
  const f = fixture(["Atlas", "Moss"]);
  try {
    const group = f.store.createConversation("group", f.bots.map((bot) => bot.id), "Project");
    const outcome = await f.service.submitGroupFromUser({
      submissionId: "chat-one", conversationId: group.id, botIds: [], message: "今天先聊到这",
    });
    assert.equal(outcome.queued, false);
    if (!outcome.queued) assert.deepEqual(outcome.receipt.outcomes, []);
    assert.equal(f.kernel.sent.length, 0);
    assert.equal(f.store.list("tasks").length, 0);
    const messages = f.store.messages(group.id);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]!.id, "group-input:chat-one");
    assert.equal(messages[0]!.role, "user");
    assert.equal(messageText(messages[0]!), "今天先聊到这");
    // A retried send is the same room row, never a second bubble.
    await f.service.submitGroupFromUser({
      submissionId: "chat-one", conversationId: group.id, botIds: [], message: "今天先聊到这",
    });
    assert.equal(f.store.messages(group.id).length, 1);
  } finally { f.service.detach(); f.store.close(); }
});

test("a group mention wakes only the named Bot and tells it how to hand work on", async () => {
  const f = fixture(["Atlas", "Moss"]);
  try {
    const group = f.store.createConversation("group", f.bots.map((bot) => bot.id), "Project");
    const outcome = await f.service.submitGroupFromUser({
      submissionId: "mention-one", conversationId: group.id, botIds: [f.bots[1]!.id], message: "@Moss 看一下",
    });
    assert.equal(outcome.queued, false);
    assert.equal(f.kernel.sent.length, 1);
    assert.equal(f.kernel.sent[0]!.sessionKey, f.store.engineSessionKey(group.id, f.bots[1]!.id));
    assert.match(f.kernel.sent[0]!.message, /成员：Atlas、Moss/);
    assert.match(f.kernel.sent[0]!.message, /@成员名 就是把这件事交给对方接力/);
  } finally { f.service.detach(); f.store.close(); }
});

test("group @-handoffs stop after three hops with a resume line the owner can continue", async () => {
  const f = fixture(["Atlas", "Moss"]);
  try {
    const group = f.store.createConversation("group", f.bots.map((bot) => bot.id), "Project");
    await f.service.submitGroupFromUser({
      submissionId: "hop-zero", conversationId: group.id, botIds: [f.bots[0]!.id], message: "@Atlas 开始",
    });
    assert.equal(f.kernel.sent.length, 1);
    startRun(f.kernel, 0);
    finishTurn(f.kernel, 0, "@Moss 这件事交给你处理。");
    await waitFor(() => f.kernel.sent.length === 2);
    assert.match(f.kernel.sent[1]!.message, /【同群伙伴接力】/);
    assert.match(f.kernel.sent[1]!.message, /Atlas/);
    assert.equal(f.kernel.sent[1]!.sessionKey, f.store.engineSessionKey(group.id, f.bots[1]!.id));

    startRun(f.kernel, 1);
    finishTurn(f.kernel, 1, "@Atlas 我处理好了。");
    await waitFor(() => f.kernel.sent.length === 3);
    startRun(f.kernel, 2);
    finishTurn(f.kernel, 2, "@Moss 再看看这个。");
    await waitFor(() => f.kernel.sent.length === 4);
    startRun(f.kernel, 3);
    finishTurn(f.kernel, 3, "@Atlas 又有新问题了。");
    await waitFor(() => f.store.messages(group.id).some((message) => message.id === "peer-line:hop-zero:paused"));
    await new Promise((resolve) => setTimeout(resolve, 30));

    assert.equal(f.kernel.sent.length, 4);
    const letters = f.store.list<PeerLetter>("peerLetters", -1);
    assert.equal(letters.length, 3);
    assert.deepEqual(letters.map((letter) => letter.hop).sort(), [1, 2, 3]);
    assert.ok(letters.every((letter) => letter.source === "group-mention" && letter.roomId === group.id));
    const ids = new Set(f.store.messages(group.id).map((message) => message.id));
    for (const letter of letters) {
      assert.ok(ids.has(`peer-line:${letter.id}:sent`), "sent line is in the room");
      assert.ok(ids.has(`peer-line:${letter.id}:answered`), "answered line is in the room");
    }
    const paused = f.store.get<{ blocks: { kind: string; text?: string }[] }>("messages", "peer-line:hop-zero:paused");
    assert.equal(messageText(paused!), "已在 3 次移交后暂停。回复即可继续");
  } finally { f.service.detach(); f.store.close(); }
});

test("a private-chat letter wakes the peer, replies back to the sender, and keeps the envelopes hidden", async () => {
  const f = fixture(["销售", "法务"]);
  const [sales, legal] = f.bots as [Bot, Bot];
  try {
    f.store.createConversation("group", [sales.id, legal.id], "Team");
    const room = f.store.privateConversation(sales.id);
    await f.service.submit({ submissionId: "ask-one", conversationId: room.id, botId: sales.id, message: "帮我把合同问题转给法务" });
    assert.equal(f.kernel.sent.length, 1);
    startRun(f.kernel, 0);
    const runId = f.kernel.sent[0]!.idempotencyKey;

    const sent = await f.service.sendPeerLetter({
      agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId, toolCallId: "tool-1",
      to: legal.id, type: "question", subject: "合同条款", body: "第三条有风险吗？",
    });
    assert.equal(sent.toBotId, legal.id);
    assert.equal(sent.status, "sent");
    assert.equal(f.kernel.sent.length, 2);
    const inbox = f.store.peerInboxConversation(legal.id);
    assert.equal(f.kernel.sent[1]!.sessionKey, f.store.engineSessionKey(inbox.id, legal.id));
    assert.match(f.kernel.sent[1]!.message, /【伙伴来信】来自「销售」/);
    assert.match(f.kernel.sent[1]!.message, /第三条有风险吗？/);
    const stored = f.store.get<PeerLetter>("peerLetters", sent.letterId)!;
    assert.equal(stored.roomId, room.id);
    assert.equal(stored.source, "tool");
    assert.ok(f.store.get("messages", `peer-line:${sent.letterId}:sent`));

    // Repeating the same tool call returns the same letter instead of writing twice.
    const again = await f.service.sendPeerLetter({
      agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId, toolCallId: "tool-1",
      to: legal.id, type: "question", subject: "合同条款", body: "第三条有风险吗？",
    });
    assert.equal(again.letterId, sent.letterId);
    assert.equal(f.kernel.sent.length, 2);
    assert.equal(f.store.list("peerLetters").length, 1);

    // Sending to itself is refused; no letter is created.
    await assert.rejects(
      f.service.sendPeerLetter({
        agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId, toolCallId: "tool-self",
        to: sales.id, type: "question", subject: "试试", body: "能收到吗",
      }),
      /给自己发消息/,
    );
    assert.equal(f.store.list("peerLetters").length, 1);

    finishTurn(f.kernel, 0, "我已经请法务帮忙看了。");
    finishTurn(f.kernel, 1, "第三条没问题，可以签。");
    await waitFor(() => f.kernel.sent.length === 3);
    const answered = f.store.get<PeerLetter>("peerLetters", sent.letterId)!;
    assert.equal(answered.status, "answered");
    assert.equal(answered.answer?.text, "第三条没问题，可以签。");
    assert.equal(answered.answer?.byBotId, legal.id);
    const answerMessage = f.store.get<Message>("messages", `peer-answer:${sent.letterId}`);
    assert.ok(answerMessage);
    assert.equal(answerMessage!.botId, legal.id);
    assert.equal(messageText(answerMessage!), "第三条没问题，可以签。");
    assert.equal(f.kernel.sent[2]!.sessionKey, f.kernel.sent[0]!.sessionKey);
    assert.match(f.kernel.sent[2]!.message, /【伙伴回信】「法务」回复了/);
    assert.match(f.kernel.sent[2]!.message, /第三条没问题，可以签。/);

    startRun(f.kernel, 2);
    finishTurn(f.kernel, 2, "法务说第三条没问题，可以签。");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(f.kernel.sent.length, 3, "the summary answer does not start another chain");
    // Hidden letter prompts never become user bubbles in the room.
    const visibleUser = f.store.messages(room.id).filter((message) => message.role === "user");
    assert.equal(visibleUser.length, 1);
    const inboxMessages = f.store.messages(inbox.id);
    assert.ok(inboxMessages.every((message) => message.role !== "user"));
  } finally { f.service.detach(); f.store.close(); }
});

test("any Bot of the owner can be written to by name — no @ mention or shared group needed", async () => {
  const store = new WorkbenchStore(":memory:");
  const admin = store.createBot({ name: "超级管理员", agentId: "system-super-admin" });
  const echo = store.createBot({ name: "Echo | 开发经理" });
  const kernel = new PeerKernel();
  const service = new WorkbenchService(store, kernel);
  try {
    const room = store.privateConversation(admin.id);
    await service.submit({
      submissionId: "dispatch-one", conversationId: room.id, botId: admin.id,
      message: "把这个任务分配给 Echo，让他完善",
    });
    startRun(kernel, 0);
    const runId = kernel.sent[0]!.idempotencyKey;
    const sent = await service.sendPeerLetter({
      agentId: admin.agentId, sessionKey: kernel.sent[0]!.sessionKey, runId, toolCallId: "tool-dispatch",
      to: "Echo | 开发经理", type: "handoff", subject: "完善 zhs CLI", body: "加上多文件合并成一条帖子的命令",
    });
    assert.equal(sent.toBotId, echo.id);
    assert.equal(kernel.sent.length, 2);
    assert.match(kernel.sent[1]!.message, /【伙伴来信】来自「超级管理员」/);
    assert.match(kernel.sent[1]!.message, /完善 zhs CLI/);

    startRun(kernel, 1);
    finishTurn(kernel, 1, "CLI 已经改好了。");
    await waitFor(() => kernel.sent.length === 3);
    assert.equal(kernel.sent[2]!.sessionKey, kernel.sent[0]!.sessionKey);
    assert.match(kernel.sent[2]!.message, /【伙伴回信】「Echo \| 开发经理」回复了/);
    assert.equal(store.get<PeerLetter>("peerLetters", sent.letterId)!.status, "answered");
  } finally { service.detach(); store.close(); }
});

test("a letter cap and an owner stop close a Bot-to-Bot chain", async () => {
  const f = fixture(["销售", "法务"]);
  const [sales, legal] = f.bots as [Bot, Bot];
  try {
    f.store.createConversation("group", [sales.id, legal.id], "Team");
    const room = f.store.privateConversation(sales.id);
    await f.service.submit({ submissionId: "ask-two", conversationId: room.id, botId: sales.id, message: "多问几次" });
    startRun(f.kernel, 0);
    const runId = f.kernel.sent[0]!.idempotencyKey;
    const send = (toolCallId: string) => f.service.sendPeerLetter({
      agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId, toolCallId,
      to: legal.id, type: "question", subject: "问题", body: "请回答",
    });
    for (let index = 0; index < PEER_LETTER_LIMIT; index += 1) await send(`tool-${index}`);
    assert.equal(f.store.list("peerLetters").length, PEER_LETTER_LIMIT);
    await assert.rejects(send("tool-over-limit"), /联系过伙伴太多次/);

    // Stopping the receiver's task also closes the chain for later tool calls.
    const first = f.store.list<PeerLetter>("peerLetters", -1).at(-1)!;
    const wakeTask = f.store.get<Task>("tasks", first.wakeTaskId!);
    assert.ok(wakeTask);
    await f.service.cancel(wakeTask!.id);
    await assert.rejects(send("tool-after-stop"), /停止/);
  } finally { f.service.detach(); f.store.close(); }
});

test("a hidden inbox is one persistent conversation flagged for its Bot", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "法务" });
    const main = store.privateConversation(bot.id);
    const inbox = store.peerInboxConversation(bot.id);
    assert.notEqual(inbox.id, main.id);
    assert.equal(inbox.peerInboxFor, bot.id);
    assert.equal(store.peerInboxConversation(bot.id).id, inbox.id);
    const snapshot = store.snapshot();
    assert.ok(snapshot.conversations.some((conversation) => conversation.id === inbox.id));
  } finally { store.close(); }
});

test("run states settle through the projector before a letter can be sent", async () => {
  // Guards the fixture assumption: a turn is only authoritative while its run is running.
  const f = fixture(["销售"]);
  try {
    const room = f.store.privateConversation(f.bots[0]!.id);
    await f.service.submit({ submissionId: "ask-three", conversationId: room.id, botId: f.bots[0]!.id, message: "测试" });
    const run = f.store.get<Run>("runs", f.kernel.sent[0]!.idempotencyKey)!;
    assert.equal(run.state, "queued");
    startRun(f.kernel, 0);
    assert.equal(f.store.get<Run>("runs", run.id)!.state, "running");
    finishTurn(f.kernel, 0, "完成");
    assert.equal(f.store.get<Run>("runs", run.id)!.state, "completed");
  } finally { f.service.detach(); f.store.close(); }
});

/** Ends the turn as cancelled, which is what a Stop produces. */
function abortTurn(kernel: PeerKernel, index: number): void {
  const sent = kernel.sent[index]!;
  kernel.observe({ type: "frame", generation: 1, frame: { event: "chat", payload: {
    runId: sent.idempotencyKey, sessionKey: sent.sessionKey, seq: 2, state: "aborted",
  } } });
}

test("mentioning a busy Bot queues the message for it alone while an idle Bot answers right away", async () => {
  const f = fixture(["Atlas", "Moss"]);
  const [atlas, moss] = f.bots as [Bot, Bot];
  try {
    const group = f.store.createConversation("group", [atlas.id, moss.id], "Project");
    await f.service.submitGroupFromUser({
      submissionId: "busy-1", conversationId: group.id, botIds: [atlas.id], message: "@Atlas 先做这个",
    });
    assert.equal(f.kernel.sent.length, 1);
    startRun(f.kernel, 0);

    // Another Bot is free: it answers immediately.
    const other = await f.service.submitGroupFromUser({
      submissionId: "busy-2", conversationId: group.id, botIds: [moss.id], message: "@Moss 你也看下",
    });
    assert.equal(other.queued, false);
    assert.equal(f.kernel.sent.length, 2);
    assert.equal(f.kernel.sent[1]!.sessionKey, f.store.engineSessionKey(group.id, moss.id));

    // The busy Bot gets the new mention queued instead of a second concurrent task.
    const waiting = await f.service.submitGroupFromUser({
      submissionId: "busy-3", conversationId: group.id, botIds: [atlas.id], message: "@Atlas 再看一个",
    });
    assert.equal(waiting.queued, true);
    assert.equal(f.kernel.sent.length, 2);

    finishTurn(f.kernel, 0, "第一件事做完了");
    await waitFor(() => f.kernel.sent.length === 3);
    assert.equal(f.kernel.sent[2]!.sessionKey, f.store.engineSessionKey(group.id, atlas.id));
    assert.match(f.kernel.sent[2]!.message, /再看一个/);
  } finally { f.service.detach(); f.store.close(); }
});

test("after the hop pause a fresh owner message restarts the handoff count", async () => {
  const f = fixture(["Atlas", "Moss"]);
  const [atlas, moss] = f.bots as [Bot, Bot];
  try {
    const group = f.store.createConversation("group", [atlas.id, moss.id], "Project");
    await f.service.submitGroupFromUser({
      submissionId: "hop-zero", conversationId: group.id, botIds: [atlas.id], message: "@Atlas 开始",
    });
    const steps = ["@Moss 交给你。", "@Atlas 好了。", "@Moss 再看这个。", "@Atlas 又有问题。"];
    for (const [index, text] of steps.entries()) {
      await waitFor(() => f.kernel.sent.length === index + 1);
      startRun(f.kernel, index);
      finishTurn(f.kernel, index, text);
    }
    await waitFor(() => f.store.messages(group.id).some((message) => message.id === "peer-line:hop-zero:paused"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(f.kernel.sent.length, 4);
    assert.equal(f.store.list("peerLetters").length, 3);

    // The owner speaks again: a new request starts a fresh chain.
    const fresh = await f.service.submitGroupFromUser({
      submissionId: "hop-one", conversationId: group.id, botIds: [atlas.id], message: "@Atlas 新问题",
    });
    assert.equal(fresh.queued, false);
    assert.equal(f.kernel.sent.length, 5);
    startRun(f.kernel, 4);
    finishTurn(f.kernel, 4, "@Moss 再帮我看一下这个。");
    await waitFor(() => f.kernel.sent.length === 6);
    const letters = f.store.list<PeerLetter>("peerLetters", -1);
    const next = letters.find((letter) => letter.rootRequestId === "hop-one");
    assert.ok(next);
    assert.equal(next!.hop, 1);
    assert.equal(next!.source, "group-mention");
    assert.equal(next!.toBotId, moss.id);
  } finally { f.service.detach(); f.store.close(); }
});

test("a group reply that @-mentions a peer already written to by tool does not wake it twice", async () => {
  const f = fixture(["Atlas", "Moss"]);
  const [atlas, moss] = f.bots as [Bot, Bot];
  try {
    const group = f.store.createConversation("group", [atlas.id, moss.id], "Project");
    await f.service.submitGroupFromUser({
      submissionId: "once", conversationId: group.id, botIds: [atlas.id], message: "@Atlas 问一下 Moss",
    });
    startRun(f.kernel, 0);
    await f.service.sendPeerLetter({
      agentId: atlas.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId: f.kernel.sent[0]!.idempotencyKey,
      toolCallId: "tool-once", to: moss.id, type: "question", subject: "进度", body: "现在到哪了？",
    });
    assert.equal(f.kernel.sent.length, 2);
    // Atlas also writes @Moss in its visible reply; Moss must not be woken again.
    finishTurn(f.kernel, 0, "我已经问 @Moss 了，等它回复。");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(f.kernel.sent.length, 2);
    assert.equal(f.store.list("peerLetters").length, 1);
    assert.equal(f.store.list<PeerLetter>("peerLetters")[0]!.source, "tool");
  } finally { f.service.detach(); f.store.close(); }
});

test("a letter to a Bot mentioned in this turn is allowed even without a shared group", async () => {
  const f = fixture(["销售", "法务"]);
  const [sales, legal] = f.bots as [Bot, Bot];
  try {
    const here = f.store.privateConversation(sales.id);
    await f.service.submit({
      submissionId: "ask-mention", conversationId: here.id, botId: sales.id,
      message: "这个条款请 [Bot: 法务](bot:" + legal.id + ") 看一下",
    });
    startRun(f.kernel, 0);
    const letter = await f.service.sendPeerLetter({
      agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId: f.kernel.sent[0]!.idempotencyKey,
      toolCallId: "tool-mentioned", to: "@法务", type: "question", subject: "条款", body: "帮我看一下第三条",
    });
    assert.equal(letter.toBotId, legal.id);
    assert.equal(letter.status, "sent");
  } finally { f.service.detach(); f.store.close(); }
});

test("a cancelled peer turn marks the letter cancelled and tells the sender no answer came", async () => {
  const f = fixture(["销售", "法务"]);
  const [sales, legal] = f.bots as [Bot, Bot];
  try {
    f.store.createConversation("group", [sales.id, legal.id], "Team");
    const room = f.store.privateConversation(sales.id);
    await f.service.submit({ submissionId: "ask-cancel", conversationId: room.id, botId: sales.id, message: "问问法务" });
    startRun(f.kernel, 0);
    const sent = await f.service.sendPeerLetter({
      agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId: f.kernel.sent[0]!.idempotencyKey,
      toolCallId: "tool-cancel", to: legal.id, type: "question", subject: "合同", body: "能签吗？",
    });
    assert.equal(f.kernel.sent.length, 2);
    startRun(f.kernel, 1);
    const letter = f.store.get<PeerLetter>("peerLetters", sent.letterId)!;
    await f.service.cancel(letter.wakeTaskId!);
    abortTurn(f.kernel, 1);
    await waitFor(() => f.kernel.sent.length === 3);
    const updated = f.store.get<PeerLetter>("peerLetters", sent.letterId)!;
    assert.equal(updated.status, "cancelled");
    assert.match(f.kernel.sent[2]!.message, /【伙伴回信】/);
    assert.match(f.kernel.sent[2]!.message, /没有给出答复/);
    assert.match(f.kernel.sent[2]!.message, /不要编造/);
    const line = f.store.get<Message>("messages", `peer-line:${sent.letterId}:failed`);
    assert.equal(messageText(line!), "法务 没有给出答复");
  } finally { f.service.detach(); f.store.close(); }
});

test("a peer turn that ends without any text fails the letter instead of faking an answer", async () => {
  const f = fixture(["销售", "法务"]);
  const [sales, legal] = f.bots as [Bot, Bot];
  try {
    f.store.createConversation("group", [sales.id, legal.id], "Team");
    const room = f.store.privateConversation(sales.id);
    await f.service.submit({ submissionId: "ask-empty", conversationId: room.id, botId: sales.id, message: "问问法务" });
    startRun(f.kernel, 0);
    const sent = await f.service.sendPeerLetter({
      agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId: f.kernel.sent[0]!.idempotencyKey,
      toolCallId: "tool-empty", to: legal.id, type: "handoff", subject: "合同", body: "整理一下意见",
    });
    startRun(f.kernel, 1);
    finishTurn(f.kernel, 1, "   ");
    await waitFor(() => f.kernel.sent.length === 3);
    const updated = f.store.get<PeerLetter>("peerLetters", sent.letterId)!;
    assert.equal(updated.status, "failed");
    assert.equal(updated.answer, undefined);
    assert.match(f.kernel.sent[2]!.message, /没有给出答复/);
    assert.ok(f.store.get("messages", `peer-line:${sent.letterId}:failed`));
  } finally { f.service.detach(); f.store.close(); }
});

test("a letter shows when the receiver starts it and can be withdrawn by the sender", async () => {
  const f = fixture(["销售", "法务"]);
  const [sales, legal] = f.bots as [Bot, Bot];
  try {
    f.store.createConversation("group", [sales.id, legal.id], "Team");
    const room = f.store.privateConversation(sales.id);
    await f.service.submit({ submissionId: "ask-withdraw", conversationId: room.id, botId: sales.id, message: "问问法务" });
    startRun(f.kernel, 0);
    const sent = await f.service.sendPeerLetter({
      agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId: f.kernel.sent[0]!.idempotencyKey,
      toolCallId: "tool-withdraw", to: legal.id, type: "question", subject: "合同", body: "能签吗？",
    });
    const queued = f.store.get<PeerLetter>("peerLetters", sent.letterId)!;
    assert.equal(queued.processingAt, undefined, "queued until the receiver's turn runs");

    startRun(f.kernel, 1);
    const running = f.store.get<PeerLetter>("peerLetters", sent.letterId)!;
    assert.equal(typeof running.processingAt, "number");

    const withdrawn = await f.service.withdrawPeerLetter(sent.letterId);
    assert.equal(withdrawn.status, "cancelled");
    assert.equal(typeof withdrawn.withdrawnAt, "number");
    assert.ok(
      ["stopping", "cancelled"].includes(f.store.get<Task>("tasks", queued.wakeTaskId!)!.status),
      "the receiver's wake turn is cancelled",
    );
    // Withdrawing again is a no-op, and a settled letter is never withdrawn.
    assert.equal((await f.service.withdrawPeerLetter(sent.letterId)).status, "cancelled");
    await assert.rejects(f.service.withdrawPeerLetter("letter:missing"), /找不到这封信/);
  } finally { f.service.detach(); f.store.close(); }
});

test("an unanswered letter records why it failed and can be asked again", async () => {
  const f = fixture(["销售", "法务"]);
  const [sales, legal] = f.bots as [Bot, Bot];
  try {
    f.store.createConversation("group", [sales.id, legal.id], "Team");
    const room = f.store.privateConversation(sales.id);
    await f.service.submit({ submissionId: "ask-retry", conversationId: room.id, botId: sales.id, message: "问问法务" });
    startRun(f.kernel, 0);
    const sent = await f.service.sendPeerLetter({
      agentId: sales.agentId, sessionKey: f.kernel.sent[0]!.sessionKey, runId: f.kernel.sent[0]!.idempotencyKey,
      toolCallId: "tool-retry", to: legal.id, type: "question", subject: "合同", body: "能签吗？",
    });
    startRun(f.kernel, 1);
    finishTurn(f.kernel, 1, "", "error");
    await waitFor(() => f.store.get<PeerLetter>("peerLetters", sent.letterId)!.status === "failed");
    const failed = f.store.get<PeerLetter>("peerLetters", sent.letterId)!;
    assert.ok(failed.failure && failed.failure.length > 0);

    const sentBefore = f.kernel.sent.length;
    const retried = await f.service.retryPeerLetter(sent.letterId);
    assert.notEqual(retried.id, sent.letterId);
    assert.equal(retried.status, "sent");
    assert.equal(retried.subject, "合同");
    assert.equal(retried.body, "能签吗？");
    assert.equal(retried.rootRequestId, `peer-retry:${sent.letterId}:${retried.createdAt}`);
    assert.ok(retried.wakeTaskId);
    assert.equal(f.kernel.sent.length, sentBefore + 1);
    assert.equal(f.kernel.sent.at(-1)!.sessionKey, f.store.engineSessionKey(f.store.peerInboxConversation(legal.id).id, legal.id));
    assert.ok(f.store.get("messages", `peer-line:${retried.id}:sent`));
    // Asking again for a letter that is already in flight returns it untouched.
    assert.equal((await f.service.retryPeerLetter(retried.id)).id, retried.id);
    await assert.rejects(f.service.retryPeerLetter("letter:missing"), /找不到这封信/);
  } finally { f.service.detach(); f.store.close(); }
});
