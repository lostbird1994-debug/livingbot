// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemoryPreferences } from "../../../../packages/kernel-runtime/src/memory-settings.ts";
import type { CapabilityAuditSettingsView } from "../../../../packages/workbench/src/system-policy.ts";

const api = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock("../components/local-workbench/client", () => ({
  WorkbenchClient: class {
    request = api.request;
  },
}));

vi.mock("../lib/local-workbench", () => ({
  localConnection: async () => ({ origin: "http://local.test", token: "t" }),
}));

vi.mock("./LocalKnowledgeSettings", () => ({
  LocalKnowledgeSettings: () => null,
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.join("") }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@livingbot/ui-web", () => ({
  Button: ({ variant: _variant, ...props }: ComponentProps<"button"> & { variant?: string }) => (
    <button type="button" {...props} />
  ),
  Input: ({ className: _className, ...props }: ComponentProps<"input">) => <input {...props} />,
  Label: (props: ComponentProps<"label">) => <label {...props} />,
  NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  Switch: ({
    checked,
    onCheckedChange,
    ...props
  }: {
    checked: boolean;
    onCheckedChange: (next: boolean) => void;
    id?: string;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
}));

import { NativeAdvancedSettings, NativeMemorySettings } from "./NativeSystemSettings";

let memory: MemoryPreferences;
let audit: CapabilityAuditSettingsView;

function installApi() {
  memory = {
    enabled: true,
    frequency: "0 3 * * *",
    recallMode: "escalate",
    flushBeforeCompaction: false,
    timezone: "Asia/Shanghai",
  };
  audit = {
    id: "capability-audit",
    enabled: true,
    cadence: "daily",
    hour: 4,
    minute: 0,
    weekday: 1,
    timezone: "Asia/Shanghai",
    instructions: "",
    version: "capability-audit-v1",
    administrator: null,
  };
  api.request.mockImplementation(async (path: string, input?: Record<string, unknown>) => {
    if (path === "/api/memory-settings") {
      if (!input) return memory;
      memory = {
        ...memory,
        enabled: Boolean(input.enabled),
        recallMode: input.recallMode as MemoryPreferences["recallMode"],
        flushBeforeCompaction: Boolean(input.flushBeforeCompaction),
      };
      return memory;
    }
    if (path === "/api/system/advanced") {
      if (!input) return audit;
      audit = {
        ...audit,
        enabled: Boolean(input.enabled),
        cadence: input.cadence as CapabilityAuditSettingsView["cadence"],
        hour: Number(input.hour),
        minute: Number(input.minute),
        weekday: Number(input.weekday),
      };
      return audit;
    }
    throw new Error(`unexpected request ${path}`);
  });
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function mount(node: ReactNode) {
  installApi();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  await settle();
  return {
    container,
    close: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function buttonNamed(root: HTMLElement, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!found) throw new Error(`missing button ${text}`);
  return found;
}

function setSelect(select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("NativeSystemSettings", () => {
  it("saves the memory switches and recall select the moment they change", async () => {
    const view = await mount(<NativeMemorySettings />);
    try {
      const toggle = view.container.querySelector<HTMLButtonElement>("#memory-dreaming")!;
      await act(async () => toggle.click());
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/memory-settings", {
        enabled: false,
        cadence: "daily",
        hour: 3,
        minute: 0,
        weekday: 1,
        recallMode: "escalate",
        flushBeforeCompaction: false,
      });

      const recall = view.container.querySelector<HTMLSelectElement>(
        'select[aria-label="回答前检索历史记忆"]',
      )!;
      await act(async () => setSelect(recall, "always"));
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/memory-settings", expect.objectContaining({ enabled: false, recallMode: "always" }));

      await act(async () => view.container.querySelector<HTMLButtonElement>("#memory-flush")!.click());
      await settle();
      expect(api.request).toHaveBeenCalledWith(
        "/api/memory-settings",
        expect.objectContaining({ recallMode: "always", flushBeforeCompaction: true }),
      );
      expect(buttonNamed(view.container, "保存计划时间")).toBeTruthy();
    } finally {
      await view.close();
    }
  });

  it("rolls back the memory switch when the save fails", async () => {
    const view = await mount(<NativeMemorySettings />);
    try {
      api.request.mockRejectedValueOnce(new Error("保存失败"));
      const toggle = view.container.querySelector<HTMLButtonElement>("#memory-dreaming")!;
      await act(async () => toggle.click());
      await settle();
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(view.container.textContent).toContain("保存失败");
    } finally {
      await view.close();
    }
  });

  it("saves the capability audit switch immediately and keeps the schedule button", async () => {
    const view = await mount(<NativeAdvancedSettings />);
    try {
      const toggle = view.container.querySelector<HTMLButtonElement>("#ability-audit")!;
      await act(async () => toggle.click());
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/system/advanced", {
        enabled: false,
        cadence: "daily",
        hour: 4,
        minute: 0,
        weekday: 1,
        timezone: "Asia/Shanghai",
      });
      expect(buttonNamed(view.container, "保存计划时间")).toBeTruthy();
    } finally {
      await view.close();
    }
  });
});
