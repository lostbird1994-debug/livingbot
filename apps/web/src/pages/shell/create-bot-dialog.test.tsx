// @vitest-environment jsdom

import { botTemplate } from "@livingbot/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateBotDialogInput, CreateBotPreset } from "./create-bot-dialog";

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

import { CreateBotDialog } from "./create-bot-dialog";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(
  onCreate: (input: CreateBotDialogInput) => Promise<void>,
  options: { preset?: CreateBotPreset; existingNames?: string[]; onOpenTemplates?: () => void } = {},
) {
  await act(async () => {
    root.render(
      <CreateBotDialog
        onCancel={() => undefined}
        onCreate={onCreate}
        preset={options.preset}
        existingNames={options.existingNames}
        onOpenTemplates={options.onOpenTemplates}
      />,
    );
  });
}

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.getAttribute("aria-label") === name || element.textContent === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

function nameInput() {
  return document.querySelector<HTMLInputElement>('input[aria-label="名字"]')!;
}

function purposeInput() {
  return document.querySelector<HTMLTextAreaElement>('textarea[aria-label="它是谁、做什么"]')!;
}

async function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set?.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

describe("CreateBotDialog", () => {
  it("creates only once the name is not blank", async () => {
    const onCreate = vi.fn(async (_input: CreateBotDialogInput) => undefined);
    await render(onCreate);
    const submit = document.querySelector<HTMLButtonElement>('[data-testid="create-bot-submit"]')!;
    expect(submit.disabled).toBe(false);
    await click(submit);
    expect(onCreate).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("请填写名字");
    await typeInto(nameInput(), "   ");
    await click(submit);
    expect(onCreate).not.toHaveBeenCalled();
    await typeInto(nameInput(), "  Scout  ");
    await click(submit);
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Scout", avatarSet: "organic" }),
    );
    expect(onCreate.mock.lastCall?.[0]).not.toHaveProperty("id");
  });

  it("sends the typed identity as instructions", async () => {
    const onCreate = vi.fn(async (_input: CreateBotDialogInput) => undefined);
    await render(onCreate);
    await typeInto(nameInput(), "Scout");
    await typeInto(purposeInput(), "帮我跟踪每天的发布");
    await click(document.querySelector<HTMLButtonElement>('[data-testid="create-bot-submit"]')!);
    expect(onCreate.mock.lastCall?.[0]).toMatchObject({
      name: "Scout",
      instructions: "帮我跟踪每天的发布",
    });
  });

  it("prefills a template's bot name, identity and skills", async () => {
    const onCreate = vi.fn(async (_input: CreateBotDialogInput) => undefined);
    const template = botTemplate("pr-review")!;
    await render(onCreate, { preset: { templateId: template.id } });
    expect(nameInput().value).toBe(template.name);
    expect(purposeInput().value).toContain(template.does);
    expect(document.querySelector('[data-testid="bot-template-parts"]')?.textContent).toContain(
      "1 个技能",
    );
    await click(document.querySelector<HTMLButtonElement>('[data-testid="create-bot-submit"]')!);
    expect(onCreate.mock.lastCall?.[0]).toMatchObject({
      name: template.name,
      templateId: template.id,
      keptSkills: [...template.skills],
      color: template.color,
    });
  });

  it("avoids a name another bot already has when starting from a template", async () => {
    const template = botTemplate("pr-review")!;
    await render(async () => undefined, {
      preset: { templateId: template.id },
      existingNames: [template.name],
    });
    expect(nameInput().value).toBe(`${template.name} 2`);
  });

  it("carries a purpose preset into the identity box", async () => {
    await render(async () => undefined, { preset: { purpose: "整理每周反馈" } });
    expect(purposeInput().value).toBe("整理每周反馈");
  });

  it("shows the error and stays open when creating fails", async () => {
    await render(async () => {
      throw new Error("Bot limit reached");
    });
    await typeInto(nameInput(), "Scout");
    await click(document.querySelector<HTMLButtonElement>('[data-testid="create-bot-submit"]')!);
    expect(document.querySelector('[data-testid="create-bot-error"]')?.textContent).toBe(
      "Bot limit reached",
    );
    expect(document.querySelector('[data-testid="create-bot-dialog"]')).not.toBeNull();
  });

  it("offers the template library only before anything is typed", async () => {
    const onOpenTemplates = vi.fn();
    await render(async () => undefined, { onOpenTemplates });
    expect(button("模板").textContent).toContain("模板");
    await typeInto(nameInput(), "Scout");
    expect(() => button("模板")).toThrow();
  });
});
