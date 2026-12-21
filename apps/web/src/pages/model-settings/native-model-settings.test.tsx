// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { readNativeModelSettings, saveNativeModelChain, probeNativeModels } = vi.hoisted(() => ({
  readNativeModelSettings: vi.fn(),
  saveNativeModelChain: vi.fn(),
  probeNativeModels: vi.fn(),
}));

vi.mock("./native-model-settings-api", () => ({
  readNativeModelSettings,
  saveNativeModelChain,
  probeNativeModels,
}));

vi.mock("../../components/ModelHeadersEditor", () => ({
  ModelHeadersEditor: () => <div data-testid="headers-editor" />,
}));

vi.mock("@livingbot/ui-web", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Button: ({ children, ...props }: ComponentProps<"button">) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    Label: ({ children, htmlFor }: { children?: ReactNode; htmlFor?: string }) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
    NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
    SectionHeading: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
    Spinner: () => <span>loading</span>,
    ModelThinkingOptions: ({ children }: { children?: ReactNode }) => (
      <div data-testid="advanced-settings">{children}</div>
    ),
  };
});

import { NativeModelSettings } from "./native-model-settings";

const initial = {
  configured: true,
  id: "local",
  model: "primary-model",
  baseUrl: "https://one.invalid/v1",
  api: "openai-completions" as const,
  hasKey: true,
  input: ["text" as const],
  models: [
    {
      id: "local",
      model: "primary-model",
      baseUrl: "https://one.invalid/v1",
      api: "openai-completions" as const,
      hasKey: true,
      input: ["text" as const],
    },
    {
      id: "local-2",
      model: "backup-model",
      baseUrl: "https://two.invalid/v1",
      api: "openai-responses" as const,
      hasKey: false,
      input: ["text" as const, "image" as const],
    },
  ],
};

function buttonByText(container: HTMLElement, text: string) {
  return [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

function buttonByLabel(container: HTMLElement, label: string) {
  const found = [...container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function inputByLabel(container: HTMLElement, text: string): HTMLInputElement {
  const found = [...container.querySelectorAll("input")].find(
    (input) => container.querySelector(`label[for="${input.id}"]`)?.textContent === text,
  );
  if (!found) throw new Error(`Missing field: ${text}`);
  return found;
}

async function changeInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function changeSelect(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<NativeModelSettings />);
  });
  await act(async () => {});
  return { container, root };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  readNativeModelSettings.mockReset();
  saveNativeModelChain.mockReset();
  probeNativeModels.mockReset();
  readNativeModelSettings.mockResolvedValue(initial);
  saveNativeModelChain.mockImplementation(async (models: typeof initial.models) => ({
    ...initial,
    models,
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("lists primary and fallback models in order and reorders them", async () => {
  const { container, root } = await render();
  const rows = [...container.querySelectorAll('[data-testid^="native-model-row-"]')];
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain("primary-model");
  expect(rows[0]?.textContent).toContain("常驻");
  expect(rows[1]?.textContent).toContain("backup-model");
  expect(rows[1]?.textContent).toContain("备用");

  await act(async () => {
    buttonByLabel(container, "下移 primary-model").click();
  });
  expect(saveNativeModelChain).toHaveBeenCalledWith([
    {
      id: "local-2",
      model: "backup-model",
      api: "openai-responses",
      baseUrl: "https://two.invalid/v1",
    },
    {
      id: "local",
      model: "primary-model",
      api: "openai-completions",
      baseUrl: "https://one.invalid/v1",
    },
  ]);
  expect(rows[0]?.textContent).toBeTruthy();
  await act(async () => root.unmount());
});

it("probes models from a base URL and saves the chosen one from a dropdown", async () => {
  probeNativeModels.mockResolvedValue({ models: ["model-a", "model-b"] });
  const { container, root } = await render();
  await act(async () => {
    buttonByText(container, "添加模型")?.click();
  });
  const form = container.querySelector('[data-testid="native-model-form"]');
  expect(form).toBeTruthy();
  await changeInput(inputByLabel(container, "服务地址（Base URL）"), "https://new.invalid/v1");
  await act(async () => {
    buttonByText(container, "探测模型")?.click();
  });
  expect(probeNativeModels).toHaveBeenCalledWith({
    baseUrl: "https://new.invalid/v1",
    api: "openai-completions",
  });
  const select = container.querySelector('select[aria-label="模型"]') as HTMLSelectElement | null;
  expect(select).toBeTruthy();
  expect([...(select?.options ?? [])].map((option) => option.value)).toContain("model-b");
  await changeSelect(select!, "model-b");
  await act(async () => {
    buttonByText(container, "保存模型")?.click();
  });
  expect(saveNativeModelChain).toHaveBeenCalledTimes(1);
  const sent = saveNativeModelChain.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
  expect(sent).toHaveLength(3);
  expect(sent[2]).toMatchObject({
    model: "model-b",
    api: "openai-completions",
    baseUrl: "https://new.invalid/v1",
    discover: true,
  });
  expect(sent[2]).not.toHaveProperty("id");
  expect(sent[2]).not.toHaveProperty("apiKey");
  await act(async () => root.unmount());
});

it("keeps at least one model in the chain", async () => {
  readNativeModelSettings.mockResolvedValue({
    ...initial,
    models: [initial.models[0]!],
  });
  const { container, root } = await render();
  expect(buttonByLabel(container, "移除 primary-model").disabled).toBe(true);
  expect(saveNativeModelChain).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
