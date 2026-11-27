// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PacedMarkdown } from "../components/PacedMarkdown";
import { useRevealedText } from "./use-stream-reveal";

vi.mock("@livingbot/chat-ui/web", () => ({
  ChatMarkdown: ({ children, streaming }: { children: string; streaming: boolean }) => (
    <div data-streaming={streaming}>{children}</div>
  ),
}));

function Probe({ text, streaming }: { text: string; streaming: boolean }) {
  return <span>{useRevealedText(text, streaming, streamKey)}</span>;
}

let container: HTMLDivElement;
let root: Root;
let nextStreamKey = 0;
let streamKey: string;

beforeEach(() => {
  streamKey = `test-run-${++nextStreamKey}:0`;
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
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

function show(text: string, streaming: boolean) {
  act(() => root.render(<Probe text={text} streaming={streaming} />));
  return container.textContent ?? "";
}

/** Runs the reveal loop for `ms` of fake time. */
function run(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
  return container.textContent ?? "";
}

it("shows the whole reply when it is no longer streaming", () => {
  expect(show("Finished reply", false)).toBe("Finished reply");
  expect(run(100)).toBe("Finished reply");
  expect(run(2_000)).toBe("Finished reply");
});

it("reveals streamed text over time instead of all at once", () => {
  show("", true);
  const reply = "a".repeat(300);
  show(reply, true);

  expect(run(100).length).toBeGreaterThan(0);
  const midway = run(200).length;
  expect(midway).toBeLessThan(reply.length);

  expect(run(3_000)).toBe(reply);
});

it("paces the first accumulated snapshot instead of exposing it on mount", () => {
  const reply = "a".repeat(300);
  expect(show(reply, true)).toBe("");
  expect(run(100).length).toBeGreaterThan(0);
  expect(container.textContent?.length).toBeLessThan(reply.length);
});

it("never shows more than has arrived", () => {
  show("", true);
  show("short", true);
  expect(run(2_000)).toBe("short");
});

it("paces an already-arrived reply when mounted mid-stream", () => {
  expect(show("already here", true).length).toBeLessThan("already here".length);
});

it("drains the final tail at catch-up speed when streaming completes", () => {
  const reply = "a".repeat(300);
  show("", true);
  show(reply, true);
  run(200);
  const beforeFinish = container.textContent?.length ?? 0;
  expect(beforeFinish).toBeGreaterThan(0);

  show(reply, false);
  expect(container.textContent?.length).toBe(beforeFinish);
  expect(run(100).length).toBeGreaterThan(beforeFinish);
  expect(run(2_000)).toBe(reply);
});

it("keeps the rendered reply streaming until its final visible characters are revealed", () => {
  const text = "a".repeat(300);
  const render = (streaming: boolean) =>
    act(() =>
      root.render(<PacedMarkdown text={text} streaming={streaming} streamKey={streamKey} />),
    );
  render(true);
  run(100);
  render(false);
  expect(container.textContent!.length).toBeLessThan(text.length);
  expect(container.firstElementChild?.getAttribute("data-streaming")).toBe("true");
  expect(run(3_000)).toBe(text);
  expect(container.firstElementChild?.getAttribute("data-streaming")).toBe("false");
});
