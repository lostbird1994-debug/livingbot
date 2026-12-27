import { describe, expect, it } from "vitest";
import type { PeerLetter } from "../../../../packages/workbench/src/contracts";
import {
  peerLetterForMessage,
  peerRosterStatus,
  peerStatusLabel,
  peerStatusLine,
  peerTypeLabel,
} from "./peer-letters";

function letter(overrides: Partial<PeerLetter>): PeerLetter {
  return {
    id: "letter:one",
    fromBotId: "sales",
    fromBotName: "销售",
    toBotId: "legal",
    toBotName: "法务",
    type: "question",
    subject: "合同条款",
    body: "第三条有风险吗？",
    roomId: "room-private",
    rootRequestId: "root-1",
    source: "tool",
    hop: 0,
    operationId: "op-1",
    status: "sent",
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe("peer letter labels", () => {
  it("names the kind and status in the owner's words", () => {
    expect(peerTypeLabel("question")).toBe("提问");
    expect(peerTypeLabel("handoff")).toBe("移交");
    expect(peerStatusLabel(letter({ status: "sent" }))).toBe("等待答复");
    expect(peerStatusLabel(letter({ status: "answered" }))).toBe("已答复");
    expect(peerStatusLabel(letter({ status: "failed" }))).toBe("未答复");
    expect(peerStatusLabel(letter({ status: "cancelled" }))).toBe("已取消");
  });

  it("spells out who is waiting on whom on the room line", () => {
    expect(peerStatusLine(letter({ status: "sent" }))).toBe("销售 向 法务 提问");
    expect(
      peerStatusLine(letter({ status: "answered", answer: { text: "可以", byBotId: "legal", answeredAt: 2000 } })),
    ).toBe("销售 已读 法务 的回复");
    expect(peerStatusLine(letter({ status: "failed" }))).toBe("法务 没有给出答复");
    expect(peerStatusLine(letter({ status: "cancelled" }))).toBe("法务 没有给出答复");
  });
});

describe("peerLetterForMessage", () => {
  const letters = [letter({ id: "abc" })];

  it("resolves sent, answered and failed room lines to their letter", () => {
    expect(peerLetterForMessage(letters, "peer-line:abc:sent")?.id).toBe("abc");
    expect(peerLetterForMessage(letters, "peer-line:abc:answered")?.id).toBe("abc");
    expect(peerLetterForMessage(letters, "peer-line:abc:failed")?.id).toBe("abc");
  });

  it("resolves the answer card message and ignores other ids", () => {
    expect(peerLetterForMessage(letters, "peer-answer:abc")?.id).toBe("abc");
    expect(peerLetterForMessage(letters, "peer-line:root-1:paused")).toBeUndefined();
    expect(peerLetterForMessage(letters, "engine:run-1")).toBeUndefined();
  });
});

describe("peerRosterStatus", () => {
  it("shows the waiting side in the sidebar and stops once answered", () => {
    const waiting = [letter({ status: "sent" })];
    expect(peerRosterStatus(waiting, "bot", "sales")).toBe("正在向 法务 提问");
    expect(peerRosterStatus(waiting, "bot", "legal")).toBeUndefined();
    expect(peerRosterStatus([letter({ status: "sent", type: "handoff" })], "bot", "sales")).toBe(
      "已移交给 法务",
    );
    expect(
      peerRosterStatus(
        [letter({ status: "answered", answer: { text: "可以", byBotId: "legal", answeredAt: 2000 } })],
        "bot",
        "sales",
      ),
    ).toBeUndefined();
  });

  it("names both sides on a group row and matches by room", () => {
    const waiting = [letter({ status: "sent", source: "group-mention", roomId: "group-1" })];
    expect(peerRosterStatus(waiting, "group", "group-1")).toBe("正在向 法务 提问");
    expect(peerRosterStatus(waiting, "group", "group-2")).toBeUndefined();
    expect(
      peerRosterStatus(
        [letter({ status: "sent", source: "group-mention", roomId: "group-1", type: "handoff" })],
        "group",
        "group-1",
      ),
    ).toBe("销售 已移交给 法务");
  });
});
