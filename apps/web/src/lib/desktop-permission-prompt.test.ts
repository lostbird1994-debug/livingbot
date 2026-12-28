// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  askForDesktopPermissionAfterFailure,
  reportsMissingAccessibility,
  reportsMissingScreenRecording,
} from "./desktop-permission-prompt";

const REFUSAL = { blocks: [{ kind: "text", text: "Accessibility permission is not granted" }] };
const SCREEN_REFUSAL = {
  blocks: [{ kind: "text", text: "Screen Recording permission is not granted" }],
};

function host(platform: string, answer: boolean) {
  const requestAccessibility = vi.fn(async () => answer);
  const requestScreenRecording = vi.fn(async () => answer);
  window.livingbotDesktop = {
    platform,
    permissions: {
      hasAccessibility: async () => answer,
      requestAccessibility,
      requestScreenRecording,
    },
  } as unknown as Window["livingbotDesktop"];
  return { requestAccessibility, requestScreenRecording };
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  delete window.livingbotDesktop;
});

describe("permission refusal detection", () => {
  it("recognizes a tool refusing input for lack of Accessibility", () => {
    expect(
      reportsMissingAccessibility({
        messageId: "m1",
        role: "bot",
        blocks: [
          { kind: "text", text: "还是不行：Accessibility permission is not granted" },
          { kind: "steps", steps: [{ label: "move", detail: "AXIsProcessTrusted failed" }] },
        ],
      }),
    ).toBe(true);
  });

  it("recognizes a tool refusing capture for lack of Screen Recording", () => {
    expect(reportsMissingScreenRecording(SCREEN_REFUSAL)).toBe(true);
    expect(
      reportsMissingScreenRecording({ blocks: [{ kind: "text", text: "缺少录屏权限" }] }),
    ).toBe(true);
  });

  it("leaves unrelated replies and shapes alone", () => {
    expect(reportsMissingAccessibility({ blocks: [{ kind: "text", text: "截图正常" }] })).toBe(
      false,
    );
    expect(reportsMissingAccessibility(undefined)).toBe(false);
    expect(reportsMissingScreenRecording({ blocks: [{ kind: "text", text: "截图正常" }] })).toBe(
      false,
    );
    expect(reportsMissingScreenRecording(undefined)).toBe(false);
  });
});

describe("asking the system", () => {
  it("asks the shell once per cooldown when a reply reports the refusal", async () => {
    const { requestAccessibility } = host("darwin", false);
    const { askForDesktopPermissionAfterFailure: ask } = await import(
      "./desktop-permission-prompt"
    );
    expect(await ask(REFUSAL)).toBe(false);
    expect(await ask(REFUSAL)).toBe(false);
    expect(requestAccessibility).toHaveBeenCalledTimes(1);
  });

  it("asks for Screen Recording on its own cooldown", async () => {
    const { requestAccessibility, requestScreenRecording } = host("darwin", false);
    const { askForDesktopPermissionAfterFailure: ask } = await import(
      "./desktop-permission-prompt"
    );
    expect(await ask(SCREEN_REFUSAL)).toBe(false);
    expect(await ask(SCREEN_REFUSAL)).toBe(false);
    expect(requestScreenRecording).toHaveBeenCalledTimes(1);
    expect(requestAccessibility).not.toHaveBeenCalled();
  });

  it("does nothing for a reply that is not about permission", async () => {
    const { requestAccessibility, requestScreenRecording } = host("darwin", true);
    const { askForDesktopPermissionAfterFailure: ask } = await import(
      "./desktop-permission-prompt"
    );
    expect(await ask({ blocks: [{ kind: "text", text: "完成了" }] })).toBe(false);
    expect(requestAccessibility).not.toHaveBeenCalled();
    expect(requestScreenRecording).not.toHaveBeenCalled();
  });

  it("stays quiet outside the macOS desktop app", async () => {
    const { requestAccessibility } = host("darwin", false);
    delete window.livingbotDesktop;
    expect(await askForDesktopPermissionAfterFailure(REFUSAL)).toBe(false);
    expect(requestAccessibility).not.toHaveBeenCalled();
    const windows = host("win32", false);
    expect(await askForDesktopPermissionAfterFailure(REFUSAL)).toBe(false);
    expect(windows.requestAccessibility).not.toHaveBeenCalled();
  });
});
