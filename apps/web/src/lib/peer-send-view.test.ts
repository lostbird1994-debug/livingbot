import type { MessageBlock } from "@livingbot/contracts";
import { describe, expect, it } from "vitest";
import { foldPeerSendBlocks, isPeerSendOnlyTurn } from "./peer-send-view";

const text = (value: string): MessageBlock => ({ kind: "text", text: value });
const steps = (steps: { label: string; count: number; tool?: string }[]): MessageBlock => ({
  kind: "steps",
  steps,
});
const peerStep = { label: "给伙伴 Bot 发消息", count: 1, tool: "livingbot_message_bot" };
const otherStep = { label: "读取文件", count: 1, tool: "read_file" };

describe("foldPeerSendBlocks", () => {
  it("drops the peer-send tool row and the narration before it, keeping the final reply", () => {
    const folded = foldPeerSendBlocks([
      text("向接力测试乙发送新问题：违约金怎么设置。"),
      steps([peerStep]),
      text("已经问过接力测试乙了，等它回复我马上转告你。"),
    ]);
    expect(folded).toEqual([text("已经问过接力测试乙了，等它回复我马上转告你。")]);
  });

  it("keeps other tool steps in the same message", () => {
    const folded = foldPeerSendBlocks([
      text("先看文件再问乙。"),
      steps([otherStep, peerStep]),
      text("已经问过接力测试乙了。"),
    ]);
    expect(folded).toEqual([
      steps([otherStep]),
      text("已经问过接力测试乙了。"),
    ]);
  });

  it("drops the internal thinking row too, so no collapsed 'Done' row is left behind", () => {
    const folded = foldPeerSendBlocks([
      { kind: "reasoning", text: "Send a new question to the peer." },
      text("向接力测试乙发送新问题。"),
      steps([peerStep]),
      text("已经问过接力测试乙了。"),
    ]);
    expect(folded).toEqual([text("已经问过接力测试乙了。")]);
  });

  it("leaves one matching every step of a combined tool row alone", () => {
    const folded = foldPeerSendBlocks([
      steps([peerStep]),
      text("已经问过接力测试乙了。"),
    ]);
    expect(folded).toEqual([text("已经问过接力测试乙了。")]);
  });

  it("never hides a tool call that has no reply text, so a failed send stays visible", () => {
    const original = [{ kind: "reasoning" as const, text: "thinking" }, steps([peerStep])];
    expect(foldPeerSendBlocks(original)).toEqual(original);
  });

  it("leaves messages without a peer-send call untouched", () => {
    const original = [text("先看文件。"), steps([otherStep]), text("看完了。")];
    expect(foldPeerSendBlocks(original)).toEqual(original);
  });

  it("keeps the last text before the call when the Bot never speaks again", () => {
    const folded = foldPeerSendBlocks([
      text("我想想。"),
      text("已经交给接力测试乙了。"),
      steps([peerStep]),
    ]);
    expect(folded).toEqual([text("已经交给接力测试乙了。")]);
  });
});

describe("isPeerSendOnlyTurn", () => {
  it("is true for a turn whose tools are only the peer send, with any texts", () => {
    expect(
      isPeerSendOnlyTurn([
        { kind: "reasoning", text: "think" },
        text("向乙发送。"),
        steps([peerStep]),
        text("已经问过乙了。"),
      ]),
    ).toBe(true);
  });

  it("is false when the turn also ran other tools or produced files", () => {
    expect(isPeerSendOnlyTurn([steps([peerStep, otherStep]), text("问完了。")])).toBe(false);
    expect(
      isPeerSendOnlyTurn([
        steps([peerStep]),
        { kind: "file_change", path: "a.txt", before: "", after: "x" },
        text("好了。"),
      ]),
    ).toBe(false);
  });

  it("is false for a turn that never sent a letter", () => {
    expect(isPeerSendOnlyTurn([text("只是聊聊。")])).toBe(false);
    expect(isPeerSendOnlyTurn([steps([otherStep]), text("看完了。")])).toBe(false);
  });
});
