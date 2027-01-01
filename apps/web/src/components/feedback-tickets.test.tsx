// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  FeedbackLetter,
  FeedbackTicket,
  UpvoteListRow,
  UpvoteRecord,
} from "../../../../packages/workbench/src/contracts";

const api = vi.hoisted(() => {
  const state = {
    tickets: [] as FeedbackTicket[],
    letters: [] as FeedbackLetter[],
    upvotes: [] as UpvoteRecord[],
    connected: true,
  };
  function matches(haystacks: (string | undefined)[], q?: string) {
    const needle = q?.trim().toLowerCase();
    if (!needle) return true;
    return haystacks.some((text) => (text ?? "").toLowerCase().includes(needle));
  }
  function upvoteRow(record: UpvoteRecord): UpvoteListRow {
    const color = (record as UpvoteRecord & { botColor?: string }).botColor;
    return {
      id: record.id,
      messageId: record.messageId,
      conversationId: record.conversationId,
      botId: record.botId,
      botName: record.botName,
      ...(color ? { botColor: color } : {}),
      messageExcerpt: record.messageText.slice(0, 120),
      intent: record.intent,
      ...(record.note ? { note: record.note } : {}),
      status: record.status,
      ...(record.outcome
        ? {
            outcome: {
              kind: record.outcome.kind,
              summary: record.outcome.summary,
              ...(record.outcome.skillName ? { skillName: record.outcome.skillName } : {}),
              files: record.outcome.files,
            },
          }
        : {}),
      ...(record.failure ? { failure: record.failure } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(record.completedAt ? { completedAt: record.completedAt } : {}),
      ...(record.withdrawnAt ? { withdrawnAt: record.withdrawnAt } : {}),
    };
  }
  const defaultFeedbackPage = async (
    options: { botId?: string; q?: string; cursor?: string; limit?: number } = {},
  ) => {
    const filtered = state.tickets.filter(
      (ticket) =>
        (!options.botId || ticket.botId === options.botId) &&
        matches([ticket.botName, ticket.adminBotName, ticket.note, ...ticket.reasons], options.q),
    );
    const active = filtered
      .filter((ticket) => ticket.stage !== "closed")
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const closed = filtered
      .filter((ticket) => ticket.stage === "closed")
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const limit = options.limit ?? 20;
    const offset = options.cursor ? Number(options.cursor) : 0;
    const slice = closed.slice(offset, offset + limit);
    const nextOffset = offset + slice.length;
    return {
      items: [...active, ...slice].map((ticket) => ({
        ...ticket,
        changesCount: ticket.changes.length,
      })),
      counts: { total: filtered.length, active: active.length, closed: closed.length },
      ...(nextOffset < closed.length ? { nextCursor: String(nextOffset) } : {}),
    };
  };
  const defaultUpvotesPage = async (
    options: { q?: string; cursor?: string; limit?: number } = {},
  ) => {
    const filtered = state.upvotes
      .filter((record) => record.status !== "removed")
      .filter((record) =>
        matches(
          [
            record.botName,
            record.note,
            record.messageText,
            record.outcome?.summary,
            record.outcome?.skillName,
            record.failure,
          ],
          options.q,
        ),
      );
    const isActive = (record: UpvoteRecord) =>
      record.status === "pending" || record.status === "processing";
    const active = filtered.filter(isActive).sort((a, b) => b.updatedAt - a.updatedAt);
    const history = filtered
      .filter((record) => !isActive(record))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const limit = options.limit ?? 20;
    const offset = options.cursor ? Number(options.cursor) : 0;
    const slice = history.slice(offset, offset + limit);
    const nextOffset = offset + slice.length;
    return {
      items: [...active, ...slice].map(upvoteRow),
      counts: { total: filtered.length, active: active.length },
      ...(nextOffset < history.length ? { nextCursor: String(nextOffset) } : {}),
    };
  };
  return {
    state,
    defaultFeedbackPage,
    defaultUpvotesPage,
    localFeedbackTickets: vi.fn(async () => ({
      tickets: state.tickets,
      letters: state.letters,
    })),
    localFeedbackTicketsPage: vi.fn(defaultFeedbackPage),
    localFeedbackTicketDetail: vi.fn(async (id: string) => {
      const found = state.tickets.find((ticket) => ticket.id === id);
      if (!found) throw new Error("找不到这条反馈");
      return found;
    }),
    localFeedbackTicketAction: vi.fn(async () => ({})),
    localUpvotes: vi.fn(defaultUpvotesPage),
    localUpvoteDetail: vi.fn(async (id: string) => {
      const found = state.upvotes.find((record) => record.id === id);
      if (!found) throw new Error("找不到这条点赞记录");
      return found;
    }),
    localUpvoteAction: vi.fn(async () => ({})),
    localConnected: vi.fn(() => state.connected),
    useLocalInventoryUpdates: vi.fn(),
  };
});
vi.mock("../lib/local-workbench", () => ({
  localConnected: api.localConnected,
  localFeedbackTickets: api.localFeedbackTickets,
  localFeedbackTicketsPage: api.localFeedbackTicketsPage,
  localFeedbackTicketDetail: api.localFeedbackTicketDetail,
  localFeedbackTicketAction: api.localFeedbackTicketAction,
  localUpvotes: api.localUpvotes,
  localUpvoteDetail: api.localUpvoteDetail,
  localUpvoteAction: api.localUpvoteAction,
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
  api.state.upvotes = [];
  api.state.connected = true;
  api.localFeedbackTickets.mockClear();
  api.localFeedbackTickets.mockImplementation(async () => ({
    tickets: api.state.tickets,
    letters: api.state.letters,
  }));
  api.localFeedbackTicketsPage.mockReset();
  api.localFeedbackTicketsPage.mockImplementation(api.defaultFeedbackPage);
  api.localFeedbackTicketDetail.mockClear();
  api.localFeedbackTicketDetail.mockImplementation(async (id: string) => {
    const found = api.state.tickets.find((ticket) => ticket.id === id);
    if (!found) throw new Error("找不到这条反馈");
    return found;
  });
  api.localFeedbackTicketAction.mockReset();
  api.localFeedbackTicketAction.mockResolvedValue({});
  api.localUpvotes.mockReset();
  api.localUpvotes.mockImplementation(api.defaultUpvotesPage);
  api.localUpvoteDetail.mockClear();
  api.localUpvoteDetail.mockImplementation(async (id: string) => {
    const found = api.state.upvotes.find((record) => record.id === id);
    if (!found) throw new Error("找不到这条点赞记录");
    return found;
  });
  api.localUpvoteAction.mockReset();
  api.localUpvoteAction.mockResolvedValue({});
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

it("opens a ticket from the list, returns to the list, and opens another ticket", async () => {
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
  // The open ticket (Echo) is the capsule ticket, so it opens directly on its detail.
  await waitFor(() => container!.textContent?.includes("Echo 的回复被点踩") ?? false);
  expect(container!.textContent).toContain("等待 超级管理员 复核");
  expect(container!.querySelector("[data-testid='feedback-tab-feedback']")).toBeNull();

  // Back to the list: active first, settled below, with tabs and search restored.
  await act(async () =>
    container!.querySelector<HTMLButtonElement>("[data-testid='feedback-back']")!.click(),
  );
  await waitFor(() => container!.querySelector("[data-testid='feedback-active-row']") !== null);
  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']")!;
  expect(
    panel.querySelector("[data-testid='feedback-tab-feedback']")?.getAttribute("aria-selected"),
  ).toBe("true");
  expect(panel.querySelector("[data-testid='feedback-tab-upvotes']")).not.toBeNull();
  const activeRow = panel.querySelector("[data-testid='feedback-active-row']")!;
  expect(activeRow.textContent).toContain("Echo");
  expect(activeRow.textContent).toContain("回答模糊、不具体");
  expect(activeRow.textContent).toContain("等待复核结果");
  expect(panel.textContent).toContain("处理中");
  expect(panel.textContent).toContain("历史记录");
  const closedRow = panel.querySelector("[data-testid='feedback-row']")!;
  expect(closedRow.textContent).toContain("Crying");
  expect(closedRow.textContent).toContain("已解决");
  expect(closedRow.textContent).toContain("太慢");

  // Open the closed Crying ticket from its row.
  await act(async () => closedRow.dispatchEvent(new MouseEvent("click", { bubbles: true })));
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

it("leaves out a reason line when the user did not pick any reason", async () => {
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
  expect(container!.textContent).toContain("什么原因？");
  expect(container!.textContent).not.toContain("未选原因");
  expect(container!.textContent).not.toContain("未选具体原因");
  await act(async () =>
    container!.querySelector<HTMLButtonElement>("[data-testid='feedback-back']")!.click(),
  );
  await waitFor(
    () =>
      container!.querySelector("[data-testid='feedback-history-entry']") !== null ||
      container!.querySelector("[data-testid='feedback-row']") !== null,
  );
  const panel = container!.querySelector("[data-testid='feedback-ticket-panel']")!;
  expect(panel.textContent).not.toContain("未选");
  const rows = [
    ...panel.querySelectorAll("[data-testid='feedback-row'], [data-testid='feedback-active-row']"),
  ];
  expect(rows.length).toBe(2);
  for (const row of rows) {
    expect(row.textContent).toContain("什么原因？");
    expect(row.textContent).not.toContain("未选");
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
  await waitFor(() => document.body.querySelector("[data-testid='feedback-row']") !== null);
  const panel = document.body.querySelector("[data-testid='feedback-ticket-panel']") as HTMLElement;
  expect(panel).not.toBeNull();
  expect(panel.textContent).toContain("全部 Bot · 共 2 条");
  expect(panel.textContent).toContain("历史记录");
  const rows = [...panel.querySelectorAll("[data-testid='feedback-row']")];
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toContain("Crying");
  expect(rows[0]!.textContent).toContain("已解决");
  expect(rows[0]!.textContent).toContain("太慢");
  expect(rows[1]!.textContent).toContain("林知");
  expect(rows[1]!.textContent).toContain("无法根本修复");
  expect(rows[1]!.textContent).toContain("太慢");
  // Clicking a row opens its detail, and back returns to the list.
  await act(async () => rows[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await waitFor(() => panel.textContent?.includes("Crying 的回复被点踩") ?? false);
  expect(panel.textContent).toContain("搞定了");
  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='feedback-back']")!.click(),
  );
  await waitFor(() => panel.querySelector("[data-testid='feedback-row']") !== null);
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
  api.localFeedbackTicketsPage.mockImplementationOnce(() => new Promise(() => undefined));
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
  await waitFor(() => document.body.querySelector("[data-testid='feedback-active-row']") !== null);
  const panel = document.body.querySelector("[data-testid='feedback-ticket-panel']") as HTMLElement;
  await act(async () =>
    panel
      .querySelector<HTMLButtonElement>("[data-testid='feedback-active-row']")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await waitFor(() => panel.querySelector("[data-testid='bot-avatar']") !== null);
  const avatar = panel.querySelector("[data-testid='bot-avatar']");
  expect(avatar).not.toBeNull();
  expect(avatar?.getAttribute("data-color")).toBe("#F97316");
  expect(avatar?.getAttribute("data-identity")).toBe("b1");
});

function upvote(overrides: Partial<UpvoteRecord> = {}): UpvoteRecord {
  return {
    id: "uv_1",
    messageId: "m1",
    conversationId: "c1",
    botId: "b1",
    botName: "Crying",
    messageText: "先给结论再解释，这个回答很对你胃口。",
    intent: "method",
    status: "pending",
    changes: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function openHistoryPanel() {
  const { FeedbackHistoryEntry } = await import("./feedback-tickets");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<FeedbackHistoryEntry variant="rail" />));
  await waitFor(() => container!.querySelector("[data-testid='feedback-history-entry']") !== null);
  await act(async () =>
    container!
      .querySelector<HTMLButtonElement>("[data-testid='feedback-history-entry']")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await waitFor(
    () => document.body.querySelector("[data-testid='feedback-ticket-panel']") !== null,
  );
  return document.body.querySelector("[data-testid='feedback-ticket-panel']") as HTMLElement;
}

it("lists active tickets first, folds more than three behind a toggle, and groups history by day", async () => {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const today = day.getTime() + 1000;
  const yesterday = day.getTime() - 60_000;
  const earlier = day.getTime() - 3 * 86_400_000;
  api.state.tickets = [
    ...Array.from({ length: 4 }, (_, index) =>
      ticket({
        id: `open_${index}`,
        messageId: `m_open_${index}`,
        botName: `Bot${index}`,
        stage: "discussion",
        round: 1,
        updatedAt: today + index,
      }),
    ),
    ticket({
      id: "closed_today",
      botName: "TodayBot",
      stage: "closed",
      outcome: "resolved",
      awaiting: undefined,
      delivery: { text: "ok", updatedAt: today },
      updatedAt: today,
      closedAt: today,
    }),
    ticket({
      id: "closed_yesterday",
      botName: "YesterdayBot",
      stage: "closed",
      outcome: "not_root_fixable",
      awaiting: undefined,
      updatedAt: yesterday,
      closedAt: yesterday,
    }),
    ticket({
      id: "closed_earlier",
      botName: "EarlierBot",
      stage: "closed",
      outcome: "withdrawn",
      awaiting: undefined,
      updatedAt: earlier,
      closedAt: earlier,
    }),
  ];
  const panel = await openHistoryPanel();
  await waitFor(() => panel.querySelectorAll("[data-testid='feedback-active-row']").length > 0);
  expect(panel.querySelectorAll("[data-testid='feedback-active-row']")).toHaveLength(3);
  expect(panel.textContent).toContain("查看全部 4 条处理中");
  const findButton = (label: string) =>
    [...panel.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    )!;
  await act(async () => findButton("查看全部 4 条处理中").click());
  expect(panel.querySelectorAll("[data-testid='feedback-active-row']")).toHaveLength(4);
  expect(panel.textContent).toContain("收起处理中");
  await act(async () => findButton("收起处理中").click());
  expect(panel.querySelectorAll("[data-testid='feedback-active-row']")).toHaveLength(3);

  expect(panel.textContent).toContain("今天");
  expect(panel.textContent).toContain("昨天");
  expect(panel.textContent).toContain("更早");
  expect(panel.textContent).toContain("历史记录");
  expect(panel.textContent).toContain("共 3 条");
  const rows = [...panel.querySelectorAll("[data-testid='feedback-row']")];
  expect(rows).toHaveLength(3);
  expect(rows[0]!.textContent).toContain("TodayBot");
  expect(rows[0]!.textContent).toContain("已解决");
  expect(rows[1]!.textContent).toContain("YesterdayBot");
  expect(rows[1]!.textContent).toContain("无法根本修复");
  expect(rows[2]!.textContent).toContain("EarlierBot");
  expect(rows[2]!.textContent).toContain("已撤回");
  // Counts come from the server page, not just the rows on screen.
  expect(panel.textContent).toContain("全部 Bot · 共 7 条");
});

it("loads the next page when asking for more history", async () => {
  api.state.tickets = Array.from({ length: 25 }, (_, index) =>
    ticket({
      id: `closed_${index}`,
      messageId: `m_${index}`,
      botName: `Bot${index}`,
      stage: "closed",
      outcome: "resolved",
      awaiting: undefined,
      delivery: { text: "ok", updatedAt: NOW - index },
      updatedAt: NOW - index,
      closedAt: NOW - index,
    }),
  );
  const panel = await openHistoryPanel();
  await waitFor(() => panel.querySelectorAll("[data-testid='feedback-row']").length === 20);
  const loadMore = panel.querySelector<HTMLButtonElement>("[data-testid='feedback-load-more']")!;
  expect(loadMore).not.toBeNull();
  expect(loadMore.textContent).toContain("加载更多（还有 5 条）");
  await act(async () => loadMore.click());
  await waitFor(() => panel.querySelectorAll("[data-testid='feedback-row']").length === 25);
  expect(panel.querySelector("[data-testid='feedback-load-more']")).toBeNull();
  expect(
    api.localFeedbackTicketsPage.mock.calls.some(
      ([options]) => options?.cursor === "20" && options?.limit === 20,
    ),
  ).toBe(true);
});

it("searches on the server, clears the search when switching tabs, and keeps the list on return", async () => {
  api.state.tickets = [
    ticket({ id: "ft_a", botName: "Echo", stage: "discussion", updatedAt: NOW }),
    ticket({ id: "ft_b", botName: "Crying", stage: "discussion", updatedAt: NOW - 1000 }),
  ];
  api.state.upvotes = [
    upvote({ id: "uv_1", botName: "Echo", status: "pending", intent: "method" }),
    upvote({ id: "uv_2", botName: "Crying", status: "done", intent: "praise" }),
  ];
  const panel = await openHistoryPanel();
  await waitFor(() => panel.querySelector("[data-testid='feedback-search']") !== null);
  const input = panel.querySelector<HTMLInputElement>("[data-testid='feedback-search']")!;
  expect(input.getAttribute("aria-label")).toBe("搜索反馈记录");

  await act(async () => setInput(input, "Echo"));
  await waitFor(() =>
    api.localFeedbackTicketsPage.mock.calls.some(([options]) => options?.q === "Echo"),
  );
  await waitFor(() => panel.querySelectorAll("[data-testid='feedback-active-row']").length === 1);
  expect(panel.querySelector("[data-testid='feedback-active-row']")!.textContent).toContain("Echo");

  // Open a record and return: the search text and loaded rows survive.
  const body = panel.querySelector<HTMLElement>("[data-testid='feedback-panel-body']")!;
  body.scrollTop = 120;
  await act(async () =>
    panel
      .querySelector<HTMLButtonElement>("[data-testid='feedback-active-row']")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await waitFor(() => panel.textContent?.includes("Echo 的回复被点踩") ?? false);
  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='feedback-back']")!.click(),
  );
  await waitFor(() => panel.querySelector("[data-testid='feedback-active-row']") !== null);
  expect(panel.querySelector<HTMLInputElement>("[data-testid='feedback-search']")!.value).toBe(
    "Echo",
  );
  expect(panel.querySelector("[data-testid='feedback-panel-body']")!.scrollTop).toBe(120);

  // Switching to the up-votes tab clears the search and queries the up-vote list.
  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='feedback-tab-upvotes']")!.click(),
  );
  await waitFor(
    () =>
      panel.querySelector("[data-testid='feedback-tab-upvotes']")?.getAttribute("aria-selected") ===
      "true",
  );
  await waitFor(() => api.localUpvotes.mock.calls.some(([options]) => options?.q === undefined));
  const cleared = panel.querySelector<HTMLInputElement>("[data-testid='feedback-search']")!;
  expect(cleared.value).toBe("");
  expect(cleared.getAttribute("aria-label")).toBe("搜索赞过的记录");
  await waitFor(() => panel.querySelectorAll("[data-testid='upvote-row']").length === 1);
  const remaining = panel.querySelector("[data-testid='upvote-row']")!;
  expect(remaining.textContent).toContain("Crying");
  expect(remaining.textContent).toContain("纯赞赏");
  expect(remaining.textContent).toContain("已记录");
});

it("shows the up-vote tab's active rows and each finished state's badge and detail", async () => {
  api.state.upvotes = [
    upvote({ id: "uv_pending", status: "pending", intent: "method" }),
    upvote({
      id: "uv_skill",
      status: "done",
      intent: "method",
      note: "以后先给结论",
      outcome: {
        kind: "skill",
        summary: "先给结论再展开",
        skillName: "结论先行",
        files: ["skills/conclusion/SKILL.md"],
        snapshotIds: ["ch_1"],
      },
      changes: [
        {
          id: "ch_1",
          path: "skills/conclusion/SKILL.md",
          before: "old",
          after: "new",
          changedAt: NOW,
        },
      ],
    }),
    upvote({
      id: "uv_memory",
      status: "done",
      intent: "preference",
      outcome: { kind: "memory", summary: "喜欢先给结论", files: [], snapshotIds: [] },
    }),
    upvote({ id: "uv_praise", status: "done", intent: "praise", messageText: "被你夸的回复" }),
    upvote({ id: "uv_failed", status: "failed", intent: "method", failure: "模型超时" }),
  ];
  const panel = await openHistoryPanel();
  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='feedback-tab-upvotes']")!.click(),
  );
  await waitFor(() => panel.querySelectorAll("[data-testid='upvote-row']").length === 4);
  const active = panel.querySelector("[data-testid='upvote-active-row']")!;
  expect(active.textContent).toContain("Crying");
  expect(active.textContent).toContain("存成技能 · 整理成技能");
  expect(active.textContent).toContain("正在整理…");
  const rows = [...panel.querySelectorAll("[data-testid='upvote-row']")];
  const byText = (needle: string) => rows.find((row) => row.textContent?.includes(needle))!;
  expect(byText("已记成技能").textContent).toContain("结论先行 · 先给结论再展开");
  expect(byText("已写入记忆").textContent).toContain("喜欢先给结论");
  expect(byText("已记录").textContent).toContain("没有改动任何文件");
  expect(byText("未能整理").textContent).toContain("模型超时");
  expect(panel.textContent).toContain("全部 Bot · 共 5 条");

  // Open the skill record: quote, note, outcome and the confirmed withdraw.
  await act(async () =>
    byText("已记成技能").dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await waitFor(
    () => panel.textContent?.includes("已记成技能") && panel.textContent.includes("被你点赞"),
  );
  expect(panel.textContent).toContain("先给结论再解释，这个回答很对你胃口。");
  expect(panel.textContent).toContain("你补充的话");
  expect(panel.textContent).toContain("以后先给结论");
  expect(panel.textContent).toContain("技能名：");
  expect(panel.textContent).toContain("结论先行");
  expect(panel.textContent).toContain("以后：遇到类似的事会照着这样做。");

  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='upvote-withdraw']")!.click(),
  );
  const confirm = panel.querySelector("[data-testid='upvote-withdraw-confirm']")!;
  expect(confirm).not.toBeNull();
  expect(panel.textContent).toContain(
    "撤销后，这条技能 / 偏好将不再生效，相关文件会恢复到记录前的内容。",
  );
  expect(panel.textContent).toContain("其中包含对已有文件的改动，恢复范围以最近一次留档为准。");
  api.state.upvotes = api.state.upvotes.map((record) =>
    record.id === "uv_skill"
      ? { ...record, status: "withdrawn" as const, withdrawnAt: Date.now() }
      : record,
  );
  const withdrawnRecord = api.state.upvotes.find((record) => record.id === "uv_skill")!;
  api.localUpvoteAction.mockResolvedValueOnce({ record: withdrawnRecord });
  await act(async () => confirm.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await waitFor(() => toast.success.mock.calls.length > 0);
  expect(api.localUpvoteAction).toHaveBeenCalledWith("uv_skill", "withdraw");
  expect(toast.success).toHaveBeenCalledWith("已撤销：这条记录不再生效");
  await waitFor(
    () =>
      panel.textContent?.includes("这条技能 / 偏好不再生效，相关文件已恢复到记录前的内容。") ??
      false,
  );
  expect(panel.textContent).toContain("当时的记录：先给结论再展开");
  expect(panel.textContent).toContain("已撤销，这条技能 / 偏好不再生效。");
});

it("removes a plain praise record after confirming and returns to the list", async () => {
  api.state.upvotes = [
    upvote({ id: "uv_praise", status: "done", intent: "praise", messageText: "夸一下" }),
    upvote({
      id: "uv_other",
      status: "done",
      intent: "method",
      outcome: { kind: "skill", summary: "x", skillName: "x", files: [], snapshotIds: [] },
    }),
  ];
  const panel = await openHistoryPanel();
  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='feedback-tab-upvotes']")!.click(),
  );
  await waitFor(() => panel.querySelectorAll("[data-testid='upvote-row']").length === 2);
  const praiseRow = [...panel.querySelectorAll("[data-testid='upvote-row']")].find((row) =>
    row.textContent?.includes("纯赞赏"),
  )!;
  await act(async () => praiseRow.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await waitFor(() => panel.textContent?.includes("纯赞赏 · 已记录") ?? false);
  expect(panel.textContent).toContain(
    "它知道了，没有改动任何文件。复盘时会把这类被夸的回答当作参考。",
  );
  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='upvote-remove']")!.click(),
  );
  const confirm = panel.querySelector("[data-testid='upvote-remove-confirm']")!;
  expect(panel.textContent).toContain("移除这条记录后，就不会再出现在「赞过的」列表里。");
  api.state.upvotes = api.state.upvotes.filter((record) => record.id !== "uv_praise");
  api.localUpvoteAction.mockResolvedValueOnce({
    record: upvote({ id: "uv_praise", status: "removed", intent: "praise" }),
    removed: true,
  });
  await act(async () => confirm.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await waitFor(() => toast.success.mock.calls.length > 0);
  expect(api.localUpvoteAction).toHaveBeenCalledWith("uv_praise", "withdraw");
  expect(toast.success).toHaveBeenCalledWith("已移除这条记录");
  await waitFor(() => panel.querySelectorAll("[data-testid='upvote-row']").length === 1);
  expect(panel.textContent).not.toContain("纯赞赏");
});

it("explains a failed tidy-up and retries it from the detail", async () => {
  api.state.upvotes = [
    upvote({ id: "uv_fail", status: "failed", intent: "method", failure: "模型超时" }),
  ];
  const panel = await openHistoryPanel();
  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='feedback-tab-upvotes']")!.click(),
  );
  await waitFor(() => panel.querySelector("[data-testid='upvote-row']") !== null);
  await act(async () =>
    panel
      .querySelector<HTMLButtonElement>("[data-testid='upvote-row']")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  await waitFor(() => panel.querySelector("[data-testid='upvote-retry']") !== null);
  expect(panel.textContent).toContain("未能整理");
  expect(panel.textContent).toContain("模型超时");
  expect(panel.textContent).toContain("可以点「重试」再试一次，或之后重新点赞。");
  api.state.upvotes = api.state.upvotes.map((record) =>
    record.id === "uv_fail" ? { ...record, status: "processing" as const } : record,
  );
  api.localUpvoteAction.mockResolvedValueOnce({ record: api.state.upvotes[0] });
  await act(async () =>
    panel.querySelector<HTMLButtonElement>("[data-testid='upvote-retry']")!.click(),
  );
  await waitFor(() => api.localUpvoteAction.mock.calls.length > 0);
  expect(api.localUpvoteAction).toHaveBeenCalledWith("uv_fail", "retry");
  await waitFor(() => panel.textContent?.includes("正在整理…") ?? false);
  expect(panel.textContent).toContain("正在把这次的做法整理成技能（或合并进已有技能）。");
  expect(panel.textContent).toContain(
    "正在后台悄悄整理，不用等在这里；完成后会有提示，也在这里更新。",
  );
});

it("announces a finished tidy-up once and never replays old history on first look", async () => {
  api.state.upvotes = [upvote({ id: "uv_a", status: "pending", intent: "method" })];
  const mod = await import("./feedback-tickets");
  await act(async () => mod.checkUpvoteCompletions());
  expect(toast).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();

  api.state.upvotes = [
    upvote({
      id: "uv_a",
      status: "done",
      intent: "method",
      outcome: {
        kind: "skill",
        summary: "整理好了",
        skillName: "结论先行",
        files: [],
        snapshotIds: [],
      },
    }),
  ];
  await act(async () => mod.checkUpvoteCompletions());
  expect(toast.success).toHaveBeenCalledWith("已记成技能：结论先行");
  await act(async () => mod.checkUpvoteCompletions());
  expect(toast.success).toHaveBeenCalledTimes(1);

  api.state.upvotes = [
    ...api.state.upvotes,
    upvote({ id: "uv_b", status: "failed", intent: "preference", failure: "x" }),
  ];
  await act(async () => mod.checkUpvoteCompletions());
  expect(toast).toHaveBeenCalledWith("这次没整理成功，可以到「反馈记录」里重试");

  api.state.upvotes = [
    ...api.state.upvotes,
    upvote({
      id: "uv_c",
      status: "done",
      intent: "preference",
      outcome: { kind: "memory", summary: "喜欢先给结论", files: [], snapshotIds: [] },
    }),
  ];
  await act(async () => mod.checkUpvoteCompletions());
  expect(toast.success).toHaveBeenCalledWith("记下了，以后会这样对你");

  // Plain praise stays quiet: it never starts a background job.
  api.state.upvotes = [
    ...api.state.upvotes,
    upvote({ id: "uv_d", status: "done", intent: "praise" }),
  ];
  await act(async () => mod.checkUpvoteCompletions());
  expect(toast.success).toHaveBeenCalledTimes(2);
});

it("caps the in-progress badge at 9+", async () => {
  api.state.tickets = Array.from({ length: 12 }, (_, index) =>
    ticket({ id: `open_${index}`, messageId: `m_${index}`, stage: "discussion" }),
  );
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
        ?.includes("12 条处理中") ?? false,
  );
  const entry = container!.querySelector<HTMLButtonElement>(
    "[data-testid='feedback-history-entry']",
  )!;
  expect(entry.textContent).toContain("9+");
});
