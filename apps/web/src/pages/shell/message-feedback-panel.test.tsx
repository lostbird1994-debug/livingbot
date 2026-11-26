// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageFeedbackPanel } from "./message-feedback-panel";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function button(text: string) {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`missing button: ${text}`);
  return found;
}

function render(submitting = false) {
  const onSubmit = vi.fn();
  act(() => root.render(<MessageFeedbackPanel submitting={submitting} onSubmit={onSubmit} />));
  return onSubmit;
}

function typeNote(value: string) {
  const textarea = container.querySelector("textarea");
  if (!textarea) throw new Error("missing note field");
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("sends nothing until a reason or a note exists", () => {
  const onSubmit = render();
  expect(button("Submit feedback").hasAttribute("disabled")).toBe(true);

  act(() => button("Vague or unspecific").click());
  expect(button("Submit feedback").hasAttribute("disabled")).toBe(false);

  act(() => button("Submit feedback").click());
  expect(onSubmit).toHaveBeenCalledWith(["vague_answer"], "");
});

it("lets a written note stand in for a reason", () => {
  const onSubmit = render();
  typeNote("  it invented a file that does not exist  ");
  act(() => button("Submit feedback").click());
  expect(onSubmit).toHaveBeenCalledWith([], "it invented a file that does not exist");
});

it("collects several reasons and drops one that is clicked again", () => {
  const onSubmit = render();
  act(() => button("Wrong code").click());
  act(() => button("Code formatting").click());
  act(() => button("Wrong code").click());
  typeNote("only the first snippet compiles");
  act(() => button("Submit feedback").click());
  expect(onSubmit).toHaveBeenCalledWith(["code_format"], "only the first snippet compiles");
});

it("stays unsent while a previous submission is in flight", () => {
  const onSubmit = render(true);
  act(() => button("Wrong context").click());
  expect(button("Submit feedback").hasAttribute("disabled")).toBe(true);
  expect(onSubmit).not.toHaveBeenCalled();
});
