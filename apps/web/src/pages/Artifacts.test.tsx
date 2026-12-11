// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listSpace: vi.fn(), getById: vi.fn(), remove: vi.fn() }));
const rpcClient = vi.hoisted(() => ({ artifacts: api, bootstrap: vi.fn() }));
vi.mock("../lib/rpc", () => ({
  rpc: rpcClient,
  rpcForSpace: () => rpcClient,
  createSpaceRpc: () => rpcClient,
  selectedSpaceId: () => null,
}));
vi.mock("../lib/bootstrap", () => ({
  takeInitialBootstrap: vi.fn().mockResolvedValue({ bots: [] }),
}));
vi.mock("../lib/artifact-open", () => ({
  decodeArtifactBase64: vi.fn(),
  downloadArtifactBytes: vi.fn(),
}));
vi.mock("../lib/relative-time", () => ({ formatRelativeTime: () => "just now" }));
vi.mock("../lib/copy-text", () => ({ copyText: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray) => parts.join("");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@livingbot/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@livingbot/ui-web", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    AlertDialog: Container,
    AlertDialogAction: (props: ComponentProps<"button">) => <button {...props} />,
    AlertDialogCancel: Container,
    AlertDialogContent: Container,
    AlertDialogDescription: Container,
    AlertDialogFooter: Container,
    AlertDialogHeader: Container,
    AlertDialogTitle: Container,
    BotAvatar: () => <span />,
    Checkbox: (props: { checked?: boolean; "aria-label"?: string }) => (
      <input
        type="checkbox"
        readOnly
        checked={Boolean(props.checked)}
        aria-label={props["aria-label"]}
      />
    ),
    // The menu opens on the platform's own gesture, so the wrapper renders its trigger inline
    // and its items always — a test can then click a verb without simulating a right-click.
    ContextMenu: Container,
    ContextMenuContent: Container,
    ContextMenuItem: (props: ComponentProps<"button"> & { variant?: string }) => (
      <button type="button" {...props} />
    ),
    ContextMenuSeparator: () => null,
    ContextMenuTrigger: (props: ComponentProps<"div">) => <div {...props} />,
    Spinner: (props: ComponentProps<"svg">) => <svg role="status" {...props} />,
    Button: (props: ComponentProps<"button">) => <button {...props} />,
    NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
    NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
    parseBotAvatar: () => ({ color: undefined }),
    resolvePersonaColorDef: () => ({ hex: "#000000" }),
    toast: { success: vi.fn(), error: vi.fn() },
    ToggleGroup: Container,
    ToggleGroupItem: Container,
    Tooltip: Container,
    TooltipContent: () => null,
    TooltipTrigger: ({ render }: { render: ReactNode }) => render,
  };
});

import { ArtifactsPage } from "./Artifacts";

function artifact(name: string, id: string, createdAt = new Date().toISOString()) {
  return {
    id,
    botId: null,
    groupId: null,
    runId: null,
    name,
    description: null,
    mimeType: "text/markdown",
    size: 128,
    version: 1,
    createdAt,
    versionCount: 1,
  };
}

function typeSearch(container: HTMLElement, value: string) {
  const input = container.querySelector("input[type='search']");
  if (!(input instanceof HTMLInputElement)) throw new Error("missing search input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  // The shelf searches when the field is submitted, so Enter and the button agree.
  input.form?.requestSubmit();
}

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  api.getById.mockResolvedValue({ ...artifact("thumb.png", "thumb"), contentBase64: "" });
});

async function renderArtifacts() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/app/artifacts"]}>
          <ArtifactsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  // Let query results reach the screen.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return {
    container,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it("opens the Artifacts screen and lists what listSpace returns", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.listSpace.mockResolvedValue({
    items: [artifact("Q3 Content Calendar", "artifact-1")],
    nextCursor: null,
  });
  const page = await renderArtifacts();
  try {
    expect(page.container.textContent).toContain("Artifacts");
    expect(page.container.textContent).toContain("Q3 Content Calendar");
    expect(page.container.querySelector("a[href='/app']")?.textContent).toContain("Bots");
    expect(page.container.querySelector("[data-testid='app-rail']")).toBeNull();
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("keeps loading later pages when search hides the current snapshot", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.listSpace.mockImplementation(async (input: { cursor?: string }) => {
    if (!input.cursor) {
      return { items: [artifact("Alpha notes", "artifact-1")], nextCursor: "artifact-1" };
    }
    return { items: [artifact("Beta report", "artifact-2")], nextCursor: null };
  });
  const page = await renderArtifacts();
  try {
    expect(page.container.textContent).toContain("Alpha notes");
    await act(async () => {
      typeSearch(page.container, "Beta");
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(page.container.textContent).toContain("Beta report");
      });
    });
    expect(page.container.textContent).not.toContain("Alpha notes");
    expect(api.listSpace).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: "artifact-1" }),
      expect.anything(),
    );
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("still offers Load more when filters match nothing on the loaded page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let releaseSecondPage: (() => void) | undefined;
  const secondPage = new Promise<{
    items: ReturnType<typeof artifact>[];
    nextCursor: string | null;
  }>((resolve) => {
    releaseSecondPage = () =>
      resolve({ items: [artifact("Beta report", "artifact-2")], nextCursor: null });
  });
  api.listSpace.mockImplementation(async (input: { cursor?: string }) => {
    if (!input.cursor) {
      return { items: [artifact("Alpha notes", "artifact-1")], nextCursor: "artifact-1" };
    }
    return secondPage;
  });
  const page = await renderArtifacts();
  try {
    await act(async () => {
      typeSearch(page.container, "Beta");
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(page.container.querySelector('button[aria-label="Load more"]')).not.toBeNull();
      });
    });
    expect(page.container.textContent).not.toContain("Beta report");
    await act(async () => {
      releaseSecondPage?.();
      await secondPage;
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(page.container.textContent).toContain("Beta report");
      });
    });
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("reopens with cached artifacts and refreshes them in the background", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.listSpace.mockReset().mockResolvedValue({
    items: [artifact("Cached notes", "artifact-1")],
    nextCursor: null,
  });
  const first = await renderArtifacts();
  expect(first.container.textContent).toContain("Cached notes");
  await first.cleanup();
  await queryClient.invalidateQueries();

  let finish: (page: { items: ReturnType<typeof artifact>[]; nextCursor: null }) => void = () =>
    undefined;
  api.listSpace.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const page = await renderArtifacts();
  try {
    // Painted from the cache while the refresh is still out, with no spinner.
    expect(page.container.textContent).toContain("Cached notes");
    expect(page.container.querySelector('[aria-label="Loading…"]')).toBeNull();
    await act(async () =>
      finish({ items: [artifact("Fresh report", "artifact-2")], nextCursor: null }),
    );
    await act(async () => {
      await vi.waitFor(() => expect(page.container.textContent).toContain("Fresh report"));
    });
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("gives the list one column per fact, including where the file lives", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.setItem("rakazo:artifacts-view-mode", "list");
  api.listSpace.mockResolvedValue({
    items: [
      {
        ...artifact("季度复盘.md", "artifact-1"),
        mimeType: "text/markdown",
        size: 2048,
        localPath: "/Users/someone/Library/Application Support/LivingBot 2/workspace/季度复盘.md",
      },
    ],
    nextCursor: null,
  });
  const page = await renderArtifacts();
  try {
    for (const heading of ["文件名", "Bot", "创建时间", "位置", "大小"]) {
      expect(page.container.textContent).toContain(heading);
    }
    expect(page.container.textContent).toContain("…/workspace/季度复盘.md");
    expect(page.container.textContent).toContain("2 KB");
  } finally {
    window.localStorage.removeItem("rakazo:artifacts-view-mode");
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("narrows the shelf to one kind and back", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.listSpace.mockResolvedValue({
    items: [
      { ...artifact("海报.png", "artifact-1"), mimeType: "image/png" },
      artifact("访谈记录.md", "artifact-2"),
    ],
    nextCursor: null,
  });
  const page = await renderArtifacts();
  try {
    const shelfRow = (label: string) =>
      [...page.container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === label,
      );
    await act(async () => {
      shelfRow("图片")?.click();
    });
    expect(page.container.textContent).toContain("海报.png");
    expect(page.container.textContent).not.toContain("访谈记录.md");
    await act(async () => {
      shelfRow("图片")?.click();
    });
    expect(page.container.textContent).toContain("访谈记录.md");
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

/** Every row and card carries its own menu, so the verbs are found next to the file they act on. */
function menuOf(container: HTMLElement, name: string): HTMLButtonElement[] {
  const link = [...container.querySelectorAll("a")].find((anchor) =>
    anchor.textContent?.includes(name),
  );
  // The menu is a sibling of the trigger, not part of it, so the search climbs to the wrapper
  // that holds both halves of the pair.
  for (let node = link?.parentElement ?? null; node; node = node.parentElement) {
    const buttons = [...node.querySelectorAll<HTMLButtonElement>("button")];
    if (buttons.some((button) => button.textContent?.trim() === "复制路径")) return buttons;
  }
  throw new Error(`no menu for ${name}`);
}

it("offers copy, copy path, open folder and delete on a file", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.setItem("rakazo:artifacts-view-mode", "list");
  const path = "/Users/someone/workspace/季度复盘.md";
  api.listSpace.mockResolvedValue({
    items: [{ ...artifact("季度复盘.md", "artifact-1"), localPath: path }],
    nextCursor: null,
  });
  const { copyText } = await import("../lib/copy-text");
  const page = await renderArtifacts();
  try {
    const verbs = menuOf(page.container, "季度复盘.md").map((button) => button.textContent?.trim());
    for (const verb of ["复制", "复制路径", "打开文件夹", "删除"]) {
      expect(verbs).toContain(verb);
    }
    const copyPath = menuOf(page.container, "季度复盘.md").find(
      (button) => button.textContent?.trim() === "复制路径",
    );
    await act(async () => copyPath?.click());
    expect(copyText).toHaveBeenCalledWith(path);
  } finally {
    window.localStorage.removeItem("rakazo:artifacts-view-mode");
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("starts picking when a row is held, then deletes what was picked", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.setItem("rakazo:artifacts-view-mode", "list");
  api.listSpace.mockResolvedValue({
    items: [artifact("Alpha notes", "artifact-1"), artifact("Beta report", "artifact-2")],
    nextCursor: null,
  });
  api.remove.mockResolvedValue(undefined);
  const page = await renderArtifacts();
  try {
    expect(page.container.textContent).not.toContain("已选");
    const anchor = [...page.container.querySelectorAll("a")].find((node) =>
      node.textContent?.includes("Alpha notes"),
    );
    const trigger = anchor?.parentElement;
    if (!trigger) throw new Error("no row to hold");
    await act(async () => {
      trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    expect(page.container.textContent).toContain("已选 1 个");
    // Holding one row must not also navigate, so the file is still on screen.
    expect(page.container.textContent).toContain("Alpha notes");

    const deleteButton = [...page.container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "删除",
    );
    await act(async () => deleteButton?.click());
    expect(page.container.textContent).toContain("删除选中的 1 个文件？");
    const confirm = [...page.container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Delete",
    );
    await act(async () => confirm?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(api.remove).toHaveBeenCalledWith({ artifactId: "artifact-1" });
    expect(page.container.textContent).not.toContain("Alpha notes");
    expect(page.container.textContent).toContain("Beta report");
  } finally {
    window.localStorage.removeItem("rakazo:artifacts-view-mode");
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});
