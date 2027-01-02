import type { BackgroundTask } from "@livingbot/contracts";
import { describe, expect, it } from "vitest";
import {
  SETTLED_LINGER_MS,
  backgroundTaskSummary,
  visibleBackgroundTasks,
} from "./background-task-bar";

function task(overrides: Partial<BackgroundTask>): BackgroundTask {
  return {
    taskId: "task-1",
    botId: "bot-1",
    title: "整理表格",
    executor: "内置子代理",
    sessionKey: "agent:example:subagent:x",
    conversationId: "conv-1",
    executionConversationId: "execution-1",
    status: "running",
    active: true,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

const none = new Set<string>();

describe("background task strip wording", () => {
  it("counts only active helpers while work is running", () => {
    const summary = backgroundTaskSummary([
      task({ taskId: "a", status: "running", active: true }),
      task({ taskId: "b", status: "completed", active: false }),
    ]);
    expect(summary.active).toBe(1);
    expect(summary.label).toBe("1 个后台任务运行中");
    expect(summary.shown.map((entry) => entry.taskId)).toEqual(["a"]);
  });

  it("shows the newest finished helper's status when nothing is running", () => {
    const summary = backgroundTaskSummary([
      task({ taskId: "c", status: "completed", active: false }),
    ]);
    expect(summary.active).toBe(0);
    expect(summary.label).toBe("后台任务 · 已完成");
  });
});

describe("background task visibility", () => {
  const done = (overrides: Partial<BackgroundTask> = {}) =>
    task({ taskId: "done", status: "completed", active: false, updatedAt: 10_000, ...overrides });

  it("keeps a finished success briefly after its last update", () => {
    const visible = visibleBackgroundTasks([done()], 10_000 + SETTLED_LINGER_MS - 1, none);
    expect(visible.map((entry) => entry.taskId)).toEqual(["done"]);
  });

  it("keeps the latest successful task available until it is dismissed", () => {
    const latest = done({ taskId: "latest", updatedAt: 20_000 });
    expect(visibleBackgroundTasks([done(), latest], 20_000 + 60_000, none).map((entry) => entry.taskId)).toEqual([
      "latest",
    ]);
    expect(visibleBackgroundTasks([latest], 20_000 + 60_000, new Set(["latest"]))).toEqual([]);
  });

  it("lets an older finished success age out once a newer result exists", () => {
    expect(
      visibleBackgroundTasks([done(), done({ taskId: "new", updatedAt: 20_000 })], 20_000 + SETTLED_LINGER_MS, none).map(
        (entry) => entry.taskId,
      ),
    ).toEqual(["new"]);
  });

  it("keeps a stop requested by the user on the same short linger as a success", () => {
    const cancelled = done({ taskId: "c", status: "cancelled" });
    expect(visibleBackgroundTasks([cancelled], 10_000 + SETTLED_LINGER_MS, none)).toEqual([]);
  });

  it("keeps a failed or interrupted helper until the user dismisses it", () => {
    const failed = done({ taskId: "f", status: "failed" });
    const interrupted = done({ taskId: "i", status: "interrupted" });
    const later = 10_000 + 24 * 60 * 60 * 1000;
    expect(visibleBackgroundTasks([failed, interrupted], later, none).map((entry) => entry.taskId)).toEqual([
      "f",
      "i",
    ]);
    expect(
      visibleBackgroundTasks([failed, interrupted], later, new Set(["f"])).map((entry) => entry.taskId),
    ).toEqual(["i"]);
  });

  it("always keeps running helpers regardless of age", () => {
    const running = task({ taskId: "r", status: "running", active: true, updatedAt: 1 });
    expect(visibleBackgroundTasks([running], 10_000, none).map((entry) => entry.taskId)).toEqual(["r"]);
  });
});
