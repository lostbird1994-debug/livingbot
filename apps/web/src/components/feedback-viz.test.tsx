// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FeedbackVizCard } from "./feedback-viz";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(viz: Parameters<typeof FeedbackVizCard>[0]["viz"]) {
  await act(async () => root.render(<FeedbackVizCard viz={viz} />));
}

it("renders a before/after comparison with its caption", async () => {
  await render({
    kind: "compare",
    title: "同一条请求，修改前后对比",
    before: { label: "修改前", value: "68 分钟" },
    after: { label: "修改后", value: "2 分 05 秒" },
  });
  expect(container.querySelector("figcaption")?.textContent).toBe("同一条请求，修改前后对比");
  expect(container.textContent).toContain("修改前");
  expect(container.textContent).toContain("68 分钟");
  expect(container.textContent).toContain("修改后");
  expect(container.textContent).toContain("2 分 05 秒");
});

it("renders numbered steps and omits the caption when no title is given", async () => {
  await render({ kind: "steps", steps: ["先查证", "再修复"] });
  expect(container.querySelector("figcaption")).toBeNull();
  const items = [...container.querySelectorAll("ol li")];
  expect(items.map((item) => item.textContent?.replace(/\s+/g, ""))).toEqual([
    "1先查证",
    "2再修复",
  ]);
});

it("renders a checklist with pass/fail/skip labels and details", async () => {
  await render({
    kind: "checklist",
    title: "验收清单",
    items: [
      { text: "总耗时 ≤ 2 分钟", result: "pass", detail: "2 分 05 秒" },
      { text: "按金额排序", result: "fail" },
      { text: "抬头正确", result: "skip", detail: "无法复跑" },
    ],
  });
  const labels = [...container.querySelectorAll("[aria-label]")].map((el) =>
    el.getAttribute("aria-label"),
  );
  expect(labels).toEqual(["通过", "未通过", "未测"]);
  expect(container.textContent).toContain("总耗时 ≤ 2 分钟");
  expect(container.textContent).toContain("（2 分 05 秒）");
  expect(container.textContent).toContain("（无法复跑）");
});
