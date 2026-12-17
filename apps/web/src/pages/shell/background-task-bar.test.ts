import type { BackgroundTask } from "@livingbot/contracts";
import { describe, expect, it } from "vitest";
import { backgroundTaskSummary } from "./background-task-bar";

function task(overrides: Partial<BackgroundTask>): BackgroundTask {
  return {
    taskId: "task-1",
    title: "整理表格",
    executor: "内置子代理",
    sessionKey: "agent:example:subagent:x",
    conversationId: "conv-1",
    status: "running",
    active: true,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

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
