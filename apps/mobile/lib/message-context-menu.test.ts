import { describe, expect, it } from "vitest";
import type { MessageMenuEntry, MessageMenuSymbol } from "./message-context-menu";
import { buildMessageContextMenu } from "./message-context-menu";

const labels: Record<MessageMenuSymbol, string> = {
  reply: "Reply",
  copy: "Copy",
  rate: "Rate reply",
  quote: "Quote",
  speak: "Speak message",
  select: "Select text",
  unread: "Mark as unread",
};

function ids(entries: readonly MessageMenuEntry[]): string[] {
  return entries.flatMap((entry) => [entry.id, ...(entry.subactions ? ids(entry.subactions) : [])]);
}

describe("message context menu", () => {
  it("leads with reply, copy, and rate, then groups the rest inline", () => {
    const menu = buildMessageContextMenu({
      labels,
      include: { quote: true, rate: true, speak: true, select: true },
    });
    expect(menu.map((entry) => entry.id)).toEqual(["reply", "copy", "rate", "secondary"]);
    expect(menu.map((entry) => entry.symbol)).toEqual(["reply", "copy", "rate", undefined]);
    const secondary = menu[3]!;
    expect(secondary).toMatchObject({ title: "", displayInline: true });
    expect(secondary.subactions?.map((entry) => entry.id)).toEqual(["quote", "speak", "select"]);
    expect(ids(menu)).not.toContain("cancel");
  });

  it("keeps read-only history copyable without reply, quote, or rating actions", () => {
    const menu = buildMessageContextMenu({
      labels,
      include: { reply: false, quote: false, rate: false, speak: true, select: true },
    });
    expect(ids(menu)).toEqual(["copy", "secondary", "speak", "select"]);
  });

  it("omits actions the message cannot perform", () => {
    const menu = buildMessageContextMenu({
      labels,
      include: { quote: false, rate: false, speak: false, select: true },
    });
    expect(ids(menu)).toEqual(["reply", "copy", "secondary", "select"]);
  });

  it("drops the inline section when every secondary action is absent", () => {
    const menu = buildMessageContextMenu({
      labels,
      include: { quote: false, rate: true, speak: false, select: false },
    });
    expect(menu.map((entry) => entry.id)).toEqual(["reply", "copy", "rate"]);
  });

  it("offers Mark as unread right after Reply, only when asked", () => {
    const menu = buildMessageContextMenu({
      labels,
      include: { quote: true, rate: false, speak: true, select: true, unread: true },
    });
    expect(menu.map((entry) => [entry.id, entry.title, entry.symbol])).toEqual([
      ["reply", "Reply", "reply"],
      ["unread", "Mark as unread", "unread"],
      ["copy", "Copy", "copy"],
      ["secondary", "", undefined],
    ]);
    expect(ids(menu.find((entry) => entry.id === "secondary")?.subactions ?? [])).toEqual([
      "quote",
      "speak",
      "select",
    ]);
    expect(
      ids(
        buildMessageContextMenu({
          labels,
          include: { quote: false, rate: false, speak: false, select: false },
        }),
      ),
    ).not.toContain("unread");
  });
});
