// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  DesignReview,
  DesignReviewLetter,
} from "../../../../packages/workbench/src/contracts";

const api = vi.hoisted(() => {
  const state = {
    reviews: [] as DesignReview[],
    letters: [] as DesignReviewLetter[],
    connected: true,
  };
  return {
    state,
    localDesignReviews: vi.fn(async () => ({
      reviews: state.reviews,
      letters: state.letters,
    })),
    localDesignReviewAction: vi.fn(async () => ({ ok: true })),
    localConnected: vi.fn(() => state.connected),
    useLocalInventoryUpdates: vi.fn(),
  };
});
vi.mock("../lib/local-workbench", () => ({
  localConnected: api.localConnected,
  localDesignReviews: api.localDesignReviews,
  localDesignReviewAction: api.localDesignReviewAction,
  useLocalInventoryUpdates: api.useLocalInventoryUpdates,
}));
vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));
const toast = vi.hoisted(() =>
  Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
);
vi.mock("@livingbot/ui-web", () => ({
  toast,
  BotAvatar: ({ identity, color }: { identity?: string; color: string }) => (
    <span data-testid="bot-avatar" data-identity={identity} data-color={color} />
  ),
}));

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.state.reviews = [];
  api.state.letters = [];
  api.state.connected = true;
  api.localDesignReviews.mockClear();
  api.localDesignReviews.mockImplementation(async () => ({
    reviews: api.state.reviews,
    letters: api.state.letters,
  }));
  api.localDesignReviewAction.mockReset();
  api.localDesignReviewAction.mockResolvedValue({ ok: true });
  api.localConnected.mockClear();
  api.useLocalInventoryUpdates.mockClear();
  toast.mockClear();
  toast.success.mockClear();
  toast.error.mockClear();
  vi.resetModules();
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
});

const NOW = Date.now();

function review(overrides: Partial<DesignReview> = {}): DesignReview {
  return {
    id: "dr_1",
    conversationId: "c1",
    botId: "b1",
    botName: "Atlas",
    adminBotId: "a1",
    adminBotName: "超级管理员",
    title: "天气面板",
    request: "做一个天气面板，能看 hourly 和一周温度",
    stage: "reviewing",
    awaiting: "reviewer",
    round: 1,
    maxRounds: 3,
    internalConversationId: "design-review-internal-dr_1",
    plan: "方案一：卡片布局\n- 首屏小时预报",
    previewHtml: "<!doctype html><html><body>预览内容</body></html>",
    log: [{ at: NOW, text: "收到方案（第 1/3 轮），已建评审单并交给超级管理员评审" }],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function letter(overrides: Partial<DesignReviewLetter> = {}): DesignReviewLetter {
  return {
    id: "dletter_1",
    ticketId: "dr_1",
    role: "owner",
    fromBotId: "b1",
    fromBotName: "Atlas",
    toBotId: "a1",
    toBotName: "超级管理员",
    verdict: "提交方案",
    subject: "天气面板",
    body: "方案一：卡片布局",
    round: 1,
    createdAt: NOW,
    ...overrides,
  };
}

async function waitFor(predicate: () => boolean, timeout = 1500) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error("waitFor timed out");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function mount(initialOpen = false, contextBotName?: string, contextBotId?: string) {
  const { DesignReviewTicketWidget } = await import("./design-review-tickets");
  const changes: boolean[] = [];
  function Harness() {
    const [open, setOpen] = useState(initialOpen);
    return (
      <DesignReviewTicketWidget
        open={open}
        contextBotName={contextBotName}
        contextBotId={contextBotId}
        onOpenChange={(next) => {
          changes.push(next);
          setOpen(next);
        }}
      />
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<Harness />);
  });
  return {
    changes,
    q: <T extends Element = HTMLElement>(selector: string) =>
      container?.querySelector<T>(selector) ?? null,
    text: () => container?.textContent ?? "",
  };
}

it("shows the capsule while the super admin reviews and opens a panel with plan and preview", async () => {
  api.state.reviews = [review()];
  api.state.letters = [letter()];
  const view = await mount();

  await waitFor(() => view.q('[data-testid="design-review-capsule"]') !== null);
  const capsule = view.q<HTMLButtonElement>('[data-testid="design-review-capsule"]')!;
  expect(capsule.textContent).toContain("方案评审中 · 等待超管评审（1/3）");
  expect(capsule.getAttribute("aria-label")).toBe("查看设计方案评审进度");

  await act(async () => capsule.click());
  await waitFor(() => view.q('[data-testid="design-review-panel"]') !== null);

  const panel = view.q('[data-testid="design-review-panel"]')!;
  expect(panel.getAttribute("role")).toBe("dialog");
  expect(panel.textContent).toContain("设计方案评审");
  expect(panel.textContent).toContain("全部 Bot · 共 1 份");
  expect(panel.textContent).toContain("Atlas 的设计方案");
  expect(panel.textContent).toContain("天气面板");
  expect(panel.textContent).toContain("等待 超级管理员 评审（第 1/3 轮）");
  expect(panel.textContent).toContain("方案一：卡片布局");
  expect(panel.textContent).toContain("评审记录（1）");
  expect(view.q('[data-testid="design-review-progress"]')).not.toBeNull();

  const preview = view.q<HTMLIFrameElement>('[data-testid="design-review-preview"]')!;
  expect(preview.getAttribute("sandbox")).toBe("allow-scripts");
  expect(preview.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(preview.getAttribute("srcdoc")).toContain("预览内容");
});

it("names the owner on the capsule when another Bot's design is being reviewed", async () => {
  api.state.reviews = [
    review({ botName: "Crying | 财务经理", stage: "revising", awaiting: "owner", round: 2 }),
  ];
  const view = await mount(false, "飞书经理");
  await waitFor(() => view.q('[data-testid="design-review-capsule"]') !== null);
  const capsule = view.q<HTMLButtonElement>('[data-testid="design-review-capsule"]')!;
  expect(capsule.textContent).toContain("Crying 的方案评审 · 修改方案中（2/3）");
  expect(capsule.getAttribute("aria-label")).toBe("Crying 的设计评审记录");
});

it("shows only the current Bot's reviews in that Bot's chat", async () => {
  api.state.reviews = [
    review({ id: "dr_atlas", botId: "b1", botName: "Atlas" }),
    review({ id: "dr_cry", botId: "b2", botName: "Crying", updatedAt: NOW + 1000 }),
  ];
  const view = await mount(true, undefined, "b1");
  await waitFor(
    () => view.q('[data-testid="design-review-panel"]') !== null && view.text().includes("文字版方案"),
  );
  const panel = view.q('[data-testid="design-review-panel"]')!;
  expect(panel.textContent).toContain("这个 Bot · 共 1 份");
  expect(panel.textContent).not.toContain("全部 Bot");
  expect(panel.textContent).not.toContain("Crying");
});

it("shows the finalized state, allows nudging the builder and dismissing the record", async () => {
  api.state.reviews = [review({ stage: "finalized", forced: true, finalizedAt: NOW, awaiting: undefined })];
  api.state.letters = [letter()];
  const view = await mount(true);
  await waitFor(() => view.q('[data-testid="design-review-panel"]') !== null && view.text().includes("文字版方案"));

  const capsule = view.q<HTMLButtonElement>('[data-testid="design-review-capsule"]')!;
  expect(capsule.textContent).toContain("设计方案：已定稿（轮次用尽）");
  expect(view.text()).toContain("已定稿：轮次用尽，按最后一轮方案制作");
  expect(view.q('[data-testid="design-review-preview"]')).not.toBeNull();

  // Finalized reviews always offer a nudge, which re-wakes the builder in the original chat.
  api.localDesignReviewAction.mockResolvedValueOnce({ ok: true, role: "builder" });
  const nudge = view.q<HTMLButtonElement>('button[aria-label="等太久？催一下"]')!;
  await act(async () => nudge.click());
  await waitFor(() => api.localDesignReviewAction.mock.calls.length === 1);
  expect(api.localDesignReviewAction).toHaveBeenCalledWith("dr_1", "resend");
  await waitFor(() => toast.mock.calls.length === 1);
  expect(toast).toHaveBeenCalledWith("已经催了，正在处理中");

  api.localDesignReviewAction.mockResolvedValueOnce({ ok: true, role: "builder", alreadyRunning: true });
  await act(async () => view.q<HTMLButtonElement>('button[aria-label="等太久？催一下"]')!.click());
  await waitFor(() => toast.mock.calls.length === 2);
  expect(toast).toHaveBeenLastCalledWith("对方正在处理中");

  // Dismiss removes the capsule and reports success.
  const dismiss = [...view.q('[data-testid="design-review-panel"]')!.querySelectorAll("button")].find(
    (button) => button.textContent === "收起",
  )!;
  await act(async () => dismiss.click());
  expect(api.localDesignReviewAction).toHaveBeenCalledWith("dr_1", "dismiss");
  await waitFor(() => toast.mock.calls.some((call) => call[0] === "已收起"));
  expect(view.changes).toContain(false);
});

it("only offers the nudge once an open review has been waiting past the threshold", async () => {
  api.state.reviews = [review({ updatedAt: NOW - 10_000 })];
  const view = await mount(true);
  await waitFor(() => view.q('[data-testid="design-review-panel"]') !== null && view.text().includes("文字版方案"));
  expect(view.q('button[aria-label="等太久？催一下"]')).toBeNull();

  // Remount with a stale timestamp.
  await act(async () => root?.unmount());
  vi.resetModules();
  api.state.reviews = [review({ updatedAt: NOW - 120_000 })];
  const stale = await mount(true);
  await waitFor(() => stale.q('[data-testid="design-review-panel"]') !== null && stale.text().includes("文字版方案"));
  expect(stale.q('button[aria-label="等太久？催一下"]')).not.toBeNull();
});

it("surfaces action failures without closing the panel", async () => {
  api.state.reviews = [review({ updatedAt: NOW - 120_000 })];
  api.localDesignReviewAction.mockRejectedValueOnce(new Error("网络断开"));
  const view = await mount(true);
  await waitFor(() => view.q('button[aria-label="等太久？催一下"]') !== null);
  await act(async () => view.q<HTMLButtonElement>('button[aria-label="等太久？催一下"]')!.click());
  await waitFor(() => toast.error.mock.calls.length === 1);
  expect(toast.error).toHaveBeenCalledWith("网络断开");
});

it("shows an empty hint when there is no review yet and no capsule at all", async () => {
  const view = await mount(true);
  await waitFor(() => view.text().includes("还没有设计方案评审"));
  expect(view.q('[data-testid="design-review-capsule"]')).toBeNull();
  expect(view.text()).toContain("新建看板组件前，方案会先交超管评审，进度显示在这里。");
});

it("refreshes the feed when the backend announces a designReviews change", async () => {
  api.state.reviews = [review()];
  const view = await mount();
  await waitFor(() => view.q('[data-testid="design-review-capsule"]') !== null);
  expect(api.useLocalInventoryUpdates).toHaveBeenCalled();
  const handler = api.useLocalInventoryUpdates.mock.calls.at(-1)?.[0] as (types: Set<string>) => Promise<void>;
  const before = api.localDesignReviews.mock.calls.length;
  api.state.reviews = [review({ stage: "finalized", awaiting: undefined, finalizedAt: NOW })];
  await act(async () => handler(new Set(["journal.reset"])));
  await waitFor(() => api.localDesignReviews.mock.calls.length > before);
  await waitFor(() =>
    view.q('[data-testid="design-review-capsule"]')?.textContent?.includes("设计方案：已定稿") === true,
  );
});
