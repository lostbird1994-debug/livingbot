import { describe, expect, it } from "vitest";
import { nextComposerTip } from "./composer-tips";

describe("nextComposerTip", () => {
  it("always moves to a different tip inside the range", () => {
    for (let previous = 0; previous < 6; previous += 1) {
      for (const roll of [0, 0.2, 0.5, 0.99]) {
        const next = nextComposerTip(previous, 6, () => roll);
        expect(next).toBeGreaterThanOrEqual(0);
        expect(next).toBeLessThan(6);
        expect(next).not.toBe(previous);
      }
    }
  });

  it("keeps a single tip and tolerates an out-of-range previous index", () => {
    expect(nextComposerTip(0, 1)).toBe(0);
    expect(nextComposerTip(-1, 6, () => 0)).toBe(0);
  });
});
