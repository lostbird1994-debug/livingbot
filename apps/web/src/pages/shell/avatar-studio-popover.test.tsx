// @vitest-environment jsdom

import type { BotAvatarSet } from "@livingbot/contracts";
import { COMPANION_AVATARS, companionAvatarFor } from "@livingbot/core";
import { BOT_AVATAR_COLORS, DEFAULT_BOT_AVATAR_COLOR, parseBotAvatar } from "@livingbot/ui-web";
import type { ReactNode } from "react";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));

import { AvatarStudioPopover } from "./avatar-studio-popover";

let container: HTMLDivElement;
let root: Root;
const changed = vi.fn<(value: string, avatarSet?: BotAvatarSet) => void>();

function Harness({ value: initial }: { value: string }) {
  const [value, setValue] = useState(initial);
  return (
    <AvatarStudioPopover
      value={value}
      identity="sample-bot"
      onChange={(next, nextSet) => {
        changed(next, nextSet);
        setValue(next);
      }}
    />
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as typeof window.matchMedia;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  changed.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
function button(name: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.getAttribute("aria-label") === name || node.textContent === name,
  );
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}
async function click(name: string) {
  await act(async () => button(name).click());
}
async function render(value: string, key = "initial") {
  await act(async () => root.render(<Harness key={key} value={value} />));
}

describe("avatar studio", () => {
  it("offers every companion avatar without an icon-set switch", async () => {
    const own = companionAvatarFor("sample-bot");
    await render("#10B981");
    await click("Customize bot avatar");
    expect(changed).not.toHaveBeenCalled();
    expect(document.querySelector(".livingbot-companion-avatar")).not.toBeNull();
    expect(button(own.species).getAttribute("aria-pressed")).toBe("true");
    expect(() => button("Original")).toThrow();
    expect(() => button("LivingBot")).toThrow();
    expect(() => button("wedge")).toThrow();
    expect(document.querySelector('[data-testid="avatar-studio-default"]')).toBeNull();
    // animals + the colour palette.
    expect(
      document.querySelectorAll('[data-testid="avatar-studio-bot-tab"] button[aria-pressed]'),
    ).toHaveLength(COMPANION_AVATARS.length + BOT_AVATAR_COLORS.length);
  });

  it("pins the chosen animal and keeps it while changing colour", async () => {
    const rabbit = COMPANION_AVATARS.find((character) => character.id === "rabbit")!;
    await render("#10B981");
    await click("Customize bot avatar");
    await click("兔子");
    expect(changed).toHaveBeenLastCalledWith(`#10B981::mate_${rabbit.code}`, undefined);
    const color = BOT_AVATAR_COLORS.find((hex) => hex.toLowerCase() !== "#10b981")!;
    await click(`Color ${color}`);
    expect(changed).toHaveBeenLastCalledWith(`${color}::mate_${rabbit.code}`, undefined);
  });

  it("restores the bot's own animal on reset", async () => {
    const own = companionAvatarFor("sample-bot");
    const rabbit = COMPANION_AVATARS.find((character) => character.id === "rabbit")!;
    await render(`${DEFAULT_BOT_AVATAR_COLOR}::mate_${rabbit.code}`);
    await click("Customize bot avatar");
    expect(button("兔子").getAttribute("aria-pressed")).toBe("true");
    await click("Reset");
    expect(changed).toHaveBeenLastCalledWith(DEFAULT_BOT_AVATAR_COLOR, undefined);
    expect(button(own.species).getAttribute("aria-pressed")).toBe("true");
  });

  it("leaves a photo intact until the user explicitly picks an animal", async () => {
    const photo = "data:image/png;base64,abc";
    await render(photo);
    expect(document.querySelector(`img[src="${photo}"]`)).not.toBeNull();
    await click("Customize bot avatar");
    expect(changed).not.toHaveBeenCalled();
    expect(document.querySelector(`img[src="${photo}"]`)).not.toBeNull();
    const cat = COMPANION_AVATARS.find((character) => character.id === "cat")!;
    await click("猫");
    expect(changed).toHaveBeenLastCalledWith(
      `${parseBotAvatar(photo).color}::mate_${cat.code}`,
      undefined,
    );
    expect(document.querySelector(`img[src="${photo}"]`)).toBeNull();
  });
});
