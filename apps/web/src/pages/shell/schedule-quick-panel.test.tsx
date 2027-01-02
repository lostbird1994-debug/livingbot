// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Routine, RoutineOverviewEntry } from "@livingbot/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => ({
  routines: {
    list: vi.fn(),
    history: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  },
}));

const boardMock = vi.hoisted(() => ({
  overview: vi.fn(),
  setRoutineEnabled: vi.fn(),
  setIdleReviewEnabled: vi.fn(),
  runRoutineNow: vi.fn(),
  runIdleReviewNow: vi.fn(),
  createRoutine: vi.fn(),
}));

vi.mock("../../lib/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: () => rpcMock,
  createSpaceRpc: () => rpcMock,
  selectedSpaceId: () => null,
}));
vi.mock("../../lib/space-rpc", () => ({
  useSpaceRpc: () => rpcMock,
  useBoundSpaceId: () => null,
}));
vi.mock("../../lib/query", () => ({
  useSpaceQueries: () => ({
    routines: {
      list: {
        key: () => ["routines", "list"],
        queryOptions: (options: { input: { botId: string } }) => ({
          queryKey: ["routines", "list", options.input],
          queryFn: () => rpcMock.routines.list(options.input),
        }),
      },
      history: {
        queryOptions: (options: { input: { routineId: string; limit?: number } }) => ({
          queryKey: ["routines", "history", options.input],
          queryFn: () => rpcMock.routines.history(options.input),
        }),
      },
    },
  }),
}));
vi.mock("../../lib/local-tasks", () => ({
  localTaskBoard: async () => boardMock,
}));
vi.mock("../../lib/local-workbench", () => ({
  useLocalJournalRefresh: () => undefined,
  localBotEventMatches: () => true,
}));
vi.mock("../../components/composer/DictationInput", () => ({
  useClickDictation: () => ({
    recording: null,
    transcribing: false,
    toggle: () => undefined,
    notice: null,
  }),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { ScheduleQuickPanel } from "./schedule-quick-panel";

const bot = { id: "bot-1", name: "Echo", color: "#28517f" };
const now = Date.now();

function entry(
  id: string,
  name: string,
  extra: Partial<RoutineOverviewEntry> = {},
): RoutineOverviewEntry {
  return {
    id,
    kind: "routine",
    botId: "bot-1",
    botName: "Echo",
    name,
    source: "user",
    builtinKind: null,
    enabled: true,
    running: false,
    toggleable: true,
    schedule: { kind: "cron", expr: "0 9 * * *", tz: "UTC" },
    nextRunAt: now + 3_600_000,
    lastRunAt: null,
    last: null,
    disabledReason: null,
    ...extra,
  };
}

function routine(id: string, name: string, extra: Partial<Routine> = {}): Routine {
  return {
    id,
    botId: "bot-1",
    name,
    prompt: `要做的事：${name}`,
    crons: ["0 9 * * *"],
    timezone: "UTC",
    active: true,
    notify: true,
    requireOutput: false,
    webhookEnabled: false,
    githubEnabled: false,
    messageProvider: null,
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    watch: null,
    watchState: null,
    lastRunAt: null,
    nextRunAt: null,
    createdAt: "",
    ...extra,
  };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function click(element: Element) {
  await act(async () => {
    (element as HTMLElement).click();
  });
}

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function mount(initialOpen = false) {
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Harness() {
    const [open, setOpen] = useState(initialOpen);
    return <ScheduleQuickPanel bot={bot} open={open} onOpenChange={setOpen} />;
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    ),
  );
  await flush();
  return {
    container,
    root,
    client,
    trigger: () => container.querySelector<HTMLButtonElement>("button.lb-sched-trigger")!,
    popover: () => container.querySelector<HTMLElement>(".lb-sched")!,
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
      client.clear();
    },
  };
}

beforeEach(() => {
  i18n.activate("zh-CN");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  document.documentElement.dataset.motion = "off";
  boardMock.overview.mockResolvedValue({
    routines: [],
    kind: "human-messages",
    count: 1,
    action: "ask",
  });
  boardMock.setRoutineEnabled.mockResolvedValue({ id: "r1", enabled: false });
  boardMock.setIdleReviewEnabled.mockResolvedValue({ enabled: false });
  boardMock.runRoutineNow.mockResolvedValue({ started: true, deferred: false });
  boardMock.runIdleReviewNow.mockResolvedValue({ result: "triggered" });
  boardMock.createRoutine.mockResolvedValue({ id: "created-1" });
  rpcMock.routines.list.mockResolvedValue([]);
  rpcMock.routines.history.mockResolvedValue({ runs: [], nextCursor: null });
  rpcMock.routines.create.mockResolvedValue(routine("created-2", "新任务"));
  rpcMock.routines.update.mockResolvedValue(routine("r1", "改名"));
  rpcMock.routines.remove.mockResolvedValue({ ok: true });
});

afterEach(() => {
  delete document.documentElement.dataset.motion;
  rpcMock.routines.list.mockReset();
  rpcMock.routines.history.mockReset();
  rpcMock.routines.create.mockReset();
  rpcMock.routines.update.mockReset();
  rpcMock.routines.remove.mockReset();
  boardMock.overview.mockReset();
  boardMock.setRoutineEnabled.mockReset();
  boardMock.setIdleReviewEnabled.mockReset();
  boardMock.runRoutineNow.mockReset();
  boardMock.runIdleReviewNow.mockReset();
  boardMock.createRoutine.mockReset();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("opens into a timeline grouped by next run and focuses the add field", async () => {
  boardMock.overview.mockResolvedValue({
    routines: [
      entry("r1", "写周报"),
      entry("r2", "交房租", {
        nextRunAt: now + 2 * 86_400_000,
        schedule: { kind: "cron", expr: "0 9 * * 1", tz: "UTC" },
      }),
      entry("r3", "每日复盘", {
        nextRunAt: null,
        source: "system",
        schedule: { kind: "idle", idleThresholdMinutes: 10, minGapHours: 4 },
      }),
    ],
    kind: "human-messages",
    count: 1,
    action: "ask",
  });
  rpcMock.routines.list.mockResolvedValue([routine("r1", "写周报")]);
  const view = await mount();
  try {
    expect(view.trigger().getAttribute("aria-label")).toBe("定时事项");
    expect(view.popover().classList.contains("open")).toBe(false);

    await click(view.trigger());
    await flush();
    expect(view.popover().classList.contains("open")).toBe(true);
    expect(document.activeElement).toBe(
      view.container.querySelector('input[aria-label="新建定时事项"]'),
    );
    const titles = [...view.container.querySelectorAll(".tl-group-title")].map(
      (node) => node.textContent,
    );
    expect(titles[0]).toBe("今天");
    expect(titles).toContain("无固定时间");
    expect(view.container.querySelectorAll(".tl-item")).toHaveLength(3);
    expect(view.container.textContent).toContain("系统内置");
    expect(view.container.querySelector(".lb-sched-count")?.textContent).toBe("3 个启用");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(view.popover().classList.contains("open")).toBe(false);
    expect(document.activeElement).toBe(view.trigger());

    await click(view.trigger());
    await act(async () => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(view.popover().classList.contains("open")).toBe(false);
  } finally {
    await view.unmount();
  }
});

it("creates a repeating routine through the typed API after picking a cadence", async () => {
  const created = entry("created-2", "每天整理邮件");
  boardMock.overview
    .mockResolvedValueOnce({ routines: [], kind: "human-messages", count: 1, action: "ask" })
    .mockResolvedValue({ routines: [created], kind: "human-messages", count: 1, action: "ask" });
  rpcMock.routines.list.mockResolvedValue([routine("created-2", "每天整理邮件")]);
  const view = await mount(true);
  try {
    const input = view.container.querySelector<HTMLInputElement>(
      'input[aria-label="新建定时事项"]',
    )!;
    await typeInto(input, "每天整理邮件");
    const daily = [
      ...view.container.querySelectorAll<HTMLButtonElement>(".picker-modes button"),
    ].find((button) => button.textContent === "每天")!;
    await click(daily);
    const background = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(background).not.toBeNull();
    await click(background!);
    const time = view.container.querySelector<HTMLInputElement>('.picker-ctx input[type="time"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        time,
        "08:15",
      );
      time.dispatchEvent(new Event("input", { bubbles: true }));
      time.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(view.container.querySelector(".chip-go")!);
    await flush();
    expect(boardMock.createRoutine).toHaveBeenCalledWith(
      expect.objectContaining({ botId: "bot-1", name: "每天整理邮件", message: "每天整理邮件",
        schedule: { kind: "cron", expr: "15 8 * * *", tz: "Asia/Shanghai" }, runInBackground: true }),
    );
    expect(input.value).toBe("");
    expect(view.container.textContent).toContain("每天整理邮件");
    expect(view.container.querySelector(".lb-sched-toast")?.textContent).toContain("已添加");
  } finally {
    await view.unmount();
  }
});

it("creates a one-off routine through the native schedule endpoint and can undo it", async () => {
  boardMock.overview.mockResolvedValue({
    routines: [],
    kind: "human-messages",
    count: 1,
    action: "ask",
  });
  const view = await mount(true);
  try {
    const input = view.container.querySelector<HTMLInputElement>(
      'input[aria-label="新建定时事项"]',
    )!;
    await typeInto(input, "明早提醒我寄合同");
    await click(view.container.querySelector(".chip-go")!);
    await flush();
    expect(boardMock.createRoutine).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: "bot-1",
        name: "明早提醒我寄合同",
        schedule: expect.objectContaining({ kind: "at", at: expect.any(String) }),
      }),
    );
    const toast = view.container.querySelector(".lb-sched-toast")!;
    expect(toast.textContent).toContain("已添加「明早提醒我寄合同」");
    await click(toast.querySelector("button")!);
    await flush();
    expect(rpcMock.routines.remove).toHaveBeenCalledWith({ routineId: "created-1" });
  } finally {
    await view.unmount();
  }
});

it("toggles an entry off, shows a running badge, and runs a routine now", async () => {
  boardMock.overview
    .mockResolvedValueOnce({
      routines: [entry("r1", "写周报", { running: true }), entry("r2", "备份")],
      kind: "human-messages",
      count: 1,
      action: "ask",
    })
    .mockResolvedValue({
      routines: [entry("r1", "写周报", { running: true }), entry("r2", "备份")],
      kind: "human-messages",
      count: 1,
      action: "ask",
    });
  rpcMock.routines.list.mockResolvedValue([routine("r1", "写周报"), routine("r2", "备份")]);
  const view = await mount();
  try {
    expect(view.trigger().getAttribute("aria-label")).toBe("定时事项，1 个运行中");
    expect(view.container.querySelector(".lb-sched-badge")?.textContent).toBe("1");

    await click(view.trigger());
    await flush();
    expect(view.container.querySelector(".tl-live")?.textContent).toContain("运行中");

    const toggle = view.container.querySelector<HTMLButtonElement>('[aria-label="暂停 备份"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await click(toggle);
    await flush();
    expect(boardMock.setRoutineEnabled).toHaveBeenCalledWith("r2", false);
    expect(view.container.querySelector(".lb-sched-toast")?.textContent).toContain("已暂停");

    const main = view.container.querySelector<HTMLButtonElement>(
      '.tl-item[data-id="r2"] .tl-main',
    )!;
    await click(main);
    expect(view.container.querySelector(".tl-prompt")?.textContent).toBe("要做的事：备份");
    expect(view.container.textContent).toContain("运行记录");
    expect(view.container.querySelector(".tl-records-empty")?.textContent).toBe("还没有运行记录");
    const runNow = [...view.container.querySelectorAll<HTMLButtonElement>(".tl-btn")].find(
      (button) => button.textContent?.includes("立即运行"),
    )!;
    await click(runNow);
    await flush();
    expect(boardMock.runRoutineNow).toHaveBeenCalledWith("r2");
  } finally {
    await view.unmount();
  }
});

it("shows merged run records from history and confirms before deleting with undo", async () => {
  boardMock.overview
    .mockResolvedValueOnce({
      routines: [
        entry("r1", "写周报", {
          last: {
            outcome: "failed",
            at: now - 3_600_000,
            startedAt: now - 3_600_000,
            completedAt: now - 3_500_000,
            error: "boom",
            summary: null,
            usage: null,
          },
        }),
      ],
      kind: "human-messages",
      count: 1,
      action: "ask",
    })
    .mockResolvedValue({ routines: [], kind: "human-messages", count: 1, action: "ask" });
  rpcMock.routines.list.mockResolvedValue([routine("r1", "写周报")]);
  rpcMock.routines.history.mockResolvedValue({
    runs: [
      {
        id: "run-1",
        botId: "bot-1",
        groupId: null,
        status: "failed",
        error: "boom",
        createdAt: new Date(now - 3_600_000).toISOString(),
        startedAt: new Date(now - 3_600_000).toISOString(),
        completedAt: new Date(now - 3_500_000).toISOString(),
        messageId: null,
      },
    ],
    nextCursor: null,
  });
  const view = await mount(true);
  try {
    await click(view.container.querySelector(".tl-main")!);
    await flush();
    expect(rpcMock.routines.history).toHaveBeenCalledWith({ routineId: "r1", limit: 3 });
    const rows = view.container.querySelectorAll(".tl-records li");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.querySelector(".st")?.textContent).toBe("失败");

    const del = [...view.container.querySelectorAll<HTMLButtonElement>(".tl-btn")].find((button) =>
      button.textContent?.includes("删除"),
    )!;
    await click(del);
    expect(view.container.textContent).toContain("删除这个定时事项？");
    expect(rpcMock.routines.remove).not.toHaveBeenCalled();
    const confirm = view.container.querySelector<HTMLButtonElement>(".tl-btn.danger-solid")!;
    await click(confirm);
    await flush();
    expect(rpcMock.routines.remove).toHaveBeenCalledWith({ routineId: "r1" });
    const toast = view.container.querySelector(".lb-sched-toast")!;
    expect(toast.textContent).toContain("已删除「写周报」");

    await click(toast.querySelector("button")!);
    await flush();
    expect(boardMock.createRoutine).toHaveBeenCalledWith(
      expect.objectContaining({ name: "写周报", schedule: { kind: "cron", expr: "0 9 * * *", tz: "UTC" }, runInBackground: undefined }),
    );
  } finally {
    await view.unmount();
  }
});

it("edits name and prompt inline without touching the schedule when it did not change", async () => {
  boardMock.overview.mockResolvedValue({
    routines: [entry("r1", "写周报")],
    kind: "human-messages",
    count: 1,
    action: "ask",
  });
  rpcMock.routines.list.mockResolvedValue([routine("r1", "写周报")]);
  const view = await mount(true);
  try {
    await click(view.container.querySelector(".tl-main")!);
    const edit = [...view.container.querySelectorAll<HTMLButtonElement>(".tl-btn")].find((button) =>
      button.textContent?.includes("编辑"),
    )!;
    await click(edit);
    const nameInput = view.container.querySelector<HTMLInputElement>('input[aria-label="名称"]')!;
    await typeInto(nameInput, "写周报（新版）");
    const save = [...view.container.querySelectorAll<HTMLButtonElement>(".tl-btn")].find(
      (button) => button.textContent === "保存",
    )!;
    await click(save);
    await flush();
    expect(rpcMock.routines.update).toHaveBeenCalledWith({
      routineId: "r1",
      name: "写周报（新版）",
      prompt: "要做的事：写周报",
    });
  } finally {
    await view.unmount();
  }
});

it("lets an existing routine switch to independent background execution while editing", async () => {
  boardMock.overview.mockResolvedValue({
    routines: [entry("r1", "写周报")],
    kind: "human-messages",
    count: 1,
    action: "ask",
  });
  rpcMock.routines.list.mockResolvedValue([routine("r1", "写周报")]);
  const view = await mount(true);
  try {
    await click(view.container.querySelector(".tl-main")!);
    const edit = [...view.container.querySelectorAll<HTMLButtonElement>(".tl-btn")].find((button) =>
      button.textContent?.includes("编辑"),
    )!;
    await click(edit);
    const background = view.container.querySelector<HTMLInputElement>(
      '.tl-edit input[type="checkbox"]',
    )!;
    expect(background.checked).toBe(false);
    await click(background);
    const save = [...view.container.querySelectorAll<HTMLButtonElement>(".tl-btn")].find(
      (button) => button.textContent === "保存",
    )!;
    await click(save);
    await flush();
    expect(rpcMock.routines.update).toHaveBeenCalledWith({
      routineId: "r1",
      name: "写周报",
      prompt: "要做的事：写周报",
      runInBackground: true,
    });
  } finally {
    await view.unmount();
  }
});

it("treats the built-in idle review as read-only except for its switch and run-now", async () => {
  boardMock.overview.mockResolvedValue({
    routines: [
      entry("idle-review", "空闲复盘", {
        kind: "idle-review",
        source: "system",
        builtinKind: "idle-review",
        schedule: { kind: "idle", idleThresholdMinutes: 10, minGapHours: 4 },
        nextRunAt: null,
      }),
    ],
    kind: "human-messages",
    count: 1,
    action: "ask",
  });
  const view = await mount(true);
  try {
    await click(view.container.querySelector(".tl-main")!);
    expect(view.container.textContent).toContain("系统内置，不可编辑或删除");
    expect(view.container.querySelector(".tl-records-empty")?.textContent).toBe("还没有运行记录");
    expect(
      [...view.container.querySelectorAll<HTMLButtonElement>(".tl-btn")].some((button) =>
        button.textContent?.includes("删除"),
      ),
    ).toBe(false);

    await click(view.container.querySelector(".tl-switch")!);
    await flush();
    expect(boardMock.setIdleReviewEnabled).toHaveBeenCalledWith(false);

    const runNow = [...view.container.querySelectorAll<HTMLButtonElement>(".tl-btn")].find(
      (button) => button.textContent?.includes("立即运行"),
    )!;
    await click(runNow);
    await flush();
    expect(boardMock.runIdleReviewNow).toHaveBeenCalled();
    expect(view.container.querySelector(".lb-sched-toast")?.textContent).toContain("已开始");
  } finally {
    await view.unmount();
  }
});
