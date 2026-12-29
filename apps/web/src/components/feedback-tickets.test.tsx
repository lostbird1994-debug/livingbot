// @vitest-environment jsdom

import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FeedbackLetter, FeedbackTicket } from "../../../../packages/workbench/src/contracts";

const api = vi.hoisted(() => {
  const state = {
    tickets: [] as FeedbackTicket[],
    letters: [] as FeedbackLetter[],
    connected: true,
  };
  return {
    state,
    localFeedbackTickets: vi.fn(async () => ({
      tickets: state.tickets,
      letters: state.letters,
    })),
    localFeedbackTicketAction: vi.fn(async () => ({})),
    localConnected: vi.fn(() => state.connected),
  };
});
vi.mock("../lib/local-workbench", () => ({
  localConnected: api.localConnected,
  localFeedbackTickets: api.localFeedbackTickets,
  localFeedbackTicketAction: api.localFeedbackTicketAction,
}));

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
);
vi.mock("@livingbot/ui-web", () => ({ toast }));

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.state.tickets = [];
  api.state.letters = [];
  api.state.connected = true;
  api.localFeedbackTickets.mockClear();
  api.localFeedbackTicketAction.mockReset();
  api.localFeedbackTicketAction.mockResolvedValue({});
  api.localConnected.mockClear();
  toast.mockClear();
  toast.success.mockClear();
  toast.error.mockClear();
  vi.resetModules();
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
});

const NOW = 1_700_000_000_000;

function ticket(overrides: Partial<FeedbackTicket> = {}): FeedbackTicket {
  return {
    id: "ft_1",
    messageId: "m1",
    conversationId: "c1",
    botId: "b1",
    botName: "Crying",
    adminBotId: "a1",
    adminBotName: "超级管理员",
    reasons: ["too_slow"],
    note: "应该 2 分钟就完成",
    stage: "discussion",
    awaiting: "owner",
    round: 1,
    reworkCount: 0,
    internalConversationId: "feedback-internal-ft_1",
    changes: [],
    log: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function letter(overrides: Partial<FeedbackLetter> = {}): FeedbackLetter {
  return {
    id: "fl_1",
    ticketId: "ft_1",
    role: "owner",
    fromBotId: "b1",
    fromBotName: "Crying",
    toBotId: "a1",
    toBotName: "超级管理员",
    verdict: "提出方案",
    subject: "修复方案 v1",
    body: "根因是绕权限。",
    round: 1,
    createdAt: NOW,
    ...overrides,
  };
}

async function waitFor(predicate: () => boolean, timeout = 1500) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error("waitFor timed out");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function mount(initialOpen = false) {
  const { FeedbackTicketWidget } = await import("./feedback-tickets");
  const changes: boolean[] = [];
  function Harness() {
    const [open, setOpen] = useState(initialOpen);
    return (
      <FeedbackTicketWidget
        open={open}
        onOpenChange={(next) => {
          changes.push(next);
          setOpen(next);
        }}
      />
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<Harness />));
  return { container, changes };
}

function button(text: string): HTMLButtonElement | undefined {
  return [...(container?.querySelectorAll("button") ?? [])].find(
    (item) => item.textContent?.trim() === text,
  ) as HTMLButtonElement | undefined;
}

it("shows the header capsule for an open ticket and expands/collapses on click", async () => {
  api.state.tickets = [ticket({ stage: "discussion", round: 2 })];
  const { changes } = await mount();
  await waitFor(() =>
    (
      container?.querySelector("[data-testid='feedback-ticket-capsule']")?.textContent ?? ""
    ).includes("反馈处理中 · 讨论方案 2/3"),
  );
  const capsule = container!.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-ticket-capsule']",
  )!;
  expect(capsule.getAttribute("aria-expanded")).toBe("false");
  expect(container!.querySelector("[data-testid='feedback-ticket-panel']")).toBeNull();

  await act(async () => capsule.click());
  expect(changes).toEqual([true]);
  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']");
  expect(panel).not.toBeNull();
  expect(panel!.textContent).toContain("Crying 的回复被点踩");
  expect(panel!.textContent).toContain("太慢");
  expect(panel!.textContent).toContain("应该 2 分钟就完成");

  await act(async () =>
    (container!.querySelector("button[aria-label='关闭']") as HTMLButtonElement).click(),
  );
  expect(changes).toEqual([true, false]);
  expect(container!.querySelector("[data-testid='feedback-ticket-panel']")).toBeNull();
});

it("renders letters, changed files with an undo action, log entries and a resend action", async () => {
  api.state.tickets = [
    ticket({
      stage: "fixing",
      awaiting: "reviewer",
      changes: [
        {
          id: "ch_1",
          path: "skills/sap-export/SKILL.md",
          before: "old",
          after: "new",
          changedAt: NOW,
        },
      ],
      log: [
        { at: NOW, text: "超级管理员同意方案", tone: "ok" },
        { at: NOW + 1000, text: "按方案修改文件", tone: "info" },
      ],
    }),
  ];
  api.state.letters = [
    letter(),
    letter({
      id: "fl_2",
      role: "reviewer",
      fromBotName: "超级管理员",
      toBotName: "Crying",
      verdict: "同意",
      subject: "",
      body: "同意执行。",
    }),
  ];

  await mount(true);
  await waitFor(() => container!.textContent?.includes("Bot 与超级管理员的处理记录（2）") ?? false);
  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']")!;
  expect(panel.textContent).toContain("Crying → 超级管理员");
  expect(panel.textContent).toContain("提出方案");
  expect(panel.textContent).toContain("修复方案 v1");
  expect(panel.textContent).toContain("超级管理员 → Crying");
  expect(panel.textContent).toContain("同意执行。");
  expect(panel.textContent).toContain("等待 超级管理员 复核");
  expect(panel.textContent).toContain("skills/sap-export/SKILL.md");
  expect(panel.textContent).toContain("已修改");
  expect(panel.textContent).toContain("超级管理员同意方案");
  expect(panel.textContent).toContain("按方案修改文件");

  await act(async () => button("重新发送")!.click());
  expect(api.localFeedbackTicketAction).toHaveBeenCalledWith("ft_1", "resend");
  expect(toast).toHaveBeenCalledWith("已重新发送");

  await act(async () => button("撤销这次修改")!.click());
  expect(api.localFeedbackTicketAction).toHaveBeenCalledWith("ft_1", "undo");
  expect(toast.success).toHaveBeenCalledWith("已撤销修改，文件已恢复");
});

it("reports alreadyRunning when resending while a task is active", async () => {
  api.localFeedbackTicketAction.mockResolvedValue({ alreadyRunning: true });
  api.state.tickets = [ticket({ stage: "discussion", awaiting: "owner" })];
  await mount(true);
  await waitFor(() => button("重新发送") !== undefined);
  await act(async () => button("重新发送")!.click());
  expect(toast).toHaveBeenCalledWith("对方正在处理中");
});

it("shows the resolved delivery with its viz in emerald and dismisses on 知道了", async () => {
  api.state.tickets = [
    ticket({
      stage: "closed",
      outcome: "resolved",
      awaiting: undefined,
      delivery: {
        text: "已验证：复跑 2 分 05 秒。",
        viz: {
          kind: "compare",
          title: "修改前后对比",
          before: { label: "修改前", value: "68 分钟" },
          after: { label: "修改后", value: "2 分 05 秒" },
        },
        updatedAt: NOW,
      },
      closedAt: NOW,
    }),
  ];
  const { changes } = await mount();
  await waitFor(() =>
    (
      container?.querySelector("[data-testid='feedback-ticket-capsule']")?.textContent ?? ""
    ).includes("反馈结果：已解决"),
  );
  const capsule = container!.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-ticket-capsule']",
  )!;
  expect(capsule.className).toContain("emerald");
  await act(async () => capsule.click());

  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']")!;
  expect(panel.textContent).toContain("已验证：复跑 2 分 05 秒。");
  const viz = panel.querySelector("[data-testid='feedback-viz']")!.parentElement!;
  expect(viz.className).toContain("emerald");
  expect(panel.textContent).toContain("68 分钟");

  await act(async () => button("知道了")!.click());
  expect(api.localFeedbackTicketAction).toHaveBeenCalledWith("ft_1", "dismiss");
  expect(changes[changes.length - 1]).toBe(false);
});

it("shows unresolved outcomes in amber without an emerald pass style", async () => {
  api.state.tickets = [
    ticket({
      stage: "closed",
      outcome: "unresolved",
      awaiting: undefined,
      notice: { text: "这次没能修好。", updatedAt: NOW },
      closedAt: NOW,
    }),
  ];
  await mount(true);
  await waitFor(() => container!.textContent?.includes("这次没能修好。") ?? false);
  const capsule = container!.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-ticket-capsule']",
  )!;
  expect(capsule.textContent).toContain("反馈结果：暂未解决");
  expect(capsule.className).toContain("amber");
  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']")!;
  const notice = [...panel.querySelectorAll("div")].find(
    (el) => el.className.includes("amber") && el.textContent?.includes("这次没能修好。"),
  );
  expect(notice).toBeDefined();
  expect(panel.innerHTML).not.toContain("emerald");
});

it("switches between multiple tickets with the top chips", async () => {
  api.state.tickets = [
    ticket({
      id: "ft_1",
      botName: "Crying",
      stage: "closed",
      outcome: "resolved",
      awaiting: undefined,
      delivery: { text: "第一单", updatedAt: NOW },
      createdAt: NOW - 5000,
      updatedAt: NOW - 1000,
      closedAt: NOW,
    }),
    ticket({
      id: "ft_2",
      botName: "Echo",
      messageId: "m2",
      stage: "verifying",
      awaiting: "reviewer",
      createdAt: NOW,
      updatedAt: NOW,
    }),
  ];
  await mount(true);
  // The open ticket (Echo) is the capsule ticket, so it is selected first.
  await waitFor(() => container!.textContent?.includes("Echo 的回复被点踩") ?? false);
  expect(container!.textContent).toContain("等待 超级管理员 复核");
  // Switch to the closed Crying ticket.
  const cryingChip = [...container!.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Crying"),
  );
  expect(cryingChip).toBeDefined();
  await act(async () => cryingChip!.click());
  await waitFor(() => container!.textContent?.includes("第一单") ?? false);
  expect(container!.textContent).toContain("Crying 的回复被点踩");
});

it("shows an empty hint and surfaces action failures", async () => {
  await mount(true);
  await waitFor(() => container!.textContent?.includes("还没有反馈记录") ?? false);
  expect(container!.querySelector("[data-testid='feedback-ticket-capsule']")).toBeNull();

  api.state.tickets = [ticket({ stage: "discussion", awaiting: "owner" })];
  api.localFeedbackTicketAction.mockRejectedValueOnce(new Error("网络错误"));
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  await mount(true);
  await waitFor(() => button("重新发送") !== undefined);
  await act(async () => button("重新发送")!.click());
  expect(toast.error).toHaveBeenCalledWith("网络错误");
});

it("hides the capsule once dismissed", async () => {
  api.state.tickets = [
    ticket({
      stage: "closed",
      outcome: "resolved",
      awaiting: undefined,
      delivery: { text: "搞定了", updatedAt: NOW },
      dismissedAt: NOW,
      closedAt: NOW,
    }),
  ];
  await mount(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(container!.querySelector("[data-testid='feedback-ticket-capsule']")).toBeNull();
  expect(container!.querySelector("[data-testid='feedback-ticket-panel']")).toBeNull();
});
