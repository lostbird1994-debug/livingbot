// @vitest-environment jsdom

import type { WebSearchSettingsView } from "../../../../../apps/workbench/src/web-search-settings.ts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  settings: vi.fn(),
  save: vi.fn(),
  startXaiLogin: vi.fn(),
  cancelXaiLogin: vi.fn(),
  logoutXai: vi.fn(),
  conversation: vi.fn(),
  setConversation: vi.fn(),
}));

const EVENT = vi.hoisted(() => "livingbot:web-search-settings");

vi.mock("../../lib/web-search-api", () => ({
  webSearchApi: api,
  WEB_SEARCH_SETTINGS_EVENT: EVENT,
  publishWebSearchSettings: (view: unknown) =>
    window.dispatchEvent(new CustomEvent(EVENT, { detail: view })),
}));

import { publishWebSearchSettings } from "../../lib/web-search-api";
import { useComposerWebSearch } from "./use-composer-web-search";

const summary = (showInComposer: boolean, configured: boolean) =>
  ({ showInComposer, configured }) as unknown as WebSearchSettingsView;

function Harness({ conversationId }: { conversationId?: string }) {
  const ws = useComposerWebSearch(conversationId);
  return (
    <div>
      <span data-testid="visible">{String(ws.visible)}</span>
      <button
        type="button"
        data-testid="toggle"
        aria-pressed={ws.enabled}
        disabled={ws.pending}
        onClick={() => void ws.toggle()}
      />
      <span data-testid="error">{ws.error ?? ""}</span>
    </div>
  );
}

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const fn of Object.values(api)) fn.mockReset();
  api.settings.mockResolvedValue(summary(false, false));
  api.conversation.mockResolvedValue({ enabled: true });
  api.setConversation.mockImplementation(async (_id: string, enabled: boolean) => ({ webSearch: enabled }));
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

async function flush(ms = 15) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function mount(conversationId?: string) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<Harness conversationId={conversationId} />);
  });
  await flush();
  return container;
}

const visible = () => container!.querySelector('[data-testid="visible"]')?.textContent;
const toggle = () => container!.querySelector('[data-testid="toggle"]') as HTMLButtonElement;
const error = () => container!.querySelector('[data-testid="error"]')?.textContent;

async function clickToggle() {
  await act(async () => {
    toggle().click();
  });
  await flush();
}

describe("useComposerWebSearch", () => {
  it("stays hidden until the owner shows the button, a provider answers, and a conversation is open", async () => {
    api.settings.mockResolvedValue(summary(true, false));
    await mount("conv-1");
    expect(visible()).toBe("false");

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    root = null;
    container = null;

    api.settings.mockResolvedValue(summary(false, true));
    await mount("conv-1");
    expect(visible()).toBe("false");

    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    container = null;

    api.settings.mockResolvedValue(summary(true, true));
    await mount(undefined);
    expect(visible()).toBe("false");
  });

  it("shows the pill, reads the conversation switch, and flips it optimistically", async () => {
    api.settings.mockResolvedValue(summary(true, true));
    api.conversation.mockResolvedValue({ enabled: false });
    await mount("conv-1");
    expect(visible()).toBe("true");
    expect(api.conversation).toHaveBeenCalledWith("conv-1");
    expect(toggle().getAttribute("aria-pressed")).toBe("false");

    api.setConversation.mockImplementation(async (_id: string, enabled: boolean) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { webSearch: enabled };
    });
    await act(async () => {
      toggle().click();
    });
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(toggle().disabled).toBe(true);
    await flush(25);
    expect(api.setConversation).toHaveBeenCalledWith("conv-1", true);
    expect(toggle().disabled).toBe(false);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
  });

  it("rolls the switch back and keeps the reason when saving fails", async () => {
    api.settings.mockResolvedValue(summary(true, true));
    api.setConversation.mockRejectedValue(new Error("Conversation not found"));
    await mount("conv-1");
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    await clickToggle();
    expect(api.setConversation).toHaveBeenCalledWith("conv-1", false);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(error()).toBe("Conversation not found");
  });

  it("reacts right away when the settings page saves", async () => {
    api.settings.mockResolvedValue(summary(true, false));
    await mount("conv-1");
    expect(visible()).toBe("false");
    await act(async () => {
      publishWebSearchSettings(summary(true, true));
    });
    expect(visible()).toBe("true");
    await act(async () => {
      publishWebSearchSettings(summary(false, true));
    });
    expect(visible()).toBe("false");
  });
});
