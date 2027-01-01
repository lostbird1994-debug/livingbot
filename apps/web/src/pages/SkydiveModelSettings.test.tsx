// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkydiveSettingsView } from "../../../../apps/workbench/src/skydive-settings.ts";
import type { SkydivePermissionsView } from "../../../../apps/workbench/src/skydive-permissions.ts";

const api = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock("./model-settings/native-model-settings-api", () => ({
  nativeModelRequest: api.request,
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
  NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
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

import { SkydiveModelSettings } from "./SkydiveModelSettings";

const modelView = {
  available: true,
  backendAlive: true,
  mode: "follow" as "follow" | "custom",
  global: { configured: true, baseUrl: "https://global.test/v1", model: "global-model", hasKey: true },
  custom: { baseUrl: "", model: "", hasKey: false },
  active: {
    baseUrl: "https://global.test/v1",
    model: "global-model",
    source: "follow" as "follow" | "custom",
  },
  backend: { baseUrl: "https://global.test/v1", model: "global-model" },
  status: { ok: true, syncedAt: 1 },
};

function baseModelView() {
  return structuredClone(modelView) as typeof modelView & { mode: "follow" | "custom" };
}

function baseSettings(): SkydiveSettingsView {
  return {
    available: true,
    backendAlive: true,
    asr: {
      mode: "local",
      endpoint: "https://api.siliconflow.cn/v1/audio/transcriptions",
      model: "FunAudioLLM/SenseVoiceSmall",
      hasKey: false,
    },
    wake: { enabled: false, word: "Sky", idleTimeoutS: 30 },
    general: {
      brainWsUrl: "ws://127.0.0.1:8790/v1/session",
      driveMode: true,
      routeCaptions: false,
      seeOwnWindow: false,
    },
    device: { target: "auto", adbSerial: "", adbDevices: [] },
  };
}

let settings: SkydiveSettingsView;
let permissions: SkydivePermissionsView;
let currentModel: ReturnType<typeof baseModelView>;

function installApi(
  options: {
    wakeEnabled?: boolean;
    backendAlive?: boolean;
    customModel?: { baseUrl: string; model: string; hasKey: boolean };
  } = {},
) {
  settings = baseSettings();
  settings.wake.enabled = Boolean(options.wakeEnabled);
  settings.backendAlive = options.backendAlive ?? true;
  currentModel = baseModelView();
  if (options.customModel) {
    currentModel.custom = options.customModel;
    currentModel.mode = "custom";
    currentModel.active = {
      baseUrl: options.customModel.baseUrl,
      model: options.customModel.model,
      source: "custom",
    };
  }
  permissions = {
    available: true,
    source: "daemon",
    accessibility: false,
    screenRecording: true,
  };
  api.request.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
    if (path === "/api/skydive/model-settings") {
      if (init?.method === "POST") {
        const body = init.body as {
          mode?: "follow" | "custom";
          baseUrl?: string;
          model?: string;
          apiKey?: string;
        };
        if (body.mode === "custom") {
          const custom = {
            baseUrl: body.baseUrl ?? currentModel.custom.baseUrl,
            model: body.model ?? currentModel.custom.model,
            hasKey: Boolean(body.apiKey) || currentModel.custom.hasKey,
          };
          currentModel = {
            ...currentModel,
            mode: "custom",
            custom,
            active: { baseUrl: custom.baseUrl, model: custom.model, source: "custom" },
          };
        } else {
          currentModel = {
            ...currentModel,
            mode: "follow",
            active: { baseUrl: "https://global.test/v1", model: "global-model", source: "follow" },
          };
        }
      }
      return currentModel;
    }
    if (path === "/api/skydive/settings" && (!init || init.method !== "POST")) return settings;
    if (path === "/api/skydive/settings/probe-asr") {
      return { models: ["paraformer-v2", "qwen-audio-3.0-asr-flash-streaming"] };
    }
    if (path === "/api/skydive/settings" && init?.method === "POST") {
      const body = init.body as {
        asr?: { mode: "local" | "http" | "bailian"; endpoint: string; model: string; apiKey?: string; clearKey?: boolean };
        wake?: { enabled: boolean; word: string; idleTimeoutS: number };
        general?: SkydiveSettingsView["general"];
        device?: { target: "auto" | "android"; adbSerial: string };
      };
      if (body.asr) {
        settings = {
          ...settings,
          asr: {
            mode: body.asr.mode,
            endpoint: body.asr.endpoint,
            model: body.asr.model,
            hasKey: body.asr.apiKey ? true : body.asr.clearKey ? false : settings.asr.hasKey,
          },
        };
      }
      if (body.wake) settings = { ...settings, wake: { ...body.wake } };
      if (body.general) settings = { ...settings, general: { ...body.general } };
      if (body.device) {
        settings = {
          ...settings,
          device: {
            target: body.device.target,
            adbSerial: body.device.adbSerial,
            adbDevices: body.device.target === "android" ? ["emulator-5554"] : [],
          },
        };
      }
      return settings;
    }
    if (path.startsWith("/api/skydive/permissions")) {
      if (path === "/api/skydive/permissions/request") return { ok: true };
      if (path === "/api/skydive/permissions/open") return { ok: true };
      return permissions;
    }
    if (path === "/api/skydive/open") return { ok: true };
    throw new Error(`unexpected request ${path}`);
  });
}

function group(container: HTMLElement, title: string): HTMLElement {
  const found = [...container.querySelectorAll<HTMLElement>("section")].find(
    (section) => section.querySelector("h3")?.textContent === title,
  );
  if (!found) throw new Error(`missing settings group ${title}`);
  return found;
}

function buttonNamed(root: HTMLElement, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === text,
  );
  if (!found) throw new Error(`missing button ${text}`);
  return found;
}

function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSelect(select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function blurInput(input: HTMLInputElement) {
  input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function mount(
  options: {
    wakeEnabled?: boolean;
    backendAlive?: boolean;
    customModel?: { baseUrl: string; model: string; hasKey: boolean };
  } = {},
) {
  installApi(options);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<SkydiveModelSettings />);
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

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("SkydiveModelSettings", () => {
  it("shows the companion app's settings window sections in global settings", async () => {
    const view = await mount();
    try {
      for (const title of ["模型", "当前生效", "语音识别", "语音唤醒", "通用", "权限", "快捷键"]) {
        expect(group(view.container, title)).toBeTruthy();
      }
      expect(view.container.textContent).toContain("以下设置与 Mini Skydive 自己设置窗口里的是同一份配置");
      expect(group(view.container, "快捷键").textContent).toContain("⌃Space");
    } finally {
      await view.close();
    }
  });

  it("configures Bailian native recognition and probes upstream models", async () => {
    const view = await mount();
    try {
      const asr = group(view.container, "语音识别");
      const engine = asr.querySelector<HTMLSelectElement>('select[aria-label="Mini Skydive 识别引擎"]')!;
      await act(async () => setSelect(engine, "bailian"));
      expect(asr.textContent).toContain("流式模型");

      const endpoint = asr.querySelector<HTMLInputElement>('input[aria-label="Mini Skydive 识别地址"]')!;
      expect(endpoint.value).toBe("https://dashscope.aliyuncs.com");

      const model = asr.querySelector<HTMLInputElement>('input[aria-label="Mini Skydive 识别模型"]')!;
      await act(async () => setInput(model, "qwen-audio-3.0-asr-flash-streaming"));
      const key = asr.querySelector<HTMLInputElement>('input[aria-label="Mini Skydive 识别 API 密钥"]')!;
      await act(async () => setInput(key, "sk-asr"));

      await act(async () => buttonNamed(asr, "探测上游模型").click());
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/settings/probe-asr", {
        method: "POST",
        body: {
          mode: "bailian",
          endpoint: "https://dashscope.aliyuncs.com",
          apiKey: "sk-asr",
        },
      });
      const picker = asr.querySelector<HTMLSelectElement>(
        'select[aria-label="从探测结果选择识别模型"]',
      )!;
      expect([...picker.options].map((option) => option.value)).toContain(
        "qwen-audio-3.0-asr-flash-streaming",
      );

      await act(async () => buttonNamed(asr, "保存并应用").click());
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/settings", {
        method: "POST",
        body: {
          asr: {
            mode: "bailian",
            endpoint: "https://dashscope.aliyuncs.com",
            model: "qwen-audio-3.0-asr-flash-streaming",
            apiKey: "sk-asr",
          },
        },
      });
      expect(asr.textContent).toContain("已保存并应用");
    } finally {
      await view.close();
    }
  });

  it("applies the wake switch the moment it is flipped, without waiting for the save button", async () => {
    const view = await mount();
    try {
      const wake = group(view.container, "语音唤醒");
      await act(async () =>
        wake.querySelector<HTMLButtonElement>("#skydive-wake-enabled")!.click(),
      );
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/settings", {
        method: "POST",
        body: { wake: { enabled: true, word: "Sky", idleTimeoutS: 30 } },
      });
      expect(wake.textContent).toContain("LivingBot 正在后台监听");
    } finally {
      await view.close();
    }
  });

  it("saves voice wake settings on blur with a clamped idle timeout", async () => {
    const view = await mount();
    try {
      const wake = group(view.container, "语音唤醒");
      await act(async () =>
        wake.querySelector<HTMLButtonElement>("#skydive-wake-enabled")!.click(),
      );
      await settle();
      const word = wake.querySelector<HTMLInputElement>('input[aria-label="Mini Skydive 唤醒词"]')!;
      await act(async () => setInput(word, "小飞"));
      await act(async () => blurInput(word));
      await settle();
      const timeout = wake.querySelector<HTMLInputElement>(
        'input[aria-label="Mini Skydive 唤醒后空闲秒数"]',
      )!;
      await act(async () => setInput(timeout, "999"));
      await act(async () => blurInput(timeout));
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/settings", {
        method: "POST",
        body: { wake: { enabled: true, word: "小飞", idleTimeoutS: 600 } },
      });
      expect(wake.textContent).toContain("600");
      expect([...wake.querySelectorAll("button")].some((button) => button.textContent === "保存并应用")).toBe(false);
    } finally {
      await view.close();
    }
  });

  it("applies the follow-global switch immediately when both modes are already saved", async () => {
    const view = await mount({
      customModel: { baseUrl: "https://custom.test/v1", model: "custom-model", hasKey: true },
    });
    try {
      const model = group(view.container, "模型");
      const toggle = model.querySelector<HTMLButtonElement>("#skydive-follow-global")!;
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      await act(async () => toggle.click());
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/model-settings", {
        method: "POST",
        body: { mode: "follow" },
      });
      expect(model.textContent).toContain("已切换为跟随全局模型");

      await act(async () => toggle.click());
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/model-settings", {
        method: "POST",
        body: {
          mode: "custom",
          baseUrl: "https://custom.test/v1",
          model: "custom-model",
        },
      });
      expect(model.textContent).toContain("已切换为单独设置");
    } finally {
      await view.close();
    }
  });

  it("reveals custom fields without saving when no custom model was saved yet", async () => {
    const view = await mount();
    try {
      const model = group(view.container, "模型");
      const toggle = model.querySelector<HTMLButtonElement>("#skydive-follow-global")!;
      await act(async () => toggle.click());
      await settle();
      expect(
        api.request.mock.calls.some(
          ([path, init]) => path === "/api/skydive/model-settings" && init?.method === "POST",
        ),
      ).toBe(false);
      expect(model.querySelector('input[aria-label="Mini Skydive 服务地址"]')).toBeTruthy();
      const save = buttonNamed(model, "保存并应用");
      expect(save.disabled).toBe(true);
    } finally {
      await view.close();
    }
  });

  it("applies the general switches immediately without sweeping along an unsaved URL draft", async () => {
    const view = await mount();
    try {
      const general = group(view.container, "通用");
      const ws = general.querySelector<HTMLInputElement>(
        'input[aria-label="Mini Skydive 后台 WebSocket 地址"]',
      )!;
      expect(buttonNamed(general, "保存地址").disabled).toBe(true);
      await act(async () => setInput(ws, "ws://127.0.0.1:9999/v1/session"));
      expect(buttonNamed(general, "保存地址").disabled).toBe(false);

      await act(async () =>
        general.querySelector<HTMLButtonElement>("#skydive-drive-mode")!.click(),
      );
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/settings", {
        method: "POST",
        body: {
          general: {
            brainWsUrl: "ws://127.0.0.1:8790/v1/session",
            driveMode: false,
            routeCaptions: false,
            seeOwnWindow: false,
          },
        },
      });
      expect(general.querySelector<HTMLButtonElement>("#skydive-drive-mode")!.getAttribute("aria-checked")).toBe("false");
      expect(ws.value).toBe("ws://127.0.0.1:9999/v1/session");

      await act(async () =>
        general.querySelector<HTMLButtonElement>("#skydive-route-captions")!.click(),
      );
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/settings", {
        method: "POST",
        body: {
          general: {
            brainWsUrl: "ws://127.0.0.1:8790/v1/session",
            driveMode: false,
            routeCaptions: true,
            seeOwnWindow: false,
          },
        },
      });
    } finally {
      await view.close();
    }
  });

  it("lists only the current shortcuts", async () => {
    const view = await mount();
    try {
      const shortcuts = group(view.container, "快捷键");
      expect(shortcuts.textContent).not.toContain("⌥Space");
      expect(shortcuts.textContent).not.toContain("悬浮助手条");
    } finally {
      await view.close();
    }
  });

  it("explains that LivingBot listens for the wake word while MiniSkydive is closed", async () => {
    const view = await mount({ wakeEnabled: true, backendAlive: false });
    try {
      const wake = group(view.container, "语音唤醒");
      expect(wake.textContent).toContain("LivingBot 正在后台监听");
      expect(wake.textContent).toContain("自动打开 Mini Skydive");
    } finally {
      await view.close();
    }
  });

  it("applies the control target through the brain and shows detected ADB devices", async () => {
    const view = await mount();
    try {
      const general = group(view.container, "通用");
      const target = general.querySelector<HTMLSelectElement>(
        'select[aria-label="Mini Skydive 目标设备"]',
      )!;
      await act(async () => setSelect(target, "android"));
      await settle();
      expect(api.request).toHaveBeenCalledWith("/api/skydive/settings", {
        method: "POST",
        body: { device: { target: "android", adbSerial: "" } },
      });
      expect(general.textContent).toContain("已识别的 ADB 设备：emulator-5554");
    } finally {
      await view.close();
    }
  });

  it("requests Mini Skydive's own grants and opens the microphone pane", async () => {
    const view = await mount();
    try {
      const permissionsGroup = group(view.container, "权限");
      const buttons = [...permissionsGroup.querySelectorAll<HTMLButtonElement>("button")];
      const accessibilityRow = [...permissionsGroup.querySelectorAll<HTMLElement>(".settings-row")].find((row) =>
        row.textContent?.includes("辅助功能"),
      )!;
      await act(async () => buttonNamed(accessibilityRow, "去授权…").click());
      expect(api.request).toHaveBeenCalledWith("/api/skydive/permissions/request", {
        method: "POST",
        body: { kind: "accessibility" },
      });
      await act(async () => buttonNamed(permissionsGroup, "打开系统设置").click());
      expect(api.request).toHaveBeenCalledWith("/api/skydive/permissions/open", {
        method: "POST",
        body: { kind: "microphone" },
      });
      expect(buttons.some((button) => button.textContent === "刷新状态")).toBe(true);
      expect(permissionsGroup.textContent).toContain("已授权");
      expect(permissionsGroup.textContent).toContain("未授权");
    } finally {
      await view.close();
    }
  });
});
