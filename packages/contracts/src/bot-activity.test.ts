import { describe, expect, it } from "vitest";
import {
  ACTIVITY_STUCK_STOP_MS,
  botActivityOf,
  pickBotActivity,
} from "./bot-activity.js";

describe("botActivityOf", () => {
  it("names the kind of work a running task stands for", () => {
    expect(botActivityOf({ status: "running", title: " 深度探索资料 " }, undefined)).toEqual({
      kind: "otherChat",
      title: "深度探索资料",
      conversationId: "",
      startedAt: 0,
    });
    expect(botActivityOf({ status: "running", routine: { id: "r1" } }, undefined)?.kind).toBe(
      "routine",
    );
    expect(botActivityOf({ status: "running", dailyReview: {} }, undefined)?.kind).toBe("routine");
    expect(botActivityOf({ status: "running", idleReview: {} }, undefined)?.kind).toBe("routine");
    expect(botActivityOf({ status: "running", delegation: { executor: "x" } }, undefined)?.kind).toBe(
      "subagent",
    );
    expect(botActivityOf({ status: "running", feedbackTicket: {} }, undefined)?.kind).toBe(
      "internal",
    );
    expect(
      botActivityOf({ status: "running" }, { kind: "group", helperFor: "b1" })?.kind,
    ).toBe("internal");
    expect(botActivityOf({ status: "running" }, { kind: "group" })?.kind).toBe("group");
    expect(botActivityOf({ status: "running" }, { kind: "private", main: true })?.kind).toBe("chat");
    expect(botActivityOf({ status: "running" }, { kind: "private", main: false })?.kind).toBe(
      "otherChat",
    );
  });

  it("reports the conversation the work reports into and when it started", () => {
    expect(
      botActivityOf(
        {
          status: "running",
          title: "x".repeat(200),
          conversationId: "exec",
          reportConversationId: "report",
          createdAt: 1_000,
        },
        undefined,
      ),
    ).toEqual({
      kind: "otherChat",
      title: "x".repeat(160),
      conversationId: "report",
      startedAt: 1_000,
    });
  });

  it("only counts queued, running, waiting and freshly stopping tasks as working", () => {
    for (const status of ["queued", "running", "waiting"]) {
      expect(botActivityOf({ status }, undefined)?.kind).toBe("otherChat");
    }
    for (const status of ["completed", "failed", "cancelled", "idle"]) {
      expect(botActivityOf({ status }, undefined)).toBeNull();
    }
    // A stop that was asked for long ago is no longer real work.
    expect(botActivityOf({ status: "stopping" }, undefined)).not.toBeNull();
    const startedStop = { status: "stopping", stopRequestedAt: 1_000 };
    expect(botActivityOf(startedStop, undefined, 1_000 + ACTIVITY_STUCK_STOP_MS)).not.toBeNull();
    expect(
      botActivityOf(startedStop, undefined, 1_000 + ACTIVITY_STUCK_STOP_MS + 1),
    ).toBeNull();
  });
});

describe("pickBotActivity", () => {
  const chats: Record<string, { kind: string; main?: boolean }> = {
    main: { kind: "private", main: true },
    group: { kind: "group" },
    session: { kind: "private" },
  };
  const lookup = (id: string) => chats[id];

  it("prefers running work over queued work, then the task touched most recently", () => {
    const picked = pickBotActivity(
      [
        { botId: "b1", status: "queued", title: "queued", conversationId: "main", updatedAt: 9 },
        { botId: "b1", status: "running", title: "older", conversationId: "group", updatedAt: 1 },
        { botId: "b1", status: "running", title: "newer", conversationId: "session", updatedAt: 2 },
      ],
      "b1",
      lookup,
    );
    expect(picked?.title).toBe("newer");
    expect(picked?.kind).toBe("otherChat");
  });

  it("ignores other Bots and finished tasks", () => {
    expect(
      pickBotActivity(
        [
          { botId: "b2", status: "running", title: "someone else", conversationId: "main" },
          { botId: "b1", status: "completed", title: "done", conversationId: "main" },
        ],
        "b1",
        lookup,
      ),
    ).toBeNull();
  });
});
