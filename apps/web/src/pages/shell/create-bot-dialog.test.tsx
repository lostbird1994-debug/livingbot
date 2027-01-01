// @vitest-environment jsdom

import { botTemplate } from "@livingbot/contracts";
import { companionAvatarForCode } from "@livingbot/core";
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
  options: {
    preset?: CreateBotPreset;
    existingNames?: string[];
    onOpenTemplates?: () => void;
  } = {},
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

/** 默认入口先给「工作搭子 / 虚拟伙伴」两张卡；有模板或用途预设时跳过这一步。 */
async function enterWork() {
  const card = document.querySelector<HTMLButtonElement>('[data-testid="create-bot-kind-work"]');
  if (card) await click(card);
}

describe("CreateBotDialog", () => {
  it("creates only once the name is not blank", async () => {
    const onCreate = vi.fn(async (_input: CreateBotDialogInput) => undefined);
    await render(onCreate);
    await enterWork();
    const submit = document.querySelector<HTMLButtonElement>('[data-testid="create-bot-submit"]')!;
    expect(submit.disabled).toBe(false);
    await click(submit);
    expect(onCreate).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("请填写名字");
    await typeInto(nameInput(), "   ");
    await click(submit);
    expect(onCreate).not.toHaveBeenCalled();
    await typeInto(nameInput(), "  Scout  ");
    const previewCharacter = document
      .querySelector('[data-testid="create-bot-avatar-button"] .livingbot-companion-avatar')
      ?.getAttribute("data-character");
    await click(submit);
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Scout", avatarSet: "organic" }),
    );
    const created = onCreate.mock.lastCall?.[0];
    // The created bot stores the animal the dialog previewed, so it keeps it after creation.
    expect(created?.id).toBeUndefined();
    expect(created?.color).toMatch(/::mate_\d+$/);
    const pinned = Number(created!.color.split("::mate_")[1]);
    expect(companionAvatarForCode(pinned)?.id).toBe(previewCharacter);
  });

  it("sends the typed identity as instructions", async () => {
    const onCreate = vi.fn(async (_input: CreateBotDialogInput) => undefined);
    await render(onCreate);
    await enterWork();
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
      color: expect.stringMatching(new RegExp(`^${template.color}::mate_\\d+$`)),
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
    await enterWork();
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
    await enterWork();
    expect(button("模板").textContent).toContain("模板");
    await typeInto(nameInput(), "Scout");
    expect(() => button("模板")).toThrow();
  });

  it("starts with two kind cards and creates a companion from a persona card", async () => {
    const onCreate = vi.fn(async (_input: CreateBotDialogInput) => undefined);
    await render(onCreate);
    expect(document.querySelector('[data-testid="create-bot-kind-work"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="create-bot-kind-companion"]')).not.toBeNull();
    expect(nameInput()).toBeNull();
    await click(
      document.querySelector<HTMLButtonElement>('[data-testid="create-bot-kind-companion"]')!,
    );
    expect(document.querySelector('[data-testid="companion-persona-ache"]')).not.toBeNull();
    await click(
      document.querySelector<HTMLButtonElement>('[data-testid="companion-persona-ache"]')!,
    );
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "companion", personaId: "ache", name: "阿澈" }),
    );
  });

  it("uploads a local image as the new bot's avatar", async () => {
    const uploaded = "data:image/webp;base64,UklGRg==";
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    const originalToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const originalFileReader = globalThis.FileReader;
    const originalImage = globalThis.Image;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      beginPath: () => undefined,
      arc: () => undefined,
      clip: () => undefined,
      drawImage: () => undefined,
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => uploaded);
    class FakeFileReader {
      onload: ((event: { target: { result: string } }) => void) | null = null;
      result: string | null = null;
      readAsDataURL() {
        this.result = "data:image/png;base64,AAAA";
        this.onload?.({ target: { result: this.result } });
      }
    }
    class FakeImage {
      onload: (() => void) | null = null;
      width = 512;
      height = 512;
      set src(_value: string) {
        this.onload?.();
      }
    }
    globalThis.FileReader = FakeFileReader as unknown as typeof FileReader;
    globalThis.Image = FakeImage as unknown as typeof Image;
    try {
      const onCreate = vi.fn(async (_input: CreateBotDialogInput) => undefined);
      await render(onCreate);
      await enterWork();
      await typeInto(nameInput(), "Scout");
      await click(button("更换头像"));
      const uploadTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (tab) => tab.textContent?.trim() === "本地上传",
      );
      expect(uploadTab).toBeDefined();
      await click(uploadTab!);
      const area = document.querySelector<HTMLButtonElement>('[aria-label="Image upload area"]');
      expect(area).not.toBeNull();
      const fileInput = area!.querySelector<HTMLInputElement>('input[type="file"]')!;
      expect(fileInput.accept).toBe("image/*");
      const file = new File([new Uint8Array([1, 2, 3])], "avatar.png", { type: "image/png" });
      Object.defineProperty(fileInput, "files", { value: [file] });
      await act(async () => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await click(document.querySelector<HTMLButtonElement>('[data-testid="create-bot-submit"]')!);
      expect(onCreate.mock.lastCall?.[0]?.color).toBe(uploaded);
    } finally {
      HTMLCanvasElement.prototype.getContext = originalGetContext;
      HTMLCanvasElement.prototype.toDataURL = originalToDataURL;
      globalThis.FileReader = originalFileReader;
      globalThis.Image = originalImage;
    }
  });

  it("creates a companion from a random persona", async () => {
    const onCreate = vi.fn(async (_input: CreateBotDialogInput) => undefined);
    await render(onCreate);
    await click(
      document.querySelector<HTMLButtonElement>('[data-testid="create-bot-kind-companion"]')!,
    );
    await click(
      document.querySelector<HTMLButtonElement>('[data-testid="companion-persona-random"]')!,
    );
    const created = onCreate.mock.lastCall?.[0];
    expect(created).toMatchObject({ kind: "companion" });
    expect(["ache", "xiaoman", "linzhi", "laozhou"]).toContain(created?.personaId);
  });
});
