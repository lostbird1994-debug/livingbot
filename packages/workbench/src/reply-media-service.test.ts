import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { Submission } from "../../kernel-runtime/src/contracts.ts";
import type { Message } from "./contracts.ts";
import { Files } from "./files.ts";
import { WorkbenchService } from "./service.ts";
import { WorkbenchStore } from "./store.ts";
import { Workspaces } from "./workspaces.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const rest = () => new Promise((resolve) => setTimeout(resolve, 300));

/** The reply is written first; the picture it named is attached a moment later. */
async function waitFor(settled: () => boolean) {
  for (let attempt = 0; attempt < 250; attempt++) {
    if (settled()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("the reply never settled");
}

async function fixture() {
  await mkdir("local/test-fixtures", { recursive: true });
  const root = await mkdtemp("local/test-fixtures/reply-media-");
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Example" });
  const conversation = store.privateConversation(bot.id);
  const files = new Files(store, new Workspaces(join(process.cwd(), root, "bots")));
  const kernel = Object.assign(new EventEmitter(), {
    generation: 1,
    phase: "ready",
    async request<T>(): Promise<T> {
      throw new Error("Unexpected request");
    },
    async send(input: Submission) {
      return { runId: input.idempotencyKey, status: "started" };
    },
    async recoverHistory() {
      return { messages: [] };
    },
    async abort() {
      return {};
    },
  });
  const service = new WorkbenchService(store, kernel, undefined, files);
  const started = store.beginSubmission({
    submissionId: "reply-media", botId: bot.id, conversationId: conversation.id, message: "截图给我",
  });
  store.acceptSubmission(started.submission.id, "run", 1);
  const finish = (content: string | unknown[]) => kernel.emit("observation", {
    type: "frame", generation: 1,
    frame: { event: "chat", payload: {
      runId: "run", sessionKey: started.submission.sessionKey, seq: 0, state: "final",
      message: { role: "assistant", content },
    } },
  });
  const reply = () => store.get<Message>("messages", "engine:run")!;
  /** The durable record, which carries the picture as its own content item. */
  const durable = (url: string) => kernel.emit("observation", {
    type: "frame", generation: 1,
    frame: { event: "session.message", payload: {
      role: "assistant", id: "native-reply-1", runId: "run",
      sessionKey: started.submission.sessionKey,
      content: [{ type: "text", text: "**先解决登录问题。**" }, { type: "media", url }],
    } },
  });
  /** A durable record written mid-turn: commentary, with the turn still going. */
  const commentary = (value: string) => kernel.emit("observation", {
    type: "frame", generation: 1,
    frame: { event: "session.message", payload: {
      role: "assistant", id: "native-commentary", runId: "run",
      sessionKey: started.submission.sessionKey, content: [{ type: "text", text: value }],
    } },
  });
  return { root, store, files, service, finish, durable, commentary, reply };
}

const textOf = (message: Message) =>
  message.blocks.flatMap((block) => block.kind === "text" ? [block.text] : []).join("");

test("a reply that names a picture shows the picture, not the path", async () => {
  const f = await fixture();
  try {
    const outside = join(process.cwd(), f.root, "shot.png");
    await writeFile(outside, PNG);
    f.finish(`**先解决登录问题。**\n\nMEDIA:${outside}\n\n请扫码后告诉我。`);
    await waitFor(() => f.reply()?.blocks.some((block) => block.kind === "file"));
    const message = f.reply();
    const file = message.blocks.find((block) => block.kind === "file");
    assert.equal(file?.kind, "file");
    if (file?.kind !== "file") return;
    // The type is the picture's own, so the message renders it as the picture.
    assert.equal(file.name, "shot.png");
    assert.equal(file.mediaType, "image/png");
    const text = textOf(message);
    assert.equal(text.includes("MEDIA:"), false);
    assert.equal(text.includes(outside), false);
    assert.match(text, /先解决登录问题/);
    assert.match(text, /请扫码后告诉我/);
    // Delivery is a snapshot inside the workspace; the original keeps its own bytes.
    const artifact = f.store.get<{ path: string }>("artifacts", file.artifactId);
    assert.notEqual(artifact?.path, outside);
    assert.deepEqual([...(await readFile(artifact!.path))], [...PNG]);
  } finally {
    await rest();
    f.store.close();
  }
});

test("a path no file is at stays in the reply, because those are the Bot's only words about it", async () => {
  const f = await fixture();
  try {
    const missing = join(process.cwd(), f.root, "gone.png");
    f.finish(`图在这里：\n\nMEDIA:${missing}`);
    // The line stays, so the only sign the reply was handled is that it was rewritten.
    const before = f.reply().updatedAt;
    await waitFor(() => f.reply().updatedAt > before);
    const message = f.reply();
    assert.equal(message.blocks.some((block) => block.kind === "file"), false);
    assert.equal(textOf(message).includes(missing), true);
  } finally {
    await rest();
    f.store.close();
  }
});

test("a path inside the answer's sentence is carried as a file, and the sentence stays", async () => {
  const f = await fixture();
  try {
    const outside = join(process.cwd(), f.root, "收入成本表.xlsx");
    await writeFile(outside, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    f.finish(`已核对。落盘：\`${outside}\`，合计 2,693.41。`);
    await waitFor(() => f.reply()?.blocks.some((block) => block.kind === "file"));
    const message = f.reply();
    const file = message.blocks.find((block) => block.kind === "file");
    assert.equal(file?.name, "收入成本表.xlsx");
    // The sentence is the Bot's own words about the file; only the card is added.
    assert.equal(textOf(message).includes(outside), true);
  } finally {
    await rest();
    f.store.close();
  }
});

test("a file the mid-turn commentary names is not delivered", async () => {
  const f = await fixture();
  try {
    const outside = join(process.cwd(), f.root, "输入.xlsx");
    await writeFile(outside, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    f.commentary(`先读一遍 ${outside}，稍等。`);
    await rest();
    assert.equal(f.reply()?.blocks.some((block) => block.kind === "file"), false);
  } finally {
    f.store.close();
  }
});

test("a durable reply whose picture became its own content item still shows the picture", async () => {
  const f = await fixture();
  try {
    const outside = join(process.cwd(), f.root, "shot.png");
    await writeFile(outside, PNG);
    f.durable(outside);
    await waitFor(() => f.reply()?.blocks.some((block) => block.kind === "file"));
    const message = f.reply();
    const file = message.blocks.find((block) => block.kind === "file");
    assert.equal(file?.kind, "file");
    if (file?.kind !== "file") return;
    assert.equal(file.name, "shot.png");
    assert.equal(file.mediaType, "image/png");
    // The kernel already took the pointer out of the prose; the picture is the whole message.
    assert.equal(textOf(message).includes("MEDIA:"), false);
    assert.match(textOf(message), /先解决登录问题/);
  } finally {
    await rest();
    f.store.close();
  }
});

test("a live reply whose picture arrived as its own content item still shows the picture", async () => {
  const f = await fixture();
  try {
    const outside = join(process.cwd(), f.root, "shot.png");
    await writeFile(outside, PNG);
    // The kernel split the pointer out before the reply was visible, so no text mentions it.
    f.finish([{ type: "text", text: "**先解决登录问题。**" }, { type: "media", url: outside }]);
    await waitFor(() => f.reply()?.blocks.some((block) => block.kind === "file"));
    const message = f.reply();
    const file = message.blocks.find((block) => block.kind === "file");
    assert.equal(file?.kind, "file");
    if (file?.kind !== "file") return;
    assert.equal(file.mediaType, "image/png");
    assert.match(textOf(message), /先解决登录问题/);
  } finally {
    await rest();
    f.store.close();
  }
});
