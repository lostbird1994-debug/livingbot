// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoalDraft } from "../../../../../packages/workbench/src/contracts";

vi.mock("../../lib/local-workbench", () => ({
  localConnected: () => true,
  localConnection: async () => ({ origin: "http://127.0.0.1:1", token: "t" }),
  useLocalInventoryUpdates: () => undefined,
}));

import { localGoals } from "../../lib/local-goals";
import { GoalDraftCard } from "./GoalDraftCard";

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function render(node: ReactNode) {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>{node}</MemoryRouter>
      </QueryClientProvider>,
    );
  });
}

function buttonWith(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(text),
  );
  if (!found) throw new Error(`no button containing "${text}"`);
  return found;
}

const draft: GoalDraft = {
  id: "d1",
  conversationId: "home",
  status: "pending_user",
  title: "直播间涨粉",
  intent: "3 个月把直播间的粉丝涨到 5 万",
  summary: "先调研渠道，再拍短视频、小额投流试水，每周复盘",
  kind: "outcome",
  metrics: [
    {
      id: "m1",
      name: "粉丝数",
      unit: "万",
      direction: "gte",
      target: 5,
      measure: "直播平台后台的粉丝数",
      currentValue: 1.2,
    },
  ],
  constraints: ["不买假粉", "不做擦边内容"],
  acceptance: "连续两周粉丝数 ≥ 5 万",
  steps: ["调研渠道", "拍短视频", "小额投流试水", "每周复盘"],
  budget: {
    items: [
      { label: "投流", amountCny: 900 },
      { label: "道具", amountCny: 500 },
    ],
    totalCny: 1400,
    note: "每笔花钱前会先问你",
  },
  createdAt: 1,
  updatedAt: 1,
};

describe("GoalDraftCard", () => {
  it("shows the plan and opens the project when confirmed", async () => {
    const confirm = vi.spyOn(localGoals, "confirmDraft").mockResolvedValue({} as never);
    const onChanged = vi.fn();
    render(<GoalDraftCard draft={draft} onChanged={onChanged} />);

    expect(container.textContent).toContain("实施方案 · 等你确认");
    expect(container.textContent).toContain("3 个月把直播间的粉丝涨到 5 万");
    expect(container.textContent).toContain("调研渠道 → 拍短视频 → 小额投流试水 → 每周复盘");
    expect(container.textContent).toContain("¥1400.00");
    expect(container.textContent).toContain("不买假粉；不做擦边内容");

    await act(async () => {
      buttonWith("确认，开项目").click();
      await Promise.resolve();
    });
    expect(confirm).toHaveBeenCalledWith("d1");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("puts the cursor back in the composer for 「再说两句」", () => {
    const composer = document.createElement("div");
    composer.dataset.testid = "composer-field";
    const textarea = document.createElement("textarea");
    composer.appendChild(textarea);
    document.body.appendChild(composer);
    render(<GoalDraftCard draft={draft} />);

    act(() => buttonWith("再说两句").click());
    expect(document.activeElement).toBe(textarea);
    composer.remove();
  });

  it("reads as done once confirmed", () => {
    render(
      <GoalDraftCard
        draft={{ ...draft, status: "confirmed", confirmedGoalId: "g1", confirmedConversationId: "c1" }}
      />,
    );
    expect(container.textContent).toContain("实施方案 · 已确认");
    expect(container.textContent).toContain("已确认 · 项目已开好");
    expect(container.querySelector("button")).toBeNull();
  });
});
