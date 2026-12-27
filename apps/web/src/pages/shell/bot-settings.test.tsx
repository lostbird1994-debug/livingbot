// @vitest-environment jsdom

import type { Bot } from "@livingbot/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adoptConnection, forgetConnection } from "../../lib/local-workbench";

vi.mock("../../lib/rpc", () => {
  const rpc = {
    voice: { voices: vi.fn(async () => []) },
    models: {
      credentials: vi.fn(async () => []),
      list: vi.fn(async () => []),
    },
    me: vi.fn(async () => ({})),
  };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
  };
});
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@livingbot/ui-web", () => ({
  Disclosure: ({ summary, children }: { summary: ReactNode; children: ReactNode }) => (
    <details>
      <summary>{summary}</summary>
      {children}
    </details>
  ),
  SectionHeading: ({ variant, ...props }: ComponentProps<"h3"> & { variant?: string }) => (
    <h3 data-variant={variant} {...props} />
  ),
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
  Switch: ({
    checked,
    onCheckedChange,
    ...props
  }: ComponentProps<"button"> & {
    checked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange?.(!checked)}
      {...props}
    />
  ),
  Toggle: ({
    pressed: _pressed,
    onPressedChange: _onPressedChange,
    ...props
  }: ComponentProps<"button"> & {
    pressed?: boolean;
    onPressedChange?: (pressed: boolean) => void;
    variant?: string;
  }) => <button type="button" {...props} />,
  Tabs: ({
    value: _value,
    onValueChange: _onValueChange,
    ...props
  }: ComponentProps<"div"> & { value?: string; onValueChange?: (value: string) => void }) => (
    <div {...props} />
  ),
  TabsList: (props: ComponentProps<"div">) => <div role="tablist" {...props} />,
  TabsTrigger: ({ value: _value, ...props }: ComponentProps<"button"> & { value: string }) => (
    <button type="button" role="tab" {...props} />
  ),
  TabsContent: ({ value: _value, ...props }: ComponentProps<"div"> & { value: string }) => (
    <div {...props} />
  ),
}));
vi.mock("../ScratchpadSection", () => ({ ScratchpadSection: () => null }));
vi.mock("../KnowledgeSection", () => ({ KnowledgeSection: () => null }));
vi.mock("./avatar-studio-popover", () => ({ AvatarStudioPopover: () => null }));

import { BotSettings } from "./bot-panel";

const bot = {
  id: "bot-1",
  spaceId: "space-1",
  name: "Ada",
  title: "Helper",
  description: "Helps",
  instructions: "Helps",
  color: "ink",
  notifyOnFinish: true,
  pinned: false,
  sectionId: null,
  archivedAt: null,
  unread: false,
  parentBotId: null,
  memoryScope: null,
  threadId: "thread-1",
  preview: "",
  status: "idle",
  computerMode: "dedicated",
  updatedAt: "2026-09-01T00:00:00.000Z",
  createdAt: "2026-09-01T00:00:00.000Z",
  voiceId: null,
  autoSpeak: false,
  modelProvider: null,
  modelId: null,
  thinkingLevel: null,
  teamChatAmbientEnabled: false,
  teamChatRules: "",
  disabledBuiltinTools: ["remember"],
  webhookConfigured: false,
  spawnKey: null,
} as Bot;

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
});

type SavePatch = {
  disabledBuiltinTools?: string[];
  name?: string;
  title?: string;
  fleetManagement?: boolean;
};

function setField(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function submitToolName(input: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
}

async function renderSettings(
  onSave: (patch: SavePatch) => Promise<void>,
  currentBot = bot,
  page: ComponentProps<typeof BotSettings>["page"] = "role",
) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <BotSettings
          page={page}
          bot={currentBot}
          memoryProviderConfigured={false}
          onSave={onSave}
        />
      </QueryClientProvider>,
    );
  });
  await flush();
}

describe("BotSettings help", () => {
  it("keeps the read-aloud row labelled by its switch", async () => {
    await renderSettings(vi.fn(async () => undefined), bot, "voice");
    const speechToggle = container.querySelector<HTMLButtonElement>('[id$="-autoSpeak"]');
    const speechRow = speechToggle?.closest("label");
    expect(speechRow?.htmlFor).toBe(speechToggle?.id);
    expect(speechRow?.textContent).toContain("朗读回复");
    expect(speechRow?.lastElementChild).toBe(speechToggle);
  });

  it("shows the management subtitle without changing the management switch", async () => {
    const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
    await renderSettings(onSave, { ...bot, fleetManagement: false }, "tools");
    const label = [...container.querySelectorAll("label")].find(
      (entry) => entry.textContent === "Manage the bots it creates",
    );
    const toggle = document.getElementById(label?.htmlFor ?? "");
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    expect(container.querySelector('[aria-label="About Manage the bots it creates"]')).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
    await act(async () => toggle?.click());
    expect(onSave).toHaveBeenCalledWith({ fleetManagement: true });
  });
});

it("omits projected identity values on unrelated saves but commits explicit inline edits", async () => {
  const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
  await renderSettings(onSave, { ...bot, name: "Бот" }, "role");
  const textarea = container.querySelector<HTMLTextAreaElement>('textarea[id$="-description"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(textarea, "Updated description");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    textarea.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  expect(onSave.mock.calls[0]?.[0]).not.toHaveProperty("name");
  expect(onSave.mock.calls[0]?.[0]).toHaveProperty("description", "Updated description");
  await renderSettings(onSave, { ...bot, name: "Бот" }, "role");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Edit name"]')!.click(),
  );
  const input = container.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
  await act(async () => setField(input, "SupportBot2026"));
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(onSave.mock.calls[1]?.[0]).toMatchObject({ name: "SupportBot2026" });
});

it("keeps the notification and model rows accessible on their own pages", async () => {
  await renderSettings(vi.fn(async () => undefined), bot, "notifications");
  const notification = container.querySelector('label[for$="-notifyOnFinish"]');
  expect(notification?.textContent?.trim()).toBe("完成后通知");
  await renderSettings(vi.fn(async () => undefined), bot, "voice");
  expect(container.querySelector('label[for$="-notifyOnFinish"]')).toBeNull();
  await renderSettings(vi.fn(async () => undefined), bot, "model");
  const model = container.querySelector('label[for$="-model"]');
  expect(model?.className).toBe("sr-only");
});

it("treats cross-space communication as on unless turned off", async () => {
  const onSave = vi.fn<(patch: SavePatch) => Promise<void>>(async () => undefined);
  await renderSettings(onSave, bot, "tools");
  const toggle = container.querySelector<HTMLButtonElement>('[id$="-cross-space"]');
  expect(toggle?.getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle?.click());
  await flush();
  expect(onSave).toHaveBeenCalledWith({ crossSpaceCommunication: false });
});

it("hides unsupported cross-space and fleet permissions in local Bot settings", async () => {
  adoptConnection({ origin: "http://127.0.0.1:1234", token: "synthetic" });
  try {
    const onSave = vi.fn(async () => undefined);
    await renderSettings(onSave, bot, "tools");
    expect(container.querySelector('[id$="-cross-space"]')).toBeNull();
    expect(container.querySelector('[id$="-fleet-management"]')).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  } finally {
    forgetConnection();
  }
});
