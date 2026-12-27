// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerLayout } from "./use-composer-layout";

const ONE_LINE_HEIGHT = 52;
const TWO_LINE_HEIGHT = 76;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let originalScrollHeight: PropertyDescriptor | undefined;

function Harness({ draft }: { draft: string }) {
  const layout = useComposerLayout(draft);
  return (
    <div ref={layout.composerBarRef} data-testid="bar">
      <div ref={layout.composerFieldRef} data-testid="field">
        <div data-testid="line">
          <textarea ref={layout.textareaRef} value={draft} readOnly />
          <div ref={layout.mirrorRef} />
        </div>
      </div>
      <div ref={layout.composerLeftRef} data-testid="left" />
      <div ref={layout.composerActionsRef} data-testid="actions" />
    </div>
  );
}

function render(draft: string) {
  act(() => root?.render(<Harness draft={draft} />));
}

function textarea() {
  return container!.querySelector("textarea") as HTMLTextAreaElement;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia = (() => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;

  originalScrollHeight = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "scrollHeight",
  );
  Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      return this.value.length > 12 ? TWO_LINE_HEIGHT : ONE_LINE_HEIGHT;
    },
  });

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  render("");
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  if (originalScrollHeight)
    Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", originalScrollHeight);
  vi.restoreAllMocks();
});

describe("composer text height", () => {
  it("sizes the textarea to its draft and grows with more text", () => {
    expect(textarea().style.height).toBe(`${ONE_LINE_HEIGHT}px`);
    render("短消息");
    expect(textarea().style.height).toBe(`${ONE_LINE_HEIGHT}px`);
    render("这条消息比较长，需要在卡片里换行显示");
    expect(textarea().style.height).toBe(`${TWO_LINE_HEIGHT}px`);
  });

  it("shrinks back once the draft is cleared", () => {
    render("这条消息比较长，需要在卡片里换行显示");
    expect(textarea().style.height).toBe(`${TWO_LINE_HEIGHT}px`);
    render("");
    expect(textarea().style.height).toBe(`${ONE_LINE_HEIGHT}px`);
  });
});
