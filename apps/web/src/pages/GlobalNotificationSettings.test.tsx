// @vitest-environment jsdom
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hydrateBotVoicePreferences, readVoiceDefaults } from "../lib/voice-assistant-pref";
import { GlobalNotificationSettings } from "./GlobalNotificationSettings";

vi.mock("@livingbot/ui-web", () => ({
  SectionHeading: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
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

beforeEach(() => {
  localStorage.clear();
  hydrateBotVoicePreferences({}, async () => undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function toggle() {
  return host.querySelector<HTMLInputElement>('[data-testid="notification-default-notifyOnFinish"]')!;
}

it("saves the finish notification default through durable preferences", async () => {
  const save = vi.fn(async () => undefined);
  hydrateBotVoicePreferences({}, save);
  await act(async () => root.render(<GlobalNotificationSettings />));
  expect(toggle().checked).toBe(true);

  await act(async () => toggle().click());
  expect(save).toHaveBeenCalledWith({
    "livingbot:voice-defaults": {
      wakeEnabled: false,
      notifyEnabled: false,
      notifyOnFinish: false,
      autoSpeak: false,
    },
  });
  expect(readVoiceDefaults().notifyOnFinish).toBe(false);
  expect(toggle().checked).toBe(false);
});
