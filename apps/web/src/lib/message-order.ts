type TranscriptRow = { turnSeq?: number; createdAt: number | string; id: string };
type TranscriptGroup<T> = { turnSeq?: number; rows: T[]; anchor: number; tie: string };

function timestamp(row: TranscriptRow): number {
  return typeof row.createdAt === "number" ? row.createdAt : Date.parse(row.createdAt) || 0;
}

/**
 * Display transcript rows in a deterministic total order. Rows from a turn stay together and
 * turns follow their durable turn number; standalone/legacy rows are placed by time. A pairwise
 * comparator cannot safely mix turn numbers and timestamps (it can become non-transitive), so
 * sort groups and then merge them with standalone rows.
 */
export function sortTranscriptOrder<T extends TranscriptRow>(rows: readonly T[]): T[] {
  const groups = new Map<string, TranscriptGroup<T>>();
  for (const row of rows) {
    const key = row.turnSeq === undefined ? `row:${row.id}` : `turn:${row.turnSeq}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        ...(row.turnSeq !== undefined ? { turnSeq: row.turnSeq } : {}),
        rows: [],
        anchor: timestamp(row),
        tie: key,
      };
      groups.set(key, group);
    }
    group.rows.push(row);
    group.anchor = Math.min(group.anchor, timestamp(row));
  }

  // A replayed/continued turn can carry timestamps newer than a later turn. Turn sequence is
  // authoritative, so keep group anchors monotone before standalone rows are merged in.
  let previousTurnAnchor = Number.NEGATIVE_INFINITY;
  for (const group of [...groups.values()].filter((row) => row.turnSeq !== undefined).sort((a, b) => a.turnSeq! - b.turnSeq!)) {
    group.anchor = Math.max(group.anchor, previousTurnAnchor);
    previousTurnAnchor = group.anchor;
  }

  return [...groups.values()]
    .sort((a, b) =>
      a.anchor - b.anchor ||
      (a.turnSeq !== undefined && b.turnSeq !== undefined
        ? a.turnSeq - b.turnSeq
        : a.tie.localeCompare(b.tie)),
    )
    .flatMap((group) =>
      group.rows.sort((a, b) => timestamp(a) - timestamp(b) || a.id.localeCompare(b.id)),
    );
}
