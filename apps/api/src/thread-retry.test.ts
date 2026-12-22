import type { Actor } from "@livingbot/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const appendEvent = vi.fn(async () => ({ seq: 42 }));

vi.mock("@livingbot/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@livingbot/db")>();
  return { ...actual, appendEventInTransaction: appendEvent };
});

const { retryThreadTurn } = await import("./thread-target.js");

const actor = { spaceId: "space", userId: "user" } as Actor;
const target = {
  kind: "bot",
  botId: "bot-a",
  threadId: "thread-a",
  bot: {},
} as unknown as Parameters<typeof retryThreadTurn>[2];

const question = {
  id: "msg-question",
  seq: 10,
  role: "user",
  blocks: [{ kind: "text", text: "第一轮的问题" }],
};
const reply = {
  id: "msg-reply",
  seq: 11,
  role: "bot",
  blocks: [{ kind: "text", text: "回答" }],
  runId: "run-previous",
};

function fixture(
  options: { newer?: boolean; active?: boolean; routineSource?: boolean; routineMissing?: boolean } = {},
) {
  const writes: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async () => {
      writes.push("lock");
      return [];
    }),
    message: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (where.id === "msg-reply") return reply;
        if (where.id === "msg-question") return question;
        // The first lookup of the question by seq is the turn's opening message.
        if (where.role === "user") {
          if (where.seq && typeof where.seq === "object" && "gt" in where.seq)
            return options.newer ? { id: "msg-later" } : null;
          return question;
        }
        return null;
      }),
      deleteMany: vi.fn(async () => {
        writes.push("delete-replies");
        return { count: 1 };
      }),
      update: vi.fn(async () => {
        writes.push("link-question");
        return question;
      }),
    },
    run: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (where.status) return options.active ? { id: "run-active" } : null;
        // Reading the reply's own run decides whether a routine produced it.
        if (where.id)
          return {
            trigger: options.routineSource ? "routine" : "user",
            routineId: options.routineSource ? "routine-a" : null,
          };
        return {
          id: "run-previous",
          taskId: "task-previous",
          modelProvider: "openai",
          modelId: "gpt-5",
          thinkingLevel: null,
          modelPinned: true,
          connectorScope: ["github"],
        };
      }),
      // The turn's own runs answer the first lookup; later cleanup passes see none.
      findMany: vi
        .fn()
        .mockImplementationOnce(async () => [{ id: "run-previous" }])
        .mockImplementation(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        writes.push("create-run");
        return { id: "run-retry", status: "queued", ...data };
      }),
    },
    task: {
      findUnique: vi.fn(async () => ({ prompt: "第一轮的问题" })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        writes.push("create-task");
        return { id: "task-retry", ...data };
      }),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    routine: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        where.id === "routine-a" && !options.routineMissing
          ? {
              id: "routine-a",
              spaceId: "space",
              userId: "user",
              botId: "bot-a",
              prompt: "汇总今天的日程",
            }
          : null,
      ),
      findUnique: vi.fn(async () => ({
        modelProvider: "openai",
        modelId: "gpt-5",
        thinkingLevel: null,
      })),
    },
    thread: { update: vi.fn(async () => ({ nextEventSeq: 42 })) },
    event: { create: vi.fn(async () => ({ seq: 42 })), findMany: vi.fn(async () => []) },
  };
  const prisma = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const deps = {
    prisma: prisma as unknown as Parameters<typeof retryThreadTurn>[0]["prisma"],
    events: { notify: vi.fn(async () => undefined) } as unknown as Parameters<
      typeof retryThreadTurn
    >[0]["events"],
    jobs: { enqueue: vi.fn(async () => undefined) } as unknown as Parameters<
      typeof retryThreadTurn
    >[0]["jobs"],
    agentSkills: { listWithContent: vi.fn(async () => []) } as unknown as Parameters<
      typeof retryThreadTurn
    >[0]["agentSkills"],
  };
  return { tx, deps, writes, prisma };
}

beforeEach(() => {
  appendEvent.mockClear();
});

describe("retryThreadTurn", () => {
  it("drops the turn's replies and runs the same question again", async () => {
    const { tx, deps, writes } = fixture();
    const result = await retryThreadTurn(deps, actor, target, { messageId: "msg-reply" });

    expect(result).toEqual({ runId: "run-retry", messageId: "msg-question", seq: 10 });
    expect(writes).toEqual([
      "lock",
      "delete-replies",
      "create-task",
      "create-run",
      "link-question",
    ]);
    expect(tx.message.deleteMany).toHaveBeenCalledWith({
      where: { threadId: "thread-a", role: "bot", runId: { in: ["run-previous"] } },
    });
    expect(tx.task.create).toHaveBeenCalledWith({
      data: {
        spaceId: "space",
        botId: "bot-a",
        threadId: "thread-a",
        userId: "user",
        prompt: "第一轮的问题",
        status: "queued",
      },
    });
    // The new run keeps the model and connections the first attempt used.
    expect(tx.run.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        taskId: "task-retry",
        sourceMessageId: "msg-question",
        status: "queued",
        trigger: "user",
        modelProvider: "openai",
        modelId: "gpt-5",
        modelPinned: true,
        connectorScope: ["github"],
      }),
    });
    expect(appendEvent).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        type: "thread.message.updated",
        payload: expect.objectContaining({ messageId: "msg-question", retryFromSeq: 10 }),
      }),
    );
    expect(deps.jobs.enqueue).toHaveBeenCalledTimes(1);
  });

  it("refuses a turn that a newer question already followed", async () => {
    const { deps } = fixture({ newer: true });
    await expect(
      retryThreadTurn(deps, actor, target, { messageId: "msg-reply" }),
    ).rejects.toMatchObject({ message: "只能重试最新一轮对话" });
  });

  it("refuses while the turn is still working", async () => {
    const { deps } = fixture({ active: true });
    await expect(
      retryThreadTurn(deps, actor, target, { messageId: "msg-reply" }),
    ).rejects.toMatchObject({ message: "本轮还在生成，请先停止再重试" });
  });

  it("runs a reply a routine produced as another routine run", async () => {
    const { tx, deps, writes } = fixture({ routineSource: true });
    const result = await retryThreadTurn(deps, actor, target, { messageId: "msg-reply" });

    expect(result).toEqual({ runId: "run-retry", messageId: "msg-reply", seq: 11 });
    expect(writes).toEqual(["lock", "create-task", "create-run"]);
    expect(tx.message.deleteMany).not.toHaveBeenCalled();
    expect(tx.task.create).toHaveBeenCalledWith({
      data: {
        spaceId: "space",
        botId: "bot-a",
        threadId: "thread-a",
        userId: "user",
        prompt: "汇总今天的日程",
        status: "queued",
      },
    });
    expect(tx.run.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        taskId: "task-retry",
        threadId: "thread-a",
        status: "queued",
        trigger: "routine",
        routineId: "routine-a",
        modelProvider: "openai",
        modelId: "gpt-5",
        clientNonce: expect.stringMatching(/^routine-run:user:retry:msg-reply:/),
      }),
      select: { id: true, status: true },
    });
    expect(deps.events.notify).not.toHaveBeenCalled();
    expect(deps.jobs.enqueue).toHaveBeenCalledTimes(1);
  });

  it("refuses to run a routine this member does not own", async () => {
    const { deps, tx } = fixture({ routineSource: true, routineMissing: true });
    await expect(
      retryThreadTurn(deps, actor, target, { messageId: "msg-reply" }),
    ).rejects.toMatchObject({ message: "找不到这个定时任务" });
    expect(tx.run.create).not.toHaveBeenCalled();
  });

  it("refuses a message that is not in this thread", async () => {
    const { deps } = fixture();
    await expect(
      retryThreadTurn(deps, actor, target, { messageId: "msg-missing" }),
    ).rejects.toMatchObject({ message: "找不到这条消息" });
  });
});
