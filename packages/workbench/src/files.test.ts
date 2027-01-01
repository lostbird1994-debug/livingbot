import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import type { Submission } from "../../kernel-runtime/src/contracts.ts";
import type { Message, Run } from "./contracts.ts";
import { Files, maxFileBytes } from "./files.ts";
import { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";
import { Workspaces } from "./workspaces.ts";

async function fixture() {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/files-");
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example" });
  const conversation = store.privateConversation(bot.id);
  const workspaces = new Workspaces(join(process.cwd(), root, "bots"));
  const files = new Files(store, workspaces);
  return { root, store, bot, conversation, workspaces, files };
}

test("the space file listing filters by owner and Trash keeps original bytes recoverable", async () => {
  const f = await fixture();
  try {
    const file = await f.files.attach({
      id: "trash-fixture-01",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      name: "synthetic-trash.txt",
      mediaType: "text/plain",
      bytes: Buffer.from("recoverable synthetic bytes"),
    });
    const other = f.store.createBot({ name: "Other" });
    assert.equal(f.files.listSpace({ botId: other.id }).files.length, 0);
    assert.equal(f.files.listSpace().files.length, 1);
    assert.equal("path" in f.files.listSpace().files[0]!, false);
    if (process.platform === "darwin") {
      const receipt = await f.files.trash(file.id);
      assert.equal(receipt.original, file.path);
      assert.ok(receipt.recovery.includes("/.Trash/LivingBot-file-"));
      assert.equal(await readFile(receipt.recovery, "utf8"), "recoverable synthetic bytes");
      await assert.rejects(stat(file.path), { code: "ENOENT" });
      await assert.rejects(f.files.read(file.id), /废纸篓|Trash/);
      assert.equal(f.files.listSpace().files.length, 0);
      assert.deepEqual(await f.files.trash(file.id), receipt);
      console.log(JSON.stringify({ fixtureTrash: receipt }));
    }
  } finally {
    f.store.close();
  }
});

test("the space listing narrows by what was typed and by the category asked for", async () => {
  const f = await fixture();
  try {
    const deliveries = [
      ["narrow-fixture-0001", "无锡-销售明细.xlsx", "application/octet-stream"],
      ["narrow-fixture-0002", "无锡-汇报.pdf", "application/pdf"],
      ["narrow-fixture-0003", "photo.PNG", "application/octet-stream"],
      ["narrow-fixture-0004", "attachment-without-extension", "image/jpeg"],
    ] as const;
    for (const [id, name, mediaType] of deliveries) {
      await f.files.attach({
        id, botId: f.bot.id, conversationId: f.conversation.id, name, mediaType,
        bytes: Buffer.from(id),
      });
    }
    const names = (input: { query?: string; kind?: string }) =>
      f.files.listSpace(input).files.map((file) => file.name).sort();

    assert.deepEqual(names({ query: "无锡" }), ["无锡-汇报.pdf", "无锡-销售明细.xlsx"]);
    // Typed in any case, matched the same way.
    assert.deepEqual(names({ query: "PHOTO" }), ["photo.PNG"]);
    // The extension decides first: an octet-stream .xlsx is still a sheet.
    assert.deepEqual(names({ kind: "sheet" }), ["无锡-销售明细.xlsx"]);
    // A delivered file with no trustable extension falls back to its media type.
    assert.deepEqual(names({ kind: "image" }), ["attachment-without-extension", "photo.PNG"]);
    assert.deepEqual(names({ kind: "file" }), []);

    // The page is cut after the narrowing, so one match means one match — not one row of four.
    const page = f.files.listSpace({ query: "无锡", limit: 1 });
    assert.equal(page.files.length, 1);
    assert.equal(page.next, page.files[0]!.id);

    assert.throws(() => f.files.listSpace({ kind: "images" }), /Invalid file kind/);
  } finally {
    f.store.close();
  }
});

test("attachment retries preserve one immutable file, scope and exact submission bytes", async () => {
  const f = await fixture();
  const sent: Submission[] = [];
  const kernel = Object.assign(new EventEmitter(), {
    generation: 1,
    phase: "ready",
    async request<T>(): Promise<T> {
      throw new Error("Unexpected request");
    },
    async send(input: Submission) {
      sent.push(input);
      return { runId: input.idempotencyKey, status: "started" };
    },
    async recoverHistory() {
      return { messages: [] };
    },
    async abort() {
      return {};
    },
  });
  const service = new WorkbenchService(f.store, kernel, undefined, f.files);
  try {
    const input = {
      id: "attachment-example-1",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      name: "资料.txt",
      mediaType: "text/plain",
      bytes: Buffer.from("Synthetic attachment"),
    };
    const [first, repeated] = await Promise.all([f.files.attach(input), f.files.attach(input)]);
    assert.equal(first.id, repeated.id);
    assert.equal(f.store.list("artifacts").length, 1);
    await assert.rejects(
      f.files.attach({ ...input, bytes: Buffer.from("Different") }),
      /conflicts/,
    );
    const other = f.store.createBot({ name: "Other" });
    const otherConversation = f.store.privateConversation(other.id);
    assert.throws(
      () => f.files.validateAttachments([first.id], other.id, otherConversation.id),
      /belong/,
    );
    const submission = {
      submissionId: "file-submission",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      message: "",
      attachmentIds: [first.id],
    };
    await service.submit(submission);
    await service.submit(submission);
    assert.equal(sent.length, 1);
    assert.equal(
      Buffer.from(sent[0].attachments![0].content, "base64").toString(),
      "Synthetic attachment",
    );
    assert.equal(f.store.messages(f.conversation.id)[0].blocks[0].kind, "file");
    await assert.rejects(service.submit({ ...submission, attachmentIds: [] }), /length|conflicts/);
    await writeFile(first.path, "tampered fixture");
    await assert.rejects(f.files.read(first.id), /integrity/);
  } finally {
    service.detach();
    f.store.close();
  }
});

test("native deliveries require the live task, refuse links and leave immutable receipts in both destinations", async () => {
  const f = await fixture();
  try {
    const group = f.store.createConversation("group", [f.bot.id], "Example project");
    const started = f.store.beginSubmission({
      submissionId: "delivery-task",
      botId: f.bot.id,
      conversationId: group.id,
      reportConversationId: f.conversation.id,
      message: "Produce a file",
    });
    f.store.acceptSubmission(started.submission.id, "delivery-native-run", 1);
    const run = f.store.get<Run>("runs", "delivery-native-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = {
      agentId: f.bot.agentId,
      sessionKey: run.sessionKey,
      runId: run.id,
      toolCallId: "call-1",
    };
    const source = await f.workspaces.write(
      f.bot.agentId,
      "projects",
      "example/result.txt",
      "Finished synthetic work",
    );
    const file = await f.files.deliver({
      ...authority,
      relativePath: "projects/example/result.txt",
      mediaType: "text/plain",
    });
    assert.ok(file.path.includes(`/tasks/${started.task.id}/deliveries/`));
    const repeat = await f.files.deliver({
      ...authority,
      relativePath: "projects/example/result.txt",
      mediaType: "text/plain",
    });
    assert.equal(file.id, repeat.id);
    assert.equal((await f.files.read(file.id)).bytes.toString(), "Finished synthetic work");
    for (const conversation of [group, f.conversation]) {
      assert.equal(
        f.store
          .messages(conversation.id)
          .filter((message: Message) =>
            message.blocks.some((block) => block.kind === "file" && block.artifactId === file.id),
          ).length,
        1,
      );
    }
    await writeFile(source, "Changed source");
    assert.equal((await f.files.read(file.id)).bytes.toString(), "Finished synthetic work");
    await assert.rejects(
      f.files.deliver({ ...authority, relativePath: "projects/example/result.txt" }),
      /conflicts/,
    );
    const newer = await f.files.deliver({
      ...authority,
      toolCallId: "call-final",
      relativePath: "projects/example/result.txt",
    });
    assert.equal(newer.supersedesId, file.id);
    for (const conversation of [group, f.conversation]) {
      const reply = f.store
        .messages(conversation.id)
        .find((message) => message.role === "assistant")!;
      assert.equal(
        reply.id,
        conversation.id === group.id ? `engine:${run.id}` : `report:${started.task.id}`,
      );
      assert.equal(reply.final, false);
      assert.deepEqual(
        reply.blocks.filter((block) => block.kind === "file").map((block) => block.artifactId),
        [newer.id],
      );
    }
    assert.equal((await f.files.read(file.id)).bytes.toString(), "Finished synthetic work");

    await assert.rejects(
      f.files.deliver({ ...authority, relativePath: "../other/private.txt" }),
      /Deliver/,
    );
    await assert.rejects(
      f.files.deliver({ ...authority, relativePath: "tasks/../profile/private.txt" }),
      /Deliver/,
    );
    await symlink(source, join(await f.workspaces.prepare(f.bot.agentId), "tasks", "alias.txt"));
    await assert.rejects(
      f.files.deliver({ ...authority, relativePath: "tasks/alias.txt" }),
      /symbolic/,
    );
    f.store.updateTask(started.task.id, "stopping");
    await assert.rejects(
      f.files.deliver({ ...authority, relativePath: "projects/example/result.txt" }),
      /authority/,
    );
    f.store.put("runs", { ...run, state: "completed" });
    await assert.rejects(
      f.files.deliver({ ...authority, relativePath: "projects/example/result.txt" }),
      /authority/,
    );
  } finally {
    f.store.close();
  }
});

test("a file delivered while answering a peer letter also reaches the owner's private chat", async () => {
  const f = await fixture();
  try {
    const inbox = f.store.peerInboxConversation(f.bot.id);
    const started = f.store.beginSubmission({
      submissionId: "peer-letter:owner-copy", botId: f.bot.id, conversationId: inbox.id,
      message: "【伙伴来信】请整理绩效素材", hiddenInput: true,
      peerLetterId: "letter:fixture", peerReply: "request", rootRequestId: "task:fixture",
    });
    f.store.acceptSubmission(started.submission.id, "peer-owner-run", 1);
    const run = f.store.get<Run>("runs", "peer-owner-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = { agentId: f.bot.agentId, sessionKey: run.sessionKey, runId: run.id };
    await f.workspaces.write(f.bot.agentId, "projects", "perf/facts.txt", "synthetic worksheet");
    await f.workspaces.write(f.bot.agentId, "projects", "perf/summary.txt", "synthetic appendix");

    const first = await f.files.deliver({
      ...authority, toolCallId: "peer-owner-1", relativePath: "projects/perf/facts.txt",
      mediaType: "text/plain", note: "Captain 来信要的 12 月绩效素材，请查收",
    });
    const inInbox = f.store.messages(inbox.id)
      .filter((message) => message.blocks.some((block) => block.kind === "file" && block.artifactId === first.id));
    assert.equal(inInbox.length, 1);

    const owner = f.store.messages(f.conversation.id)
      .filter((message) => message.blocks.some((block) => block.kind === "file" && block.artifactId === first.id));
    assert.equal(owner.length, 1);
    const card = owner[0]!;
    assert.equal(card.id, `owner-files:${started.task.id}`);
    assert.equal(card.role, "assistant");
    assert.equal(card.botId, f.bot.id);
    assert.equal(card.final, true);
    // The turn belongs to the hidden inbox; its task and turn number would misplace the card.
    assert.equal(card.taskId, undefined);
    assert.equal(card.runId, undefined);
    assert.equal(card.turnSeq, undefined);
    assert.deepEqual(card.blocks.map((block) => block.kind), ["text", "file"]);
    assert.equal(card.blocks[0]!.kind === "text" && card.blocks[0]!.text, "Captain 来信要的 12 月绩效素材，请查收");

    const second = await f.files.deliver({
      ...authority, toolCallId: "peer-owner-2", relativePath: "projects/perf/summary.txt", mediaType: "text/plain",
    });
    const merged = f.store.get<Message>("messages", card.id)!;
    assert.deepEqual(
      merged.blocks.flatMap((block) => (block.kind === "file" ? [block.artifactId] : [])),
      [first.id, second.id],
    );
    assert.equal(merged.blocks.filter((block) => block.kind === "text").length, 1);

    // A delivery in an ordinary chat never writes this owner copy.
    const plain = f.store.beginSubmission({
      submissionId: "plain-owner-task", botId: f.bot.id, conversationId: f.conversation.id, message: "Deliver here",
    });
    f.store.acceptSubmission(plain.submission.id, "plain-owner-run", 1);
    const plainRun = f.store.get<Run>("runs", "plain-owner-run")!;
    f.store.put("runs", { ...plainRun, state: "running" });
    await f.files.deliver({
      agentId: f.bot.agentId, sessionKey: plainRun.sessionKey, runId: plainRun.id,
      toolCallId: "plain-owner-1", relativePath: "projects/perf/facts.txt", mediaType: "text/plain",
    });
    assert.equal(f.store.get("messages", `owner-files:${plain.task.id}`), undefined);
  } finally {
    f.store.close();
  }
});

test("file inventory is paginated per Bot, exposes no host path and survives reopening", async () => {
  const f = await fixture();
  try {
    const other = f.store.createBot({ name: "Other files" });
    const first = await f.files.attach({
      id: "inventory-source-01",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      name: "source.txt",
      mediaType: "text/plain",
      bytes: Buffer.from("Synthetic source"),
    });
    for (let index = 0; index < 54; index++)
      f.store.put("artifacts", {
        ...first,
        id: `inventory-${String(index).padStart(3, "0")}`,
      });
    f.store.put("artifacts", { ...first, id: "other-bot-artifact", botId: other.id });
    const firstPage = f.files.list(f.bot.id);
    assert.equal(firstPage.files.length, 50);
    assert.ok(firstPage.next);
    assert.ok(firstPage.files.every((file) => !("path" in file) && file.botId === f.bot.id));
    const second = f.files.list(f.bot.id, firstPage.next);
    assert.equal(second.files.length, 5);
    assert.equal(second.next, undefined);
    assert.equal(new Set([...firstPage.files, ...second.files].map((file) => file.id)).size, 55);
    assert.equal(f.files.list(other.id).files.length, 1);
    assert.throws(() => f.files.list(other.id, firstPage.next), /cursor/);
    assert.throws(() => f.files.list("missing"), /Unknown Bot/);
    const reopened = new Files(f.store, f.workspaces);
    assert.deepEqual(reopened.list(f.bot.id), firstPage);
    assert.equal((await reopened.read(first.id)).bytes.toString(), "Synthetic source");
  } finally {
    f.store.close();
  }
});

test("an anchored revision delivers a new version while the source and unrelated bytes survive", async () => {
  const f = await fixture();
  const source =
    "# 合成合同\r\n\r\n## 付款\r\n分三期支付，首期 30%。\r\n\r\n## 交付\r\n3 月 1 日交付。\r\n\r\n## 违约\r\n按日计罚。\r\n";
  try {
    const group = f.store.createConversation("group", [f.bot.id], "Revision project");
    const started = f.store.beginSubmission({
      submissionId: "revision-task",
      botId: f.bot.id,
      conversationId: group.id,
      reportConversationId: f.conversation.id,
      message: "按批注修订合同",
    });
    f.store.acceptSubmission(started.submission.id, "revision-native-run", 1);
    const run = f.store.get<Run>("runs", "revision-native-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = {
      agentId: f.bot.agentId,
      sessionKey: run.sessionKey,
      runId: run.id,
      toolCallId: "revision-call-1",
    };
    await f.workspaces.write(f.bot.agentId, "projects", "example/contract.md", source);
    const revised = await f.files.revise({
      ...authority,
      relativePath: "projects/example/contract.md",
      anchor: "首期 30%",
      replacement: "首期 20%",
    });
    // The user's original is untouched, and the new version is a separate immutable file.
    assert.equal(
      (
        await f.workspaces.read(f.bot.agentId, "projects/example/contract.md", maxFileBytes)
      ).toString(),
      source,
    );
    const delivered = (await f.files.read(revised.artifact.id)).bytes.toString();
    assert.equal(delivered, source.replace("首期 30%", "首期 20%"));
    assert.ok(delivered.includes("\r\n## 交付\r\n3 月 1 日交付。"));
    assert.ok(delivered.includes("## 违约\r\n按日计罚。"));
    assert.ok(revised.artifact.path.includes(`/tasks/${started.task.id}/deliveries/`));
    assert.equal(revised.artifact.mediaType, "text/markdown");
    assert.equal(revised.passage.removed, "首期 30%");
    assert.equal(revised.passage.inserted, "首期 20%");
    assert.equal(
      revised.source.digest,
      createHash("sha256").update(Buffer.from(source, "utf8")).digest("hex"),
    );
    assert.notEqual(revised.artifact.digest, revised.source.digest);
    for (const conversation of [group, f.conversation]) {
      assert.equal(
        f.store
          .messages(conversation.id)
          .filter((message: Message) =>
            message.blocks.some(
              (block) => block.kind === "file" && block.artifactId === revised.artifact.id,
            ),
          ).length,
        1,
      );
    }
    // One tool call produces one version, however often it is retried.
    const repeated = await f.files.revise({
      ...authority,
      relativePath: "projects/example/contract.md",
      anchor: "首期 30%",
      replacement: "首期 20%",
    });
    assert.equal(repeated.artifact.id, revised.artifact.id);
    assert.equal(f.store.list("artifacts").length, 1);
    // A further change is applied to the delivered version, not stacked on the original.
    const chained = await f.files.revise({
      ...authority,
      toolCallId: "revision-call-2",
      expectedDigest: revised.artifact.digest,
      relativePath: `tasks/${started.task.id}/deliveries/${revised.artifact.id}/contract.md`,
      anchor: "按日计罚",
      replacement: "按日计罚，上限为合同总额的 5%。",
    });
    const chainedText = (await f.files.read(chained.artifact.id)).bytes.toString();
    assert.ok(chainedText.includes("首期 20%") && chainedText.includes("上限为合同总额的 5%。"));
    assert.ok(
      (await f.files.read(revised.artifact.id)).bytes.toString().includes("按日计罚。\r\n"),
    );
    // An ambiguous anchor, a stale base and an impossible path are refused, not guessed.
    await f.workspaces.write(
      f.bot.agentId,
      "projects",
      "example/duplicated.md",
      `${source}\r\n分三期支付，首期 30%。`,
    );
    await assert.rejects(
      f.files.revise({
        ...authority,
        toolCallId: "revision-call-3",
        relativePath: "projects/example/duplicated.md",
        anchor: "首期 30%",
        replacement: "首期 20%",
      }),
      /more than once/,
    );
    await assert.rejects(
      f.files.revise({
        ...authority,
        toolCallId: "revision-call-4",
        relativePath: "projects/example/contract.md",
        anchor: "首期 30%",
        replacement: "首期 20%",
        expectedDigest: "b".repeat(64),
      }),
      /changed since it was reviewed/,
    );
    await assert.rejects(
      f.files.revise({
        ...authority,
        toolCallId: "revision-call-5",
        relativePath: "../profile/identity.md",
        anchor: "a",
        replacement: "b",
      }),
      /Revise documents/,
    );
    await assert.rejects(
      f.files.revise({
        ...authority,
        toolCallId: "revision-call-6",
        relativePath: "projects/example/contract.md",
        anchor: "不存在的段落",
        replacement: "b",
      }),
      /does not appear/,
    );
    await f.workspaces.write(
      f.bot.agentId,
      "projects",
      "example/binary.md",
      Buffer.from([0xff, 0xfe, 0x00]),
    );
    await assert.rejects(
      f.files.revise({
        ...authority,
        toolCallId: "revision-call-7",
        relativePath: "projects/example/binary.md",
        anchor: "a",
        replacement: "b",
      }),
      /UTF-8 text document/,
    );
    assert.equal(f.store.list("artifacts").length, 2);
    // A stopped or finished task can no longer revise its documents.
    f.store.updateTask(started.task.id, "stopping");
    await assert.rejects(
      f.files.revise({
        ...authority,
        toolCallId: "revision-call-8",
        relativePath: "projects/example/contract.md",
        anchor: "首期 30%",
        replacement: "首期 20%",
      }),
      /authority/,
    );
  } finally {
    f.store.close();
  }
});

test("a delivered screenshot is stored as the picture it is, even when no type is declared", async () => {
  const f = await fixture();
  try {
    const started = f.store.beginSubmission({
      submissionId: "screenshot-task",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      message: "Take a screenshot",
    });
    f.store.acceptSubmission(started.submission.id, "screenshot-run", 1);
    const run = f.store.get<Run>("runs", "screenshot-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = {
      agentId: f.bot.agentId,
      sessionKey: run.sessionKey,
      runId: run.id,
      toolCallId: "shot-1",
    };
    await f.workspaces.write(
      f.bot.agentId,
      "tasks",
      "登录/登录页.png",
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    const shot = await f.files.deliver({ ...authority, relativePath: "tasks/登录/登录页.png" });
    assert.equal(shot.mediaType, "image/png");
    const reply = f.store.get<Message>("messages", `engine:${run.id}`)!;
    assert.deepEqual(
      reply.blocks
        .filter((block) => block.kind === "file")
        .map((block) => [block.name, block.mediaType]),
      [["登录页.png", "image/png"]],
    );
  } finally {
    f.store.close();
  }
});

test("a file the Bot produced outside its workspace is delivered as a copy, not refused", async () => {
  const f = await fixture();
  try {
    const started = f.store.beginSubmission({
      submissionId: "outside-task",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      message: "Fill the workbook where the user keeps it",
    });
    f.store.acceptSubmission(started.submission.id, "outside-run", 1);
    const run = f.store.get<Run>("runs", "outside-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = {
      agentId: f.bot.agentId,
      sessionKey: run.sessionKey,
      runId: run.id,
      toolCallId: "outside-1",
    };
    // The user's own working folder, which every Bot can read but does not own.
    const outside = join(process.cwd(), f.root, "outside");
    await mkdir(outside, { recursive: true });
    const source = join(outside, "收入成本序时账.xlsx");
    await writeFile(source, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const delivered = await f.files.deliver({ ...authority, relativePath: source });
    assert.equal(delivered.name, "收入成本序时账.xlsx");
    assert.equal(delivered.sourcePath, source);
    // A workbook is named as the spreadsheet it is, not as an unnamed binary.
    assert.equal(delivered.mediaType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    // Delivery is a snapshot inside the workspace; the original keeps its own bytes.
    assert.notEqual(delivered.path, source);
    assert.deepEqual([...(await f.files.read(delivered.id)).bytes], [0x50, 0x4b, 0x03, 0x04]);
    assert.deepEqual([...(await readFile(source))], [0x50, 0x4b, 0x03, 0x04]);
    const reply = f.store.get<Message>("messages", `engine:${run.id}`)!;
    assert.deepEqual(
      reply.blocks.filter((block) => block.kind === "file").map((block) => block.name),
      ["收入成本序时账.xlsx"],
    );
    // A path that is neither a workspace area nor an existing file still fails loudly.
    await assert.rejects(
      f.files.deliver({ ...authority, toolCallId: "outside-2", relativePath: "Downloads/missing.xlsx" }),
      /tasks\/ or projects\//,
    );
  } finally {
    f.store.close();
  }
});

test("a delivery from a turn this shell never scheduled lands on the reply that turn already wrote", async () => {
  const f = await fixture();
  try {
    const started = f.store.beginSubmission({
      submissionId: "unattended-delivery",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      message: "Fill the workbook from the channel",
    });
    // The turn ran outside this shell: no run row, but the session key still names the
    // conversation and the imported reply is already in the transcript.
    const runId = "unattended-run-0001";
    const sessionKey = f.store.engineSessionKey(f.conversation.id, f.bot.id);
    f.store.put<Message>("messages", {
      id: `history:${runId}`, conversationId: f.conversation.id, botId: f.bot.id,
      taskId: started.task.id, runId, role: "assistant", final: true,
      createdAt: Date.now(), updatedAt: Date.now(),
      blocks: [{ id: `native:${runId}:0`, kind: "text", text: "底稿已经做好了" }],
    });
    const outside = join(process.cwd(), f.root, "channel");
    await mkdir(outside, { recursive: true });
    const source = join(outside, "收入成本序时账_客户描述补充.xlsx");
    await writeFile(source, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const call = {
      agentId: f.bot.agentId, sessionKey, runId, toolCallId: "unattended-call-1", relativePath: source,
    };
    const delivered = await f.files.deliver(call);
    assert.equal(delivered.name, "收入成本序时账_客户描述补充.xlsx");
    assert.equal(delivered.taskId, started.task.id);
    assert.equal(delivered.sourcePath, source);
    // A workbook is named as the spreadsheet it is, not as an unnamed binary.
    assert.equal(delivered.mediaType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    // The card belongs on the message the reader sees, not on a second reply beside it.
    const reply = f.store.get<Message>("messages", `history:${runId}`)!;
    assert.deepEqual(
      reply.blocks.filter((block) => block.kind === "file").map((block) => block.artifactId),
      [delivered.id],
    );
    assert.equal(f.store.get<Message>("messages", `engine:${runId}`), undefined);
    // A retried tool call reuses the one version instead of piling up copies.
    const repeat = await f.files.deliver({ ...call, toolCallId: "unattended-call-2" });
    assert.equal(repeat.id, delivered.id);
    // The session key is the proof; a call that borrows another agent's is still refused.
    await assert.rejects(
      f.files.deliver({ ...call, agentId: "someone-else", toolCallId: "unattended-call-3" }),
      /authority/,
    );
  } finally {
    f.store.close();
  }
});

test("a replaced delivery leaves no empty shell under tasks/", async () => {
  const f = await fixture();
  try {
    const started = f.store.beginSubmission({
      submissionId: "shell-task",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      reportConversationId: f.conversation.id,
      message: "Produce a file",
    });
    f.store.acceptSubmission(started.submission.id, "shell-run", 1);
    const run = f.store.get<Run>("runs", "shell-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = { agentId: f.bot.agentId, sessionKey: run.sessionKey, runId: run.id };
    const source = await f.workspaces.write(f.bot.agentId, "projects", "shell/result.txt", "version one");
    const first = await f.files.deliver({
      ...authority, toolCallId: "shell-call-1",
      relativePath: "projects/shell/result.txt", mediaType: "text/plain",
    });
    assert.ok((await stat(first.path)).isFile());
    await writeFile(source, "version two");
    const second = await f.files.deliver({
      ...authority, toolCallId: "shell-call-2",
      relativePath: "projects/shell/result.txt", mediaType: "text/plain",
    });
    assert.equal(second.supersedesId, first.id);
    if (process.platform === "darwin") {
      // The superseded receipt stays readable while nothing of it remains under tasks/.
      assert.equal((await f.files.read(first.id)).bytes.toString(), "version one");
      await assert.rejects(stat(first.path), { code: "ENOENT" });
      // The element shell is pruned when the platform lets the process remove directories.
      // A sandboxed runner can deny rmdir outright, which is a property of the runner.
      if (!process.env.CODEBUDDY_SAFE_DELETE_SANDBOX) {
        await assert.rejects(stat(dirname(first.path)), { code: "ENOENT" });
      }
    }
  } finally {
    f.store.close();
  }
});

test("a delivery that names a workspace path opens the file that path lives at", async () => {
  const f = await fixture();
  try {
    const started = f.store.beginSubmission({
      submissionId: "workspace-task",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      reportConversationId: f.conversation.id,
      message: "Write the report in the workspace",
    });
    f.store.acceptSubmission(started.submission.id, "workspace-run", 1);
    const run = f.store.get<Run>("runs", "workspace-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = { agentId: f.bot.agentId, sessionKey: run.sessionKey, runId: run.id };
    const source = await f.workspaces.write(f.bot.agentId, "tasks", "report/final.md", "the report");
    const delivered = await f.files.deliver({
      ...authority, toolCallId: "workspace-call-1", relativePath: "tasks/report/final.md", mediaType: "text/markdown",
    });
    // The reply named a workspace path, so opening means that file rather than the receipt.
    assert.equal(await f.files.targetPath(delivered.id), source);
    await rm(source);
    await assert.rejects(f.files.targetPath(delivered.id), /原件已不在原位置/);
    assert.equal(await f.files.targetPath(delivered.id, "attachment"), delivered.path);
  } finally {
    f.store.close();
  }
});

test("an action lands on the file the reply named, and says so once it has moved", async () => {
  const f = await fixture();
  try {
    const started = f.store.beginSubmission({
      submissionId: "target-task",
      botId: f.bot.id,
      conversationId: f.conversation.id,
      reportConversationId: f.conversation.id,
      message: "Write the report where the user keeps it",
    });
    f.store.acceptSubmission(started.submission.id, "target-run", 1);
    const run = f.store.get<Run>("runs", "target-run")!;
    f.store.put("runs", { ...run, state: "running" });
    const authority = { agentId: f.bot.agentId, sessionKey: run.sessionKey, runId: run.id };
    const folder = join(process.cwd(), f.root, "kept");
    await mkdir(folder, { recursive: true });
    const source = join(folder, "report.md");
    await writeFile(source, "the file the reply named");
    const delivered = await f.files.deliver({
      ...authority, toolCallId: "target-call-1", relativePath: source, mediaType: "text/markdown",
    });
    // Opening means the product at the path the reply gave, never the receipt kept beside it.
    assert.equal(await f.files.targetPath(delivered.id), source);
    // History asks for the copy that turn wrote, which is a path of its own.
    assert.equal(await f.files.targetPath(delivered.id, "attachment"), delivered.path);
    await rm(source);
    // The original is gone, so opening says so instead of quietly showing the older copy.
    await assert.rejects(f.files.targetPath(delivered.id), /原件已不在原位置/);
    assert.equal(await f.files.targetPath(delivered.id, "attachment"), delivered.path);
    // An attachment never had a source; its stored copy is the only answer it has.
    const attached = await f.files.attach({
      id: "target-attachment-1", botId: f.bot.id, conversationId: f.conversation.id,
      name: "note.txt", mediaType: "text/plain", bytes: Buffer.from("typed here"),
    });
    assert.equal(await f.files.targetPath(attached.id), attached.path);
  } finally {
    f.store.close();
  }
});
