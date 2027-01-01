// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GoalAction,
  GoalBrief,
  GoalTask,
} from "../../../../../packages/workbench/src/contracts";

vi.mock("../../lib/local-workbench", () => ({
  localConnected: () => true,
  localConnection: async () => ({ origin: "http://127.0.0.1:1", token: "t" }),
  useLocalInventoryUpdates: () => undefined,
}));

import { GoalApiError, localGoals } from "../../lib/local-goals";
import {
  GoalActionCard,
  GoalBriefCard,
  GoalBudgetCard,
  GoalEscalationCard,
} from "./goal-cards";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function render(node: ReactNode) {
  act(() => {
    root.render(node);
  });
}

function buttons(): HTMLButtonElement[] {
  return [...container.querySelectorAll("button")];
}

function buttonWith(text: string): HTMLButtonElement {
  const found = buttons().find((button) => button.textContent?.includes(text));
  if (!found) throw new Error(`no button containing "${text}": ${buttons().map((b) => b.textContent).join(" | ")}`);
  return found;
}

function hasButton(text: string): boolean {
  return buttons().some((button) => button.textContent?.includes(text));
}

async function click(button: HTMLButtonElement) {
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const brief: GoalBrief = {
  id: "b1",
  goalId: "g1",
  version: 1,
  status: "pending_user",
  summary: "本周把订单数做到 100 单",
  kind: "outcome",
  metrics: [
    { id: "m1", name: "订单数", unit: "单", direction: "gte", target: 100, measure: "读 orders 表的行数" },
  ],
  constraints: ["不碰生产库"],
  acceptance: "连续两天 ≥ 100 单",
  inspection: { cadenceMinutes: 60 },
  createdAt: 1,
};

const blockedTask: GoalTask = {
  id: "t1",
  goalId: "g1",
  title: "改落地页",
  brief: "",
  status: "blocked",
  suspendedOn: "budget",
  approvedBudgetCny: 5,
  reworkCount: 0,
  createdAt: 1,
  updatedAt: 1,
};

const pendingAction = {
  id: "a1",
  goalId: "g1",
  taskId: "t1",
  summary: "删除旧页面",
  kind: "delete",
  risk: "irreversible",
  tool: "exec",
  targets: ["/tmp/old"],
  inApprovedPlan: false,
  state: "pending",
  requestedAt: 1,
} as unknown as GoalAction;

describe("GoalBriefCard", () => {
  it("lets the user confirm a pending brief", async () => {
    const confirm = vi.spyOn(localGoals, "confirmBrief").mockResolvedValue({} as never);
    const onChanged = vi.fn();
    render(<GoalBriefCard goalId="g1" brief={brief} active onChanged={onChanged} />);
    expect(container.textContent).toContain("实施方案 v1");
    expect(container.textContent).toContain("本周把订单数做到 100 单");
    expect(buttonWith("就按这个来")).toBeTruthy();
    expect(buttonWith("再说两句")).toBeTruthy();
    await click(buttonWith("就按这个来"));
    expect(confirm).toHaveBeenCalledWith("g1", "b1");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("renders read-only once decided", () => {
    render(
      <GoalBriefCard
        goalId="g1"
        brief={{ ...brief, status: "confirmed" }}
        active={false}
      />,
    );
    expect(hasButton("就按这个来")).toBe(false);
    expect(container.querySelector('[data-goal-card="brief"]')?.getAttribute("data-goal-card-active")).toBe(
      "false",
    );
    expect(container.textContent).toContain("已确认");
  });

  it("sends a revision note through 再说两句", async () => {
    const revise = vi.spyOn(localGoals, "reviseBrief").mockResolvedValue({} as never);
    render(<GoalBriefCard goalId="g1" brief={brief} active />);
    await click(buttonWith("再说两句"));
    const textarea = container.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(textarea, "订单数改成 200");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(buttonWith("把意见发给 CEO"));
    expect(revise).toHaveBeenCalledWith("g1", "b1", "订单数改成 200");
  });
});

describe("GoalBudgetCard", () => {
  it("asks again when the top-up is below the minimum, then confirms with confirmLow", async () => {
    const topUp = vi
      .spyOn(localGoals, "topUp")
      .mockRejectedValueOnce(
        new GoalApiError(409, { error: "低于最低可行额", code: "topup_below_minimum", minimumTopUpCny: 2 }),
      )
      .mockResolvedValueOnce({} as never);
    const onChanged = vi.fn();
    render(
      <GoalBudgetCard goalId="g1" task={blockedTask} spentCny={5} active onChanged={onChanged} />,
    );
    expect(container.textContent).toContain("预算已用完");
    expect(container.textContent).toContain("已花 ¥5.00 / 批准 ¥5.00");
    typeInto(container.querySelector("input")!, "1");
    await click(buttonWith("追加预算并恢复任务"));
    expect(topUp).toHaveBeenNthCalledWith(1, "g1", "t1", { amountCny: 1 });
    expect(container.textContent).toContain("最低可行额 ¥2.00");
    await click(buttonWith("仍然追加 ¥1.00"));
    expect(topUp).toHaveBeenNthCalledWith(2, "g1", "t1", { amountCny: 1, confirmLow: true });
    expect(onChanged).toHaveBeenCalled();
  });

  it("shows no action controls when the card is inactive", () => {
    render(
      <GoalBudgetCard goalId="g1" task={blockedTask} spentCny={5} active={false} />,
    );
    expect(container.querySelector("input")).toBeNull();
    expect(hasButton("追加预算并恢复任务")).toBe(false);
  });
});

describe("GoalEscalationCard", () => {
  it("offers reassign and terminate choices", async () => {
    const escalation = vi.spyOn(localGoals, "escalation").mockResolvedValue({} as never);
    render(<GoalEscalationCard goalId="g1" task={blockedTask} active />);
    expect(buttonWith("继续（顺延 24 小时）")).toBeTruthy();
    await click(buttonWith("换人重派"));
    expect(escalation).toHaveBeenCalledWith("g1", "t1", { choice: "reassign" });
  });
});

describe("GoalActionCard", () => {
  it("approves a pending action once", async () => {
    const approve = vi.spyOn(localGoals, "approveAction").mockResolvedValue({} as never);
    render(<GoalActionCard goalId="g1" action={pendingAction} active />);
    expect(container.textContent).toContain("这个动作不在已批准的方案清单里");
    await click(buttonWith("允许一次（24 小时内有效）"));
    expect(approve).toHaveBeenCalledWith("g1", "a1");
  });

  it("hides buttons after it was handled", () => {
    render(
      <GoalActionCard
        goalId="g1"
        action={{ ...pendingAction, state: "rejected" }}
        active
      />,
    );
    expect(hasButton("允许一次")).toBe(false);
    expect(container.textContent).toContain("已拒绝");
  });
});
