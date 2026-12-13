// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { withScheme } from "./WebPagePanel";

describe("withScheme", () => {
  it("keeps the scheme the person typed", () => {
    expect(withScheme("http://example.test/docs")).toBe("http://example.test/docs");
    expect(withScheme("mailto:someone@example.test")).toBe("mailto:someone@example.test");
  });

  it("reads a bare address as https", () => {
    expect(withScheme(" hon-flex.feishuapp.com/app/app_17gm4cx7 ")).toBe(
      "https://hon-flex.feishuapp.com/app/app_17gm4cx7",
    );
  });
});
