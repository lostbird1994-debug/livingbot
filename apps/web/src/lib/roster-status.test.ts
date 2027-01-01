import { describe, expect, it, vi } from "vitest";
import {
  activityAgeLabel,
  compactRosterStatusLabel,
  elsewhereActivity,
  elsewhereActivityLabel,
  rosterActivityLabel,
  rosterHasUndismissedRunError,
  rosterWorkStatusLabel,
} from "./roster-status";

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));

describe("rosterHasUndismissedRunError", () => {
  it("shows a failure only until its run ID is dismissed", () => {
    expect(rosterHasUndismissedRunError("run-failed", new Set())).toBe(true);
    expect(rosterHasUndismissedRunError("run-failed", new Set(["run-failed"]))).toBe(false);
    expect(rosterHasUndismissedRunError(null, new Set())).toBe(false);
  });
});

describe("rosterWorkStatusLabel", () => {
  it("names queued, leased, and running work for the sidebar", () => {
    expect(rosterWorkStatusLabel("queued")).toBe("Waiting in line…");
    expect(rosterWorkStatusLabel("leased")).toBe("Starting…");
    expect(rosterWorkStatusLabel("running")).toBe("Working…");
  });

  it("leaves other statuses to the message preview", () => {
    expect(rosterWorkStatusLabel("idle")).toBeNull();
    expect(rosterWorkStatusLabel("waiting_input")).toBeNull();
    expect(rosterWorkStatusLabel("waiting_takeover")).toBeNull();
    expect(rosterWorkStatusLabel("completed")).toBeNull();
    expect(rosterWorkStatusLabel("failed")).toBeNull();
    expect(rosterWorkStatusLabel("cancelled")).toBeNull();
    expect(rosterWorkStatusLabel("")).toBeNull();
  });
});

describe("compactRosterStatusLabel", () => {
  it("keeps work, human-wait, and error states visible without a preview", () => {
    expect(compactRosterStatusLabel("queued")).toBe("Waiting in line…");
    expect(compactRosterStatusLabel("leased")).toBe("Starting…");
    expect(compactRosterStatusLabel("running")).toBe("Working…");
    expect(compactRosterStatusLabel("waiting_input")).toBe("Needs an answer");
    expect(compactRosterStatusLabel("waiting_takeover")).toBe("Needs you");
    expect(compactRosterStatusLabel("failed")).toBe("Error");
  });

  it("does not add status text to idle rows", () => {
    expect(compactRosterStatusLabel("idle")).toBeNull();
  });
});

describe("rosterActivityLabel", () => {
  const activity = (kind: string, title: string) => ({
    kind: kind as never,
    title,
    conversationId: "c1",
    startedAt: 0,
  });

  it("says what the Bot is busy with instead of a bare Working…", () => {
    expect(rosterActivityLabel(activity("routine", "工作区整理"))).toBe("Scheduled task · 工作区整理");
    expect(rosterActivityLabel(activity("subagent", "检查日志"))).toBe("Subtask · 检查日志");
    expect(rosterActivityLabel(activity("group", "双机验收群"))).toBe("Group chat · 双机验收群");
    expect(rosterActivityLabel(activity("otherChat", "深度探索资料"))).toBe(
      "Other chat · 深度探索资料",
    );
    expect(rosterActivityLabel(activity("internal", "设计方案评审"))).toBe(
      "Internal task · 设计方案评审",
    );
  });

  it("falls back to a plain phrase without a title and keeps own-chat work on Working…", () => {
    expect(rosterActivityLabel(activity("routine", ""))).toBe("Running a scheduled task…");
    expect(rosterActivityLabel(activity("chat", "你好"))).toBeNull();
    expect(rosterActivityLabel(null)).toBeNull();
  });
});

describe("elsewhereActivity", () => {
  const work = { kind: "otherChat" as const, title: "深度探索资料", conversationId: "c2", startedAt: 0 };

  it("shows work from another conversation, but not work in the chat on screen", () => {
    expect(elsewhereActivity(work, "c1")).toEqual(work);
    expect(elsewhereActivity(work, "c2")).toBeNull();
    expect(elsewhereActivity(undefined, "c1")).toBeNull();
  });

  it("keeps routine runs out of the chat header", () => {
    expect(elsewhereActivity({ ...work, kind: "routine" }, "c1")).toBeNull();
  });

  it("names the elsewhere work and how long it has run", () => {
    expect(elsewhereActivityLabel(work)).toBe("Busy elsewhere: 深度探索资料");
    expect(elsewhereActivityLabel({ ...work, title: "" })).toBe("Busy in another chat…");
    expect(activityAgeLabel(0, 59_999)).toBeNull();
    expect(activityAgeLabel(0, 60_000)).toBe("1 min");
    expect(activityAgeLabel(0, 60_000 * 125)).toBe("2 h");
  });
});
