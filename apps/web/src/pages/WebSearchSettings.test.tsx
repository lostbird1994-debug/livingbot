// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  WebSearchProviderView,
  WebSearchSettingsInput,
  WebSearchSettingsView,
} from "../../../../apps/workbench/src/web-search-settings.ts";

const api = vi.hoisted(() => ({
  settings: vi.fn(),
  save: vi.fn(),
  startXaiLogin: vi.fn(),
  cancelXaiLogin: vi.fn(),
  logoutXai: vi.fn(),
  conversation: vi.fn(),
  setConversation: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("../lib/web-search-api", () => ({
  webSearchApi: api,
  publishWebSearchSettings: api.publish,
  WEB_SEARCH_SETTINGS_EVENT: "livingbot:web-search-settings",
}));

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

vi.mock("@livingbot/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  NativeSelect: ({ size: _size, ...props }: ComponentProps<"select"> & { size?: string }) => (
    <select {...props} />
  ),
  NativeSelectOption: (props: ComponentProps<"option">) => <option {...props} />,
  Switch: ({
    checked,
    onCheckedChange,
    ...props
  }: Omit<ComponentProps<"button">, "onChange"> & {
    checked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
    size?: string;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      {...props}
      onClick={() => onCheckedChange?.(!checked)}
    />
  ),
}));

import { WebSearchSettings } from "./WebSearchSettings";

function provider(overrides: Partial<WebSearchProviderView> & { id: WebSearchProviderView["id"] }): WebSearchProviderView {
  const defaults: Record<WebSearchProviderView["id"], WebSearchProviderView> = {
    minimax: {
      id: "minimax",
      name: "MiniMax",
      order: 15,
      enabled: false,
      hasKey: false,
      region: "global",
      needsPlugin: false,
      pluginInstalled: true,
    },
    grok: {
      id: "grok",
      name: "Grok",
      order: 30,
      enabled: false,
      hasKey: false,
      needsPlugin: false,
      pluginInstalled: true,
      oauth: { signedIn: false },
    },
    kimi: {
      id: "kimi",
      name: "Kimi",
      order: 40,
      enabled: false,
      hasKey: false,
      region: "global",
      needsPlugin: false,
      pluginInstalled: true,
    },
    deepseek: {
      id: "deepseek",
      name: "DeepSeek",
      order: 80,
      enabled: false,
      hasKey: false,
      needsPlugin: true,
      pluginInstalled: true,
    },
  };
  return { ...defaults[overrides.id], ...overrides };
}

function view(overrides: Partial<WebSearchSettingsView> = {}): WebSearchSettingsView {
  return {
    showInComposer: false,
    mode: "auto",
    pinnedProvider: null,
    providers: [provider({ id: "minimax" }), provider({ id: "grok" }), provider({ id: "kimi" }), provider({ id: "deepseek" })],
    configured: false,
    xaiLogin: { status: "idle" },
    ...overrides,
  };
}

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const fn of Object.values(api)) fn.mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
  delete (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop;
});

async function flush(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function mount(initial: WebSearchSettingsView) {
  api.settings.mockResolvedValue(initial);
  api.save.mockImplementation(async (_body: WebSearchSettingsInput) => view());
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<WebSearchSettings />);
  });
  await flush();
  return container;
}

const q = (selector: string) => container!.querySelector(selector) as HTMLElement | null;
const all = (selector: string) => [...container!.querySelectorAll(selector)] as HTMLElement[];

async function click(node: HTMLElement | null) {
  if (!node) throw new Error("node not found");
  await act(async () => {
    node.click();
  });
  await flush();
}

async function type(input: HTMLInputElement | null, value: string) {
  if (!input) throw new Error("input not found");
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

function buttonByText(text: string) {
  return all("button").find((node) => node.textContent?.trim() === text) ?? null;
}

describe("WebSearchSettings", () => {
  it("lists the four providers in kernel order and shares the loaded view", async () => {
    const loaded = view();
    await mount(loaded);
    const switches = all('[role="switch"]').map((node) => node.id);
    expect(switches.slice(0, 4)).toEqual([
      "web-search-minimax",
      "web-search-grok",
      "web-search-kimi",
      "web-search-deepseek",
    ]);
    expect(container!.textContent).toContain("Order 15");
    expect(container!.textContent).toContain("Order 80");
    expect(container!.textContent).toContain("No provider is enabled yet");
    expect(api.publish).toHaveBeenCalledWith(loaded);
  });

  it("refuses to enable a provider that has no key yet", async () => {
    await mount(view());
    await click(q('[role="switch"]#web-search-deepseek'));
    expect(api.save).not.toHaveBeenCalled();
    expect(q('[role="alert"]')?.textContent).toContain("DeepSeek");
  });

  it("saves a typed key, clears the field, and reports success", async () => {
    await mount(view());
    api.save.mockResolvedValueOnce(
      view({
        configured: true,
        providers: [
          provider({ id: "minimax", enabled: true, hasKey: true, keyHint: "…abcd" }),
          provider({ id: "grok" }),
          provider({ id: "kimi" }),
          provider({ id: "deepseek" }),
        ],
      }),
    );
    const input = q('input[aria-label="MiniMax API key"]') as HTMLInputElement;
    await type(input, "secret-key");
    await click(buttonByText("Save key"));
    expect(api.save).toHaveBeenCalledWith({ providers: { minimax: { apiKey: "secret-key" } } });
    expect(q('[role="status"]')?.textContent).toBe("Saved");
    expect((q('input[aria-label="MiniMax API key"]') as HTMLInputElement).value).toBe("");
    expect(container!.textContent).toContain("…abcd");
  });

  it("enabling a provider with a typed key saves the key instead of a bare toggle", async () => {
    await mount(view());
    api.save.mockResolvedValueOnce(
      view({ configured: true, providers: [provider({ id: "minimax", enabled: true, hasKey: true }), provider({ id: "grok" }), provider({ id: "kimi" }), provider({ id: "deepseek" })] }),
    );
    await type(q('input[aria-label="MiniMax API key"]') as HTMLInputElement, "abc");
    await click(q('[role="switch"]#web-search-minimax'));
    expect(api.save).toHaveBeenCalledWith({ providers: { minimax: { apiKey: "abc" } } });
  });

  it("toggles, clears keys, changes region, and pins a provider", async () => {
    const initial = view({
      configured: true,
      providers: [
        provider({ id: "minimax", enabled: true, hasKey: true, keyHint: "…1234" }),
        provider({ id: "grok" }),
        provider({ id: "kimi" }),
        provider({ id: "deepseek" }),
      ],
    });
    await mount(initial);
    api.save.mockResolvedValue(initial);
    await click(buttonByText("Clear key"));
    expect(api.save).toHaveBeenLastCalledWith({ providers: { minimax: { clearKey: true } } });
    await click(q('[role="switch"]#web-search-minimax'));
    expect(api.save).toHaveBeenLastCalledWith({ providers: { minimax: { enabled: false } } });

    const region = q('select[aria-label="MiniMax endpoint"]') as HTMLSelectElement;
    await act(async () => {
      region.value = "cn";
      region.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(api.save).toHaveBeenLastCalledWith({ providers: { minimax: { region: "cn" } } });

    api.save.mockResolvedValue(view({ mode: "pinned", pinnedProvider: "minimax", configured: true, providers: initial.providers }));
    const selection = q('select[aria-label="Provider selection"]') as HTMLSelectElement;
    expect([...selection.options].map((o) => o.value)).toEqual(["auto", "minimax"]);
    await act(async () => {
      selection.value = "minimax";
      selection.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(api.save).toHaveBeenLastCalledWith({ mode: "pinned", pinnedProvider: "minimax" });
  });

  it("turns the composer button on and off through the workbench preference", async () => {
    await mount(view());
    api.save.mockResolvedValueOnce(view({ showInComposer: true }));
    await click(q("#web-search-show-in-composer"));
    expect(api.save).toHaveBeenCalledWith({ showInComposer: true });
    expect(q("#web-search-show-in-composer")?.getAttribute("aria-checked")).toBe("true");
  });

  it("starts, shows, cancels and signs out of xAI", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await mount(view());
    api.startXaiLogin.mockResolvedValueOnce(
      view({ xaiLogin: { status: "waiting", code: "ABCD-1234", url: "https://x.ai/device", expiresInMinutes: 10 } }),
    );
    await click(buttonByText("Sign in with xAI"));
    expect(api.startXaiLogin).toHaveBeenCalled();
    expect(container!.textContent).toContain("ABCD-1234");
    expect(container!.textContent).toContain("Finish signing in with xAI in your browser");
    expect(container!.textContent).toContain("Sign in to your xAI (Grok) account.");
    expect(container!.textContent).toContain("Code valid for 10 minutes.");
    expect(container!.textContent).toContain("This page updates by itself once you approve.");
    expect(opened).toHaveBeenCalledWith("https://x.ai/device", "_blank", "noopener,noreferrer");
    await click(buttonByText("Copy code"));
    expect(writeText).toHaveBeenCalledWith("ABCD-1234");
    expect(buttonByText("Copied")).not.toBeNull();
    opened.mockClear();
    await click(buttonByText("Open the xAI sign-in page"));
    expect(opened).toHaveBeenCalledWith("https://x.ai/device", "_blank", "noopener,noreferrer");
    opened.mockRestore();

    api.cancelXaiLogin.mockResolvedValueOnce(view({ xaiLogin: { status: "cancelled" } }));
    await click(buttonByText("Cancel"));
    expect(api.cancelXaiLogin).toHaveBeenCalled();
    expect(buttonByText("Sign in with xAI")).not.toBeNull();

    api.logoutXai.mockResolvedValueOnce(view());
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    await mount(
      view({
        configured: true,
        providers: [
          provider({ id: "minimax" }),
          provider({ id: "grok", enabled: true, oauth: { signedIn: true, email: "ada@example.com" } }),
          provider({ id: "kimi" }),
          provider({ id: "deepseek" }),
        ],
      }),
    );
    expect(container!.textContent).toContain("ada@example.com");
    await click(buttonByText("Sign out"));
    expect(api.logoutXai).toHaveBeenCalled();
  });

  it("hands the xAI sign-in page to the desktop shell instead of a browser popup", async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    (window as unknown as { livingbotDesktop?: unknown }).livingbotDesktop = {
      links: { openExternal },
    };
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    await mount(view());
    api.startXaiLogin.mockResolvedValueOnce(
      view({ xaiLogin: { status: "waiting", code: "ABCD-1234", url: "https://x.ai/device" } }),
    );
    await click(buttonByText("Sign in with xAI"));
    expect(openExternal).toHaveBeenCalledWith("https://x.ai/device");
    expect(opened).not.toHaveBeenCalled();
    await click(buttonByText("Open the xAI sign-in page"));
    expect(openExternal).toHaveBeenCalledTimes(2);
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });

  it("shows a save error and reloads the view", async () => {
    const initial = view({
      providers: [
        provider({ id: "minimax", hasKey: true }),
        provider({ id: "grok" }),
        provider({ id: "kimi" }),
        provider({ id: "deepseek" }),
      ],
    });
    await mount(initial);
    api.save.mockRejectedValueOnce(new Error("bad key"));
    api.settings.mockResolvedValueOnce(
      view({
        configured: true,
        providers: [
          provider({ id: "minimax", enabled: true, hasKey: true }),
          provider({ id: "grok" }),
          provider({ id: "kimi" }),
          provider({ id: "deepseek" }),
        ],
      }),
    );
    await click(q('[role="switch"]#web-search-minimax'));
    expect(q('[role="alert"]')?.textContent).toBe("bad key");
    expect(api.settings).toHaveBeenCalledTimes(2);
    expect(q('[role="switch"]#web-search-minimax')?.getAttribute("aria-checked")).toBe("true");
  });
});
