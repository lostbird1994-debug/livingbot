// @vitest-environment jsdom

import type { Bot, ScratchpadItem } from "@livingbot/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => ({
  scratchpad: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    clearDone: vi.fn(),
  },
  spaces: { list: vi.fn() },
}));

vi.mock("../../lib/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: () => rpcMock,
  createSpaceRpc: () => rpcMock,
  selectedSpaceId: () => null,
}));
vi.mock("../../lib/local-workbench", () => ({
  useLocalJournalRefresh: () => undefined,
}));
vi.mock("@livingbot/ui-web", () => ({
  cn: (...parts: unknown[]) => parts.filter(Boolean).join(" "),
  BotAvatar: ({ identity }: { identity: string }) => (
    <span data-testid="bot-avatar" data-identity={identity} />
  ),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));

import { TaskTodosPanel } from "./task-board-todos";

const captain = { id: "bot-captain", name: "Captain | 飞书经理", color: "#28517f" } as unknown as Bot;
const admin = { id: "bot-admin", name: "超级管理员", color: "#c88426" } as unknown as Bot;

function todo(
  id: string,
  botId: string,
  title: string,
  extra: Partial<ScratchpadItem> = {},
): ScratchpadItem {
  return {
    id,
    botId,
    title,
    notes: "",
    status: "open",
    createdAt: "2026-12-31T08:00:00.000Z",
    updatedAt: "2026-12-31T08:00:00.000Z",
    ...extra,
  };
}

const seed: ScratchpadItem[] = [
  todo("a", "bot-captain", "回复大客户续约邮件", {
    notes: "对方在等报价确认",
    quadrant: "urgent-important",
    source: "飞书消息值守",
  }),
  todo("b", "bot-captain", "报销 12 月打车发票", { quadrant: "urgent-not-important" }),
  todo("c", "bot-admin", "整理 Q1 复盘数据", { quadrant: "important-not-urgent" }),
  todo("d", "bot-admin", "交上周周报", { status: "done", quadrant: "urgent-important" }),
];

let byBot: Record<string, ScratchpadItem[]> = {};

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function click(element: Element | null) {
  if (!element) throw new Error("element not found");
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

function buttonByText(root: ParentNode, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>("button")].find((button) =>
    button.textContent?.includes(text),
  );
  if (!found) throw new Error(`button not found: ${text}`);
  return found;
}

async function pickBotFilter(root: ParentNode, label: string, name: string) {
  const trigger = root.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
  if (!trigger) throw new Error(`bot filter not found: ${label}`);
  await click(trigger);
  const option = [...root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) =>
    item.textContent?.includes(name),
  );
  if (!option) throw new Error(`bot filter option not found: ${name}`);
  await click(option);
}

function itemByTitle(root: ParentNode, title: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>(".lb-qt-todo")].find((item) =>
    item.textContent?.includes(title),
  );
  if (!found) throw new Error(`item not found: ${title}`);
  return found;
}

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onSummary = vi.fn();
  const onUpdatedAt = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <TaskTodosPanel
          bots={[captain]}
          active
          onSummary={onSummary}
          onUpdatedAt={onUpdatedAt}
        />
      </QueryClientProvider>,
    ),
  );
  await flush();
  await flush();
  return {
    container,
    onSummary,
    onUpdatedAt,
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
      client.clear();
    },
  };
}

beforeEach(() => {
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
  byBot = {
    "bot-captain": seed
      .filter((item) => item.botId === "bot-captain")
      .map((item) => ({ ...item })),
    "bot-admin": seed
      .filter((item) => item.botId === "bot-admin")
      .map((item) => ({ ...item })),
  };
  rpcMock.spaces.list.mockResolvedValue({
    current: {
      id: "project",
      name: "项目",
      bots: [captain],
      groups: [],
      externalConversations: [],
      botSections: [],
    },
    spaces: [
      { id: "project", name: "项目", bots: [captain], groups: [], externalConversations: [], botSections: [] },
      { id: "local", name: "本机", bots: [admin], groups: [], externalConversations: [], botSections: [] },
    ],
  });
  rpcMock.scratchpad.list.mockImplementation(async (input: { botId: string }) =>
    (byBot[input.botId] ?? []).map((item) => ({ ...item })),
  );
  rpcMock.scratchpad.update.mockImplementation(
    async (input: { itemId: string; status?: ScratchpadItem["status"]; quadrant?: ScratchpadItem["quadrant"] }) => {
      for (const items of Object.values(byBot)) {
        const index = items.findIndex((item) => item.id === input.itemId);
        if (index === -1) continue;
        const updated = { ...items[index]!, ...input };
        items[index] = updated;
        return updated;
      }
      throw new Error("not found");
    },
  );
});

afterEach(() => {
  delete document.documentElement.dataset.motion;
  rpcMock.scratchpad.list.mockReset();
  rpcMock.scratchpad.create.mockReset();
  rpcMock.scratchpad.update.mockReset();
  rpcMock.scratchpad.remove.mockReset();
  rpcMock.scratchpad.clearDone.mockReset();
  rpcMock.spaces.list.mockReset();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("merges every space's to-dos into the four quadrants and reports the summary", async () => {
  const view = await mount();
  try {
    const { container, onSummary, onUpdatedAt } = view;
    for (const name of ["紧急重要", "重要不紧急", "紧急不重要", "不重要不紧急"]) {
      expect(container.textContent).toContain(name);
    }
    expect(
      container.querySelectorAll('[data-quad="urgent-important"] .lb-qt-todo'),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll('[data-quad="important-not-urgent"] .lb-qt-todo'),
    ).toHaveLength(1);
    expect(
      container.querySelectorAll('[data-quad="urgent-not-important"] .lb-qt-todo'),
    ).toHaveLength(1);
    expect(container.querySelector(".lb-qt-status")).toBeNull();
    // The super admin lives in another space; the roster still folds it in behind the Bot filter.
    const filter = container.querySelector<HTMLElement>('button[aria-label="按 Bot 筛选待办"]');
    expect(filter).toBeTruthy();
    await click(filter);
    expect(container.querySelector('[role="menu"]')?.textContent).toContain("超级管理员");
    await click(filter);
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(onSummary).toHaveBeenLastCalledWith({ open: 3, done: 1 });
    expect(onUpdatedAt).toHaveBeenCalled();
  } finally {
    await view.unmount();
  }
});

it("filters by Bot and search, and surfaces matches hiding under 已完成", async () => {
  const view = await mount();
  try {
    const { container } = view;
    await pickBotFilter(container, "按 Bot 筛选待办", "超级管理员");
    expect(container.querySelector('button[aria-label="按 Bot 筛选待办"]')?.textContent).toContain(
      "超级管理员",
    );
    expect(container.textContent).toContain("只看「超级管理员」记的 1 件");
    expect(container.querySelectorAll(".lb-qt-qcell .lb-qt-todo")).toHaveLength(1);
    await click(buttonByText(container, "看全部"));
    expect(container.querySelector(".lb-qt-status")).toBeNull();
    expect(container.querySelectorAll(".lb-qt-qcell .lb-qt-todo")).toHaveLength(3);

    const search = container.querySelector<HTMLInputElement>(".lb-qt-search input")!;
    await typeInto(search, "复盘");
    expect(container.textContent).toContain("找到 1 件匹配");
    await typeInto(search, "周报");
    expect(container.textContent).toContain("已完成的里还有 1 件");
    await click(buttonByText(container, "查看已完成"));
    expect(container.querySelector("#task-todo-done")?.hasAttribute("hidden")).toBe(false);
    expect(container.textContent).toContain("交上周周报");
    await click(buttonByText(container, "清除搜索"));
    expect(container.querySelector(".lb-qt-status")).toBeNull();
    expect(container.querySelectorAll(".lb-qt-qcell .lb-qt-todo")).toHaveLength(3);
  } finally {
    await view.unmount();
  }
});

it("adds a to-do from a quadrant's inline field into that quadrant", async () => {
  rpcMock.scratchpad.create.mockImplementation(
    async (input: { botId: string; title: string; quadrant?: ScratchpadItem["quadrant"] }) => {
      const created = todo("new-1", input.botId, input.title, {
        quadrant: input.quadrant,
        createdAt: "2026-12-31T09:00:00.000Z",
        updatedAt: "2026-12-31T09:00:00.000Z",
      });
      (byBot[input.botId] ??= []).unshift(created);
      return created;
    },
  );
  const view = await mount();
  try {
    const { container } = view;
    await click(container.querySelector("#task-todo-add-important-not-urgent"));
    const input = container.querySelector<HTMLInputElement>(".lb-qt-addform input")!;
    await typeInto(input, "给新同事准备入职手册");
    await act(async () => {
      input.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    await flush();
    expect(rpcMock.scratchpad.create).toHaveBeenCalledWith({
      botId: "bot-captain",
      title: "给新同事准备入职手册",
      quadrant: "important-not-urgent",
    });
    const cell = container.querySelector('[data-quad="important-not-urgent"]')!;
    expect(cell.textContent).toContain("给新同事准备入职手册");
    expect(cell.querySelectorAll(".lb-qt-todo")).toHaveLength(2);
  } finally {
    await view.unmount();
  }
});

it("checks an item off with a 6-second undo, then restores it from the completed panel", async () => {
  const view = await mount();
  try {
    const { container } = view;
    const target = itemByTitle(container, "回复大客户续约邮件");
    await click(target.querySelector(".lb-qt-check"));
    await flush();
    await flush();
    expect(rpcMock.scratchpad.update).toHaveBeenCalledWith({ itemId: "a", status: "done" });
    expect(container.querySelector(".lb-qt-toast")?.textContent).toContain("已完成：回复大客户续约邮件");
    expect(container.querySelectorAll(".lb-qt-qcell .lb-qt-todo")).toHaveLength(2);

    await click(buttonByText(container, "撤销"));
    await flush();
    await flush();
    expect(rpcMock.scratchpad.update).toHaveBeenLastCalledWith({ itemId: "a", status: "open" });
    expect(container.querySelectorAll(".lb-qt-qcell .lb-qt-todo")).toHaveLength(3);

    await click(buttonByText(container, "已完成"));
    const doneRow = itemByTitle(container, "交上周周报");
    await click(doneRow.querySelector(".lb-qt-check"));
    await flush();
    await flush();
    expect(rpcMock.scratchpad.update).toHaveBeenLastCalledWith({ itemId: "d", status: "open" });
    expect(container.querySelector(".lb-qt-toast")?.textContent).toContain("已恢复为未完成");
    expect(container.querySelectorAll(".lb-qt-qcell .lb-qt-todo")).toHaveLength(4);
  } finally {
    await view.unmount();
  }
});

it("moves an item to another quadrant from the edge menu", async () => {
  const view = await mount();
  try {
    const { container } = view;
    const target = itemByTitle(container, "报销 12 月打车发票");
    await click(target.querySelector(".lb-qt-edge"));
    const menu = container.querySelector(".lb-qt-move");
    expect(menu).not.toBeNull();
    const option = [...menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
      entry.textContent?.includes("重要不紧急"),
    )!;
    await click(option);
    await flush();
    await flush();
    expect(rpcMock.scratchpad.update).toHaveBeenCalledWith({
      itemId: "b",
      quadrant: "important-not-urgent",
    });
    expect(
      container.querySelectorAll('[data-quad="important-not-urgent"] .lb-qt-todo'),
    ).toHaveLength(2);
    expect(container.querySelector(".lb-qt-toast")?.textContent).toContain(
      "已移到「重要不紧急」",
    );
  } finally {
    await view.unmount();
  }
});
