// @vitest-environment jsdom

import type { ScratchpadItem } from "@livingbot/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import type { ReactNode } from "react";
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
}));

vi.mock("../../lib/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: () => rpcMock,
  createSpaceRpc: () => rpcMock,
  selectedSpaceId: () => null,
}));
vi.mock("../../lib/local-workbench", () => ({
  useLocalJournalRefresh: () => undefined,
  localBotEventMatches: () => true,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce(
        (text, part, index) => text + part + (index < values.length ? String(values[index]) : ""),
        "",
      ),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { TodoQuickPanel } from "./todo-quick-panel";

const bot = { id: "bot-1", name: "Echo", color: "#28517f" };

function workItem(id: string, title: string, extra: Partial<ScratchpadItem> = {}): ScratchpadItem {
  return {
    id,
    botId: "bot-1",
    title,
    notes: "",
    status: "open",
    createdAt: "",
    updatedAt: "",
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
    return <TodoQuickPanel bot={bot} open={open} onOpenChange={setOpen} />;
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
    trigger: () => container.querySelector<HTMLButtonElement>("button.lb-todo-trigger")!,
    popover: () => container.querySelector<HTMLElement>(".lb-todo-popover")!,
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
});

afterEach(() => {
  delete document.documentElement.dataset.motion;
  rpcMock.scratchpad.list.mockReset();
  rpcMock.scratchpad.create.mockReset();
  rpcMock.scratchpad.update.mockReset();
  rpcMock.scratchpad.remove.mockReset();
  rpcMock.scratchpad.clearDone.mockReset();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("shows the unfinished count on the trigger and opens into the add field", async () => {
  rpcMock.scratchpad.list.mockResolvedValue([
    workItem("a", "周五前把合同寄给张总"),
    workItem("b", "订下周三去上海的机票"),
    workItem("c", "已读完的手册", { status: "done" }),
  ]);
  const view = await mount();
  try {
    expect(view.trigger().getAttribute("aria-label")).toBe("待办，2 件未完成");
    expect(view.container.querySelector(".lb-todo-badge")?.textContent).toBe("2");
    expect(view.popover().classList.contains("lb-todo-open")).toBe(false);

    await click(view.trigger());
    expect(view.popover().classList.contains("lb-todo-open")).toBe(true);
    expect(document.activeElement).toBe(
      view.container.querySelector('input[aria-label="添加待办"]'),
    );
    expect(view.container.textContent).toContain("周五前把合同寄给张总");
    expect(view.container.textContent).not.toContain("已读完的手册");

    const doneToggle = [...view.container.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("已完成"),
    )!;
    await click(doneToggle);
    expect(view.container.textContent).toContain("已读完的手册");
  } finally {
    await view.unmount();
  }
});

it("clears the field and renders a new item after Enter", async () => {
  const created = workItem("new-1", "会前准备材料");
  rpcMock.scratchpad.list.mockResolvedValueOnce([]).mockResolvedValue([created]);
  rpcMock.scratchpad.create.mockResolvedValue(created);
  const view = await mount(true);
  try {
    const input = view.container.querySelector<HTMLInputElement>('input[aria-label="添加待办"]')!;
    await typeInto(input, "会前准备材料");
    await act(async () => input.form!.requestSubmit());
    await flush();
    expect(rpcMock.scratchpad.create).toHaveBeenCalledWith({
      botId: "bot-1",
      title: "会前准备材料",
    });
    expect(input.value).toBe("");
    expect(view.container.textContent).toContain("会前准备材料");
    expect(view.container.querySelectorAll(".lb-todo-item")).toHaveLength(1);
  } finally {
    await view.unmount();
  }
});

it("completes an item with an undo toast that restores it", async () => {
  const open = workItem("a", "寄合同");
  const done = { ...open, status: "done" as const };
  rpcMock.scratchpad.list.mockResolvedValueOnce([open]).mockResolvedValue([done]);
  rpcMock.scratchpad.update.mockResolvedValue(done);
  const view = await mount(true);
  try {
    await click(view.container.querySelector('[role="checkbox"]')!);
    await flush();
    expect(rpcMock.scratchpad.update).toHaveBeenCalledWith({ itemId: "a", status: "done" });
    expect(view.container.textContent).toContain("都做完了");
    const toast = view.container.querySelector(".lb-todo-toast")!;
    expect(toast.textContent).toContain("已完成");

    rpcMock.scratchpad.list.mockResolvedValue([open]);
    rpcMock.scratchpad.update.mockResolvedValue(open);
    await click(toast.querySelector("button")!);
    await flush();
    expect(rpcMock.scratchpad.update).toHaveBeenLastCalledWith({ itemId: "a", status: "open" });
    expect(view.container.querySelector(".lb-todo-toast")).toBeNull();
    expect(
      view.container.querySelector('[role="checkbox"]')?.getAttribute("aria-checked"),
    ).toBe("false");
  } finally {
    await view.unmount();
  }
});

it("deletes an item and can bring it back from the toast", async () => {
  const item = workItem("d", "把健身房的自动续费关掉");
  rpcMock.scratchpad.list.mockResolvedValueOnce([item]).mockResolvedValue([]);
  rpcMock.scratchpad.remove.mockResolvedValue({ ok: true });
  const view = await mount(true);
  try {
    await click(view.container.querySelector('[aria-label="删除"]')!);
    await flush();
    expect(rpcMock.scratchpad.remove).toHaveBeenCalledWith({ itemId: "d" });
    expect(view.container.textContent).not.toContain("把健身房的自动续费关掉");
    const toast = view.container.querySelector(".lb-todo-toast")!;
    expect(toast.textContent).toContain("已删除");

    const restored = { ...item, id: "restored" };
    rpcMock.scratchpad.list.mockResolvedValue([restored]);
    rpcMock.scratchpad.create.mockResolvedValue(restored);
    await click(toast.querySelector("button")!);
    await flush();
    expect(rpcMock.scratchpad.create).toHaveBeenCalledWith({
      botId: "bot-1",
      title: "把健身房的自动续费关掉",
      status: "open",
      notes: "",
    });
    expect(view.container.textContent).toContain("把健身房的自动续费关掉");
  } finally {
    await view.unmount();
  }
});

it("expands a row to show its date and note, closes on Escape and puts focus back on the trigger", async () => {
  const stamp = new Date().toISOString();
  rpcMock.scratchpad.list.mockResolvedValue([
    workItem("n", "寄合同", { notes: "顺丰到付，寄出后把单号发群里", createdAt: stamp }),
    workItem("m", "给物业回电话", { createdAt: stamp }),
  ]);
  const view = await mount(true);
  try {
    expect(view.container.querySelector(".lb-todo-item-notes")).toBeNull();
    expect(view.container.querySelector(".lb-todo-date")).toBeNull();
    const toggle = view.container.querySelector<HTMLButtonElement>(".lb-todo-row-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(view.container.querySelector(".lb-todo-item-notes")?.textContent).toBe(
      "顺丰到付，寄出后把单号发群里",
    );
    expect(view.container.querySelector(".lb-todo-date")?.textContent).toBe("今天");

    // Even a row without a note reveals its record date when it expands.
    const second = view.container.querySelectorAll<HTMLButtonElement>(".lb-todo-row-toggle")[1]!;
    await click(second);
    expect(view.container.querySelectorAll(".lb-todo-date")[1]?.textContent).toBe("今天");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(view.popover().classList.contains("lb-todo-open")).toBe(false);
    expect(document.activeElement).toBe(view.trigger());

    await click(view.trigger());
    expect(view.popover().classList.contains("lb-todo-open")).toBe(true);
    // Closing resets the board: expanded rows fold back up.
    expect(view.container.querySelector(".lb-todo-item-notes")).toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(view.popover().classList.contains("lb-todo-open")).toBe(false);
  } finally {
    await view.unmount();
  }
});

it("groups open items by quadrant and lets the dot move one to another quadrant", async () => {
  rpcMock.scratchpad.list.mockResolvedValue([
    workItem("a", "不急的整理", { quadrant: "not-urgent-not-important" }),
    workItem("b", "明天交的材料", { quadrant: "urgent-important" }),
    workItem("c", "安排体检", { quadrant: "important-not-urgent" }),
  ]);
  rpcMock.scratchpad.update.mockImplementation(async (input) => ({
    ...workItem(input.itemId, "安排体检", { quadrant: input.quadrant }),
  }));
  const view = await mount(true);
  try {
    const headings = [...view.container.querySelectorAll(".lb-todo-group-title")].map(
      (node) => node.textContent,
    );
    expect(headings).toEqual(["紧急重要", "重要不紧急", "不重要不紧急"]);

    const edge = view.container.querySelector<HTMLButtonElement>(
      '.lb-todo-edge[aria-label^="象限：不重要不紧急"]',
    )!;
    await click(edge);
    const options = [...view.container.querySelectorAll<HTMLButtonElement>(".lb-todo-qoption")];
    expect(options.map((node) => node.textContent)).toEqual([
      "紧急重要",
      "重要不紧急",
      "紧急不重要",
      "不重要不紧急",
    ]);
    await click(options[0]!);
    await flush();
    expect(rpcMock.scratchpad.update).toHaveBeenCalledWith({
      itemId: "a",
      quadrant: "urgent-important",
    });
  } finally {
    await view.unmount();
  }
});

it("clears completed items only after an explicit confirmation", async () => {
  rpcMock.scratchpad.list
    .mockResolvedValueOnce([
      workItem("a", "还在的事"),
      workItem("d", "办完的事", { status: "done" }),
    ])
    .mockResolvedValue([workItem("a", "还在的事")]);
  rpcMock.scratchpad.clearDone.mockResolvedValue({ ok: true, cleared: 1 });
  const view = await mount(true);
  try {
    const clear = view.container.querySelector<HTMLButtonElement>(".lb-todo-clear")!;
    expect(clear.textContent).toBe("清空已完成");
    await click(clear);
    expect(rpcMock.scratchpad.clearDone).not.toHaveBeenCalled();
    expect(view.container.textContent).toContain("清空 1 条？");
    await click(view.container.querySelector<HTMLButtonElement>(".lb-todo-clear-yes")!);
    await flush();
    expect(rpcMock.scratchpad.clearDone).toHaveBeenCalledWith({ botId: "bot-1" });
    expect(view.container.querySelector(".lb-todo-done-group")).toBeNull();
    expect(view.container.querySelector(".lb-todo-toast")?.textContent).toContain("已清空 1 条已完成");
  } finally {
    await view.unmount();
  }
});

it("offers click-to-dictate next to the add field", async () => {
  rpcMock.scratchpad.list.mockResolvedValue([]);
  const view = await mount(true);
  try {
    const mic = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="todo-dictation-toggle"]',
    )!;
    expect(mic.getAttribute("aria-label")).toBe("语音输入");
    expect(mic.getAttribute("aria-pressed")).toBe("false");
  } finally {
    await view.unmount();
  }
});

it("shows the empty state with this Bot's name", async () => {
  rpcMock.scratchpad.list.mockResolvedValue([]);
  const view = await mount(true);
  try {
    expect(view.container.textContent).toContain("还没有待办");
    expect(view.container.textContent).toContain("Echo");
  } finally {
    await view.unmount();
  }
});

it("keeps the typed title and reports a failed create", async () => {
  rpcMock.scratchpad.list.mockResolvedValue([]);
  rpcMock.scratchpad.create.mockRejectedValue(new Error("offline"));
  const view = await mount(true);
  try {
    const input = view.container.querySelector<HTMLInputElement>('input[aria-label="添加待办"]')!;
    await typeInto(input, "回头再说的事");
    await act(async () => input.form!.requestSubmit());
    await flush();
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe("没记上，再试一次");
    expect(input.value).toBe("回头再说的事");
    expect(view.container.querySelectorAll(".lb-todo-item")).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});
