// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResizableSidePanel } from "./ResizableSidePanel";

vi.mock("./shell/sidebar-layout", () => ({ useBotsSidebarWidth: () => 316 }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const unmounted = vi.fn();
let resize: () => void;
let layoutWidth: number;

function Content() {
  const [draft, setDraft] = useState(0);
  useEffect(() => () => unmounted(), []);
  return (
    <button type="button" onClick={() => setDraft(draft + 1)}>
      Draft {draft}
    </button>
  );
}

function render(open: boolean) {
  act(() =>
    root.render(
      <ResizableSidePanel open={open} panel={open ? "settings" : "closed"}>
        {open ? <Content /> : null}
      </ResizableSidePanel>,
    ),
  );
}

/** The dock only follows the surface once the slide has been committed two frames ahead. */
function frames() {
  act(() => vi.advanceTimersByTime(40));
}

function slotWidth() {
  return (host.firstElementChild as HTMLElement).style.width;
}

beforeEach(() => {
  i18n.activate("en");
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerWidth", 1500);
  layoutWidth = 1500;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  localStorage.clear();
  unmounted.mockClear();
  host = document.createElement("div");
  Object.defineProperty(host, "clientWidth", { get: () => layoutWidth });
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("retains content during exit and resumes the same draft when reopened mid-exit", () => {
  render(true);
  act(() => host.querySelector("button")!.click());
  render(false);
  expect(host.textContent).toBe("Draft 1");
  expect(host.querySelector("aside")!.hasAttribute("inert")).toBe(true);
  expect(unmounted).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(80));
  render(true);
  frames();
  expect(host.textContent).toBe("Draft 1");
  expect(unmounted).not.toHaveBeenCalled();
  expect(host.querySelector("aside")!.hasAttribute("inert")).toBe(false);

  render(false);
  act(() => vi.advanceTimersByTime(160));
  expect(host.textContent).toBe("");
  expect(unmounted).toHaveBeenCalledOnce();
});

it("unmounts immediately with reduced motion", () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  render(true);
  render(false);
  expect(host.textContent).toBe("");
  expect(unmounted).toHaveBeenCalledOnce();
});

it("hands the dock back as soon as the surface starts leaving", () => {
  render(true);
  frames();
  expect(slotWidth()).toBe("384px");
  act(() =>
    host.querySelector("hr")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        bubbles: true,
      }),
    ),
  );
  expect(slotWidth()).toBe("416px");
  expect(localStorage.getItem("livingbot:right-panel-width")).toBe("416");
  // One motion: the chat widens while the surface slides out, not after it.
  render(false);
  expect(slotWidth()).toBe("0px");
  act(() => vi.advanceTimersByTime(160));
  expect(host.textContent).toBe("");
  expect(host.querySelector("aside")!.style.getPropertyValue("--panel-width")).toBe("416px");
});

it("narrows the chat rather than floating over it", () => {
  render(true);
  frames();
  const aside = host.querySelector("aside")!;
  expect(aside.dataset.overlay).toBeUndefined();
  expect(slotWidth()).toBe("384px");

  // Still docked when the window narrows: the panel gives up width to keep the chat readable.
  layoutWidth = 1056;
  act(() => resize());
  expect(aside.dataset.overlay).toBeUndefined();
  expect(slotWidth()).toBe("364px");

  // Only a window that cannot fit both minimums falls back to floating.
  layoutWidth = 800;
  act(() => resize());
  expect(aside.dataset.overlay).toBe("true");
  expect(slotWidth()).toBe("0px");
});

it("releases the dock when the surface's translate transition finishes", () => {
  render(true);
  frames();
  render(false);
  expect(slotWidth()).toBe("0px");
  const event = new Event("transitionend", { bubbles: true });
  Object.defineProperty(event, "propertyName", { value: "translate" });
  act(() => host.querySelector("aside")!.dispatchEvent(event));
  expect(host.textContent).toBe("");
});

it("commits the hidden surface before sliding it in and its dock at the same time", () => {
  render(false);
  render(true);
  expect(host.querySelector("aside")!.className).toContain("translate-x-full");
  expect(slotWidth()).toBe("0px");
  frames();
  expect(host.querySelector("aside")!.className).toContain("translate-x-0");
  expect((host.firstElementChild as HTMLElement).className).toContain("transition-[width]");
  expect(slotWidth()).toBe("384px");
  render(false);
  render(true);
  render(false);
  act(() => vi.advanceTimersByTime(200));
  expect(host.querySelector("aside")!.className).toContain("translate-x-full");
  expect(slotWidth()).toBe("0px");
});
