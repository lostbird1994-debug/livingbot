// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoticeToast } from "./NoticeToast";

const notice = {
  name: "David | 财务总监",
  outcome: "completed" as "completed" | "failed",
  identity: "bot-david",
  color: "purple",
  avatarSet: "organic" as const,
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let opened: number;
let dismissed: number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  opened = 0;
  dismissed = 0;
  // jsdom ships no media-query engine; the avatar only reads reduced motion from it.
  Object.assign(window, {
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
  Object.assign(window, {
    notice: {
      onShow: (listener: (incoming: typeof notice) => void) => listener(notice),
      open: () => {
        opened += 1;
      },
      dismiss: () => {
        dismissed += 1;
      },
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, "notice");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows the Bot that finished the work, with its own mark", () => {
  act(() => root.render(<NoticeToast />));
  expect(host.textContent).toContain("David | 财务总监");
  expect(host.textContent).toContain("工作已完成");
  expect(host.querySelector("svg")).not.toBeNull();
});

it("opens the result on click and leaves on its own after a moment", () => {
  act(() => root.render(<NoticeToast />));
  act(() => host.querySelector("button")?.click());
  expect(opened).toBe(1);
  expect(dismissed).toBe(0);
  act(() => vi.advanceTimersByTime(6000));
  expect(dismissed).toBe(1);
});

it("keeps a failed result and hover pauses the timer", () => {
  Object.assign(window, {
    notice: {
      onShow: (listener: (incoming: typeof notice) => void) =>
        listener({ ...notice, outcome: "failed" as const }),
      open: () => {},
      dismiss: () => {
        dismissed += 1;
      },
    },
  });
  act(() => root.render(<NoticeToast />));
  expect(host.textContent).toContain("工作未完成");
  act(() => {
    // React derives pointer enter from the mouseover pair, not from `mouseenter` itself.
    host
      .querySelector("button")
      ?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    vi.advanceTimersByTime(10_000);
  });
  expect(dismissed).toBe(0);
});
