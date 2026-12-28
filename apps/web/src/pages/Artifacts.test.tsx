// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { OpenDocument } from "../lib/document-tabs";
import { DocumentTabsProvider } from "../lib/document-tabs";

const api = vi.hoisted(() => ({
  listSpace: vi.fn(),
  listVersions: vi.fn(),
  getById: vi.fn(),
  remove: vi.fn(),
}));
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
// The catalogs are not loaded in tests, so each macro becomes its English message with its
// values filled in — the same shape a translator sees.
const fillIn = vi.hoisted(
  () =>
    (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce(
        (text, part, index) => text + part + (index < values.length ? String(values[index]) : ""),
        "",
      ),
);

vi.mock("@lingui/core/macro", () => ({
  t: fillIn,
  plural: (count: number, options: { one?: string; other?: string }) =>
    (count === 1 ? options.one : options.other)?.replace("#", String(count)),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: fillIn }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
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
  api.listVersions.mockResolvedValue([]);
  api.getById.mockResolvedValue({ ...artifact("thumb.png", "thumb"), contentBase64: "" });
});

async function renderArtifacts(
  path = "/app/artifacts",
  openDocument?: (document: OpenDocument) => void,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const page = (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/app/artifacts" element={<ArtifactsPage />} />
          <Route path="/app/artifacts/:artifactId" element={<ArtifactsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  await act(async () =>
    root.render(
      openDocument ? (
        <DocumentTabsProvider value={openDocument}>{page}</DocumentTabsProvider>
      ) : (
        page
      ),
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
  // No saved preference is the state a first visit is in.
  window.localStorage.removeItem("livingbot:artifacts-view-mode");
  api.listSpace.mockResolvedValue({
    items: [artifact("Q3 Content Calendar", "artifact-1")],
    nextCursor: null,
  });
  const page = await renderArtifacts();
  try {
    expect(page.container.textContent).toContain("Artifacts");
    expect(page.container.textContent).toContain("Q3 Content Calendar");
    // The shelf opens as a list — the columns are what make that view recognizable.
    expect(page.container.textContent).toContain("Created");
    expect(page.container.querySelector("a[href='/app']")?.textContent).toContain("Bots");
    expect(page.container.querySelector("[data-testid='app-rail']")).toBeNull();
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("asks the service for the search instead of hiding rows it already has", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.listSpace.mockImplementation(async (input: { query?: string }) => {
    if (input.query === "Beta")
      return { items: [artifact("Beta report", "artifact-2")], nextCursor: null };
    return { items: [artifact("Alpha notes", "artifact-1")], nextCursor: null };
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
    // A narrower search is a new list from the top, not another page of the old one.
    expect(api.listSpace).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: "Beta" }),
      expect.anything(),
    );
    expect(api.listSpace.mock.lastCall?.[0]).not.toHaveProperty("cursor");
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("loads the next page when the end of the list comes into view", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const reaching: (() => void)[] = [];
  class FakeIntersectionObserver {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      reaching.push(() => callback([{ isIntersecting: true }]));
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  api.listSpace.mockImplementation(async (input: { cursor?: string }) => {
    if (!input.cursor) {
      return { items: [artifact("Alpha notes", "artifact-1")], nextCursor: "artifact-1" };
    }
    return { items: [artifact("Beta report", "artifact-2")], nextCursor: null };
  });
  const page = await renderArtifacts();
  try {
    expect(page.container.textContent).toContain("Alpha notes");
    expect(reaching.length).toBeGreaterThan(0);
    await act(async () => {
      for (const reach of reaching) reach();
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(page.container.textContent).toContain("Beta report");
      });
    });
    expect(api.listSpace).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "artifact-1" }),
      expect.anything(),
    );
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("says so at the end of the list when a page could not load", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const reaching: (() => void)[] = [];
  class FakeIntersectionObserver {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      reaching.push(() => callback([{ isIntersecting: true }]));
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  api.listSpace.mockImplementation(async (input: { cursor?: string }) => {
    if (!input.cursor) {
      return { items: [artifact("Alpha notes", "artifact-1")], nextCursor: "artifact-1" };
    }
    throw new Error("offline");
  });
  const page = await renderArtifacts();
  try {
    await act(async () => {
      for (const reach of reaching) reach();
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(page.container.textContent).toContain("Try again");
      });
    });
    // What already loaded stays where it is.
    expect(page.container.textContent).toContain("Alpha notes");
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

it("gives the list one column per fact", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.setItem("livingbot:artifacts-view-mode", "list");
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
    for (const heading of ["File", "Bot", "Created", "Size"]) {
      expect(page.container.textContent).toContain(heading);
    }
    expect(page.container.textContent).toContain("2 KB");
  } finally {
    window.localStorage.removeItem("livingbot:artifacts-view-mode");
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("narrows the list to one kind and back", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.listSpace.mockImplementation(async (input: { kind?: string }) => ({
    items:
      input.kind === "image"
        ? [{ ...artifact("海报.png", "artifact-1"), mimeType: "image/png" }]
        : [
            { ...artifact("海报.png", "artifact-1"), mimeType: "image/png" },
            artifact("访谈记录.md", "artifact-2"),
          ],
    nextCursor: null,
  }));
  const page = await renderArtifacts();
  try {
    // The kind filter is the first select on the page: search, kind, then bot.
    const pickKind = async (value: string) => {
      const select = page.container.querySelector("select");
      await act(async () => {
        if (!(select instanceof HTMLSelectElement)) return;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
          select,
          value,
        );
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };
    await pickKind("image");
    await act(async () => {
      await vi.waitFor(() => {
        expect(page.container.textContent).toContain("海报.png");
      });
    });
    expect(page.container.textContent).not.toContain("访谈记录.md");
    // The kind is asked of the service, so the page it returns is already narrowed.
    expect(api.listSpace).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "image" }),
      expect.anything(),
    );
    expect(api.listSpace.mock.lastCall?.[0]).not.toHaveProperty("cursor");
    await pickKind("");
    await act(async () => {
      await vi.waitFor(() => {
        expect(page.container.textContent).toContain("访谈记录.md");
      });
    });
  } finally {
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("opens a file beside the list instead of taking the list's place", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.listSpace.mockResolvedValue({
    items: [
      { ...artifact("经营简报.docx", "artifact-1"), botId: "bot-1" },
      { ...artifact("周报.md", "artifact-2"), botId: "bot-1" },
    ],
    nextCursor: null,
  });
  const opened: OpenDocument[] = [];
  const page = await renderArtifacts("/app/artifacts/artifact-1", (document) =>
    opened.push(document),
  );
  try {
    // The panel is asked for the file, by the id the address names.
    expect(opened).toEqual([
      expect.objectContaining({
        kind: "artifact",
        artifactId: "artifact-1",
        name: "经营简报.docx",
        target: { botId: "bot-1" },
      }),
    ]);
    // Both files stay on screen: opening one no longer replaces the shelf with a reader.
    expect(page.container.textContent).toContain("经营简报.docx");
    expect(page.container.textContent).toContain("周报.md");
    // The row that is open beside the list says so.
    expect(page.container.querySelector('a[aria-current="true"]')).not.toBeNull();
    expect(page.container.querySelectorAll('a[aria-current="true"]').length).toBe(1);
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
    if (buttons.some((button) => button.textContent?.trim() === "Copy path")) return buttons;
  }
  throw new Error(`no menu for ${name}`);
}

it("offers copy, copy path, open folder and delete on a file", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.setItem("livingbot:artifacts-view-mode", "list");
  const path = "/Users/someone/workspace/季度复盘.md";
  api.listSpace.mockResolvedValue({
    items: [{ ...artifact("季度复盘.md", "artifact-1"), localPath: path }],
    nextCursor: null,
  });
  const { copyText } = await import("../lib/copy-text");
  const page = await renderArtifacts();
  try {
    const verbs = menuOf(page.container, "季度复盘.md").map((button) => button.textContent?.trim());
    for (const verb of ["Copy", "Copy path", "Show in folder", "Delete"]) {
      expect(verbs).toContain(verb);
    }
    const copyPath = menuOf(page.container, "季度复盘.md").find(
      (button) => button.textContent?.trim() === "Copy path",
    );
    await act(async () => copyPath?.click());
    expect(copyText).toHaveBeenCalledWith(path);
  } finally {
    window.localStorage.removeItem("livingbot:artifacts-view-mode");
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});

it("starts picking when a row is held, then deletes what was picked", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.setItem("livingbot:artifacts-view-mode", "list");
  api.listSpace.mockResolvedValue({
    items: [artifact("Alpha notes", "artifact-1"), artifact("Beta report", "artifact-2")],
    nextCursor: null,
  });
  api.remove.mockResolvedValue(undefined);
  const page = await renderArtifacts();
  try {
    expect(page.container.textContent).not.toContain("selected");
    const anchor = [...page.container.querySelectorAll("a")].find((node) =>
      node.textContent?.includes("Alpha notes"),
    );
    const trigger = anchor?.parentElement;
    if (!trigger) throw new Error("no row to hold");
    await act(async () => {
      trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    expect(page.container.textContent).toContain("1 selected");
    // Holding one row must not also navigate, so the file is still on screen.
    expect(page.container.textContent).toContain("Alpha notes");

    const deleteButton = [...page.container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Delete",
    );
    await act(async () => deleteButton?.click());
    expect(page.container.textContent).toContain("Delete 1 selected file?");
    // The toolbar and the confirming dialog both say Delete; the dialog is the later one.
    const confirm = [...page.container.querySelectorAll("button")]
      .filter((button) => button.textContent?.trim() === "Delete")
      .at(-1);
    await act(async () => confirm?.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(api.remove).toHaveBeenCalledWith({ artifactId: "artifact-1" });
    expect(page.container.textContent).not.toContain("Alpha notes");
    expect(page.container.textContent).toContain("Beta report");
  } finally {
    window.localStorage.removeItem("livingbot:artifacts-view-mode");
    await page.cleanup();
    vi.unstubAllGlobals();
  }
});
