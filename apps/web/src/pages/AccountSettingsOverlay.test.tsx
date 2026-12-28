// @vitest-environment jsdom

import type * as UiWeb from "@livingbot/ui-web";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray) => strings.join(""),
    i18n: { locale: "en" },
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@livingbot/ui-web", async (importOriginal) => ({
  BotAvatar: () => null,
  Button: ({ children, ...props }: React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  buttonVariants: (await importOriginal<typeof UiWeb>()).buttonVariants,
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  FieldLabel: ({ children, htmlFor }: { children?: ReactNode; htmlFor?: string }) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
  Input: (props: React.ComponentProps<"input">) => <input {...props} />,
  NativeSelect: (props: React.ComponentProps<"select">) => <select {...props} />,
  NativeSelectOption: (props: React.ComponentProps<"option">) => <option {...props} />,
  Label: ({ children, htmlFor }: { children?: ReactNode; htmlFor?: string }) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
  Switch: ({
    checked,
    onCheckedChange,
    ...props
  }: {
    checked: boolean;
    onCheckedChange?: (checked: boolean) => void;
  } & React.ComponentProps<"button">) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange?.(!checked)}
      {...props}
    />
  ),
  Toggle: ({
    children,
    onPressedChange,
    pressed: _pressed,
    variant: _variant,
    ...props
  }: {
    children?: ReactNode;
    onPressedChange?: () => void;
    pressed?: boolean;
    variant?: string;
  } & React.ComponentProps<"button">) => (
    <button type="button" onClick={() => onPressedChange?.()} {...props}>
      {children}
    </button>
  ),
  ToggleGroup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ToggleGroupItem: ({ children }: { children?: ReactNode }) => (
    <button type="button">{children}</button>
  ),
  OptionSelect: ({ "data-testid": testId }: { "data-testid"?: string }) => (
    <div data-testid={testId} />
  ),
  cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
  Disclosure: ({ summary, children }: { summary?: ReactNode; children?: ReactNode }) => (
    <div>
      {summary}
      {children}
    </div>
  ),
  SectionHeading: ({ children }: { children?: ReactNode }) => <h3>{children}</h3>,
}));

vi.mock("../components/TrustedLinkSitesSettings", () => ({
  TrustedLinkSitesSettings: () => null,
}));
vi.mock("../components/ComputersUnavailableHint", () => ({
  ComputersUnavailableHint: () => null,
}));
vi.mock("../components/ComputerDeviceSettings", () => ({ ComputerDeviceSettings: () => null }));
vi.mock("../components/DesktopUpdates", () => ({ DesktopUpdateSection: () => null }));
vi.mock("../lib/i18n", () => ({
  getActiveUiLocale: () => "en",
  setUiLocale: (locale: string) => Promise.resolve(locale),
}));
vi.mock("../lib/ui-appearance", () => ({
  getUiAppearancePreference: () => "system",
  setUiAppearance: vi.fn(),
}));

import {
  COMPOSER_ENTER_TO_SEND_STORAGE_KEY,
  getComposerEnterToSend,
  setComposerEnterToSend,
} from "../lib/composer-enter-to-send-pref";
import { getRemoteImagesEnabled } from "../lib/remote-images-preference";
import { TOOL_ACTIVITY_STORAGE_KEY } from "../lib/tool-activity-preference";
import { setTurnTitleCount, setTurnTitlesEnabled } from "../lib/turn-rail-preference";
import { GeneralSettingsPanels, UsageSettingsPanel } from "./AccountSettingsOverlay";

afterEach(() => {
  localStorage.clear();
});

it("persists the chat title switch and all counts from five to twenty-five", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setTurnTitlesEnabled(true);
  setTurnTitleCount(25);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(<GeneralSettingsPanels name="Example" section="chat" />); });
    const select = container.querySelector<HTMLSelectElement>('[data-testid="turn-title-count"]')!;
    expect(select.value).toBe("25");
    expect(Array.from(select.options, (option) => Number(option.value))).toEqual(
      Array.from({ length: 21 }, (_, index) => index + 5),
    );
    await act(async () => {
      select.value = "5";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(localStorage.getItem("livingbot.turnTitleCount")).toBe("5");
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="turn-titles-toggle"]')!;
    await act(async () => { toggle.click(); });
    expect(localStorage.getItem("livingbot.showTurnTitles")).toBe("off");
    expect(container.querySelector('[data-testid="turn-title-count"]')).toBeNull();
    await act(async () => { toggle.click(); });
    expect(container.querySelector<HTMLSelectElement>('[data-testid="turn-title-count"]')!.value).toBe("5");
    // An external preference hydration also updates the open settings panel.
    await act(async () => { setTurnTitleCount(12); });
    expect(container.querySelector<HTMLSelectElement>('[data-testid="turn-title-count"]')!.value).toBe("12");
  } finally {
    await act(async () => root.unmount());
    setTurnTitleCount(25);
    setTurnTitlesEnabled(true);
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("flips the stored tool activity preference from the settings toggle", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<GeneralSettingsPanels name="Jamie" />);
    });

    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="tool-activity-toggle"]',
    );
    if (!toggle) throw new Error("Missing tool activity toggle");
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      toggle.click();
    });

    expect(localStorage.getItem(TOOL_ACTIVITY_STORAGE_KEY)).toBe("on");
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      toggle.click();
    });

    expect(localStorage.getItem(TOOL_ACTIVITY_STORAGE_KEY)).toBe("off");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("turns loading web images on and off from the settings toggle", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<GeneralSettingsPanels name="Jamie" />);
    });

    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="remote-images-toggle"]',
    );
    if (!toggle) throw new Error("Missing remote images toggle");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(getRemoteImagesEnabled()).toBe(false);

    await act(async () => {
      toggle.click();
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(getRemoteImagesEnabled()).toBe(true);

    await act(async () => {
      toggle.click();
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(getRemoteImagesEnabled()).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("updates the Enter preference from Settings and reflects external changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setComposerEnterToSend(true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<GeneralSettingsPanels name="Test" />);
    });
    const toggle = container.querySelector<HTMLButtonElement>(
      '[data-testid="composer-enter-to-send-toggle"]',
    );
    if (!toggle) throw new Error("Missing Enter preference");
    expect(container.querySelector(`label[for="${toggle.id}"]`)?.textContent).toBe(
      "Send with Enter",
    );
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle.click());
    expect(getComposerEnterToSend()).toBe(false);
    expect(localStorage.getItem(COMPOSER_ENTER_TO_SEND_STORAGE_KEY)).toBe("0");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => setComposerEnterToSend(true));
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows usage totals and a per-model breakdown", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <UsageSettingsPanel
          usage={{
            runs: 2,
            inputTokens: 1200,
            outputTokens: 34,
            totalTokens: 1234,
            costUsd: 0.5,
            modelCalls: 3,
            models: [
              {
                provider: "openai",
                model: "model-a",
                modelCalls: 2,
                inputTokens: 1000,
                outputTokens: 30,
                totalTokens: 1030,
                costUsd: 0.5,
              },
              {
                provider: "local",
                model: "model-b",
                modelCalls: 1,
                inputTokens: 200,
                outputTokens: 4,
                totalTokens: 204,
                costUsd: null,
              },
            ],
          }}
        />,
      ),
    );
    expect([...container.querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
      "2",
      "1,234",
      "$0.50",
    ]);
    expect(
      [...container.querySelectorAll("tbody tr")].map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["model-aopenai", "2", "1,000", "30", "$0.50"],
      ["model-blocal", "1", "200", "4", "—"],
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("does not expose server integration configuration", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<GeneralSettingsPanels name="Jamie" />);
    });

    expect(container.querySelector('a[href="/integrations/setup"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["appearance", "chat", "regional"] as const)(
  "keeps the %s category separate",
  async (section) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <GeneralSettingsPanels
            name="Example"
            section={section}
            onTimezoneChange={async () => undefined}
          />,
        ),
      );
      expect(Boolean(container.querySelector('[data-testid="ui-appearance-select"]'))).toBe(
        section === "appearance",
      );
      expect(Boolean(container.querySelector('[data-testid="response-streaming-toggle"]'))).toBe(
        section === "chat",
      );
      expect(Boolean(container.querySelector('[data-testid="timezone-settings"]'))).toBe(
        section === "regional",
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  },
);
