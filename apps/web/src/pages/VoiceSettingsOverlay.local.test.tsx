// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const voice = vi.hoisted(() => ({
  catalog: vi.fn(),
  credentials: vi.fn(),
  status: vi.fn(),
  voices: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
  setVoice: vi.fn(),
  setSpeechModel: vi.fn(),
}));

vi.mock("../lib/local-workbench", () => ({
  localConnected: () => true,
  localConnection: async () => null,
}));
vi.mock("../lib/rpc", () => ({
  rpc: { voice },
  rpcForSpace: () => ({ voice }),
  createSpaceRpc: () => ({ voice }),
  selectedSpaceId: () => null,
}));
vi.mock("../lib/tts", () => ({ speaker: { speak: vi.fn(), state: {} } }));
vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray) => parts.join("");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("../components/voice/NativeVoiceModels", () => ({
  NativeVoiceModels: () => <div data-testid="models-body" />,
  NativeVoiceNotification: () => <div data-testid="notification-body" />,
}));
vi.mock("../components/voice/NativeVoiceServices", () => ({
  NativeVoiceDictation: ({ onSummaryChange }: { onSummaryChange?: (value: string) => void }) => {
    useEffect(() => {
      onSummaryChange?.("已配置 · 阿里百炼 · qwen-audio-3.1-asr-flash");
    }, [onSummaryChange]);
    return <div data-testid="dictation-body" />;
  },
  NativeVoiceCall: ({ onSummaryChange }: { onSummaryChange?: (value: string) => void }) => {
    useEffect(() => {
      onSummaryChange?.("已配置 · 阿里百炼 · 3.1 plus · 音色 乔小娇");
    }, [onSummaryChange]);
    return <div data-testid="call-body" />;
  },
}));
vi.mock("@livingbot/ui-web", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Spinner: (props: ComponentProps<"svg">) => <svg role="status" {...props} />,
    Button: ({
      variant: _variant,
      size: _size,
      ...props
    }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
    Dialog: Container,
    DialogClose: Container,
    DialogContent: Container,
    DialogTitle: Container,
    Field: Container,
    FieldLabel: ({ children, htmlFor }: { children?: ReactNode; htmlFor?: string }) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    Switch: ({
      checked,
      onCheckedChange,
      ...props
    }: ComponentProps<"button"> & { checked?: boolean; onCheckedChange?: (value: boolean) => void }) => (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onCheckedChange?.(!checked)}
        {...props}
      />
    ),
    NativeSelect: (props: ComponentProps<"select">) => <select {...props} />,
    NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
    SectionHeading: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  };
});

import { VoiceSettingsOverlay } from "./VoiceSettingsOverlay";

it("groups local voice settings into collapsed sections with summaries", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  voice.catalog.mockResolvedValue([
    { id: "dashscope", name: "阿里百炼", description: "", transcribe: true },
  ]);
  voice.credentials.mockResolvedValue([
    {
      id: "cred-dashscope",
      provider: "dashscope",
      hasKey: true,
      isDefault: true,
      voiceId: "longanqian_v3.1",
      speechModel: "",
      transcribe: true,
    },
  ]);
  voice.status.mockResolvedValue({ ready: true, provider: "dashscope" });
  voice.voices.mockResolvedValue([{ id: "longanqian_v3.1", label: "乔小娇" }]);

  const client = new QueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <VoiceSettingsOverlay embedded scope="account" onClose={() => undefined} />
        </QueryClientProvider>,
      );
    });
    await act(async () => {});
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="voice-section-speak-summary"]')?.textContent).toContain(
        "已配置 · 阿里百炼",
      ),
    );
    const defaults = container.querySelector('[data-testid="voice-section-defaults"]') as HTMLElement;
    const speak = container.querySelector('[data-testid="voice-section-speak"]') as HTMLElement;
    const dictation = container.querySelector(
      '[data-testid="voice-section-dictation"]',
    ) as HTMLElement;
    const call = container.querySelector('[data-testid="voice-section-call"]') as HTMLElement;
    expect(defaults.textContent).toContain("唤醒与通知");
    expect(speak.textContent).toContain("朗读与播报");
    expect(dictation.textContent).toContain("输入框语音输入（听写）");
    expect(call.textContent).toContain("实时通话");
    expect(container.textContent).not.toContain("Provider");
    expect(speak.querySelector('[data-testid="models-body"]')).toBeTruthy();
    expect(speak.querySelector('[data-testid="notification-body"]')).toBeTruthy();

    expect(
      container.querySelector('[data-testid="voice-section-dictation-summary"]')?.textContent,
    ).toContain("已配置 · 阿里百炼 · qwen-audio-3.1-asr-flash");
    expect(container.querySelector('[data-testid="voice-section-call-summary"]')?.textContent).toContain(
      "音色 乔小娇",
    );

    expect(dictation.querySelector('[data-testid="dictation-body"]')?.closest("[hidden]")).toBeTruthy();
    const toggle = [...dictation.querySelectorAll("button")].find(
      (button) => button.textContent === "设置",
    )!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(dictation.querySelector('[data-testid="dictation-body"]')?.closest("[hidden]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
  }
});
