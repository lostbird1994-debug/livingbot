// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopPermissionsBanner } from "./DesktopPermissionsBanner";

const { localFetch } = vi.hoisted(() => ({ localFetch: vi.fn() }));
vi.mock("../lib/local-workbench", () => ({
  localVoiceFetch: localFetch,
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => text + part + (values[index] ?? ""), ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@livingbot/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let trusted: boolean;
let screenGranted: boolean;
const openAccessibilitySettings = vi.fn(async () => undefined);
const openScreenRecordingSettings = vi.fn(async () => undefined);
const hasAccessibility = vi.fn(async () => trusted);
const hasScreenRecording = vi.fn(async () => screenGranted);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  trusted = false;
  screenGranted = false;
  openAccessibilitySettings.mockClear();
  openScreenRecordingSettings.mockClear();
  hasAccessibility.mockClear();
  hasScreenRecording.mockClear();
  localFetch.mockReset();
  localFetch.mockImplementation(
    async () =>
      new Response(JSON.stringify({ available: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  );
  window.livingbotDesktop = {
    platform: "darwin",
    permissions: {
      hasAccessibility,
      requestAccessibility: vi.fn(async () => trusted),
      openAccessibilitySettings,
      hasScreenRecording,
      requestScreenRecording: vi.fn(async () => screenGranted),
      openScreenRecordingSettings,
    },
  } as unknown as Window["livingbotDesktop"];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete window.livingbotDesktop;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = async () => {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const settingsButton = (text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (button) =>
      button.textContent?.includes("Open Settings") &&
      button.closest('[role="status"]')?.textContent?.includes(text),
  );

const dismissButton = (text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (button) =>
      button.getAttribute("aria-label") === "Dismiss" &&
      button.closest('[role="status"]')?.textContent?.includes(text),
  );

it("reminds for each missing grant and opens the matching pane", async () => {
  await act(async () => root.render(<DesktopPermissionsBanner />));
  await flush();
  expect(document.body.textContent).toContain("Allow Accessibility for LivingBot");
  expect(document.body.textContent).not.toContain("Allow Screen Recording");

  const openAccessibility = settingsButton("Allow Accessibility");
  await act(async () => {
    openAccessibility?.click();
  });
  await flush();
  expect(window.livingbotDesktop?.permissions?.requestAccessibility).toHaveBeenCalledTimes(1);
  expect(openAccessibilitySettings).toHaveBeenCalledTimes(1);

  const dismissAccessibility = dismissButton("Allow Accessibility");
  await act(async () => {
    dismissAccessibility?.click();
  });
  expect(document.body.textContent).not.toContain("Allow Accessibility for LivingBot");
  expect(document.body.textContent).toContain("Allow Screen Recording for LivingBot");

  const openScreen = settingsButton("Allow Screen Recording");
  await act(async () => {
    openScreen?.click();
  });
  await flush();
  expect(window.livingbotDesktop?.permissions?.requestScreenRecording).toHaveBeenCalledTimes(1);
  expect(openScreenRecordingSettings).toHaveBeenCalledTimes(1);
});

it("shows one reminder at a time in order, moving on once each is granted", async () => {
  await act(async () => root.render(<DesktopPermissionsBanner />));
  await flush();
  expect(document.body.textContent).toContain("Allow Accessibility");
  expect(document.body.textContent).not.toContain("Allow Screen Recording");

  trusted = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_500);
  });
  await flush();
  expect(document.body.textContent).not.toContain("Allow Accessibility");
  expect(document.body.textContent).toContain("Allow Screen Recording");
  screenGranted = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_500);
  });
  await flush();
  expect(document.body.textContent).toBe("");
});

it("checks MiniSkydive's own grants and asks its interpreter before opening the pane", async () => {
  trusted = true;
  screenGranted = true;
  localFetch.mockImplementation(async (path: string) => {
    if (path === "/api/skydive/permissions") {
      return new Response(
        JSON.stringify({
          available: true,
          source: "process",
          accessibility: false,
          screenRecording: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  await act(async () => root.render(<DesktopPermissionsBanner />));
  await flush();
  expect(document.body.textContent).toContain("Allow Accessibility for MiniSkydive");

  const openMini = settingsButton("MiniSkydive");
  await act(async () => {
    openMini?.click();
  });
  await flush();
  expect(localFetch).toHaveBeenCalledWith(
    "/api/skydive/permissions/request",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ kind: "accessibility" }),
    }),
  );
  expect(window.livingbotDesktop?.permissions?.requestAccessibility).not.toHaveBeenCalled();
  expect(openAccessibilitySettings).toHaveBeenCalledTimes(1);
});

it("stays quiet outside the macOS desktop app", async () => {
  window.livingbotDesktop = { platform: "win32" } as unknown as Window["livingbotDesktop"];
  await act(async () => root.render(<DesktopPermissionsBanner />));
  await flush();
  expect(document.body.textContent).toBe("");
  expect(hasAccessibility).not.toHaveBeenCalled();
  expect(hasScreenRecording).not.toHaveBeenCalled();
});
