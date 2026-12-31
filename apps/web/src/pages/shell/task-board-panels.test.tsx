// @vitest-environment jsdom

import type { Bot, RoutineOverviewEntry, RunActivityRow } from "@livingbot/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  activeRuns: [] as RunActivityRow[],
  recentRuns: [] as RunActivityRow[],
  routines: [] as RoutineOverviewEntry[],
  navigate: vi.fn(),
}));

vi.mock("../../lib/query", () => ({
  useSpaceQueries: () => ({
    runs: {
      list: {
        key: () => ["runs"],
        queryOptions: (options: { input: { filter: string } }) => ({
          queryKey: ["runs", options.input.filter],
          queryFn: async () => ({
            runs: options.input.filter === "active" ? mocks.activeRuns : mocks.recentRuns,
          }),
        }),
      },
    },
  }),
}));
vi.mock("../../lib/local-tasks", () => ({
  localTaskBoard: async () => ({
    overview: async () => ({ routines: mocks.routines }),
    setRoutineEnabled: vi.fn(),
    setIdleReviewEnabled: vi.fn(),
    runRoutineNow: vi.fn(async () => ({ deferred: false, started: true })),
    runIdleReviewNow: vi.fn(async () => ({ result: "started" })),
    retryRun: vi.fn(),
  }),
}));
vi.mock("../../lib/local-workbench", () => ({
  localConnected: () => true,
  useLocalJournalRefresh: () => undefined,
}));
vi.mock("../../lib/run-error", () => ({
  translateRunError: (message: string) => message,
}));
vi.mock("../../components/peer-letters", () => ({
  usePeerLetters: () => [],
  peerTypeLabel: () => "",
  PeerStatusBadge: () => null,
  PeerThreadDialog: () => null,
}));
vi.mock("@livingbot/ui-web", () => ({
  cn: (...parts: unknown[]) => parts.filter(Boolean).join(" "),
  BotAvatar: ({ identity }: { identity: string }) => (
    <span data-testid="bot-avatar" data-identity={identity} />
  ),
  Switch: ({ checked, "aria-label": label }: { checked: boolean; "aria-label"?: string }) => (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} />
  ),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "zh-CN" },
    t: (parts: TemplateStringsArray) => parts.join(""),
  }),
}));
vi.mock("react-router-dom", () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock("./task-board-todos", () => ({
  TaskTodosPanel: () => null,
}));

import { TaskBoard } from "./task-board";

const captain = {
  id: "bot-captain",
  name: "Captain | 飞书经理",
  color: "#28517f",
} as unknown as Bot;
const admin = { id: "bot-admin", name: "超级管理员", color: "#c88426" } as unknown as Bot;

const now = Date.now();

function routine(
  id: string,
  botId: string,
  botName: string,
  name: string,
  extra: Partial<RoutineOverviewEntry> = {},
): RoutineOverviewEntry {
  return {
    id,
    kind: "routine",
    botId,
    botName,
    name,
    source: "user",
    builtinKind: null,
    enabled: true,
    running: false,
    toggleable: true,
    schedule: { kind: "every", everyMs: 3_600_000 },
    nextRunAt: now + 3_600_000,
    lastRunAt: now - 3_600_000,
    last: {
      outcome: "completed",
      at: now - 3_600_000,
      startedAt: now - 3_600_000,
      completedAt: now - 3_570_000,
      error: null,
      summary: "一切正常",
      usage: null,
    },
    disabledReason: null,
    ...extra,
  };
}

function run(id: string, extra: Partial<RunActivityRow> = {}): RunActivityRow {
  return {
    runId: id,
    botId: "bot-captain",
    botName: captain.name,
    groupId: null,
    groupName: null,
    threadId: `thread-${id}`,
    status: "completed",
    trigger: "user",
    notificationsEnabled: true,
    promptSnippet: `任务 ${id}`,
    agentMessage: null,
    updatedAt: new Date(now - 60_000).toISOString(),
    startedAt: new Date(now - 120_000).toISOString(),
    completedAt: new Date(now - 60_000).toISOString(),
    summary: "完成了",
    error: null,
    origin: "manual",
    routineName: null,
    artifacts: [],
    usage: null,
    retryable: false,
    ...extra,
  };
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function click(element: Element | null) {
  if (!element) throw new Error("element not found");
  await act(async () => {
    (element as HTMLElement).click();
  });
  await flush();
}

function buttonByText(root: ParentNode, text: string): HTMLElement | null {
  return (
    [...root.querySelectorAll<HTMLElement>("button")].find((button) =>
      button.textContent?.includes(text),
    ) ?? null
  );
}

beforeEach(() => {
  mocks.activeRuns = [];
  mocks.recentRuns = [];
  mocks.routines = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <TaskBoard bots={[captain, admin]} />
      </QueryClientProvider>,
    ),
  );
  await flush();
}

it("lists routines on the timeline with bot chips, search and always-visible actions", async () => {
  mocks.routines = [
    routine("r1", captain.id, captain.name, "日报汇总", {
      source: "system",
      running: true,
    }),
    routine("r2", admin.id, admin.name, "晨间复盘", {
      last: {
        outcome: "failed",
        at: now - 3_600_000,
        startedAt: now - 3_600_000,
        completedAt: now - 3_570_000,
        error: "model timeout",
        summary: null,
        usage: null,
      },
    }),
    routine("r3", admin.id, admin.name, "每日论文推送", {
      enabled: false,
      nextRunAt: null,
    }),
  ];
  await mount();

  await click(buttonByText(container, "定时任务"));

  const rows = container.querySelectorAll('[data-testid="task-board-routine"]');
  expect(rows.length).toBe(3);
  expect(container.textContent).toContain("共 3 个定时任务");
  expect(container.textContent).toContain("启用 2");
  expect(container.textContent).toContain("停用 1");
  expect(container.textContent).toContain("系统");
  expect(container.textContent).toContain("运行中");
  expect(container.textContent).toContain("上次失败");
  expect(container.textContent).toContain("晨间复盘");
  expect(buttonByText(container, "Captain | 飞书经理")).toBeTruthy();
  // Every row keeps its action button and switch visible.
  expect(container.querySelectorAll("button.lb-tb-mini").length).toBe(3);
  expect(container.querySelectorAll('[role="switch"]').length).toBe(3);

  // Filtering by bot narrows the timeline and explains the filter in the status line.
  await click(buttonByText(container, "超级管理员"));
  expect(container.querySelectorAll('[data-testid="task-board-routine"]').length).toBe(2);
  expect(container.textContent).toContain("只看「超级管理员」的 2 个");
  await click(buttonByText(container, "看全部"));
  expect(container.querySelectorAll('[data-testid="task-board-routine"]').length).toBe(3);

  // Searching filters by name and can be cleared from the status line.
  const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索定时任务或 Bot"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "论文");
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
  expect(container.querySelectorAll('[data-testid="task-board-routine"]').length).toBe(1);
  expect(container.textContent).toContain("找到 1 个匹配「论文」");
});

it("shows the run log with live cards, flat history rows and expandable details", async () => {
  mocks.activeRuns = [
    run("live-1", { status: "running", promptSnippet: "整理 Q1 预算表", completedAt: null }),
    run("wait-1", { status: "waiting_input", promptSnippet: "等你确认名单", completedAt: null }),
  ];
  mocks.recentRuns = [
    run("done-1", { status: "completed", promptSnippet: "飞书消息周报草稿" }),
    run("fail-1", {
      status: "failed",
      promptSnippet: "晨间复盘",
      error: "model timeout",
      retryable: true,
      origin: "routine",
      routineName: "晨间复盘",
    }),
  ];
  await mount();

  await click(buttonByText(container, "运行记录"));

  expect(container.textContent).toContain("共 4 条运行");
  expect(container.textContent).toContain("1 个正在进行");
  expect(container.textContent).toContain("1 个待你处理");
  expect(container.textContent).toContain("1 个失败");
  expect(container.querySelectorAll('[data-testid="task-board-live-run"]').length).toBe(2);
  expect(container.querySelectorAll('[data-testid="task-board-run"]').length).toBe(2);
  expect(container.textContent).toContain("去回复");

  // "只看失败" narrows history to the failed run.
  await click(buttonByText(container, "只看失败"));
  expect(container.querySelectorAll('[data-testid="task-board-run"]').length).toBe(1);
  expect(container.querySelectorAll('[data-testid="task-board-live-run"]').length).toBe(0);
  expect(container.textContent).toContain("只看失败 1 条");
  await click(buttonByText(container, "看全部"));
  expect(container.querySelectorAll('[data-testid="task-board-run"]').length).toBe(2);

  // Expanding a failed run reveals its detail and retry action.
  const failedRow = container.querySelector<HTMLElement>(
    '[data-testid="task-board-run"][data-status="failed"]',
  );
  await click(failedRow?.querySelector("button.lb-tb-run-main") ?? null);
  expect(failedRow?.textContent).toContain("失败原因");
  expect(failedRow?.textContent).toContain("重试");
  expect(failedRow?.textContent).toContain("打开会话");
});
