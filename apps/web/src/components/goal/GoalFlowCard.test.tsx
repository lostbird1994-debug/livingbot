// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GoalFlowCard } from "./GoalFlowCard";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The film advances on requestAnimationFrame; jsdom has none without a visual mode.
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GoalFlowCard", () => {
  it("renders the how-it-works film with playback controls", () => {
    act(() => {
      root.render(<GoalFlowCard />);
    });
    const card = container.querySelector('[data-testid="goal-flow-card"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("目标驱动 Bot，让 Bot 从被动转为主动");
    expect(card?.textContent).toContain("0:00 / 0:46");
    const buttons = [...container.querySelectorAll("button")];
    const toggle = buttons.find((button) => button.getAttribute("aria-label") === "暂停");
    expect(toggle).toBeTruthy();
    act(() => toggle!.click());
    expect(toggle!.getAttribute("aria-label")).toBe("播放");
    expect(buttons.some((button) => button.getAttribute("aria-label") === "从头重播")).toBe(true);
  });
});
