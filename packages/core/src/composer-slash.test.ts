import { describe, expect, it } from "vitest";

import { serializeComposerPrompt } from "./composer-slash.js";

describe("serializeComposerPrompt", () => {
  it("returns draft when no skill or mentions", () => {
    expect(serializeComposerPrompt("  hello", null)).toBe("hello");
  });

  it("prefixes skill slash name alone", () => {
    expect(serializeComposerPrompt("", { name: "Daily standup" })).toBe("/Daily standup");
  });

  it("combines a skill and inline mentions in the draft", () => {
    expect(
      serializeComposerPrompt("ask @Research Writer to check blockers", { name: "Daily standup" }),
    ).toBe("/Daily standup\nask @Research Writer to check blockers");
  });

  it("keeps mentions at their original position", () => {
    expect(serializeComposerPrompt("ask @everyone to go", null)).toBe("ask @everyone to go");
  });
});
