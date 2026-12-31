// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildTurnSnapshotHtml,
  downloadTurnSnapshot,
  turnSnapshotFileName,
  turnSnapshotTitle,
} from "./turn-export";

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("buildTurnSnapshotHtml", () => {
  it("keeps the turn's text and drops its controls", () => {
    document.body.innerHTML = `
      <div data-turn-of="turn-1">
        <div data-message-id="question" data-quote-message-id="question">问题文字</div>
        <div data-testid="message-hover-actions"><button>复制</button></div>
      </div>
      <div data-turn-of="turn-1">
        <div data-message-id="reply">回答文字</div>
        <button>展开</button>
      </div>
      <div data-turn-of="turn-2"><div>下一轮</div></div>
    `;

    const html = buildTurnSnapshotHtml({ turnId: "turn-1", title: "第一轮" });

    expect(html).not.toBeNull();
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("问题文字");
    expect(html).toContain("回答文字");
    expect(html).not.toContain("下一轮");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("data-message-id");
    expect(html).not.toContain("data-turn-of");
    expect(html).toContain("<title>第一轮</title>");
  });

  it("returns null when the turn is not drawn", () => {
    expect(buildTurnSnapshotHtml({ turnId: "missing", title: "没有" })).toBeNull();
  });

  it("carries the page's own rules and theme so the file stands alone", () => {
    const style = document.createElement("style");
    style.textContent = ".rk-bubble-bot { background: #f4f4f5; }";
    document.head.append(style);
    document.body.className = "bg-background text-foreground";
    document.body.innerHTML = `<div data-turn-of="turn-1"><div>回答</div></div>`;

    const html = buildTurnSnapshotHtml({ turnId: "turn-1", title: "第一轮" });

    expect(html).toContain(".rk-bubble-bot");
    expect(html).toContain('class="bg-background text-foreground"');
    style.remove();
    document.body.className = "";
  });
});

describe("turnSnapshotFileName", () => {
  it("names the file after the turn, without characters a file system rejects", () => {
    expect(turnSnapshotFileName("第一轮")).toBe("第一轮.html");
    expect(turnSnapshotFileName('a/b:c*?"<>| d')).toBe("a b c d.html");
    expect(turnSnapshotFileName("   ")).toBe("conversation.html");
  });
});

describe("downloadTurnSnapshot", () => {
  it("hands the turn to the browser as an html download named after it", () => {
    document.body.innerHTML = `<div data-turn-of="turn-1"><div>回答</div></div>`;
    const hadCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const hadRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    const create = vi.fn((_blob: Blob) => "blob:turn-1");
    const revoke = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { value: create, configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revoke, configurable: true });
    const clicked: HTMLAnchorElement[] = [];
    const click = vi
      .spyOn(HTMLElement.prototype, "click")
      .mockImplementation(function (this: HTMLElement) {
        if (this instanceof HTMLAnchorElement) clicked.push(this);
      });
    vi.useFakeTimers();
    try {
      expect(downloadTurnSnapshot({ turnId: "turn-1", title: "第一轮" })).toBe(true);
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0]![0].type).toContain("text/html");
      expect(clicked).toHaveLength(1);
      expect(clicked[0]!.download).toBe("第一轮.html");
      expect(clicked[0]!.getAttribute("href")).toBe("blob:turn-1");
      // The temporary link is gone once the download has been started.
      expect(clicked[0]!.isConnected).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(revoke).toHaveBeenCalledWith("blob:turn-1");
    } finally {
      vi.useRealTimers();
      click.mockRestore();
      if (hadCreate) Object.defineProperty(URL, "createObjectURL", hadCreate);
      else Reflect.deleteProperty(URL, "createObjectURL");
      if (hadRevoke) Object.defineProperty(URL, "revokeObjectURL", hadRevoke);
      else Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  it("reports failure when the turn is not drawn", () => {
    expect(downloadTurnSnapshot({ turnId: "missing", title: "没有" })).toBe(false);
  });
});

describe("turnSnapshotTitle", () => {
  it("takes the reply's opening words and shortens long ones", () => {
    const short = {
      id: "a",
      threadId: "t",
      seq: 1,
      role: "bot" as const,
      blocks: [{ kind: "text" as const, text: "  简短\n回答  " }],
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(turnSnapshotTitle(short)).toBe("简短 回答");

    const long = { ...short, blocks: [{ kind: "text" as const, text: "字".repeat(80) }] };
    expect(turnSnapshotTitle(long)).toBe(`${"字".repeat(60)}…`);
  });
});
