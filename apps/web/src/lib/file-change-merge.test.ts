import type { ThreadMessage } from "@livingbot/contracts";
import { describe, expect, it } from "vitest";
import { mergeFileChangeRuns } from "./file-change-merge";

function message(
  id: string,
  blocks: ThreadMessage["blocks"],
  createdAt: string,
): ThreadMessage {
  return {
    id,
    threadId: "thread-1",
    seq: 1,
    role: "bot",
    blocks,
    botId: "bot-1",
    createdAt,
  } as ThreadMessage;
}

const change = (path: string) => ({
  id: "file-change",
  kind: "file_change" as const,
  path,
  before: "旧",
  after: "新",
});
const text = (value: string) => ({ id: "t", kind: "text" as const, text: value });

describe("mergeFileChangeRuns", () => {
  it("folds a burst of one-file changes into one message", () => {
    const messages = [
      message("file-change:1", [change("MEMORY.md")], "2026-12-24T10:28:11.000Z"),
      message("file-change:2", [change("memory/a.md")], "2026-12-24T10:28:50.000Z"),
      message("file-change:3", [change("memory/b.md")], "2026-12-24T10:29:02.000Z"),
    ];
    const merged = mergeFileChangeRuns(messages);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe("file-change:1");
    expect(merged[0]?.blocks.map((block) => (block.kind === "file_change" ? block.path : ""))).toEqual([
      "MEMORY.md",
      "memory/a.md",
      "memory/b.md",
    ]);
  });

  it("keeps changes separated by a long pause apart", () => {
    const messages = [
      message("file-change:1", [change("MEMORY.md")], "2026-12-24T10:00:00.000Z"),
      message("file-change:2", [change("memory/a.md")], "2026-12-24T10:28:00.000Z"),
    ];
    expect(mergeFileChangeRuns(messages)).toBe(messages);
  });

  it("does not fold across a message that says something else", () => {
    const messages = [
      message("file-change:1", [change("a.md")], "2026-12-24T10:28:11.000Z"),
      message("reply", [text("整理完了")], "2026-12-24T10:28:20.000Z"),
      message("file-change:2", [change("b.md")], "2026-12-24T10:28:30.000Z"),
    ];
    expect(mergeFileChangeRuns(messages)).toBe(messages);
  });

  it("leaves a single file change untouched", () => {
    const messages = [message("file-change:1", [change("a.md")], "2026-12-24T10:28:11.000Z")];
    expect(mergeFileChangeRuns(messages)).toBe(messages);
  });

  it("never folds messages that already belong to a turn", () => {
    const first = { ...message("engine:1", [change("a.md")], "2026-12-24T10:28:11.000Z"), turnSeq: 2 };
    const second = { ...message("engine:2", [change("b.md")], "2026-12-24T10:28:20.000Z"), turnSeq: 3 };
    const messages = [first, second];
    expect(mergeFileChangeRuns(messages)).toBe(messages);
  });

  it("does not fold standalone changes across a turn message", () => {
    const messages = [
      message("file-change:1", [change("a.md")], "2026-12-24T10:28:11.000Z"),
      { ...message("engine:1", [change("b.md")], "2026-12-24T10:28:20.000Z"), turnSeq: 2 },
      message("file-change:2", [change("c.md")], "2026-12-24T10:28:30.000Z"),
    ];
    expect(mergeFileChangeRuns(messages)).toBe(messages);
  });
});
