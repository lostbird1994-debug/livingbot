// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardSnapshot, BoardWidget, ConversationBoard } from "./use-conversation-board";
import { boardCardHeight, DashboardPanel } from "./dashboard-panel";

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@lingui/react/macro", () => {
  const t = (strings: TemplateStringsArray) => strings.join("");
  return { useLingui: () => ({ t }) };
});
vi.mock("@livingbot/ui-web", () => ({
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  toast,
}));
vi.mock("@livingbot/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children?: ReactNode }) => <div data-markdown>{children}</div>,
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toast.error.mockClear();
  toast.success.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const salesWidget: BoardWidget = {
  name: "sales",
  tabId: "main",
  title: "销售概览",
  contentKind: "plugin",
  pluginKind: "session:report",
  props: { blocks: [{ type: "metrics", items: [{ label: "收入", value: "¥120" }] }] },
  sizeW: 6,
  sizeH: 4,
  position: 0,
};
const progressWidget: BoardWidget = {
  name: "progress",
  tabId: "ops",
  title: "进度",
  contentKind: "plugin",
  pluginKind: "session:progress",
  sizeW: 3,
  sizeH: 3,
  position: 0,
};

function makeBoard(snapshot: BoardSnapshot): ConversationBoard & {
  applyLayout: ReturnType<typeof vi.fn>;
  updatePresentation: ReturnType<typeof vi.fn>;
} {
  return {
    snapshot,
    error: undefined,
    loading: false,
    refresh: vi.fn(),
    applyLayout: vi.fn().mockResolvedValue(undefined),
    updatePresentation: vi.fn().mockResolvedValue("expanded"),
  };
}

const snapshot: BoardSnapshot = {
  revision: 3,
  tabs: [
    { tabId: "main", title: "总览", position: 0 },
    { tabId: "ops", title: "运维", position: 1 },
  ],
  widgets: [salesWidget, progressWidget],
  presentation: "split",
  progress: {
    card: { markdown: "正在同步", steps: [{ step: "汇总数据", status: "in_progress" }] },
    session: { status: "running" },
  },
};

async function render(board: ConversationBoard, fullscreen = false) {
  await act(async () =>
    root.render(
      <DashboardPanel conversationId="c1" botId="b1" board={board} fullscreen={fullscreen} />,
    ),
  );
}

it("shows the first tab and switches tabs locally", async () => {
  const board = makeBoard(snapshot);
  await render(board);
  expect(host.querySelector('[data-testid="board-widget-sales"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="board-widget-progress"]')).toBeNull();
  expect(host.textContent).toContain("¥120");

  const ops = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (tab) => tab.textContent === "运维",
  );
  await act(async () => ops!.click());
  expect(host.querySelector('[data-testid="board-widget-progress"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="board-widget-sales"]')).toBeNull();
  expect(host.textContent).toContain("汇总数据");
  expect(host.textContent).toContain("进行中");
  expect(board.applyLayout).not.toHaveBeenCalled();
});

it("applies size presets and removal through board layout ops", async () => {
  const board = makeBoard(snapshot);
  await render(board);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="组件菜单 销售概览"]')!.click(),
  );
  const preset = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes("加高 6 行"),
  );
  await act(async () => preset!.click());
  expect(board.applyLayout).toHaveBeenCalledWith([
    { kind: "widget_resize", name: "sales", sizeW: 6, sizeH: 6, heightMode: "fixed" },
  ]);

  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="组件菜单 销售概览"]')!.click(),
  );
  const remove = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes("从看板移除"),
  );
  await act(async () => remove!.click());
  expect(board.applyLayout).toHaveBeenLastCalledWith([
    { kind: "widget_remove", name: "sales" },
  ]);
});

it("creates and removes tabs, keeping the last tab protected", async () => {
  const board = makeBoard({
    ...snapshot,
    tabs: [{ tabId: "main", title: "总览", position: 0 }],
    widgets: [salesWidget],
  });
  await render(board);
  expect(host.querySelector('button[aria-label^="删除标签"]')).toBeNull();

  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="新建标签"]')!.click(),
  );
  const [op] = board.applyLayout.mock.calls[0]!;
  expect(op).toHaveLength(1);
  expect(op[0]).toMatchObject({ kind: "tab_create", title: "新标签 2" });
  expect(op[0].tabId).toMatch(/^t[a-z0-9]{6}$/);
});

it("saves the current split or full-screen presentation as the default", async () => {
  const board = makeBoard(snapshot);
  await render(board, true);
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("设为默认布局"),
  );
  expect(save).toBeDefined();
  await act(async () => save!.click());
  expect(board.updatePresentation).toHaveBeenCalledWith("expanded");
  expect(toast.success).toHaveBeenCalledWith("已设为默认布局");
});

it("marks the saved presentation as the default when it already matches", async () => {
  const board = makeBoard({ ...snapshot, presentation: "expanded" });
  await render(board, true);
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("已是默认布局"),
  );
  expect(save?.disabled).toBe(true);
});

it("shows an empty state when no widgets have been pinned", async () => {
  const board = makeBoard({ ...snapshot, tabs: [], widgets: [] });
  await render(board);
  expect(host.textContent).toContain("看板上还没有组件");
});

const htmlWidget: BoardWidget = {
  name: "todos",
  tabId: "main",
  title: "待办事项",
  contentKind: "html",
  sizeW: 8,
  sizeH: 6,
  position: 0,
};

it("gives every card the full width and sizes height by content or preset", () => {
  expect(boardCardHeight(htmlWidget, 520)).toBe(520);
  // Auto-height falls back to its row span until the document reports a height.
  expect(boardCardHeight(htmlWidget)).toBe(444);
  expect(boardCardHeight({ ...htmlWidget, heightMode: "fixed" }, 520)).toBe(444);
  expect(boardCardHeight({ ...htmlWidget, heightMode: "fixed", sizeH: 3 }, 520)).toBe(216);

  const board = makeBoard({ ...snapshot, widgets: [htmlWidget] });
  return render(board).then(() => {
    const card = host.querySelector<HTMLElement>('[data-testid="board-widget-todos"]')!;
    expect(card.style.width).toBe("100%");
    expect(card.style.height).toBe("444px");
  });
});
