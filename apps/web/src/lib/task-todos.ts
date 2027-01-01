import type { ScratchpadItem, ScratchpadQuadrant } from "@livingbot/contracts";
import { DEFAULT_SCRATCHPAD_QUADRANT, SCRATCHPAD_QUADRANTS } from "@livingbot/contracts";

/** Missing or unrecognised quadrants fall in the last group, same as the chat to-do board. */
export function normalizeTodoQuadrant(quadrant: ScratchpadItem["quadrant"]): ScratchpadQuadrant {
  return quadrant && (SCRATCHPAD_QUADRANTS as readonly string[]).includes(quadrant)
    ? quadrant
    : DEFAULT_SCRATCHPAD_QUADRANT;
}

/** Title and notes both answer the search field, case-insensitively. */
export function todoMatchesQuery(
  item: Pick<ScratchpadItem, "title" | "notes">,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${item.title} ${item.notes ?? ""}`.toLowerCase().includes(needle);
}

export type TodoFacet = {
  /** A bot id, or null for every bot. */
  botId: string | null;
  query: string;
};

export function filterTodos(items: ScratchpadItem[], facet: TodoFacet): ScratchpadItem[] {
  return items.filter(
    (item) =>
      (facet.botId === null || item.botId === facet.botId) && todoMatchesQuery(item, facet.query),
  );
}

/** Newest first by the chosen timestamp; ties keep their incoming order so lists never jitter. */
export function sortTodos(
  items: ScratchpadItem[],
  by: "created" | "updated" = "created",
): ScratchpadItem[] {
  const key = (item: ScratchpadItem) =>
    Date.parse(by === "updated" ? item.updatedAt || item.createdAt : item.createdAt) || 0;
  return items
    .map((item, index) => ({ item, index, stamp: key(item) }))
    .sort((a, b) => b.stamp - a.stamp || a.index - b.index)
    .map(({ item }) => item);
}

/** Four buckets in Eisenhower order; every quadrant is present even when empty. */
export function groupTodosByQuadrant(
  items: ScratchpadItem[],
): Record<ScratchpadQuadrant, ScratchpadItem[]> {
  const groups: Record<ScratchpadQuadrant, ScratchpadItem[]> = {
    "urgent-important": [],
    "important-not-urgent": [],
    "urgent-not-important": [],
    "not-urgent-not-important": [],
  };
  for (const item of items) groups[normalizeTodoQuadrant(item.quadrant)].push(item);
  return groups;
}

/** Unfinished items per bot, so the filter chips carry their own counts. */
export function countOpenTodosByBot(items: ScratchpadItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.status === "done") continue;
    counts.set(item.botId, (counts.get(item.botId) ?? 0) + 1);
  }
  return counts;
}

/** How many unfinished items were recorded by a bot rather than typed here. */
export function countBotRecordedTodos(items: ScratchpadItem[]): number {
  return items.filter((item) => item.status !== "done" && Boolean(item.source)).length;
}
