import type { ScratchpadItem } from "@livingbot/contracts";
import { describe, expect, it } from "vitest";
import {
  countBotRecordedTodos,
  countOpenTodosByBot,
  filterTodos,
  groupTodosByQuadrant,
  normalizeTodoQuadrant,
  sortTodos,
  todoMatchesQuery,
} from "./task-todos";

function item(id: string, extra: Partial<ScratchpadItem> = {}): ScratchpadItem {
  return {
    id,
    botId: "bot-1",
    title: `待办 ${id}`,
    notes: "",
    status: "open",
    createdAt: "2026-12-31T08:00:00.000Z",
    updatedAt: "2026-12-31T08:00:00.000Z",
    ...extra,
  };
}

describe("task-todos", () => {
  it("falls back to the last quadrant for missing or unknown values", () => {
    expect(normalizeTodoQuadrant(undefined)).toBe("not-urgent-not-important");
    expect(normalizeTodoQuadrant("urgent-important")).toBe("urgent-important");
    expect(normalizeTodoQuadrant("somewhere-else" as ScratchpadItem["quadrant"])).toBe(
      "not-urgent-not-important",
    );
  });

  it("searches both title and notes, ignoring case and surrounding spaces", () => {
    const entry = item("a", { title: "回复续约邮件", notes: "先确认报价" });
    expect(todoMatchesQuery(entry, " 续约 ")).toBe(true);
    expect(todoMatchesQuery(entry, "报价")).toBe(true);
    expect(todoMatchesQuery(entry, "QUOTE")).toBe(false);
    expect(todoMatchesQuery(entry, "")).toBe(true);
  });

  it("filters by bot and query together", () => {
    const items = [
      item("a", { botId: "bot-1", title: "续约邮件" }),
      item("b", { botId: "bot-2", title: "续约合同" }),
      item("c", { botId: "bot-1", title: "报销发票" }),
    ];
    expect(filterTodos(items, { botId: null, query: "续约" }).map((e) => e.id)).toEqual(["a", "b"]);
    expect(filterTodos(items, { botId: "bot-1", query: "续约" }).map((e) => e.id)).toEqual(["a"]);
    expect(filterTodos(items, { botId: "bot-1", query: "" }).map((e) => e.id)).toEqual(["a", "c"]);
  });

  it("sorts newest first and keeps incoming order on ties", () => {
    const items = [
      item("old", { createdAt: "2026-12-30T08:00:00.000Z" }),
      item("tie-1", { createdAt: "2026-12-31T08:00:00.000Z" }),
      item("tie-2", { createdAt: "2026-12-31T08:00:00.000Z" }),
      item("invalid", { createdAt: "not a date" }),
    ];
    expect(sortTodos(items).map((e) => e.id)).toEqual(["tie-1", "tie-2", "old", "invalid"]);
    const done = [
      item("a", { status: "done", updatedAt: "2026-12-31T09:00:00.000Z" }),
      item("b", { status: "done", updatedAt: "2026-12-31T10:00:00.000Z" }),
    ];
    expect(sortTodos(done, "updated").map((e) => e.id)).toEqual(["b", "a"]);
  });

  it("groups into all four quadrants in order and puts unclassified items last", () => {
    const groups = groupTodosByQuadrant([
      item("a", { quadrant: "important-not-urgent" }),
      item("b", { quadrant: "urgent-important" }),
      item("c"),
    ]);
    expect(Object.keys(groups)).toEqual([
      "urgent-important",
      "important-not-urgent",
      "urgent-not-important",
      "not-urgent-not-important",
    ]);
    expect(groups["urgent-important"].map((e) => e.id)).toEqual(["b"]);
    expect(groups["important-not-urgent"].map((e) => e.id)).toEqual(["a"]);
    expect(groups["urgent-not-important"]).toEqual([]);
    expect(groups["not-urgent-not-important"].map((e) => e.id)).toEqual(["c"]);
  });

  it("counts open items per bot and bot-recorded items without counting done ones", () => {
    const items = [
      item("a", { botId: "bot-1", source: "飞书消息值守" }),
      item("b", { botId: "bot-1" }),
      item("c", { botId: "bot-2", source: "每日简报" }),
      item("d", { botId: "bot-1", status: "done", source: "飞书消息值守" }),
      item("e", { botId: "bot-2", status: "parked", source: "每日简报" }),
    ];
    const counts = countOpenTodosByBot(items);
    expect(counts.get("bot-1")).toBe(2);
    expect(counts.get("bot-2")).toBe(2);
    expect(countBotRecordedTodos(items)).toBe(3);
  });
});
