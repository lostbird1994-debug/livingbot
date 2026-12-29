// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listSources: vi.fn(),
}));

vi.mock("../warehouse/api", () => api);

import type { WarehouseSource } from "../warehouse/types";
import {
  ContextSourceChips,
  ContextSourcePicker,
  ContextSourceTrigger,
  type ContextSourceTarget,
  useComposerContextSources,
} from "./context-sources";

const folder: WarehouseSource = {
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
      guide: "很长的说明书",
      highlights: [],
      botIds: [],
    },
  },
};

const web: WarehouseSource = {
  id: "src_web",
  name: "使用手册",
  kind: "web",
  locator: "https://example.com/docs",
  botIds: [],
  status: "ok",
  missed: 0,
  stats: {},
  meta: {},
  createdAt: "2026-01-02T00:00:00.000Z",
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  api.listSources.mockReset();
  api.listSources.mockResolvedValue([folder, web]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function Harness({ target }: { target?: ContextSourceTarget }) {
  const controller = useComposerContextSources(target);
  return (
    <div>
      <ContextSourceChips controller={controller} />
      <ContextSourcePicker controller={controller} />
      <ContextSourceTrigger controller={controller} />
    </div>
  );
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render(target?: ContextSourceTarget) {
  act(() => root!.render(<Harness target={target} />));
  await flush();
}

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => {
    (element as HTMLElement).click();
  });
  await flush();
}

function searchInput(): HTMLInputElement | null {
  return container?.querySelector('[data-testid="context-source-search"]') ?? null;
}

function setSearch(value: string) {
  const input = searchInput();
  expect(input).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input!, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function chips(): (string | null)[] {
  return Array.from(container?.querySelectorAll('[data-testid="context-source-chip"]') ?? []).map(
    (chip) => chip.textContent,
  );
}

describe("composer context sources", () => {
  it("hides the picker until a private conversation is attached", async () => {
    await render(undefined);
    expect(container?.querySelector('[data-testid="context-source-trigger"]')).toBeNull();
    expect(api.listSources).not.toHaveBeenCalled();
  });

  it("searches, selects and removes sources as one-message chips", async () => {
    await render({ conversationId: "conv-1", botId: "bot-1" });
    expect(chips()).toEqual([]);

    await click(container!.querySelector('[data-testid="context-source-trigger"]'));
    expect(container?.querySelector('[data-testid="context-source-picker"]')).not.toBeNull();
    const options = () =>
      Array.from(container?.querySelectorAll('[data-testid="context-source-option"]') ?? []);
    expect(options()).toHaveLength(2);
    expect(options()[0]?.getAttribute("aria-selected")).toBe("false");
    expect(options()[1]?.textContent).toContain("使用手册");

    // Search narrows the list by title and summary.
    setSearch("手册");
    expect(options()).toHaveLength(1);
    expect(options()[0]?.textContent).toContain("使用手册");

    await click(options()[0] ?? null);
    expect(chips()).toEqual(["使用手册"]);
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");

    // Removing a chip unpins it without leaving the picker.
    await click(container!.querySelector('button[aria-label="移除语境来源 使用手册"]'));
    expect(chips()).toEqual([]);
  });

  it("closes when clicking outside the panel, but not on the trigger", async () => {
    await render({ conversationId: "conv-1", botId: "bot-1" });
    const trigger = container!.querySelector('[data-testid="context-source-trigger"]');
    await click(trigger);
    expect(container?.querySelector('[data-testid="context-source-picker"]')).not.toBeNull();

    act(() => {
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    await flush();
    expect(container?.querySelector('[data-testid="context-source-picker"]')).toBeNull();
  });

  it("clears and restores the turn's picks", async () => {
    function Controls() {
      const controller = useComposerContextSources({ conversationId: "conv-1", botId: "bot-1" });
      return (
        <div>
          <ContextSourceChips controller={controller} />
          <button data-testid="pick" type="button" onClick={() => controller.selectSource(folder)}>
            pick
          </button>
          <button data-testid="clear" type="button" onClick={controller.clear}>
            clear
          </button>
          <button data-testid="restore" type="button" onClick={() => controller.restore(["src_folder"])}>
            restore
          </button>
        </div>
      );
    }
    act(() => root!.render(<Controls />));
    await flush();
    await click(container!.querySelector('[data-testid="pick"]'));
    expect(chips()).toEqual(["项目笔记"]);
    await click(container!.querySelector('[data-testid="clear"]'));
    expect(chips()).toEqual([]);
    await click(container!.querySelector('[data-testid="restore"]'));
    expect(chips()).toEqual(["项目笔记"]);
  });
});
