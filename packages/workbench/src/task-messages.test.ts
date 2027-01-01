import assert from "node:assert/strict";
import test from "node:test";
import type { Message } from "./contracts.ts";
import { WorkbenchStore } from "./store.ts";

const NOW = 1_800_000_000_000;

function message(input: Omit<Message, "updatedAt">): Message {
  return { ...input, updatedAt: input.createdAt };
}

test("task-scoped messages match the full transcript sliced by task id", () => {
  const store = new WorkbenchStore(":memory:");
  try {
    const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
    const conversation = store.privateConversation(bot.id);
    const other = store.privateConversation(store.createBot({ name: "Nova", agentId: "nova" }).id);
    for (const [id, taskId, role, text, createdAt] of [
      ["q1", "task-1", "user", "第一件事", NOW],
      ["a1", "task-1", "assistant", "第一件事的回复", NOW + 1],
      ["q2", "task-2", "user", "第二件事", NOW + 2],
      ["a2", "task-2", "assistant", "第二件事的回复", NOW + 3],
    ] as const) {
      store.put(
        "messages",
        message({
          id,
          conversationId: conversation.id,
          ...(role === "assistant" ? { botId: bot.id } : {}),
          role,
          taskId,
          blocks: [{ id: `b-${id}`, kind: "text", text }],
          ...(id === "a2"
            ? {
                interruptions: [{
                  afterMessageId: "q1",
                  createdAt: NOW + 4,
                  blocks: [{ id: "b-cut", kind: "text" as const, text: "被截断的旧回复" }],
                }],
              }
            : {}),
          final: true,
          createdAt,
        }),
      );
    }
    store.put("messages", message({
      id: "other-1",
      conversationId: other.id,
      role: "user",
      taskId: "task-9",
      blocks: [{ id: "b-other", kind: "text", text: "另一个会话" }],
      final: true,
      createdAt: NOW + 5,
    }));

    const all = store.messages(conversation.id);
    const scoped = store.messagesForTasks(["task-1", "task-2"]);
    assert.deepEqual(
      scoped.get(conversation.id)?.map((item) => item.id),
      all.map((item) => item.id),
    );
    assert.equal(scoped.has(other.id), false);

    // A subset still returns the same shaped rows for the requested task, even when an
    // interruption cut points at a user message from an earlier task in the conversation.
    const onlySecond = store.messagesForTasks(["task-2"]).get(conversation.id) ?? [];
    assert.deepEqual(
      onlySecond.map((item) => item.id),
      all.filter((item) => item.taskId === "task-2").map((item) => item.id),
    );
    assert.deepEqual(store.messagesForTasks([]).size, 0);
  } finally {
    store.close();
  }
});
