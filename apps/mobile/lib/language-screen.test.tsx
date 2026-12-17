// @vitest-environment jsdom

import { setItemAsync } from "expo-secure-store";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Language from "../app/(settings)/language";
import * as i18n from "./i18n";
import { resumeLiveNotifications } from "./live-notifications";
import { UI_LOCALE_LABELS, UI_LOCALE_STORAGE_KEY, UI_LOCALES } from "./ui-locale";

vi.mock("./side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("./api", () => ({
  currentApiBase: () => "https://livingbot.test",
  loadSessionToken: async () => "token",
  selectedSpaceId: () => "space-1",
}));
vi.mock("./live-notifications", () => ({ resumeLiveNotifications: vi.fn(async () => undefined) }));
vi.mock("expo-secure-store", () => ({ setItemAsync: vi.fn() }));
vi.mock("./ui-direction", () => ({ applyMobileUiDirection: vi.fn() }));
vi.mock("./appearance", () => ({ mobileTokens: () => ({}) }));
vi.mock("./native", () => ({
  native: {},
  useThemedStyles: (factory: () => unknown) => factory(),
}));
vi.mock("../components/native-symbol", () => ({
  NativeSymbol: ({ ios }: { ios: string }) => <i data-symbol={ios} />,
}));
vi.mock("react-native", () => {
  const View = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    View,
    ScrollView: View,
    Text: View,
    Switch: () => null,
    StyleSheet: { create: (styles: unknown) => styles },
    Platform: { OS: "ios" },
    useWindowDimensions: () => ({ fontScale: 1 }),
    Pressable: (props: {
      children?: ReactNode;
      onPress?: () => void;
      disabled?: boolean;
      accessibilityLabel?: string;
      accessibilityState?: { selected?: boolean };
    }) => (
      <button
        type="button"
        aria-label={props.accessibilityLabel}
        aria-pressed={props.accessibilityState?.selected}
        disabled={props.disabled}
        onClick={props.onPress}
      >
        {props.children}
      </button>
    ),
  };
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(setItemAsync).mockReset();
  vi.mocked(resumeLiveNotifications).mockClear();
  i18n.resetI18nForTests("zh-CN");
  vi.spyOn(i18n, "setUiLocale");
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  i18n.resetI18nForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function row(label: string) {
  const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button).not.toBeNull();
  return button!;
}

function expectSelected(label: string) {
  expect(container.querySelectorAll('button[aria-pressed="true"]')).toHaveLength(1);
  expect(row(label).getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelectorAll('[data-symbol="checkmark"]')).toHaveLength(1);
  expect(row(label).querySelector('[data-symbol="checkmark"]')).not.toBeNull();
}

it("shows 简体中文 as the only language", async () => {
  await act(async () => root.render(<Language />));
  expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "简体中文",
  ]);
  expectSelected("简体中文");
});
