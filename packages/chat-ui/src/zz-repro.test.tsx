// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMarkdown } from "./markdown.web";

let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  container.remove();
  vi.restoreAllMocks();
});

describe("a reply that carries a figure reference", () => {
  it("renders the stored drawing, not the raw fence", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      title: "每日情报流程：代码与判断", format: "svg", code: '<svg viewBox="0 0 680 400"></svg>',
    }), { status: 200 })));
    const text = readFileSync("/tmp/scout-message.txt", "utf8");
    await act(async () => { createRoot(container).render(<ChatMarkdown>{text}</ChatMarkdown>); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.textContent).not.toContain('"version":1');
    expect(container.querySelector("iframe")).toBeTruthy();
  });
});
