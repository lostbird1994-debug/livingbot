// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const { voiceRequest } = vi.hoisted(() => ({ voiceRequest: vi.fn() }));
vi.mock("./NativeVoiceModels", () => ({ voiceRequest }));
vi.mock("@livingbot/ui-web", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Button: ({ children, ...props }: ComponentProps<"button">) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    Field: Container,
    FieldLabel: ({ children, htmlFor }: { children?: ReactNode; htmlFor?: string }) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    Label: ({ children, htmlFor }: { children?: ReactNode; htmlFor?: string }) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    Popover: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    PopoverContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    PopoverTrigger: ({ render }: { render?: ReactNode }) => <>{render}</>,
    NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
    NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
    SectionHeading: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  };
});

import { NativeVoiceCall, NativeVoiceDictation } from "./NativeVoiceServices";

function labelledInput(container: HTMLElement, text: string): HTMLInputElement {
  const found = [...container.querySelectorAll("input")].find(
    (input) => container.querySelector(`label[for="${input.id}"]`)?.textContent === text,
  );
  if (!found) throw new Error(`Missing field: ${text}`);
  return found;
}

function buttonWithText(container: HTMLElement, text: string) {
  return [...container.querySelectorAll("button")].find((button) => button.textContent === text);
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("saves and disconnects an independent dictation profile", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const empty = {
    configured: false,
    provider: "",
    endpoint: "",
    hasKey: false,
    model: "",
    defaultBaseUrl: "",
    defaultModel: "",
  };
  const providers = [
    {
      id: "dashscope",
      name: "阿里百炼",
      defaultBaseUrl: "https://dashscope.aliyuncs.com",
      defaultModel: "qwen-audio-3.1-asr-flash",
    },
    {
      id: "openai",
      name: "OpenAI",
      defaultBaseUrl: "https://api.openai.com/v1",
      defaultModel: "whisper-1",
    },
  ];
  voiceRequest.mockReset();
  voiceRequest.mockImplementation(async (operation: string) => {
    if (operation === "dictationConfig") return { ...empty, providers };
    if (operation === "saveDictationConfig") {
      return { ...empty, configured: true, provider: "dashscope", hasKey: true, providers };
    }
    if (operation === "disconnectDictation") return { ...empty, providers };
    if (operation === "discoverDictationModels")
      return { supported: true, models: [{ id: "qwen-audio-3.0-asr-flash", label: "qwen-audio-3.0-asr-flash" }] };
    throw new Error(`unexpected ${operation}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<NativeVoiceDictation />);
    });
    await vi.waitFor(() => expect(container.textContent).toContain("语音转录"));
    expect(labelledInput(container, "Base URL（可选）").placeholder).toBe(
      "https://dashscope.aliyuncs.com",
    );
    expect(labelledInput(container, "识别模型").placeholder).toBe("qwen-audio-3.1-asr-flash");
    await type(labelledInput(container, "API 密钥"), "key-123");
    const probe = buttonWithText(container, "探测上游模型");
    expect(probe?.disabled).toBe(false);
    await act(async () => probe?.click());
    expect(voiceRequest).toHaveBeenCalledWith("discoverDictationModels", {
      provider: "dashscope",
      baseUrl: "",
      apiKey: "key-123",
    });
    await vi.waitFor(() => expect(container.textContent).toContain("已获取 1 个上游模型"));
    const save = buttonWithText(container, "保存转录设置");
    expect(save?.disabled).toBe(false);
    await act(async () => save?.click());
    expect(voiceRequest).toHaveBeenCalledWith("saveDictationConfig", {
      provider: "dashscope",
      baseUrl: "",
      apiKey: "key-123",
      model: "",
    });
    await vi.waitFor(() => expect(container.textContent).toContain("语音转录设置已保存"));
    expect(labelledInput(container, "API 密钥").value).toBe("");
    await act(async () => buttonWithText(container, "断开转录")?.click());
    expect(voiceRequest).toHaveBeenCalledWith("disconnectDictation", {});
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("switches realtime model and voice and saves the call profile", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const models = [
    {
      id: "qwen-audio-3.1-realtime-plus",
      label: "Qwen Audio 3.1 Realtime Plus",
      defaultVoice: "longanqian_v3.1",
      voices: [
        { id: "longanqian_v3.1", label: "龙安茜", description: "女" },
        { id: "qiaoxiaojiao_v3.1", label: "乔小娇", description: "女" },
      ],
    },
    {
      id: "qwen-audio-3.0-realtime-plus",
      label: "Qwen Audio 3.0 Realtime Plus",
      defaultVoice: "longanqian",
      voices: [{ id: "longanqian", label: "longanqian", description: "女 · 默认" }],
    },
  ];
  const config = {
    configured: false,
    provider: "dashscope",
    providerName: "阿里百炼 · Qwen Audio 实时",
    endpoint: "",
    hasKey: false,
    model: "",
    voice: "",
    defaultModel: "qwen-audio-3.1-realtime-plus",
    defaultVoice: "longanqian_v3.1",
    defaultBaseUrl: "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
    models,
    voices: models[0]!.voices,
  };
  voiceRequest.mockReset();
  voiceRequest.mockImplementation(async (operation: string) => {
    if (operation === "callConfig") return config;
    if (operation === "saveCallConfig") return { ...config, configured: true, hasKey: true };
    throw new Error(`unexpected ${operation}`);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<NativeVoiceCall />);
    });
    await vi.waitFor(() => expect(container.textContent).toContain("实时通话"));
    const selects = () => [...container.querySelectorAll("select")];
    expect(labelledInput(container, "实时模型").value).toBe("qwen-audio-3.1-realtime-plus");
    expect(selects()[0]?.value).toBe("longanqian_v3.1");
    expect(container.textContent).toContain("龙安茜（女）");
    await type(labelledInput(container, "实时模型"), "qwen-audio-3.0-realtime-plus");
    expect(selects()[0]?.value).toBe("longanqian");
    await type(labelledInput(container, "API 密钥"), "key-123");
    const save = buttonWithText(container, "保存通话设置");
    await act(async () => save?.click());
    expect(voiceRequest).toHaveBeenCalledWith("saveCallConfig", {
      apiKey: "key-123",
      baseUrl: "",
      model: "qwen-audio-3.0-realtime-plus",
      voice: "longanqian",
    });
    await vi.waitFor(() => expect(container.textContent).toContain("实时通话设置已保存"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
