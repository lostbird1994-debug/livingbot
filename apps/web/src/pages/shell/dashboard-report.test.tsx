// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NativeReport } from "./dashboard-report";

vi.mock("@livingbot/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children?: ReactNode }) => <div data-markdown>{children}</div>,
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function render(props: unknown) {
  await act(async () => root.render(<NativeReport props={props} />));
}

it("renders text, metrics, tables, charts and links from report blocks", async () => {
  await render({
    blocks: [
      { type: "text", title: "小结", text: "**本周**增长不错" },
      {
        type: "metrics",
        items: [
          { label: "收入", value: "¥120", detail: "+12%" },
          { label: "订单", value: "34" },
        ],
      },
      {
        type: "table",
        columns: ["地区", "金额"],
        rows: [
          ["华东", "¥80"],
          ["华南", "¥40"],
        ],
      },
      {
        type: "chart",
        title: "趋势",
        style: "line",
        points: [
          { label: "一", value: 10 },
          { label: "二", value: 20 },
        ],
      },
      {
        type: "chart",
        style: "bar",
        points: [
          { label: "一", value: 5 },
          { label: "二", value: -2 },
        ],
      },
      { type: "links", items: [{ label: "明细", url: "https://example.com/report", detail: "外链" }] },
    ],
  });

  expect(host.querySelector('[data-testid="board-report"]')).not.toBeNull();
  expect(host.textContent).toContain("**本周**增长不错");
  expect(host.textContent).toContain("收入");
  expect(host.textContent).toContain("¥120");
  expect(host.textContent).toContain("+12%");
  expect(host.textContent).toContain("华东");
  expect(host.querySelectorAll("table tbody tr")).toHaveLength(2);
  expect(host.querySelectorAll("svg polyline")).toHaveLength(1);
  expect(host.querySelectorAll("svg circle")).toHaveLength(2);
  expect(host.querySelector("svg")?.getAttribute("aria-label")).toBe("趋势");

  const link = host.querySelector<HTMLAnchorElement>("a");
  expect(link?.href).toBe("https://example.com/report");
  expect(link?.target).toBe("_blank");
  expect(link?.rel).toBe("noopener noreferrer");
});

it("skips malformed blocks and shows an empty state when nothing remains", async () => {
  await render({
    blocks: [
      { type: "metrics", items: [{ label: "缺值" }] },
      { type: "table", columns: [], rows: [] },
      { type: "links", items: [{ label: "不安全", url: "javascript:alert(1)" }] },
      { type: "unknown" },
    ],
  });
  expect(host.querySelector('[data-testid="board-report"]')).toBeNull();
  expect(host.textContent).toContain("报表内容为空");
});

it("rejects non-http links and accepts props only from an object", async () => {
  await render({ blocks: [{ type: "links", items: [{ label: "本地", url: "file:///etc/passwd" }] }] });
  expect(host.querySelector("a")).toBeNull();
  await render(null);
  expect(host.textContent).toContain("报表内容为空");
});
