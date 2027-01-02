import { describe, expect, it } from "vitest";
import { sortTranscriptOrder } from "./message-order";

describe("transcript ordering", () => {
  it("returns the same order regardless of arrival order when legacy rows mix with turn rows", () => {
    const rows = [
      { id: "turn-a-1", turnSeq: 1, createdAt: 30 },
      { id: "turn-b", turnSeq: 2, createdAt: 10 },
      { id: "legacy", createdAt: 20 },
      { id: "turn-a-2", turnSeq: 1, createdAt: 31 },
    ];
    const expected = ["legacy", "turn-a-1", "turn-a-2", "turn-b"];
    expect(sortTranscriptOrder(rows).map((row) => row.id)).toEqual(expected);
    expect(sortTranscriptOrder([rows[2]!, rows[1]!, rows[3]!, rows[0]!]).map((row) => row.id)).toEqual(expected);
    expect(sortTranscriptOrder([rows[3]!, rows[0]!, rows[2]!, rows[1]!]).map((row) => row.id)).toEqual(expected);
  });
});
