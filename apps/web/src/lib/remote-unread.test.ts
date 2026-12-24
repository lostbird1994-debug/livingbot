import { describe, expect, it } from "vitest";
import type { RemoteCachedMessage } from "../../../../packages/workbench/src/contracts";
import {
  firstUnreadSeq,
  hasUnreadMention,
  mentionsMe,
  unreadCount,
  unreadMessages,
} from "./remote-unread";

function message(patch: Partial<RemoteCachedMessage> & { seq: number }): RemoteCachedMessage {
  const text = patch.text ?? "";
  return {
    id: `m-${patch.seq}`,
    groupId: "g1",
    hostMessageId: `h-${patch.seq}`,
    role: "user",
    author: { kind: "member", memberId: "m2", name: "小明" },
    text,
    blocks: [{ id: "t", kind: "text", text }],
    createdAt: 1_700_000_000_000 + patch.seq,
    final: true,
    ...patch,
  };
}

describe("unreadCount", () => {
  const messages = [
    message({ seq: 1, author: { kind: "member", memberId: "me", name: "我" }, text: "我发的" }),
    message({ seq: 2, author: { kind: "member", memberId: "m2", name: "小明" }, text: "在吗" }),
    message({ seq: 3, author: { kind: "bot", botId: "b1", name: "四月" }, role: "assistant", text: "回复" }),
    message({ seq: 4, author: { kind: "system", name: "群聊" }, role: "system", text: "小明 退出了群聊" }),
    message({ seq: 5, author: { kind: "owner", memberId: "owner", name: "群主" }, text: "@我 看一下" }),
  ];

  it("counts other people and bots, never my own messages or system lines", () => {
    expect(unreadCount(messages, "me", 0)).toBe(3);
    expect(unreadCount(messages, "me", 2)).toBe(2);
    expect(unreadCount(messages, "me", 5)).toBe(0);
  });

  it("ignores locally queued outbox bubbles even though they carry a placeholder seq", () => {
    const queued = message({
      seq: Number.MAX_SAFE_INTEGER,
      pending: true,
      outboxStatus: "pending",
      outboxId: "o1",
      author: { kind: "member", memberId: "me", name: "我" },
    });
    expect(unreadMessages([...messages, queued], "me", 0)).toHaveLength(3);
  });
});

describe("mentionsMe", () => {
  it("matches my whole display name or everyone", () => {
    expect(mentionsMe(message({ seq: 1, text: "@小明 看一下" }), "小明")).toBe(true);
    expect(mentionsMe(message({ seq: 1, text: "@小明" }), "小明")).toBe(true);
    expect(mentionsMe(message({ seq: 1, text: "麻烦 @小明，谢谢" }), "小明")).toBe(true);
    expect(mentionsMe(message({ seq: 1, text: "@所有人 下午开会" }), "小明")).toBe(true);
  });

  it("does not match a longer name that only starts with mine", () => {
    expect(mentionsMe(message({ seq: 1, text: "@小明明 看一下" }), "小明")).toBe(false);
    expect(mentionsMe(message({ seq: 1, text: "小明 看一下" }), "小明")).toBe(false);
  });

  it("ignores system messages and empty display names", () => {
    expect(
      mentionsMe(
        message({ seq: 1, role: "system", author: { kind: "system", name: "群聊" }, text: "@小明 退出了" }),
        "小明",
      ),
    ).toBe(false);
    expect(mentionsMe(message({ seq: 1, text: "@小明 看一下" }), "  ")).toBe(false);
  });
});

describe("hasUnreadMention and firstUnreadSeq", () => {
  const messages = [
    message({ seq: 2, text: "早" }),
    message({ seq: 3, text: "@小明 来一下" }),
    message({ seq: 4, text: "@所有人 通知" }),
    message({ seq: 1, text: "@小明 之前已经读过了" }),
  ];

  it("finds the first unread sequence and whether any unread message mentions me", () => {
    expect(firstUnreadSeq(messages, "me", 0)).toBe(1);
    expect(firstUnreadSeq(messages, "me", 1)).toBe(2);
    expect(firstUnreadSeq(messages, "me", 4)).toBeNull();
    expect(hasUnreadMention(messages, "me", 3, "小明")).toBe(true);
    expect(hasUnreadMention(messages, "me", 4, "小明")).toBe(false);
  });
});
