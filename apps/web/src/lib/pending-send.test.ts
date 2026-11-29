// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { PendingSend } from "./pending-send";
import { pendingSendsIn, pendingTranscriptItems, shownSends } from "./pending-send";

function send(overrides: Partial<PendingSend> = {}): PendingSend {
  return {
    nonce: "nonce-1",
    threadKey: "bot-1",
    text: "hello",
    attachments: [],
    status: "sending",
    createdAt: "2026-01-01T00:00:01.000Z",
    startedAt: 0,
    request: { target: { botId: "bot-1" }, imageHandling: "confirm" },
    ...overrides,
  };
}

describe("pendingSendsIn", () => {
  it("shows a send the transcript does not have yet", () => {
    expect(pendingSendsIn([send()], "bot-1", [])).toHaveLength(1);
  });

  it("steps aside for the message the receipt named, whatever that id looks like", () => {
    // The hosted API names messages with its own identity; the local service uses its own.
    for (const messageId of ["cm4z9x0a70000qwer1234abcd", "input:nonce-1"]) {
      const messages = [{ id: messageId }, { id: "reply-1" }];
      const accepted = send({ status: "accepted", messageId });
      expect(pendingSendsIn([accepted], "bot-1", messages)).toEqual([]);
      expect(shownSends([accepted], messages)).toHaveLength(1);
    }
  });

  it("keeps showing a send whose receipt has not named a message", () => {
    expect(pendingSendsIn([send({ status: "accepted" })], "bot-1", [])).toHaveLength(1);
  });

  it.each(["sending", "failed", "accepted"] as const)(
    "steps aside before the receipt when the authoritative user message arrives (%s)",
    (status) => {
      const pending = send({ status });
      const messages = [{ id: "server-generated-id", role: "user", clientNonce: pending.nonce }];
      expect(pendingSendsIn([pending], "bot-1", messages)).toEqual([]);
      expect(shownSends([pending], messages)).toEqual([pending]);
    },
  );

  it("does not merge identical text, another nonce, or a Bot reply with the same nonce", () => {
    const pending = send();
    const messages = [
      { id: "other-send", role: "user", clientNonce: "nonce-2", text: pending.text },
      { id: "bot-reply", role: "bot", clientNonce: pending.nonce },
    ];
    expect(pendingSendsIn([pending], "bot-1", messages)).toEqual([pending]);
    expect(shownSends([pending], messages)).toEqual([]);
  });

  it("keeps a failed send so it can be retried in place", () => {
    const failed = send({ status: "failed", error: "offline" });
    expect(pendingSendsIn([failed], "bot-1", [])).toEqual([failed]);
  });

  it("keeps another chat's send out of this transcript", () => {
    expect(pendingSendsIn([send()], "bot-2", [])).toEqual([]);
    expect(pendingSendsIn([send({ threadKey: "group-1" })], "group-1", [])).toHaveLength(1);
  });

  it("shows nothing without an open chat", () => {
    expect(pendingSendsIn([send()], undefined, [])).toEqual([]);
  });
});

describe("pendingTranscriptItems", () => {
  const message = (id: string, seq: number, createdAt = "2026-01-01T00:00:02.000Z") => ({
    kind: "message" as const,
    message: { id, seq, createdAt, threadId: "thread", role: "user" as const, blocks: [] },
  });
  it("keeps failed A ahead of accepted B and its reply, even with clock skew", () => {
    const items = [message("before", 5), message("B", 6), message("reply", 7)];
    const failed = send({ status: "failed", afterSeq: 5, createdAt: "2099-01-01" });
    expect(pendingTranscriptItems(items, [failed])).toEqual([
      items[0],
      { kind: "pending", send: failed },
      items[1],
      items[2],
    ]);
  });
  it("preserves send order when two sends share an anchor", () => {
    const first = send({ afterSeq: 5, status: "failed" });
    const next = send({ afterSeq: 5, nonce: "nonce-2" });
    expect(
      pendingTranscriptItems([message("before", 5), message("B", 6)], [first, next])
        .filter((item) => item.kind === "pending")
        .map((item) => item.send.nonce),
    ).toEqual(["nonce-1", "nonce-2"]);
  });
  it("uses submission time for a rerouted chat without a loaded snapshot", () => {
    const items = [message("before", 5, "2026-01-01T00:00:00.000Z"), message("B", 6)];
    const pending = send();
    expect(pendingTranscriptItems(items, [pending])).toEqual([
      items[0],
      { kind: "pending", send: pending },
      items[1],
    ]);
  });
});
