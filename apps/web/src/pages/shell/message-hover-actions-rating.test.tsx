// @vitest-environment jsdom
import type { ThreadMessage } from "@livingbot/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MessageFeedbackHandler } from "../../lib/message-feedback";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));
vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));
vi.mock("../../lib/local-workbench", () => ({
  localConnected: () => false,
  localFeedbackTickets: vi.fn(async () => ({ tickets: [], letters: [] })),
  localFeedbackTicketsPage: vi.fn(async () => ({
    rows: [],
    counts: { total: 0, active: 0 },
  })),
  localFeedbackTicketDetail: vi.fn(async () => undefined),
  localFeedbackTicketAction: vi.fn(async () => ({})),
  localUpvotes: vi.fn(async () => ({ rows: [], counts: { total: 0, active: 0 } })),
  localUpvoteDetail: vi.fn(async () => undefined),
  localUpvoteAction: vi.fn(async () => ({})),
  useLocalInventoryUpdates: () => undefined,
}));
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
);
vi.mock("@livingbot/ui-web", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@livingbot/ui-web")>();
  return { ...actual, toast };
});

const { MessageHoverActions } = await import("./message-hover-actions");

const reply: ThreadMessage = {
  id: "reply-1",
  threadId: "thread-1",
  seq: 4,
  role: "bot",
  blocks: [{ kind: "text", text: "回答" }],
  runId: "run-1",
  createdAt: "2026-11-28T00:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  toast.mockClear();
  toast.success.mockClear();
  toast.error.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function helpful() {
  const found = container.querySelector('button[aria-label="Helpful"]');
  if (!found) throw new Error("missing Helpful");
  return found as HTMLButtonElement;
}

function notHelpful() {
  const found = container.querySelector('button[aria-label="Not helpful"]');
  if (!found) throw new Error("missing Not helpful");
  return found as HTMLButtonElement;
}

function button(text: string) {
  const found = [...document.body.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`missing button: ${text}`);
  return found as HTMLButtonElement;
}

function option(title: string) {
  const found = [...document.body.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.trim().startsWith(title),
  );
  if (!found) throw new Error(`missing option: ${title}`);
  return found as HTMLButtonElement;
}

async function mount(onFeedback: MessageFeedbackHandler, message: ThreadMessage = reply) {
  await act(async () => {
    root.render(
      <MessageHoverActions
        message={message}
        align="end"
        onReply={() => undefined}
        onFeedback={onFeedback}
      />,
    );
  });
}

it("shows a verdict the reply came back with, without another click", async () => {
  await mount(async () => ({ ok: true }), { ...reply, feedback: "up" });

  expect(helpful().getAttribute("aria-pressed")).toBe("true");
  expect(helpful().querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
});

it("fills the thumb red the moment it is pressed, before the verdict is saved", async () => {
  let settle: (saved: { ok: true } | { ok: false }) => void = () => undefined;
  await mount(
    () =>
      new Promise<{ ok: true } | { ok: false }>((resolve) => {
        settle = resolve;
      }),
  );

  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(helpful().getAttribute("aria-pressed")).toBe("true");
  expect(helpful().querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
  expect(helpful().className).toContain("text-like");
  // The idle grey must be gone: Tailwind resolves colour classes by stylesheet order, so a
  // leftover idle tone would quietly win over the red one.
  expect(helpful().className).not.toContain("text-muted-foreground");

  await act(async () => settle({ ok: true }));
  expect(helpful().getAttribute("aria-pressed")).toBe("true");
});

it("takes the thumbs-up back when it is pressed a second time", async () => {
  const sent: (string | null)[] = [];
  await mount(async (_message, sentiment) => {
    sent.push(sentiment);
    return { ok: true };
  });

  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  expect(sent).toEqual(["up", null]);
  expect(helpful().getAttribute("aria-pressed")).toBe("false");
  expect(helpful().querySelector("svg")?.getAttribute("fill")).toBe("none");
});

it("gives the pressed state back when the verdict never reaches the server", async () => {
  await mount(async () => ({ ok: false }));

  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  expect(helpful().getAttribute("aria-pressed")).toBe("false");
  expect(helpful().querySelector("svg")?.getAttribute("fill")).toBe("none");
});

it("opens the down-vote dialog and confirms the submission at once", async () => {
  const calls: unknown[][] = [];
  await mount(async (...args) => {
    calls.push(args);
    return { ok: true };
  });
  await act(async () => {
    notHelpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => button("Too slow").click());
  const textarea = document.body.querySelector("textarea")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(textarea, "等了很久");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("提交反馈").click());

  expect(calls).toHaveLength(1);
  expect(calls[0]![0]).toMatchObject({ id: "reply-1" });
  expect(calls[0]!.slice(1)).toEqual(["down", ["too_slow"], "等了很久"]);
  expect(toast.success).toHaveBeenCalledWith("已提交，Bot 开始处理");
});

it("shows a failed submit inside the dialog and retries without touching the composer", async () => {
  let attempt = 0;
  const onFeedback: MessageFeedbackHandler = async () => {
    attempt += 1;
    return attempt === 1 ? { ok: false, error: "网络错误，请重试" } : { ok: true };
  };
  await mount(onFeedback);
  await act(async () => {
    notHelpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => button("Too slow").click());
  await act(async () => button("提交反馈").click());

  const alert = document.body.querySelector("[role='alert']");
  expect(alert?.textContent).toContain("网络错误，请重试");
  expect(document.body.querySelector("textarea")?.value).toBe("");

  await act(async () => button("重试").click());
  expect(attempt).toBe(2);
  expect(document.body.querySelector("[role='alert']")).toBeNull();
});

it("takes a down vote back when the pressed thumb is clicked again", async () => {
  const sent: (string | null)[] = [];
  await mount(
    async (_message, sentiment) => {
      sent.push(sentiment);
      return { ok: true };
    },
    {
      ...reply,
      feedback: "down",
      feedbackReasons: ["too_slow"],
      feedbackNote: "等了很久才出结果",
    },
  );
  const withdraw = container.querySelector('button[aria-label="撤回点踩"]') as HTMLButtonElement;
  expect(withdraw).not.toBeNull();
  expect(withdraw.getAttribute("aria-pressed")).toBe("true");

  await act(async () => {
    withdraw.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(sent).toEqual([null]);
  expect(withdraw.getAttribute("aria-pressed")).toBe("false");
  expect(toast.success).toHaveBeenCalledWith("已撤回点踩，处理已停止");

  // Pointing it down again reopens the dialog with the reasons and note already saved.
  await act(async () => {
    notHelpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const note = document.body.querySelector("textarea");
  expect(note?.value).toBe("等了很久才出结果");
  const tooSlow = [...document.body.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === "Too slow",
  );
  expect(tooSlow?.getAttribute("aria-pressed")).toBe("true");
});

it("reopens the down-vote panel with the reasons and note already saved", async () => {
  await mount(async () => ({ ok: true }), {
    ...reply,
    feedback: "down",
    feedbackReasons: ["too_slow"],
    feedbackNote: "等了很久才出结果",
  });
  // Withdraw first, then open the dialog again: it starts from the saved verdict.
  await act(async () => {
    container
      .querySelector('button[aria-label="撤回点踩"]')
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => {
    notHelpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const note = document.body.querySelector("textarea");
  expect(note?.value).toBe("等了很久才出结果");
  const tooSlow = [...document.body.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === "Too slow",
  );
  expect(tooSlow?.getAttribute("aria-pressed")).toBe("true");
});

it("explains the two up-vote choices in plain words and asks before saving a skill", async () => {
  const sent: unknown[][] = [];
  await mount(async (...args) => {
    sent.push(args);
    return { ok: true };
  }, reply);
  // Plain praise submits with no intent and lights the strip up next to the thumb.
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]!.slice(1)).toEqual(["up", [], ""]);
  expect(option("存成技能").textContent).toContain(
    "把这次的做法整理成技能，以后遇到类似的事照着做",
  );
  expect(option("记成偏好").textContent).toContain(
    "记住我喜欢你这样，只影响它以后对我的方式，不会写成技能",
  );
  expect(option("存成技能").getAttribute("aria-pressed")).toBe("false");

  // Choosing 存成技能 opens a dialog quoting the reply instead of starting the tidy-up.
  await act(async () => option("存成技能").click());
  expect(sent).toHaveLength(1);
  const dialog = document.body.querySelector("[role='dialog']");
  expect(dialog?.textContent).toContain("把这条回复存成技能？");
  expect(dialog?.textContent).toContain("回答");

  await act(async () => button("存成技能").click());
  expect(sent).toHaveLength(2);
  expect(sent[1]!.slice(1)).toEqual(["up", [], "", "method"]);
  expect(toast).toHaveBeenCalledWith("正在把这次的做法整理成技能…");
  expect(document.body.querySelector("[data-testid='method-confirm-dialog']")).toBeNull();
});

it("keeps the plain praise when the tidy-up confirmation is cancelled", async () => {
  const sent: unknown[][] = [];
  await mount(async (...args) => {
    sent.push(args);
    return { ok: true };
  });
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => option("存成技能").click());
  await act(async () => button("取消").click());
  expect(sent).toEqual([[expect.anything(), "up", [], ""]]);
  expect(document.body.querySelector("[data-testid='method-confirm-dialog']")).toBeNull();
});

it("asks what struck a chord for 记成偏好 and submits the note as a preference", async () => {
  const sent: unknown[][] = [];
  await mount(async (...args) => {
    sent.push(args);
    return { ok: true };
  });
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => option("记成偏好").click());
  const input = document.body.querySelector("input[type='text']") as HTMLInputElement;
  expect(input).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, "这种贫嘴很戳我");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("记下").click());
  expect(sent).toHaveLength(2);
  expect(sent[1]!.slice(1)).toEqual(["up", [], "这种贫嘴很戳我", "preference"]);
  // Choosing the preference closes the strip after it is saved.
  expect(() => option("存成技能")).toThrow();
});

it("dismisses the strip on Escape and outside presses without taking the up vote back", async () => {
  const sent: unknown[][] = [];
  await mount(async (_message, sentiment) => {
    sent.push([sentiment]);
    return { ok: true };
  });
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(option("存成技能")).toBeTruthy();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(() => option("存成技能")).toThrow();
  expect(helpful().getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(helpful());
  expect(sent).toEqual([["up"]]);

  // Open again by withdrawing and up-voting, then click outside.
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(option("存成技能")).toBeTruthy();
  await act(async () => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  expect(() => option("存成技能")).toThrow();
  expect(helpful().getAttribute("aria-pressed")).toBe("true");
});

it("fades the up-vote choices away after eight seconds of idle", async () => {
  vi.useFakeTimers();
  await mount(async () => ({ ok: true }));
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(option("存成技能")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(8000);
  });
  expect(() => option("存成技能")).toThrow();
  expect(helpful().getAttribute("aria-pressed")).toBe("true");
});

it("switches from method to preference and marks the latest choice", async () => {
  const sent: unknown[][] = [];
  await mount(async (...args) => {
    sent.push(args);
    return { ok: true };
  });
  await act(async () => {
    helpful().dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => option("存成技能").click());
  await act(async () => button("取消").click());
  // The strip closed for the dialog; open it again to pick the other choice.
  const more = container.querySelector<HTMLButtonElement>('button[aria-label="更多点赞选项"]')!;
  await act(async () => more.click());
  await act(async () => option("记成偏好").click());
  expect(document.body.textContent).toContain("不会写成技能");
  await act(async () => button("记下").click());
  expect(sent[sent.length - 1]!.slice(1)).toEqual(["up", [], "", "preference"]);
});
