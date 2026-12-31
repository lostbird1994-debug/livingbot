// @vitest-environment jsdom
import type { FeedbackReason } from "@livingbot/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageFeedbackDialog } from "./message-feedback-panel";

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
  const found = [...document.body.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`missing button: ${text}`);
  return found;
}

function render(
  submitting = false,
  initial: { reasons?: readonly FeedbackReason[]; note?: string; submitError?: string } = {},
) {
  const onSubmit = vi.fn();
  const onOpenChange = vi.fn();
  act(() =>
    root.render(
      <MessageFeedbackDialog
        open
        onOpenChange={onOpenChange}
        submitting={submitting}
        submitError={initial.submitError}
        initialReasons={initial.reasons}
        initialNote={initial.note}
        onSubmit={onSubmit}
      />,
    ),
  );
  return onSubmit;
}

function typeNote(value: string) {
  const textarea = document.body.querySelector("textarea");
  if (!textarea) throw new Error("missing note field");
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("sends nothing until a reason or a note exists", () => {
  const onSubmit = render();
  expect(button("提交反馈").hasAttribute("disabled")).toBe(true);

  act(() => button("Vague or unspecific").click());
  expect(button("提交反馈").hasAttribute("disabled")).toBe(false);

  act(() => button("提交反馈").click());
  expect(onSubmit).toHaveBeenCalledWith(["vague_answer"], "");
});

it("lets a written note stand in for a reason", () => {
  const onSubmit = render();
  typeNote("  it invented a file that does not exist  ");
  act(() => button("提交反馈").click());
  expect(onSubmit).toHaveBeenCalledWith([], "it invented a file that does not exist");
});

it("collects several reasons and drops one that is clicked again", () => {
  const onSubmit = render();
  act(() => button("Too slow").click());
  act(() => button("更多原因").click());
  act(() => button("Repeats mistakes").click());
  act(() => button("Too slow").click());
  typeNote("the same table broke again");
  act(() => button("提交反馈").click());
  expect(onSubmit).toHaveBeenCalledWith(["repeated_mistake"], "the same table broke again");
});

it("keeps the four common reasons first and folds the rest behind 更多原因", () => {
  render();
  for (const label of [
    "Misunderstood my question",
    "Vague or unspecific",
    "Too slow",
    "Something else",
  ]) {
    expect(button(label)).toBeTruthy();
  }
  expect(() => button("Repeats mistakes")).toThrow();
  act(() => button("更多原因").click());
  expect(button("Repeats mistakes")).toBeTruthy();
  expect(button("Forgets earlier context")).toBeTruthy();
  act(() => button("收起更多原因").click());
  expect(() => button("Repeats mistakes")).toThrow();
});

it("shows the reasons and note a saved verdict already carries", () => {
  const onSubmit = render(false, {
    reasons: ["forgot", "code_error"],
    note: "刚才说过的规则又忘了",
  });
  expect(button("Forgets earlier context").getAttribute("aria-pressed")).toBe("true");
  expect(button("Wrong code").getAttribute("aria-pressed")).toBe("true");
  expect(document.body.querySelector("textarea")?.value).toBe("刚才说过的规则又忘了");

  act(() => button("Wrong code").click());
  act(() => button("提交反馈").click());
  expect(onSubmit).toHaveBeenCalledWith(["forgot"], "刚才说过的规则又忘了");
});

it("stays unsent while a previous submission is in flight and says it is submitting", () => {
  const onSubmit = render(true);
  act(() => button("Too slow").click());
  const pending = button("提交中…");
  expect(pending.hasAttribute("disabled")).toBe(true);
  expect(pending.getAttribute("aria-busy")).toBe("true");
  expect(onSubmit).not.toHaveBeenCalled();
});

it("shows a failed submit inside the dialog and retries from there", () => {
  const onSubmit = render(false, { submitError: "网络错误，请重试" });
  expect(document.body.querySelector("[role='alert']")?.textContent).toContain("网络错误，请重试");
  act(() => button("Too slow").click());
  act(() => button("重试").click());
  expect(onSubmit).toHaveBeenCalledWith(["too_slow"], "");
});

it("keeps the cancel action quiet on the left and the submit action on the right", () => {
  render();
  const cancel = button("取消");
  const submit = button("提交反馈");
  expect(cancel.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("closes without submitting when cancelled", () => {
  const onSubmit = render();
  act(() => button("Too slow").click());
  act(() => button("取消").click());
  expect(onSubmit).not.toHaveBeenCalled();
});
