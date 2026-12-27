// @vitest-environment jsdom
import type { PeerLetter } from "../../../../packages/workbench/src/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PeerRequestCard } from "./peer-request-card";

function letter(overrides: Partial<PeerLetter> = {}): PeerLetter {
  return {
    id: "letter:one",
    fromBotId: "sales",
    fromBotName: "接力测试甲",
    toBotId: "legal",
    toBotName: "接力测试乙",
    type: "question",
    subject: "违约金一般怎么设置？",
    body: "违约金一般怎么设置，年化利率有限制吗？",
    roomId: "room-private",
    rootRequestId: "root-1",
    source: "tool",
    hop: 0,
    operationId: "op-1",
    status: "answered",
    answer: { text: "**要点**：按日计算，年化不超过上限。", byBotId: "legal", answeredAt: 2000 },
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root?.unmount();
  container?.remove();
  root = null;
  container = null;
});

async function mount(peer: PeerLetter, onOpenThread?: () => void) {
  await act(async () => {
    root!.render(<PeerRequestCard letter={peer} onOpenThread={onOpenThread} />);
  });
}

describe("PeerRequestCard", () => {
  it("keeps the question and the answer in one card, with the answer hidden until opened", async () => {
    await mount(letter());
    expect(container!.textContent).toContain("已向 接力测试乙 提问");
    expect(container!.textContent).toContain("违约金一般怎么设置？");
    expect(container!.textContent).toContain("已答复");
    expect(container!.textContent).not.toContain("年化不超过上限");
    const toggle = container!.querySelector("button[aria-expanded]")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      (toggle as HTMLButtonElement).click();
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(container!.textContent).toContain("违约金一般怎么设置，年化利率有限制吗？");
    // Markdown is rendered, not shown as raw stars.
    expect(container!.textContent).toContain("年化不超过上限");
    expect(container!.textContent).not.toContain("**要点**");
    expect(container!.querySelector("strong")?.textContent).toBe("要点");
  });

  it("shows the waiting state and what the peer is doing when opened", async () => {
    await mount(letter({ status: "sent", answer: undefined }));
    expect(container!.textContent).toContain("等待答复");
    await act(async () => {
      (container!.querySelector("button[aria-expanded]") as HTMLButtonElement).click();
    });
    expect(container!.textContent).toContain("接力测试乙 还在处理");
  });

  it("explains a missing answer instead of pretending there is one", async () => {
    await mount(letter({ status: "cancelled", answer: undefined }));
    expect(container!.textContent).toContain("已取消");
    await act(async () => {
      (container!.querySelector("button[aria-expanded]") as HTMLButtonElement).click();
    });
    expect(container!.textContent).toContain("没有留下答复");
  });

  it("offers the full exchange when the host wires it", async () => {
    const onOpenThread = vi.fn();
    await mount(letter(), onOpenThread);
    await act(async () => {
      (container!.querySelector("button[aria-expanded]") as HTMLButtonElement).click();
    });
    const link = [...container!.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("查看往来记录"),
    )!;
    await act(async () => {
      link.click();
    });
    expect(onOpenThread).toHaveBeenCalledTimes(1);
  });
});
