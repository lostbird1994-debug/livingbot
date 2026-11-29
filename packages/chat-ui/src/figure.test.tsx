// @vitest-environment jsdom
import type { FigureVisual } from "@livingbot/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FigureView } from "./figure.web";

const visual: FigureVisual = {
  version: 1,
  kind: "figure",
  title: "流程",
  description: "流程",
  ref: "8f0c1d2e-aaaa-bbbb-cccc-1234567890ab",
  loadingMessages: ["正在绘制"],
};

let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  container.remove();
  vi.restoreAllMocks();
});

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

describe("FigureView", () => {
  it("resolves the reference and renders the stored drawing", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      title: "流程", format: "svg", code: '<svg viewBox="0 0 680 120"></svg>',
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await act(async () => { createRoot(container).render(<FigureView visual={visual} />); });
    await settle();
    expect(container.querySelector('iframe[title="流程"]')).toBeTruthy();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/figures/8f0c1d2e-aaaa-bbbb-cccc-1234567890ab");
  });

  it("shows the figure's own loading line until it resolves", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    await act(async () => { createRoot(container).render(<FigureView visual={visual} />); });
    expect(container.textContent).toContain("正在绘制");
  });

  it("degrades to one line when the figure is gone", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));
    await act(async () => { createRoot(container).render(<FigureView visual={visual} />); });
    await settle();
    expect(container.textContent).toContain("暂时没能加载");
  });
});
