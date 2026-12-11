// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@livingbot/ui-web", () => ({
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
}));

import { getSpaceRules, hydrateSpaceRules } from "../lib/space-rules";
import { SpaceRulesSection } from "./SpaceRulesSection";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  hydrateSpaceRules({});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(space: { id: string; name: string }) {
  act(() => root.render(<SpaceRulesSection space={space} />));
}

function badge() {
  return container.querySelector('[data-testid="inheritance-badge"]')!;
}

function input() {
  return container.querySelector<HTMLTextAreaElement>('[data-testid="space-rules-input"]')!;
}

/** A real edit: React tracks the value node the browser would have updated. */
async function type(text: string) {
  const field = input();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Leaving the field is what commits; React reports it as focusout. */
async function blur() {
  await act(async () => {
    input().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

describe("workspace rules", () => {
  it("starts out following the shared rules", () => {
    render({ id: "space-1", name: "客户项目" });
    expect(badge().textContent).toContain("跟随全局规则");
    expect(input().value).toBe("");
  });

  it("saves only this workspace's text and says it is its own", async () => {
    render({ id: "space-1", name: "客户项目" });
    await type("只读客户资料");
    await blur();
    expect(getSpaceRules()).toEqual({ "space-1": "只读客户资料" });
    expect(badge().textContent).toContain("本工作区有补充");
  });

  it("clearing the field goes back to following instead of leaving an empty copy", async () => {
    hydrateSpaceRules({ "space-1": "只读客户资料", "space-2": "另一个工作区" });
    render({ id: "space-1", name: "客户项目" });
    expect(badge().textContent).toContain("本工作区有补充");
    await type("");
    await blur();
    expect(getSpaceRules()).toEqual({ "space-2": "另一个工作区" });
    expect(badge().textContent).toContain("跟随全局规则");
  });

  it("shows the text another workspace saved without leaking it into this one", () => {
    hydrateSpaceRules({ "space-2": "别人的规则" });
    render({ id: "space-1", name: "客户项目" });
    expect(input().value).toBe("");
    expect(badge().textContent).toContain("跟随全局规则");
  });
});
