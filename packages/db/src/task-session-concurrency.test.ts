import { describe, expect, it } from "vitest";
import { readTaskSessionConcurrency } from "./task-sessions.js";

describe("task session concurrency", () => {
  it("defaults to 2 and ignores values outside 1..32", () => {
    expect(readTaskSessionConcurrency(undefined)).toBe(2);
    expect(readTaskSessionConcurrency("")).toBe(2);
    expect(readTaskSessionConcurrency("2")).toBe(2);
    expect(readTaskSessionConcurrency("8")).toBe(8);
    expect(readTaskSessionConcurrency("0")).toBe(2);
    expect(readTaskSessionConcurrency("33")).toBe(2);
    expect(readTaskSessionConcurrency("nope")).toBe(2);
  });
});
