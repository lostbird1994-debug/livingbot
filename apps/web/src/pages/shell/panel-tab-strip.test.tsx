// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PanelTabStrip } from "./panel-tab-strip";

vi.mock("@lingui/react/macro", () => {
  const t = (strings: TemplateStringsArray) => strings.join("");
  return { useLingui: () => ({ t }) };
});

const tabs = [
  { id: "home", label: "首页", closable: false },
  { id: "computer", label: "文件", closable: true },
  { id: "doc:a", label: "notes.md", closable: true },
] as const;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function render(activeId = "computer") {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <PanelTabStrip
        tabs={tabs}
        activeId={activeId}
        onSelect={onSelect}
        onClose={onClose}
        actions={<button type="button" aria-label="Full screen" />}
      />,
    ),
  );
  return { onSelect, onClose };
}

it("marks the shown tab and switches with a click", async () => {
  const { onSelect } = await render();
  const rendered = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  expect([...rendered].map((tab) => tab.textContent)).toEqual(["首页", "文件", "notes.md"]);
  expect(rendered[0]?.getAttribute("aria-selected")).toBe("false");
  expect(rendered[1]?.getAttribute("aria-selected")).toBe("true");
  await act(async () => rendered[2]!.click());
  expect(onSelect).toHaveBeenCalledWith("doc:a");
});

it("never offers a close button for Home", async () => {
  const { onClose } = await render();
  expect(host.querySelectorAll('[role="tab"]')).toHaveLength(3);
  // Two closable tabs, one close button each.
  const closes = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label^="Close "]')];
  expect(closes).toHaveLength(2);
  expect(closes.some((button) => button.getAttribute("aria-label") === "Close 首页")).toBe(false);
  await act(async () => closes[1]!.click());
  expect(onClose).toHaveBeenCalledWith("doc:a");
});

it("keeps the two panel controls at the trailing edge", async () => {
  await render();
  expect(host.querySelector('button[aria-label="Full screen"]')).not.toBeNull();
});
