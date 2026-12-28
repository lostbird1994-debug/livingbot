// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  hydrateBotVoicePreferences,
  readBotVoicePreferences,
  writeVoiceDefaults,
} from "../../lib/voice-assistant-pref";
import { BotVoiceSettings } from "./BotVoiceSettings";

vi.mock("@livingbot/ui-web", () => ({
  SectionHeading: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
  Button: ({ size: _size, variant: _variant, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { size?: string; variant?: string }) =>
    <button {...props} />,
  Input: (props: InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Switch: ({ checked, onCheckedChange, ...props }: {
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    id: string;
    disabled?: boolean;
  }) => <input {...props} type="checkbox" checked={checked}
    onChange={(event) => onCheckedChange(event.target.checked)} />,
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let queryClient: QueryClient;
const off = { wakeEnabled: false, notifyEnabled: false, aliases: [] };

function mountBot(bot: { id: string; name: string }) {
  return <QueryClientProvider client={queryClient}><BotVoiceSettings bot={bot} /></QueryClientProvider>;
}

beforeEach(() => {
  localStorage.clear();
  hydrateBotVoicePreferences({}, async () => undefined);
  queryClient = new QueryClient();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  host.remove();
});

function toggle(key: string) {
  return host.querySelector<HTMLInputElement>(`input[id$="-${key}"]`)!;
}

it("updates mounted controls when durable preferences are hydrated and the bot changes", async () => {
  await act(async () => root.render(mountBot({ id: "a", name: "Bot A" })));
  expect(toggle("notifyEnabled").checked).toBe(false);
  await act(async () => {
    hydrateBotVoicePreferences({
      "livingbot:bot-voice:a": {
        v: 2,
        aliases: [],
        overrides: { notifyEnabled: true },
      },
    }, async () => undefined);
  });
  expect(toggle("notifyEnabled").checked).toBe(true);
  await act(async () => root.render(mountBot({ id: "b", name: "Bot B" })));
  expect(toggle("notifyEnabled").checked).toBe(false);
});

it("waits for durable acknowledgement and displays a failed save without changing the switch", async () => {
  let rejectSave!: (reason: Error) => void;
  const save = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectSave = reject; }));
  hydrateBotVoicePreferences({}, save);
  await act(async () => root.render(mountBot({ id: "a", name: "Bot A" })));
  await act(async () => toggle("notifyEnabled").click());
  expect(save).toHaveBeenCalledWith({
    "livingbot:bot-voice:a": {
      v: 2,
      aliases: [],
      overrides: { notifyEnabled: true },
    },
  });
  expect(toggle("notifyEnabled").disabled).toBe(true);
  expect(toggle("notifyEnabled").checked).toBe(false);
  await act(async () => rejectSave(new Error("Unavailable")));
  expect(toggle("notifyEnabled").disabled).toBe(false);
  expect(toggle("notifyEnabled").checked).toBe(false);
  expect(readBotVoicePreferences("a")).toEqual(off);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("无法保存语音设置，请重试。");
});

it("renders successful durable saves immediately", async () => {
  await act(async () => root.render(mountBot({ id: "a", name: "Bot A" })));
  await act(async () => toggle("notifyEnabled").click());
  expect(toggle("notifyEnabled").checked).toBe(true);
  expect(readBotVoicePreferences("a").notifyEnabled).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("follows the global default and can go back to it after a per-Bot override", async () => {
  writeVoiceDefaults({ autoSpeak: true });
  const save = vi.fn(async () => undefined);
  hydrateBotVoicePreferences({}, save);
  await act(async () => root.render(mountBot({ id: "a", name: "Bot A" })));
  expect(toggle("autoSpeak").checked).toBe(true);
  await act(async () => toggle("autoSpeak").click());
  expect(readBotVoicePreferences("a")).toEqual(off);
  expect(
    host.querySelector<HTMLButtonElement>("button")?.textContent,
  ).toContain("恢复跟随全局");
});
