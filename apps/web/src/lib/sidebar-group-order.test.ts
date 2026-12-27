import { describe, expect, it } from "vitest";
import {
  parseSidebarGroupOrder,
  persistSidebarGroupOrder,
  readSidebarGroupOrder,
  SIDEBAR_GROUP_ORDER_STORAGE_KEY,
} from "./sidebar-group-order";

describe("sidebar group order", () => {
  it("parses saved order lists and drops invalid or duplicate keys", () => {
    expect(parseSidebarGroupOrder('["space:b","group-chats","space:b",3,""]')).toEqual([
      "space:b",
      "group-chats",
    ]);
    expect(parseSidebarGroupOrder("not json")).toEqual([]);
    expect(parseSidebarGroupOrder(null)).toEqual([]);
  });

  it("round-trips through storage", () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        items.set(key, value);
      },
    };
    persistSidebarGroupOrder(["group-chats", "space:a"], storage);
    expect(items.get(SIDEBAR_GROUP_ORDER_STORAGE_KEY)).toBe('["group-chats","space:a"]');
    expect(readSidebarGroupOrder(storage)).toEqual(["group-chats", "space:a"]);
  });
});
