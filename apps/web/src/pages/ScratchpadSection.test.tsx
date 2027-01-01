// @vitest-environment jsdom

import type { ScratchpadItem } from "@livingbot/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => ({
  scratchpad: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    clearDone: vi.fn(),
  },
}));
vi.mock("../lib/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: () => rpcMock,
  createSpaceRpc: () => rpcMock,
  selectedSpaceId: () => null,
}));
vi.mock("../lib/local-workbench", () => ({
  useLocalJournalRefresh: () => undefined,
  localBotEventMatches: () => true,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { ScratchpadSection } from "./ScratchpadSection";

let queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const bot = { id: "bot-fixture", name: "Echo", color: "#28517f" };

function workItem(id: string, title: string, extra: Partial<ScratchpadItem> = {}): ScratchpadItem {
  return {
    id,
    botId: bot.id,
    title,
    notes: "",
    status: "open",
    createdAt: "",
    updatedAt: "",
    ...extra,
  };
}

afterEach(() => {
  queryClient.clear();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  rpcMock.scratchpad.list.mockReset().mockResolvedValue([]);
  rpcMock.scratchpad.create.mockReset();
  rpcMock.scratchpad.update.mockReset();
  rpcMock.scratchpad.remove.mockReset();
  rpcMock.scratchpad.clearDone.mockReset();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mount(root: Root, mountedBot = bot) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ScratchpadSection bot={mountedBot} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

it("shows the helper empty state and adds through the shared add field", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  rpcMock.scratchpad.list.mockResolvedValue([]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await mount(root);
    expect(container.textContent).toContain("还没有待办");
    expect(container.textContent).toContain("Echo");

    const created = workItem("new", "Review plan");
    rpcMock.scratchpad.create.mockResolvedValue(created);
    rpcMock.scratchpad.list.mockResolvedValue([created]);
    const input = container.querySelector<HTMLInputElement>('input[aria-label="添加待办"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "Review plan",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.form!.requestSubmit());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(rpcMock.scratchpad.create).toHaveBeenCalledWith({
      botId: "bot-fixture",
      title: "Review plan",
    });
    expect(container.textContent).toContain("Review plan");
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows a read error with a working retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  rpcMock.scratchpad.list.mockRejectedValue(new Error("offline"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await mount(root);
    await vi.waitFor(() =>
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("待办读取失败"),
    );
    rpcMock.scratchpad.list.mockResolvedValue([]);
    await act(async () => host.querySelector<HTMLButtonElement>(".lb-todo-retry")!.click());
    await vi.waitFor(() => expect(host.textContent).toContain("还没有待办"));
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps completed items behind a disclosure and reopens them", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const open = workItem("open", "Open task");
  const done = workItem("done", "Done task", { status: "done" });
  const reopened = { ...done, status: "open" as const };
  rpcMock.scratchpad.list
    .mockResolvedValueOnce([open, done])
    .mockResolvedValue([open, reopened]);
  rpcMock.scratchpad.update.mockResolvedValue(reopened);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await mount(root);
    expect(host.textContent).toContain("Open task");
    expect(host.textContent).not.toContain("Done task");
    const toggle = host.querySelector<HTMLButtonElement>(".lb-todo-done-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggle.click());
    expect(host.textContent).toContain("Done task");
    const reopen = host.querySelector<HTMLButtonElement>(
      '[role="checkbox"][aria-label="恢复未完成：Done task"]',
    )!;
    await act(async () => reopen.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(rpcMock.scratchpad.update).toHaveBeenCalledWith({ itemId: "done", status: "open" });
  } finally {
    await act(async () => root.unmount());
  }
});

it("resets a typed draft when the panel switches to another Bot", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  rpcMock.scratchpad.list.mockResolvedValue([]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await mount(root);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="添加待办"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "上一个 Bot 的草稿",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe("上一个 Bot 的草稿");
    await mount(root, { ...bot, id: "another-bot", name: "Another" });
    expect(host.querySelector<HTMLInputElement>('input[aria-label="添加待办"]')!.value).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});

it("makes every row control keyboard reachable without a negative tab index", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  rpcMock.scratchpad.list.mockResolvedValue([
    workItem("a", "寄合同", { notes: "顺丰到付" }),
  ]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await mount(root);
    const controls = [...host.querySelectorAll<HTMLElement>(".lb-todo-item button")];
    expect(controls.length).toBeGreaterThanOrEqual(4);
    for (const control of controls) {
      expect(control.getAttribute("tabindex")).toBeNull();
    }
  } finally {
    await act(async () => root.unmount());
  }
});
