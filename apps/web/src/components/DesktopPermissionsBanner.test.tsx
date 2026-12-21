// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopPermissionsBanner } from "./DesktopPermissionsBanner";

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
  window.rakazoDesktop = {
    platform: "darwin",
    permissions: {
      hasAccessibility,
      requestAccessibility: vi.fn(async () => trusted),
      openAccessibilitySettings,
      hasScreenRecording,
      requestScreenRecording: vi.fn(async () => screenGranted),
      openScreenRecordingSettings,
    },
  } as unknown as Window["rakazoDesktop"];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete window.rakazoDesktop;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

const settingsButton = (text: string) =>
  [...host.querySelectorAll("button")].find(
    (button) =>
      button.textContent?.includes("Open Settings") &&
      button.closest('[role="status"]')?.textContent?.includes(text),
  );

it("reminds for each missing grant and opens the matching pane", async () => {
  await act(async () => root.render(<DesktopPermissionsBanner />));
  await flush();
  expect(host.textContent).toContain("Allow Accessibility for LivingBot");
  expect(host.textContent).toContain("Allow Screen Recording for LivingBot");

  const openAccessibility = settingsButton("Allow Accessibility");
  await act(async () => {
    openAccessibility?.click();
  });
  expect(openAccessibilitySettings).toHaveBeenCalledTimes(1);

  const openScreen = settingsButton("Allow Screen Recording");
  await act(async () => {
    openScreen?.click();
  });
  expect(openScreenRecordingSettings).toHaveBeenCalledTimes(1);
});

it("leaves each row on its own once that grant lands", async () => {
  await act(async () => root.render(<DesktopPermissionsBanner />));
  await flush();
  expect(host.textContent).toContain("Allow Accessibility");
  expect(host.textContent).toContain("Allow Screen Recording");

  trusted = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_500);
  });
  await flush();
  expect(host.textContent).not.toContain("Allow Accessibility");
  expect(host.textContent).toContain("Allow Screen Recording");
  screenGranted = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_500);
  });
  await flush();
  expect(host.textContent).toBe("");
});

it("stays quiet outside the macOS desktop app", async () => {
  window.rakazoDesktop = { platform: "win32" } as unknown as Window["rakazoDesktop"];
  await act(async () => root.render(<DesktopPermissionsBanner />));
  await flush();
  expect(host.textContent).toBe("");
  expect(hasAccessibility).not.toHaveBeenCalled();
  expect(hasScreenRecording).not.toHaveBeenCalled();
});
