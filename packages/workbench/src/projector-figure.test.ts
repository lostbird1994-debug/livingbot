import assert from "node:assert/strict";
import test from "node:test";
import { EngineProjector } from "./projector.ts";
import { WorkbenchStore } from "./store.ts";
import type { Message, Task } from "./contracts.ts";

function fixture() {
  const store = new WorkbenchStore(":memory:");
  const bot = store.createBot({ name: "Atlas", agentId: "atlas" });
  const conversation = store.privateConversation(bot.id);
  const { task, submission } = store.beginSubmission({
    submissionId: "input-1", conversationId: conversation.id, botId: bot.id, message: "画一张流程图",
  });
  store.acceptSubmission(submission.id, "run-1", 1);
  const projector = new EngineProjector(store);
  const tool = (data: Record<string, unknown>) => projector.frame(1, { event: "agent", payload: {
    runId: "run-1", sessionKey: submission.sessionKey, seq: 9, stream: "tool", data,
  } });
  const assistant = () => store.find<Message>("messages", "taskId", task.id)
    .find((message) => message.role === "assistant")!;
  return { store, task: store.get<Task>("tasks", task.id)!, tool, assistant };
}

test("a stored figure becomes its own block, so the reply never carries the drawing", () => {
  const f = fixture();
  f.tool({
    toolCallId: "call-1", name: "show_figure", phase: "result",
    result: { details: { livingbotFigure: { id: "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab", title: "流程" } } },
  });
  const figure = f.assistant().blocks.find((block) => block.kind === "figure");
  assert.deepEqual(figure, {
    id: "figure:8f0c1d2e-aaaa-bbbb-cccc-1234567890ab",
    kind: "figure",
    title: "流程",
    ref: "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab",
  });
});

test("a result that is not a figure never becomes one", () => {
  const f = fixture();
  f.tool({ toolCallId: "call-2", name: "show_figure", phase: "running" });
  f.tool({
    toolCallId: "call-3", name: "read", phase: "result",
    result: { details: { livingbotFigure: { id: "not-a-reference", title: "坏" } } },
  });
  assert.equal(f.assistant().blocks.some((block) => block.kind === "figure"), false);
});

test("the same figure is not added twice when the step reports again", () => {
  const f = fixture();
  const data = {
    toolCallId: "call-4", name: "show_figure", phase: "result",
    result: { details: { livingbotFigure: { id: "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab", title: "流程" } } },
  };
  f.tool(data);
  f.tool(data);
  assert.equal(f.assistant().blocks.filter((block) => block.kind === "figure").length, 1);
});
