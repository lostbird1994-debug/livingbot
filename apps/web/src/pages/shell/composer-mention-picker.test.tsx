// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ComposerMention } from "@livingbot/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const warehouseApi = vi.hoisted(() => ({
  listSources: vi.fn(),
}));

vi.mock("../warehouse/api", () => warehouseApi);

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

import { runDayKey, runDayLabel } from "../../lib/task-board";
import type { WarehouseSource } from "../warehouse/types";
import { Composer } from "./composer";

let root: Root | null = null;
let queryClient: QueryClient;
let container: HTMLDivElement | null = null;
let composerProps: ComponentProps<typeof Composer>;

const bob: ComposerMention = { kind: "bot", id: "bot-2", name: "Bob" };

const folderSource: WarehouseSource = {
  id: "src_folder",
  name: "随手记",
  kind: "local_dir",
  locator: "/Users/me/notes",
  botIds: [],
  status: "ok",
  missed: 0,
  stats: {},
  meta: {},
  createdAt: "2026-01-01T00:00:00.000Z",
  organize: {
    sourceId: "src_folder",
    status: "ok",
    active: {
      title: "项目笔记",
      tags: [],
      pitch: "每周会议纪要",
      guide: "guide",
      highlights: [],
      botIds: [],
    },
  },
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= () =>
    ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  i18n.load("en", {});
  i18n.activate("en");
  warehouseApi.listSources.mockReset();
  warehouseApi.listSources.mockResolvedValue([]);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  localStorage.clear();
  vi.clearAllMocks();
});

function renderComposer(
  onSend: ComponentProps<typeof Composer>["onSend"],
  overrides: Partial<ComponentProps<typeof Composer>> = {},
) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  composerProps = {
    artifactTarget: { botId: "bot-1" },
    activeName: "Ada",
    running: false,
    pendingAttachments: [],
    attachmentNotice: null,
    sendError: null,
    onOpenModels: () => {},
    onOpenConnections: () => {},
    runError: null,
    runErrorId: null,
    onRunErrorPresented: () => {},
    onDismissError: () => {},
    sending: false,
    fileInputRef: createRef(),
    onAttachmentPick: () => true,
    onRemoveAttachment: () => {},
    onSend,
    onStop: async () => {},
    draftKey: "bot:bot-1",
    enterToSend: true,
    mentionTargets: [bob],
    agentSkills: [],
    ...overrides,
  };
  rerenderComposer({});
  const textarea = container.querySelector("textarea");
  if (!textarea) throw new Error("composer textarea not found");
  return textarea;
}

function rerenderComposer(overrides: Partial<ComponentProps<typeof Composer>>) {
  composerProps = { ...composerProps, ...overrides };
  act(() =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <Composer {...composerProps} />
      </QueryClientProvider>,
    ),
  );
}

function typeInto(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(textarea, value);
  textarea.selectionStart = value.length;
  textarea.selectionEnd = value.length;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => {
    (element as HTMLElement).click();
  });
  await flush();
}

function option(label: string): HTMLButtonElement | null {
  return (
    container?.querySelector<HTMLButtonElement>(
      `[role="option"][aria-label="${label.replace(/"/g, '\\"')}"]`,
    ) ?? null
  );
}

describe("composer @ picker", () => {
  it("shows every bot and group without truncating at ten", () => {
    const bots: ComposerMention[] = Array.from({ length: 14 }, (_, index) => ({
      kind: "bot",
      id: `bot-${index}`,
      name: `Bot${String(index).padStart(2, "0")}`,
    }));
    const group: ComposerMention = { kind: "group", id: "group-1", name: "Planning" };
    const textarea = renderComposer(vi.fn(), {
      mentionTargets: [...bots, group],
    });
    typeInto(textarea, "@");
    const options = container?.querySelectorAll('[data-testid="mention-picker"] [role="option"]');
    expect(options).toHaveLength(15);
    expect(option("Bot13")).not.toBeNull();
    expect(option("Planning")).not.toBeNull();
    // The menu was opened by typing `@`; rows do not repeat it.
    expect(container?.querySelector('[role="option"]')?.textContent).not.toContain("@");
  });

  it("keeps connectors behind a category instead of listing them at the top level", async () => {
    const connector: ComposerMention = {
      kind: "connector",
      id: "conn-1",
      name: "QQ 邮箱",
      authStatus: "connected",
      connectionId: "conn-1",
      subtitle: "Connected",
    };
    const textarea = renderComposer(vi.fn(), {
      mentionTargets: [bob, connector],
    });
    typeInto(textarea, "@");
    const top = container?.querySelector('[data-testid="mention-picker"]');
    expect(top?.querySelectorAll('[role="option"]')).toHaveLength(2);
    expect(option("QQ 邮箱")).toBeNull();
    const category = option("Connectors");
    expect(category?.textContent).toContain("1");
    expect(category?.querySelector(".lucide-puzzle")).not.toBeNull();
    await click(category);
    const submenu = container?.querySelector('[data-testid="mention-submenu"]');
    expect(submenu).not.toBeNull();
    await click(option("QQ 邮箱"));
    expect(textarea.value).toBe("@QQ 邮箱 ");
  });

  it("orders routines like the task panel: day sections, then on-demand and paused", async () => {
    const now = Date.now();
    const firstIso = new Date(now + 60_000).toISOString();
    const secondIso = new Date(now + 26 * 3600_000).toISOString();
    const routines: ComposerMention[] = [
      { kind: "routine", id: "paused", name: "Paused one", active: false, nextRunAt: null },
      { kind: "routine", id: "on-demand", name: "On demand", active: true, nextRunAt: null },
      { kind: "routine", id: "later", name: "Later", active: true, nextRunAt: secondIso },
      { kind: "routine", id: "earlier", name: "Earlier", active: true, nextRunAt: firstIso },
    ];
    const textarea = renderComposer(vi.fn(), { mentionTargets: [bob, ...routines] });
    typeInto(textarea, "@");
    await click(option("Routines"));
    const submenu = container?.querySelector('[data-testid="mention-submenu"]');
    const labels = [...(submenu?.querySelectorAll('[role="option"]') ?? [])].map((row) =>
      row.getAttribute("aria-label"),
    );
    expect(labels).toEqual(["Earlier", "Later", "On demand", "Paused one"]);
    expect(submenu?.textContent).toContain(runDayLabel(runDayKey(firstIso)));
    expect(submenu?.textContent).toContain(runDayLabel(runDayKey(secondIso)));
    expect(submenu?.textContent).toContain("Not on a schedule");
    expect(submenu?.textContent).toContain("Paused");
  });

  it("gives the routine category row a leading clock icon", () => {
    const routine: ComposerMention = { kind: "routine", id: "r1", name: "Digest", subtitle: "Daily" };
    const textarea = renderComposer(vi.fn(), { mentionTargets: [bob, routine] });
    typeInto(textarea, "@");
    const category = option("Routines");
    expect(category?.querySelector(".lucide-clock")).not.toBeNull();
  });

  it("groups routines under a second-level panel that lists all of them", async () => {
    const routines: ComposerMention[] = Array.from({ length: 12 }, (_, index) => ({
      kind: "routine",
      id: `routine-${index}`,
      name: `Routine${String(index).padStart(2, "0")}`,
      subtitle: "Daily 09:00",
    }));
    const textarea = renderComposer(vi.fn(), {
      mentionTargets: [bob, ...routines],
    });
    typeInto(textarea, "@");
    const top = container?.querySelector('[data-testid="mention-picker"]');
    expect(top?.querySelectorAll('[role="option"]')).toHaveLength(2);
    const category = option("Routines");
    expect(category?.textContent).toContain("12");
    await click(category);
    const submenu = container?.querySelector('[data-testid="mention-submenu"]');
    expect(submenu).not.toBeNull();
    expect(submenu?.getAttribute("aria-label")).toBe("Routines");
    expect(submenu?.querySelectorAll('[role="option"]')).toHaveLength(12);
    await click(option("Routine11"));
    expect(textarea.value).toBe("@Routine11 ");
    expect(container?.querySelector('[data-testid="mention-chip"]')?.getAttribute("data-mention-kind")).toBe(
      "routine",
    );
  });

  it("opens a routine submenu from the keyboard and collapses it with Escape", async () => {
    const routine: ComposerMention = { kind: "routine", id: "r1", name: "Digest", subtitle: "Daily" };
    const textarea = renderComposer(vi.fn(), { mentionTargets: [bob, routine] });
    typeInto(textarea, "@");
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(container?.querySelector('[data-testid="mention-submenu"]')).not.toBeNull();
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container?.querySelector('[data-testid="mention-submenu"]')).toBeNull();
    expect(container?.querySelector('[data-testid="mention-picker"]')).not.toBeNull();
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(container?.querySelector('[data-testid="mention-submenu"]')).not.toBeNull();
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(textarea.value).toBe("@Digest ");
  });

  it("lists outputs and inserts one as an artifact chip", async () => {
    const listArtifacts = vi.fn(async (query: string) => [
      {
        id: "art-1",
        name: query ? `报告-${query}.pdf` : "季度报告.pdf",
        mimeType: "application/pdf",
        size: 2048,
        workspacePath: "tasks/task-1/deliveries/art-1/季度报告.pdf",
      },
    ]);
    const onSend = vi.fn();
    const textarea = renderComposer(onSend, { mentionTargets: [], listArtifacts });
    typeInto(textarea, "@");
    await click(option("Outputs"));
    expect(listArtifacts).toHaveBeenCalledWith("");
    expect(option("季度报告.pdf")).not.toBeNull();
    // A search written before opening the category narrows what the output list asks for.
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    typeInto(textarea, "@rep");
    expect(option("Outputs")).not.toBeNull();
    await click(option("Outputs"));
    expect(listArtifacts).toHaveBeenLastCalledWith("rep");
    await click(option("报告-rep.pdf"));
    expect(textarea.value).toBe("@报告-rep.pdf ");
    expect(
      container?.querySelector('[data-testid="mention-chip"]')?.getAttribute("data-mention-kind"),
    ).toBe("artifact");

    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    const sent = onSend.mock.calls[0];
    expect(sent?.[0].trim()).toBe("@报告-rep.pdf");
    expect(sent?.[1]).toMatchObject([
      {
        kind: "artifact",
        id: "art-1",
        name: "报告-rep.pdf",
        mimeType: "application/pdf",
        workspacePath: "tasks/task-1/deliveries/art-1/季度报告.pdf",
      },
    ]);
  });

  it("lists warehouse sources and sends the selected one with this message only", async () => {
    warehouseApi.listSources.mockResolvedValue([folderSource]);
    const onSend = vi.fn();
    const textarea = renderComposer(onSend, {
      contextSourceTarget: { conversationId: "conv-1", botId: "bot-1" },
    });
    await flush();
    typeInto(textarea, "@");
    const category = option("Warehouse sources");
    expect(category).not.toBeNull();
    await click(category);
    const submenu = container?.querySelector('[data-testid="mention-submenu"]');
    expect(submenu?.querySelectorAll('[role="option"]')).toHaveLength(1);
    const sourceOption = option("项目笔记");
    expect(sourceOption).not.toBeNull();
    await click(sourceOption);
    // Picking a source attaches it as a chip and cleans up the `@` trigger from the draft.
    expect(textarea.value).toBe("");
    expect(container?.querySelector('[data-testid="mention-chip"]')).toBeNull();
    expect(
      container?.querySelector('[data-testid="context-source-chip"]')?.textContent,
    ).toContain("项目笔记");

    // Sending attaches the picks to this message and clears the chip for the next one.
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0]?.[5]).toEqual(["src_folder"]);
    expect(onSend.mock.calls[0]?.[6]).toEqual([
      { id: "src_folder", title: "项目笔记", kind: "local_dir" },
    ]);
    expect(container?.querySelector('[data-testid="context-source-chip"]')).toBeNull();
  });

  it("draws each warehouse source with the icon of its kind", async () => {
    const tableSource: WarehouseSource = {
      ...folderSource,
      id: "src_table",
      name: "销售表",
      kind: "feishu_bitable",
    };
    const webSource: WarehouseSource = { ...folderSource, id: "src_web", name: "官网", kind: "web" };
    warehouseApi.listSources.mockResolvedValue([folderSource, tableSource, webSource]);
    const textarea = renderComposer(vi.fn(), {
      mentionTargets: [],
      contextSourceTarget: { conversationId: "conv-1", botId: "bot-1" },
    });
    await flush();
    typeInto(textarea, "@");
    await click(option("Warehouse sources"));
    const submenu = container?.querySelector('[data-testid="mention-submenu"]');
    const rows = [...(submenu?.querySelectorAll('[role="option"]') ?? [])];
    expect(rows).toHaveLength(3);
    expect(rows[0]?.querySelector(".lucide-folder")).not.toBeNull();
    expect(rows[1]?.querySelector(".lucide-table-2, .lucide-table2")).not.toBeNull();
    expect(rows[2]?.querySelector(".lucide-globe")).not.toBeNull();
  });
});
