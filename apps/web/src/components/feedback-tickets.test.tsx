// @vitest-environment jsdom

import type { ReactNode } from "react";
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
    useLocalInventoryUpdates: vi.fn(),
  };
});
vi.mock("../lib/local-workbench", () => ({
  localConnected: api.localConnected,
  localFeedbackTickets: api.localFeedbackTickets,
  localFeedbackTicketAction: api.localFeedbackTicketAction,
  useLocalInventoryUpdates: api.useLocalInventoryUpdates,
}));
vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));

const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
);
vi.mock("@livingbot/ui-web", () => ({
  toast,
  BotAvatar: ({ identity, color }: { identity?: string; color: string }) => (
    <span data-testid="bot-avatar" data-identity={identity} data-color={color} />
  ),
}));

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.state.tickets = [];
  api.state.letters = [];
  api.state.connected = true;
  api.localFeedbackTickets.mockClear();
  api.localFeedbackTickets.mockImplementation(async () => ({
    tickets: api.state.tickets,
    letters: api.state.letters,
  }));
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

async function mount(initialOpen = false, contextBotName?: string, contextBotId?: string) {
  const { FeedbackTicketWidget } = await import("./feedback-tickets");
  const changes: boolean[] = [];
  function Harness() {
    const [open, setOpen] = useState(initialOpen);
    return (
      <FeedbackTicketWidget
        open={open}
        contextBotName={contextBotName}
        contextBotId={contextBotId}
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
    ).includes("反馈处理中 · 正在讨论方案"),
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
  expect(panel!.getAttribute("role")).toBe("dialog");
  expect(panel!.getAttribute("aria-modal")).toBe("true");
  // The four-step progress is visible while the ticket is open.
  const progress = panel!.querySelector("[data-testid='feedback-progress']")!;
  expect(progress.textContent).toContain("查证");
  expect(progress.textContent).toContain("修复");
  expect(progress.textContent).toContain("验证");
  expect(progress.textContent).toContain("交付");
  expect(progress.querySelector("[aria-current='step']")?.textContent).toContain("查证");

  await act(async () =>
    (container!.querySelector("button[aria-label='关闭']") as HTMLButtonElement).click(),
  );
  expect(changes).toEqual([true, false]);
  expect(container!.querySelector("[data-testid='feedback-ticket-panel']")).toBeNull();
});

it("renders collapsed letters that open on click, changed files with a confirmed undo, captured logs and a nudge", async () => {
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
  // Letters start folded so the panel stays scannable; the body opens on click.
  expect(panel.textContent).not.toContain("同意执行。");
  const summary = [...panel.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("超级管理员 → Crying"),
  ) as HTMLButtonElement;
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  await act(async () => summary.click());
  expect(summary.getAttribute("aria-expanded")).toBe("true");
  expect(panel.textContent).toContain("同意执行。");

  expect(panel.textContent).toContain("等待 超级管理员 复核");
  // Files read as a name first, with the directory in small text.
  expect(panel.textContent).toContain("SKILL.md");
  expect(panel.textContent).toContain("skills/sap-export");
  expect(panel.textContent).toContain("已修改");
  expect(panel.textContent).toContain("超级管理员同意方案");
  expect(panel.textContent).toContain("按方案修改文件");
  // The fixing step is the current step.
  expect(
    panel.querySelector("[data-testid='feedback-progress'] [aria-current='step']")?.textContent,
  ).toContain("修复");

  await act(async () => button("催一下")!.click());
  await waitFor(() => toast.mock.calls.length > 0);
  expect(api.localFeedbackTicketAction).toHaveBeenCalledWith("ft_1", "resend");
  expect(toast).toHaveBeenCalledWith("已经催了，正在处理中");

  // Undo asks once before touching files.
  await act(async () => button("撤销这次修改")!.click());
  expect(button("确认撤销")).toBeTruthy();
  expect(api.localFeedbackTicketAction).not.toHaveBeenCalledWith("ft_1", "undo");
  await act(async () => button("确认撤销")!.click());
  await waitFor(() => toast.success.mock.calls.length > 0);
  expect(api.localFeedbackTicketAction).toHaveBeenCalledWith("ft_1", "undo");
  expect(toast.success).toHaveBeenCalledWith("已撤销修改，文件已恢复");
});

it("reports alreadyRunning when nudging while a task is active", async () => {
  api.localFeedbackTicketAction.mockResolvedValue({ alreadyRunning: true });
  api.state.tickets = [ticket({ stage: "discussion", awaiting: "owner" })];
  await mount(true);
  await waitFor(() => button("催一下") !== undefined);
  await act(async () => button("催一下")!.click());
  await waitFor(() => toast.mock.calls.length > 0);
  expect(toast).toHaveBeenCalledWith("对方正在处理中");
});

it("folds long logs to the newest three entries behind an expand button", async () => {
  const log = [1, 2, 3, 4, 5].map((n) => ({
    at: NOW + n,
    text: `第 ${n} 步`,
    tone: "info" as const,
  }));
  api.state.tickets = [ticket({ stage: "discussion", log })];
  await mount(true);
  await waitFor(() => container!.textContent?.includes("第 5 步") ?? false);
  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']")!;
  expect(panel.textContent).toContain("第 3 步");
  expect(panel.textContent).not.toContain("第 2 步");
  expect(panel.textContent).toContain("展开全部（共 5 条）");
  await act(async () => button("展开全部（共 5 条）")!.click());
  expect(panel.textContent).toContain("第 1 步");
  expect(panel.textContent).toContain("第 2 步");
});

it("shows the resolved delivery with its viz in emerald and collapses on 收起", async () => {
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

  await act(async () => button("收起")!.click());
  await waitFor(() => toast.mock.calls.length > 0);
  expect(api.localFeedbackTicketAction).toHaveBeenCalledWith("ft_1", "dismiss");
  expect(changes[changes.length - 1]).toBe(false);
  expect(toast).toHaveBeenCalledWith("已收起，记录可在「反馈记录」查看");
});

it("shows unresolved outcomes in amber without an emerald pass style and says what to do next", async () => {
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
  expect(panel.textContent).toContain("你可以再次点踩补充信息");
});

it("switches between multiple tickets with the top chips that name the reason", async () => {
  api.state.tickets = [
    ticket({
      id: "ft_1",
      botName: "Crying",
      reasons: ["too_slow"],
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
      reasons: ["vague_answer"],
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
  const echoChip = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent?.includes("Echo") && item.textContent?.includes("回答模糊、不具体"),
  );
  expect(echoChip).toBeDefined();
  // Switch to the closed Crying ticket.
  const cryingChip = [...container!.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Crying"),
  );
  expect(cryingChip).toBeDefined();
  await act(async () => cryingChip!.click());
  await waitFor(() => container!.textContent?.includes("第一单") ?? false);
  expect(container!.textContent).toContain("Crying 的回复被点踩");
});

it("shows an empty hint, tolerates a gap with a notice, and surfaces action failures", async () => {
  api.localFeedbackTickets.mockRejectedValueOnce(new Error("offline"));
  await mount(true);
  await waitFor(() => container!.textContent?.includes("暂时连不上，正在继续重试…") ?? false);
  await waitFor(() => container!.textContent?.includes("还没有反馈记录") ?? false);
  expect(container!.querySelector("[data-testid='feedback-ticket-capsule']")).toBeNull();

  api.state.tickets = [ticket({ stage: "discussion", awaiting: "owner" })];
  api.localFeedbackTicketAction.mockRejectedValueOnce(new Error("网络错误"));
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  await mount(true);
  await waitFor(() => button("催一下") !== undefined);
  await act(async () => button("催一下")!.click());
  await waitFor(() => toast.error.mock.calls.length > 0);
  expect(toast.error).toHaveBeenCalledWith("网络错误");
});

it("shows the capsule immediately after a down vote without waiting for a poll", async () => {
  const mod = await import("./feedback-tickets");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    mod.noteFeedbackSubmitted("m-live", ["too_slow"], "太慢了");
    root?.render(<mod.FeedbackTicketWidget open={false} onOpenChange={() => undefined} />);
  });
  const capsule = container.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-ticket-capsule']",
  );
  expect(capsule?.textContent).toContain("反馈处理中 · 正在查证");
  expect(capsule?.className).toContain("ring-2");

  await act(async () => mod.noteFeedbackWithdrawn("m-live"));
  expect(container.querySelector("[data-testid='feedback-ticket-capsule']")).toBeNull();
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

it("names the owner of a capsule from another Bot instead of posing as the open chat", async () => {
  api.state.tickets = [ticket({ botName: "Crying | 财务经理", stage: "discussion", round: 0 })];
  await mount(false, "林知");
  await waitFor(() =>
    (
      container?.querySelector("[data-testid='feedback-ticket-capsule']")?.textContent ?? ""
    ).includes("Crying 的反馈 · 正在查证"),
  );
  const capsule = container!.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-ticket-capsule']",
  )!;
  expect(capsule.textContent).not.toContain("反馈处理中");
  expect(capsule.getAttribute("aria-label")).toContain("Crying");

  // In the ticket owner's own chat the plain wording is enough.
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  await mount(false, "Crying | 财务经理");
  await waitFor(() =>
    (
      container?.querySelector("[data-testid='feedback-ticket-capsule']")?.textContent ?? ""
    ).includes("反馈处理中 · 正在查证"),
  );
});

it("leaves out a reason line and chip segment when the user did not pick any reason", async () => {
  api.state.tickets = [
    ticket({
      id: "ft_1",
      botName: "林知",
      reasons: [],
      note: "什么原因？",
      stage: "closed",
      outcome: "resolved",
      awaiting: undefined,
      delivery: { text: "已查证", updatedAt: NOW },
      createdAt: NOW - 5000,
      updatedAt: NOW - 1000,
      closedAt: NOW,
    }),
    ticket({
      id: "ft_2",
      botName: "林知",
      messageId: "m2",
      reasons: [],
      note: "什么原因？",
      stage: "discussion",
      createdAt: NOW,
      updatedAt: NOW,
    }),
  ];
  await mount(true);
  await waitFor(() => container!.textContent?.includes("林知 的回复被点踩") ?? false);
  expect(container!.textContent).not.toContain("未选原因");
  expect(container!.textContent).not.toContain("未选具体原因");
  expect(container!.textContent).toContain("什么原因？");
  const chips = [...container!.querySelectorAll("button")].filter((item) =>
    item.textContent?.includes("林知"),
  );
  expect(chips.length).toBeGreaterThan(0);
  for (const chip of chips) {
    expect(chip.textContent).not.toContain("未选");
  }
});

it("shows only the current Bot's tickets in that Bot's chat", async () => {
  api.state.tickets = [
    ticket({
      id: "ft_lin",
      botId: "bot-lin",
      botName: "林知",
      reasons: [],
      note: "什么原因？",
      stage: "discussion",
    }),
    ticket({
      id: "ft_cry",
      botId: "bot-cry",
      botName: "Crying",
      messageId: "m2",
      stage: "discussion",
      updatedAt: NOW + 1000,
    }),
  ];
  await mount(true, "林知", "bot-lin");
  await waitFor(() => container!.textContent?.includes("林知 的回复被点踩") ?? false);
  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']")!;
  expect(panel.textContent).toContain("这个 Bot · 共 1 条");
  expect(panel.textContent).not.toContain("全部 Bot");
  expect(panel.textContent).not.toContain("Crying");

  // A just-submitted ticket has no botId yet; it still belongs to the open chat.
  const mod = await import("./feedback-tickets");
  await act(async () => mod.noteFeedbackSubmitted("m-live", [], "太慢了"));
  expect(container!.querySelector("[data-testid='feedback-ticket-capsule']")).not.toBeNull();
  await act(async () => mod.noteFeedbackWithdrawn("m-live"));
});

it("keeps the panel out of the window drag region so its controls can be clicked", async () => {
  api.state.tickets = [ticket()];
  await mount(true);
  await waitFor(() => container!.querySelector("[data-testid='feedback-ticket-panel']") !== null);
  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']")!;
  expect(panel.className).toContain("app-no-drag");
});

it("opens the global history from its own entry, names every Bot in scope, and closes without dismissing", async () => {
  api.state.tickets = [
    ticket({
      id: "ft_crying",
      botName: "Crying",
      stage: "closed",
      outcome: "resolved",
      awaiting: undefined,
      delivery: { text: "搞定了", updatedAt: NOW },
      updatedAt: NOW + 1000,
      closedAt: NOW + 1000,
    }),
    ticket({
      id: "ft_lin",
      messageId: "m2",
      botName: "林知",
      stage: "closed",
      outcome: "not_root_fixable",
      awaiting: undefined,
      notice: { text: "平台层问题", updatedAt: NOW },
      updatedAt: NOW,
      closedAt: NOW,
    }),
  ];
  const { FeedbackHistoryEntry } = await import("./feedback-tickets");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<FeedbackHistoryEntry variant="rail" />));
  await waitFor(
    () =>
      container!
        .querySelector("[data-testid='feedback-history-entry']")
        ?.getAttribute("aria-label")
        ?.includes("共 2 条") ?? false,
  );
  const entry = container!.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-history-entry']",
  )!;
  // Settled history stays quiet: no badge number on the rail entry.
  expect(entry.textContent).not.toContain("2");

  await act(async () => entry.click());
  const panel = document.body.querySelector("[data-testid='feedback-ticket-panel']") as HTMLElement;
  expect(panel).not.toBeNull();
  expect(panel.textContent).toContain("全部 Bot · 共 2 条");
  expect(panel.textContent).toContain("Crying 的回复被点踩");
  expect(panel.textContent).toContain("Crying · 太慢");
  expect(panel.textContent).toContain("林知 · 太慢");
  // One close control only: the header ×, no duplicate footer button.
  expect(
    [...panel.querySelectorAll("button")].some((item) => item.textContent?.trim() === "关闭"),
  ).toBe(false);

  const closeButton = panel.querySelector<HTMLButtonElement>("button[aria-label='关闭']")!;
  await act(async () => closeButton.click());
  expect(document.body.querySelector("[data-testid='feedback-ticket-panel']")).toBeNull();
  expect(api.localFeedbackTicketAction).not.toHaveBeenCalled();
});

it("shows a loading state instead of a false empty history on first open", async () => {
  api.localFeedbackTickets.mockImplementationOnce(() => new Promise(() => undefined));
  const { FeedbackHistoryEntry } = await import("./feedback-tickets");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<FeedbackHistoryEntry variant="list" />));
  const entry = container!.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-history-entry']",
  )!;
  await act(async () => entry.click());
  const panel = document.body.querySelector("[data-testid='feedback-ticket-panel']") as HTMLElement;
  expect(panel.textContent).toContain("正在加载反馈记录…");
  expect(panel.textContent).not.toContain("还没有反馈记录");
});

it("shows the Bot's own avatar in a ticket and badges only tickets still in progress", async () => {
  api.state.tickets = [
    ticket({
      id: "ft_open",
      botColor: "#F97316",
      stage: "discussion",
      round: 0,
    }),
  ];
  const { FeedbackHistoryEntry } = await import("./feedback-tickets");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<FeedbackHistoryEntry variant="rail" />));
  await waitFor(
    () =>
      container!
        .querySelector("[data-testid='feedback-history-entry']")
        ?.textContent?.includes("1") ?? false,
  );
  const entry = container!.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-history-entry']",
  )!;
  expect(entry.getAttribute("aria-label")).toContain("1 条处理中");

  await act(async () => entry.click());
  const panel = document.body.querySelector("[data-testid='feedback-ticket-panel']") as HTMLElement;
  const avatar = panel.querySelector("[data-testid='bot-avatar']");
  expect(avatar).not.toBeNull();
  expect(avatar?.getAttribute("data-color")).toBe("#F97316");
  expect(avatar?.getAttribute("data-identity")).toBe("b1");
});
