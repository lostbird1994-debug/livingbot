// @vitest-environment jsdom
import type { PeerLetter } from "../../../../packages/workbench/src/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMotionEnabled, setMotionTrailVisible } from "../lib/motion-preference";
import { resetPeerFlightQueueForTests } from "../lib/peer-flight-queue";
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
  resetPeerFlightQueueForTests();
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
    expect(container!.textContent).toContain("接力测试乙 还没开始处理，信已经送到，正在排队。");
    expect(container!.textContent).toContain("不等了");

    await act(async () => root!.unmount());
    root = createRoot(container!);
    await mount(letter({ id: "letter:two", status: "sent", answer: undefined, processingAt: Date.now() }));
    expect(container!.textContent).toContain("对方处理中");
    await act(async () => {
      (container!.querySelector("button[aria-expanded]") as HTMLButtonElement).click();
    });
    expect(container!.textContent).toContain("接力测试乙 还在处理");
  });

  it("offers another try when the peer gave no answer", async () => {
    await mount(letter({ status: "failed", answer: undefined, failure: "模型超时" }));
    expect(container!.textContent).toContain("未答复");
    await act(async () => {
      (container!.querySelector("button[aria-expanded]") as HTMLButtonElement).click();
    });
    expect(container!.textContent).toContain("模型超时");
    expect(container!.textContent).toContain("再问一次");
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

  it("flies an envelope along an arc from the pill to the peer's sidebar row and back on reply", async () => {
    vi.useFakeTimers();
    const row = document.createElement("button");
    row.setAttribute("data-roster-bot-id", "legal");
    row.getBoundingClientRect = () =>
      ({
        left: 12,
        top: 220,
        width: 200,
        height: 48,
        right: 212,
        bottom: 268,
        x: 12,
        y: 220,
        toJSON() {},
      }) as DOMRect;
    document.body.append(row);
    try {
      await mount(letter({ status: "sent", createdAt: Date.now(), answer: undefined }));
      const pill = container!.querySelector("button[aria-expanded]") as HTMLButtonElement;
      pill.getBoundingClientRect = () =>
        ({
          left: 500,
          top: 120,
          width: 320,
          height: 32,
          right: 820,
          bottom: 152,
          x: 500,
          y: 120,
          toJSON() {},
        }) as DOMRect;
      await act(async () => {
        vi.advanceTimersByTime(80);
      });
      const outbound = document.body.querySelector("[data-peer-flight='send']");
      expect(outbound).not.toBeNull();
      expect(outbound!.querySelector(".peer-flight-trail")?.getAttribute("d")).toMatch(/Q/);
      expect(outbound!.querySelector(".peer-flight-icon")).not.toBeNull();
      expect(container!.querySelector(".peer-pill-send")).not.toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(4400);
      });
      expect(document.body.querySelector("[data-peer-flight]")).toBeNull();

      await mount(letter({ status: "answered" }));
      await act(async () => {
        vi.advanceTimersByTime(80);
      });
      const inbound = document.body.querySelector("[data-peer-flight='reply']");
      expect(inbound).not.toBeNull();
      expect(inbound!.querySelector(".peer-flight-trail")).not.toBeNull();
      expect(container!.querySelector(".peer-pill-reply")).not.toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(5200);
      });
      expect(document.body.querySelector("[data-peer-flight]")).toBeNull();
      expect(container!.querySelector(".peer-pill-reply")).toBeNull();
    } finally {
      row.remove();
      vi.useRealTimers();
    }
  });

  it("honours the motion switch and the trail switch", async () => {
    vi.useFakeTimers();
    const row = document.createElement("button");
    row.setAttribute("data-roster-bot-id", "legal");
    row.getBoundingClientRect = () =>
      ({
        left: 12,
        top: 220,
        width: 200,
        height: 48,
        right: 212,
        bottom: 268,
        x: 12,
        y: 220,
        toJSON() {},
      }) as DOMRect;
    document.body.append(row);
    try {
      setMotionEnabled(false);
      await mount(letter({ status: "sent", createdAt: Date.now(), answer: undefined }));
      const pill = container!.querySelector("button[aria-expanded]") as HTMLButtonElement;
      pill.getBoundingClientRect = () =>
        ({
          left: 500,
          top: 120,
          width: 320,
          height: 32,
          right: 820,
          bottom: 152,
          x: 500,
          y: 120,
          toJSON() {},
        }) as DOMRect;
      await act(async () => {
        vi.advanceTimersByTime(80);
      });
      expect(document.body.querySelector("[data-peer-flight]")).toBeNull();
      expect(container!.querySelector(".peer-pill-send")).toBeNull();

      await act(async () => root!.unmount());
      root = createRoot(container!);
      setMotionEnabled(true);
      setMotionTrailVisible(false);
      await mount(letter({ id: "letter:two", status: "sent", createdAt: Date.now(), answer: undefined }));
      (container!.querySelector("button[aria-expanded]") as HTMLButtonElement).getBoundingClientRect =
        pill.getBoundingClientRect;
      await act(async () => {
        vi.advanceTimersByTime(80);
      });
      const flight = document.body.querySelector("[data-peer-flight='send']");
      expect(flight).not.toBeNull();
      expect(flight!.querySelector(".peer-flight-trail")).toBeNull();
      expect(flight!.querySelector(".peer-flight-icon")).not.toBeNull();
    } finally {
      await act(async () => {
        setMotionEnabled(true);
        setMotionTrailVisible(true);
      });
      row.remove();
      vi.useRealTimers();
    }
  });
});
