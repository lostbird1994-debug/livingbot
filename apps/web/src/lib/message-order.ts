/**
 * Display order of transcript rows: every message of one turn stays together, ordered by its
 * turn number; rows that carry no turn (older history, standalone cards) keep time order.
 */
export function compareTranscriptOrder(
  a: { turnSeq?: number; createdAt: number | string; id: string },
  b: { turnSeq?: number; createdAt: number | string; id: string },
): number {
  if (a.turnSeq !== undefined && b.turnSeq !== undefined && a.turnSeq !== b.turnSeq)
    return a.turnSeq - b.turnSeq;
  const left = typeof a.createdAt === "number" ? a.createdAt : Date.parse(a.createdAt) || 0;
  const right = typeof b.createdAt === "number" ? b.createdAt : Date.parse(b.createdAt) || 0;
  return left - right || a.id.localeCompare(b.id);
}
