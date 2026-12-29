// @vitest-environment jsdom
import type { DesktopUpdateState } from "@livingbot/contracts";
import { Toaster } from "@livingbot/ui-web";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localVoiceFetch } from "../lib/local-workbench";
import { DesktopUpdatesProvider } from "./DesktopUpdates";
import { SidebarFooter } from "./SidebarFooter";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => text + part + (values[index] ?? ""), ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../lib/local-workbench", () => ({ localVoiceFetch: vi.fn() }));
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(localVoiceFetch).mockImplementation(async (path) =>
    path === "/api/skydive/status"
      ? Response.json({ available: true, state: "idle" })
      : Response.json({ ok: true }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete window.livingbotDesktop;
  vi.restoreAllMocks();
});
async function render(
  name = "Demo User",
  image?: string,
  onBoard?: () => void,
  onSettings = vi.fn(),
) {
  const email = "account@livingbot.test";
  await act(async () =>
    root.render(
      <DesktopUpdatesProvider>
        <SidebarFooter
          name={name}
          initials={name
            .split(" ")
            .map((part) => part[0])
            .join("")
            .slice(0, 2)
            .toUpperCase()}
          image={image}
          email={email}
          open
          onOpenChange={() => {}}
          onSkills={vi.fn()}
          onBoard={onBoard}
          onArtifacts={() => {}}
          onSettings={onSettings}
          onUsage={() => {}}
          onLogOut={() => {}}
          signingOut={false}
          logOutError={null}
        />
        <Toaster />
      </DesktopUpdatesProvider>,
    ),
  );
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
function bridge(phase: DesktopUpdateState["phase"]) {
  const state: DesktopUpdateState = {
    phase,
    currentVersion: "0.1.0",
    availableVersion: "0.2.0",
    percent: null,
    message: null,
    checkedAt: null,
  };
  const install = vi.fn(async () => state);
  window.livingbotDesktop = {
    platform: "darwin",
    window: {
      close: async () => {},
      minimize: async () => {},
      toggleMaximize: async () => {},
      state: async () => ({ minimized: false, maximized: false, fullScreen: false }),
    },
    oauth: { onCallback: () => () => {} },
    update: {
      state: async () => state,
      install,
      download: async () => state,
      check: async () => state,
    },
  };
  return install;
}
it("hides update controls without a desktop bridge", async () => {
  await render();
  expect(document.querySelector('[aria-label="Install update"]')).toBeNull();
  expect(document.body.textContent).not.toContain("New update available");
});
it.each(["unsupported", "idle", "available", "downloading", "checking", "error"] as const)(
  "hides install controls in phase %s",
  async (phase) => {
    bridge(phase);
    await render();
    expect(document.querySelector('[aria-label="Install update"]')).toBeNull();
    expect(document.body.textContent).not.toContain("New update available");
  },
);
it("ignores a ready upstream update advertised by an older desktop client", async () => {
  const install = bridge("ready");
  const read = vi.fn(window.livingbotDesktop!.update.state);
  window.livingbotDesktop!.update.state = read;
  await render("Ada Lovelace");
  expect(document.querySelector('[aria-label="Install update"]')).toBeNull();
  expect(document.querySelector('[aria-label="Desktop update"]')).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
});
it("shows the account image and falls back to the initial after a load error", async () => {
  await render("Ada Lovelace", "https://example.test/avatar.png");
  const trigger = host.querySelector('[data-testid="user-menu-trigger"]')!;
  const image = trigger.querySelector("img")!;
  expect(image.src).toBe("https://example.test/avatar.png");
  await act(async () => image.dispatchEvent(new Event("error")));
  expect(trigger.querySelector("img")).toBeNull();
  expect(trigger.textContent).toBe("AL");
});

it("keeps the existing account actions and links", async () => {
  await render("Demo User", undefined, vi.fn());
  const menu = document.querySelector('[data-slot="popover-content"]')!;
  expect([...menu.querySelectorAll("button, a")].map((row) => row.textContent)).toEqual([
    "Settings",
    "Skills",
    "Artifacts",
    "Board",
    "Usage",
    "Docs",
    "Log out",
  ]);
  expect(host.textContent).not.toContain("Connect apps");
  expect(host.querySelector('[data-testid="user-menu-trigger"]')?.getAttribute("aria-label")).toBe(
    "Account menu for Demo User",
  );
});
it("omits Board when unavailable", async () => {
  await render();
  expect(document.querySelector('[data-slot="popover-content"]')?.textContent).not.toContain(
    "Board",
  );
});

it("does not offer upstream mobile binaries as LivingBot downloads", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android");
  await render();
  expect(
    [...document.querySelectorAll("a")].some((link) =>
      link.href.includes("/releases/download/android/"),
    ),
  ).toBe(false);
});

it("offers the MiniSkydive entry and starts a conversation on click", async () => {
  await render();
  const button = host.querySelector<HTMLButtonElement>('[data-testid="skydive-button"]')!;
  expect(button.textContent).toContain("MiniSkydive");
  expect(button.getAttribute("data-skydive-state")).toBe("idle");
  await act(async () => button.click());
  expect(vi.mocked(localVoiceFetch)).toHaveBeenCalledWith("/api/skydive/wake", { method: "POST" });
});

it("renders the MiniSkydive entry before the status check resolves", async () => {
  vi.mocked(localVoiceFetch).mockImplementation(() => new Promise(() => {}));
  await render();
  expect(host.querySelector('[data-testid="skydive-button"]')).not.toBeNull();
});

it("shows the live activity in the icon and stops the conversation on click", async () => {
  vi.mocked(localVoiceFetch).mockImplementation(async (path) =>
    path === "/api/skydive/status"
      ? Response.json({ available: true, state: "active", activity: "speaking" })
      : Response.json({ ok: true }),
  );
  await render();
  const button = host.querySelector<HTMLButtonElement>('[data-testid="skydive-button"]')!;
  expect(button.getAttribute("data-skydive-state")).toBe("active");
  expect(button.getAttribute("data-skydive-activity")).toBe("speaking");
  expect(button.getAttribute("aria-label")).toContain("正在回答");
  expect(button.querySelector(".skydive-wave-speaking")).not.toBeNull();
  await act(async () => button.click());
  expect(vi.mocked(localVoiceFetch)).toHaveBeenCalledWith("/api/skydive/control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "stop" }),
  });
});

it("shows listening bars and thinking dots for live activities", async () => {
  for (const [activity, label, selector] of [
    ["listening", "正在听", ".skydive-wave-listening"],
    ["hearing", "正在听你说", ".skydive-wave-hearing"],
    ["thinking", "正在思考", ".skydive-dots"],
  ] as const) {
    vi.mocked(localVoiceFetch).mockImplementation(async (path) =>
      path === "/api/skydive/status"
        ? Response.json({ available: true, state: "active", activity })
        : Response.json({ ok: true }),
    );
    await render();
    const button = host.querySelector<HTMLButtonElement>('[data-testid="skydive-button"]')!;
    expect(button.getAttribute("data-skydive-activity")).toBe(activity);
    expect(button.getAttribute("aria-label")).toContain(label);
    expect(button.querySelector(selector)).not.toBeNull();
    await act(async () => root.unmount());
    host.remove();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
});

it("opens caption placement and settings from the right-click menu", async () => {
  await render();
  const button = host.querySelector<HTMLButtonElement>('[data-testid="skydive-button"]')!;
  await act(async () => {
    button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  const place = document.querySelector<HTMLButtonElement>(
    '[data-testid="skydive-menu-place-captions"]',
  )!;
  expect(place).not.toBeNull();
  expect(document.activeElement).toBe(place);
  await act(async () => place.click());
  expect(vi.mocked(localVoiceFetch)).toHaveBeenCalledWith("/api/skydive/control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "place-captions" }),
  });
  expect(document.querySelector('[data-testid="skydive-menu"]')).toBeNull();

  await act(async () => {
    button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  const settings = document.querySelector<HTMLButtonElement>(
    '[data-testid="skydive-menu-settings"]',
  )!;
  await act(async () => settings.click());
  expect(vi.mocked(localVoiceFetch)).toHaveBeenCalledWith("/api/skydive/control", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "open-settings" }),
  });
});

it("opens the MiniSkydive menu from the keyboard and closes it with Escape", async () => {
  await render();
  const button = host.querySelector<HTMLButtonElement>('[data-testid="skydive-button"]')!;
  await act(async () => {
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
    );
  });
  const menu = document.querySelector<HTMLDivElement>('[data-testid="skydive-menu"]')!;
  expect(menu).not.toBeNull();
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.querySelector('[data-testid="skydive-menu"]')).toBeNull();
  expect(button.isConnected).toBe(true);
});

it("hides the MiniSkydive entry when the companion is not installed", async () => {
  vi.mocked(localVoiceFetch).mockImplementation(async () =>
    Response.json({ available: false }),
  );
  await render();
  expect(host.querySelector('[data-testid="skydive-button"]')).toBeNull();
});

it("opens settings directly without a scope submenu", async () => {
  const onSettings = vi.fn();
  await render("Demo User", undefined, undefined, onSettings);
  const entry = document.querySelector<HTMLButtonElement>('[data-testid="account-menu-settings"]')!;
  await act(async () => entry.click());
  expect(onSettings).toHaveBeenCalledWith("global");
  expect(document.querySelector('[data-testid="settings-panels"]')).toBeNull();
});
