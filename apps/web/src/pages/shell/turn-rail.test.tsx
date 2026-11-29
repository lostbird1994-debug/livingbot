// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatTurn } from "../../lib/turn-titles";
import { TurnRail } from "./turn-rail";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

const turns: ChatTurn[] = Array.from({ length: 8 }, (_, index) => ({
  id: `turn-${index}`,
  title: `第 ${index} 轮的问题`,
}));

let container: HTMLDivElement;
let root: Root;

function render(props: Partial<Parameters<typeof TurnRail>[0]> = {}) {
  act(() =>
    root.render(
      <TurnRail
        turns={turns}
        activeId="turn-3"
        onJump={() => undefined}
        visibleCount={25}
        {...props}
      />,
    ),
  );
}

const rail = () => container.querySelector<HTMLElement>("[data-testid=turn-rail]");
const rows = () => [...container.querySelectorAll<HTMLElement>("[data-turn-id]")];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps one row per turn and marks the one being read", () => {
  render();
  expect(rows().map((row) => row.dataset.turnId)).toEqual(turns.map((turn) => turn.id));
  expect(container.querySelector("[aria-current=location]")?.getAttribute("data-turn-id")).toBe(
    "turn-3",
  );
});

it("shows only as many lines as the setting asks for", () => {
  render({ visibleCount: 5 });
  // Five lines at the strip's own pitch: four gaps, plus the height of one row's own box.
  expect(rail()?.style.getPropertyValue("--rk-turn-rail-compact-height")).toBe("82px");
});

it("opens slowly on hover and closes quickly once the pointer leaves", () => {
  render();
  act(() => rail()?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  // A pointer crossing the strip on its way somewhere else should not open it.
  act(() => vi.advanceTimersByTime(59));
  expect(rail()?.classList.contains("rk-turn-rail--open")).toBe(false);
  act(() => vi.advanceTimersByTime(1));
  expect(rail()?.classList.contains("rk-turn-rail--open")).toBe(true);

  act(() => rail()?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })));
  act(() => vi.advanceTimersByTime(180));
  expect(rail()?.classList.contains("rk-turn-rail--open")).toBe(false);
});

it("closes on Escape even while the pointer stays inside", () => {
  render();
  act(() => rail()?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
  act(() => vi.advanceTimersByTime(60));
  expect(rail()?.classList.contains("rk-turn-rail--open")).toBe(true);

  act(() => {
    rail()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(rail()?.classList.contains("rk-turn-rail--open")).toBe(false);
});

it("jumps to the turn whose row was clicked", () => {
  const onJump = vi.fn();
  render({ onJump });
  act(() => rows()[5]?.click());
  expect(onJump).toHaveBeenCalledWith("turn-5");
});

it("opens when the strip takes focus, without a pointer", () => {
  render();
  const hit = container.querySelector<HTMLButtonElement>(".rk-turn-rail-hit");
  act(() => hit?.focus());
  // Tabbing to the strip is the keyboard's way of pointing at it, so it opens at once.
  expect(rail()?.classList.contains("rk-turn-rail--open")).toBe(true);
});
