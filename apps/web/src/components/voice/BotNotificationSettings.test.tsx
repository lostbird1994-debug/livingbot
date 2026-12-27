// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  hydrateBotVoicePreferences,
  readVoiceDefaults,
  resolveBotVoicePreferences,
  writeVoiceDefaults,
} from "../../lib/voice-assistant-pref";
import { BotNotificationSettings } from "./BotNotificationSettings";

vi.mock("@livingbot/ui-web", () => ({
  SectionHeading: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
  Button: ({ size: _size, variant: _variant, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { size?: string; variant?: string }) => (
    <button {...props} />
  ),
  Switch: ({ checked, onCheckedChange, ...props }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    id: string;
    disabled?: boolean;
  }) => (
    <input
      {...props}
      type="checkbox"
      checked={checked}
      onChange={(event) => onCheckedChange(event.target.checked)}
    />
  ),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let queryClient: QueryClient;

beforeEach(() => {
  localStorage.clear();
  hydrateBotVoicePreferences({}, async () => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  queryClient = new QueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  host.remove();
  vi.restoreAllMocks();
});

function mount(bot: { id: string; name: string; notifyOnFinish?: boolean }) {
  return (
    <QueryClientProvider client={queryClient}>
      <BotNotificationSettings bot={bot} />
    </QueryClientProvider>
  );
}

function toggle() {
  return host.querySelector<HTMLInputElement>('input[id$="-notifyOnFinish"]')!;
}

function followButton() {
  return [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "恢复跟随全局",
  );
}

it("follows the global default until this Bot overrides it, then can follow again", async () => {
  const bot = { id: "a", name: "Bot A" };
  await act(async () => root.render(mount(bot)));
  expect(toggle().checked).toBe(true);
  expect(host.textContent).toContain("跟随全局默认（开）");
  expect(followButton()).toBeUndefined();

  await act(async () => toggle().click());
  expect(resolveBotVoicePreferences(bot).notifyOnFinish).toBe(false);
  expect(resolveBotVoicePreferences(bot).overridden.notifyOnFinish).toBe(true);
  expect(host.textContent).toContain("已单独设置");
  expect(followButton()).toBeDefined();

  await act(async () => followButton()!.click());
  expect(resolveBotVoicePreferences(bot).overridden.notifyOnFinish).toBe(false);
  expect(host.textContent).toContain("跟随全局默认（开）");

  await act(async () => writeVoiceDefaults({ notifyOnFinish: false }));
  expect(toggle().checked).toBe(false);
  expect(host.textContent).toContain("跟随全局默认（关）");
  expect(readVoiceDefaults().notifyOnFinish).toBe(false);
});
