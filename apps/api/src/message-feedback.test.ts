import type { Actor } from "@livingbot/contracts";
import type { PrismaClient } from "@livingbot/db";
import { IsolationError } from "@livingbot/db";
import { describe, expect, it, vi } from "vitest";
import { setMessageFeedback } from "./message-feedback.js";

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "reader@livingbot.test",
  isDeploymentOwner: false,
};
const target = { threadId: "thread-1" };

function fakePrisma(message: { id: string; role: string; botId: string | null } | null) {
  return {
    message: { findFirst: vi.fn(async () => message) },
    messageFeedback: { upsert: vi.fn(async () => ({})), deleteMany: vi.fn(async () => ({ count: 1 })) },
  } as unknown as PrismaClient & {
    message: { findFirst: ReturnType<typeof vi.fn> };
    messageFeedback: {
      upsert: ReturnType<typeof vi.fn>;
      deleteMany: ReturnType<typeof vi.fn>;
    };
  };
}

describe("setMessageFeedback", () => {
  it("rejects a message this thread does not own", async () => {
    const prisma = fakePrisma(null);
    await expect(
      setMessageFeedback({ prisma }, actor, target, {
        messageId: "message-1",
        sentiment: "up",
        reasons: [],
      }),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(prisma.messageFeedback.upsert).not.toHaveBeenCalled();
  });

  it("says nothing about a reply the bot did not write", async () => {
    const prisma = fakePrisma({ id: "message-1", role: "user", botId: null });
    await expect(
      setMessageFeedback({ prisma }, actor, target, {
        messageId: "message-1",
        sentiment: "up",
        reasons: [],
      }),
    ).resolves.toBe(false);
    expect(prisma.messageFeedback.upsert).not.toHaveBeenCalled();
  });

  it("stores an up vote without the reasons a down vote would carry", async () => {
    const prisma = fakePrisma({ id: "message-1", role: "bot", botId: "bot-1" });
    await setMessageFeedback({ prisma }, actor, target, {
      messageId: "message-1",
      sentiment: "up",
      reasons: ["code_error"],
      note: "never mind",
    });
    const call = prisma.messageFeedback.upsert.mock.calls[0]?.[0] as {
      where: unknown;
      update: unknown;
    };
    expect(call.where).toEqual({ messageId_userId: { messageId: "message-1", userId: "user-1" } });
    expect(call.update).toEqual({ sentiment: "up", reasons: [], note: null });
  });

  it("keeps each down reason once, trimmed, beside the note", async () => {
    const prisma = fakePrisma({ id: "message-1", role: "bot", botId: "bot-1" });
    await setMessageFeedback({ prisma }, actor, target, {
      messageId: "message-1",
      sentiment: "down",
      reasons: ["code_error", "code_error", "vague_answer"],
      note: "  the second branch never runs  ",
    });
    const call = prisma.messageFeedback.upsert.mock.calls[0]?.[0] as {
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    };
    expect(call.create).toMatchObject({
      spaceId: "space-1",
      threadId: "thread-1",
      messageId: "message-1",
      botId: "bot-1",
      userId: "user-1",
    });
    expect(call.update).toEqual({
      sentiment: "down",
      reasons: ["code_error", "vague_answer"],
      note: "the second branch never runs",
    });
  });

  it("lets a note stand in for a reason", async () => {
    const prisma = fakePrisma({ id: "message-1", role: "bot", botId: "bot-1" });
    await setMessageFeedback({ prisma }, actor, target, {
      messageId: "message-1",
      sentiment: "down",
      reasons: [],
      note: "made the numbers up",
    });
    const call = prisma.messageFeedback.upsert.mock.calls[0]?.[0] as { update: unknown };
    expect(call.update).toEqual({ sentiment: "down", reasons: [], note: "made the numbers up" });
  });

  it("withdraws the row when the reader takes the verdict back", async () => {
    const prisma = fakePrisma({ id: "message-1", role: "bot", botId: "bot-1" });
    await expect(
      setMessageFeedback({ prisma }, actor, target, {
        messageId: "message-1",
        sentiment: null,
        reasons: [],
      }),
    ).resolves.toBe(true);
    expect(prisma.messageFeedback.deleteMany).toHaveBeenCalledWith({
      where: { messageId: "message-1", userId: "user-1" },
    });
    expect(prisma.messageFeedback.upsert).not.toHaveBeenCalled();
  });
});
